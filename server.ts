import 'dotenv/config';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express, { type Request, type Response } from 'express';
import { GoogleGenAI } from '@google/genai';
import {
  consumeDailyQuota,
  getDailyQuota,
  IP_DAILY_LIMIT,
  refundDailyQuota,
  SESSION_DAILY_LIMIT,
  type DailyQuotaSnapshot,
} from './src/db/rateLimits.ts';
import {
  ADMIN_AI_MODELS,
  createSavedSchematic,
  deleteSavedSchematic,
  getAdminAiConfig,
  getPublicSchematicById,
  getSavedSchematicById,
  listPublicSchematics,
  listSavedSchematics,
  saveAdminAiConfig,
  updateSavedSchematic,
  validateAdminAiConfig,
} from './src/db/admin.ts';
import { getOrCreateUser } from './src/db/users.ts';
import {
  requireAdmin,
  requireAuth,
  verifyOptionalAdmin,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  extractCircuitNetlist,
  layoutCircuitNetlist,
  tryPatchCircuitInPlace,
} from './src/server/circuitLayout.ts';
import {
  CIRCUIT_NETLIST_JSON_SCHEMA,
  CIRCUIT_SYSTEM_INSTRUCTION,
  sanitizeNetlistPayload,
} from './src/server/circuitSchema.ts';
import type { CircuitComponent, CircuitProbe, CircuitWire } from './src/types/circuit.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function readCliFlag(flag: string): string | undefined {
  const idx = process.argv.indexOf(flag);
  if (idx !== -1 && idx + 1 < process.argv.length) {
    return process.argv[idx + 1];
  }
  return undefined;
}

const PORT = Number(readCliFlag('--port') || process.env['PORT'] || 3000);
const HOST = readCliFlag('--host') || '0.0.0.0';
const isProduction = process.env['NODE_ENV'] === 'production';

const SESSION_COOKIE_NAME = 'vl_sid';
const SESSION_COOKIE_MAX_AGE_SEC = 60 * 60 * 24 * 30; // 30 days
const SESSION_SECRET = process.env['SESSION_SECRET'] || crypto.randomBytes(32).toString('hex');
const IP_HASH_SALT = process.env['IP_HASH_SALT'] || SESSION_SECRET;

const COOLDOWN_MS = 15_000;
const GLOBAL_WINDOW_MS = 60_000;
const GLOBAL_MAX_PER_MIN = 9;
const MAX_PROMPT_LENGTH = 1500;
const MAX_CONTEXT_COMPONENTS = 80;
const MAX_CONTEXT_WIRES = 250;
const MAX_CONTEXT_PROBES = 12;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB decoded limit
const ALLOWED_IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp'] as const);
type AllowedImageMimeType = 'image/png' | 'image/jpeg' | 'image/webp';

function hasValidImageMagicBytes(buf: Buffer, mimeType: AllowedImageMimeType): boolean {
  if (mimeType === 'image/png') {
    return (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47 &&
      buf[4] === 0x0d &&
      buf[5] === 0x0a &&
      buf[6] === 0x1a &&
      buf[7] === 0x0a
    );
  }
  if (mimeType === 'image/jpeg') {
    return buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
  }
  // image/webp: RIFF....WEBP
  return (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  );
}

function parseUploadedImage(
  raw: unknown,
): { ok: true; image: { mimeType: AllowedImageMimeType; data: string } | null } | { ok: false; error: string } {
  if (raw === undefined || raw === null) {
    return { ok: true, image: null };
  }
  if (typeof raw !== 'object') {
    return { ok: false, error: 'Invalid image attachment payload.' };
  }
  const obj = raw as Record<string, unknown>;
  const mimeType = typeof obj['mimeType'] === 'string' ? obj['mimeType'].trim().toLowerCase() : '';
  const dataRaw = typeof obj['data'] === 'string' ? obj['data'].replace(/\s+/g, '') : '';

  if (!ALLOWED_IMAGE_MIME_TYPES.has(mimeType as AllowedImageMimeType)) {
    return { ok: false, error: 'Unsupported image format. Please attach a PNG, JPEG, or WebP file.' };
  }
  if (!dataRaw || !/^[A-Za-z0-9+/]+={0,2}$/.test(dataRaw) || dataRaw.length % 4 !== 0) {
    return { ok: false, error: 'Invalid base64 image data.' };
  }
  const estimatedBytes = Math.floor((dataRaw.length * 3) / 4);
  if (estimatedBytes > MAX_IMAGE_BYTES + 4) {
    return { ok: false, error: 'Image is too large (maximum 4 MB).' };
  }
  const buf = Buffer.from(dataRaw, 'base64');
  if (buf.length === 0 || buf.length > MAX_IMAGE_BYTES) {
    return { ok: false, error: 'Image is too large (maximum 4 MB).' };
  }
  const typedMime = mimeType as AllowedImageMimeType;
  if (!hasValidImageMagicBytes(buf, typedMime)) {
    return { ok: false, error: 'Uploaded file does not match a valid PNG, JPEG, or WebP image.' };
  }
  return { ok: true, image: { mimeType: typedMime, data: dataRaw } };
}

const PRIMARY_MODEL = 'gemini-3.5-flash-lite';
const FALLBACK_MODEL = 'gemma-4-31b-it';
const PRIMARY_TIMEOUT_MS = 35_000;
const FALLBACK_TIMEOUT_MS = 30_000;
const PRIMARY_COOLDOWN_MS = 30_000;
const FALLBACK_COOLDOWN_MS = 2 * 60_000;
let primaryUnavailableUntil = 0;
let fallbackUnavailableUntil = 0;

const EXPLAIN_SYSTEM_INSTRUCTION = `You are a knowledgeable electronics and vacuum-tube circuit tutor inside Voltaic Lab.
Your job is to explain circuits, answer electronics questions, and analyze attached schematics clearly and thoroughly.

Output guidelines:
- Write clear, well-structured, multiline plain text.
- Use short paragraphs separated by blank lines, and simple numbered steps or "- " bullet lines where helpful.
- Do NOT wrap your response in JSON, code fences, or raw HTML.
- When a current circuit netlist JSON or schematic image is provided, reference the actual component labels, values, pins, and node/net names.
- Explain topology, signal path, component roles, approximate biasing/operating points, expected frequency/time behavior, and any potential design issues or practical improvements when relevant.
- If a question is ambiguous or an image has hard-to-read markings, state your assumptions clearly.`;

const ai = new GoogleGenAI({
  apiKey: process.env['GEMINI_API_KEY'],
  httpOptions: {
    headers: { 'User-Agent': 'aistudio-build' },
    timeout: 60_000,
    retryOptions: { attempts: 1 },
  },
});

function isAuthOrKeyError(error: unknown): boolean {
  const errMsg = error instanceof Error ? error.message : String(error);
  const errStatus =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : 0;
  return errStatus === 401 || errStatus === 403 || /PERMISSION_DENIED|API_KEY_INVALID|403|401/i.test(errMsg);
}

function isUpstreamUnavailableError(error: unknown): boolean {
  const errMsg = error instanceof Error ? error.message : String(error);
  const errStatus =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : 0;
  return (
    errStatus === 429 ||
    errStatus === 503 ||
    errStatus === 504 ||
    /timed out|TimeoutError|APIConnectionTimeoutError|aborted|UNAVAILABLE|RESOURCE_EXHAUSTED|high demand|overloaded|503|429/i.test(
      errMsg,
    )
  );
}

function isRateLimitError(error: unknown): boolean {
  const errMsg = error instanceof Error ? error.message : String(error);
  const errStatus =
    error && typeof error === 'object' && 'status' in error
      ? Number((error as { status?: unknown }).status)
      : 0;
  return errStatus === 429 || /RESOURCE_EXHAUSTED|quota|rate limit|429/i.test(errMsg);
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Prevent unhandled rejection if the underlying SDK call settles after timeout wins
  promise.catch(() => {});
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`${label} timed out after ${Math.round(ms / 1000)}s.`));
        }, ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

// In-memory short-term rate limits (cooldowns & global per-minute cap)
const sessionLastRequest = new Map<string, number>();
const ipLastRequest = new Map<string, number>();
const globalRequestTimestamps: number[] = [];

function pruneInMemoryLimits(nowMs: number) {
  for (const [key, ts] of sessionLastRequest.entries()) {
    if (nowMs - ts > COOLDOWN_MS * 2) sessionLastRequest.delete(key);
  }
  for (const [key, ts] of ipLastRequest.entries()) {
    if (nowMs - ts > COOLDOWN_MS * 2) ipLastRequest.delete(key);
  }
  while (
    globalRequestTimestamps.length > 0 &&
    nowMs - globalRequestTimestamps[0] >= GLOBAL_WINDOW_MS
  ) {
    globalRequestTimestamps.shift();
  }
}

function getCooldownRemainingSeconds(sessionId: string, ipHash: string, nowMs: number): number {
  pruneInMemoryLimits(nowMs);
  const sLast = sessionLastRequest.get(sessionId) ?? 0;
  const iLast = ipLastRequest.get(ipHash) ?? 0;
  const sRemainMs = Math.max(0, COOLDOWN_MS - (nowMs - sLast));
  const iRemainMs = Math.max(0, COOLDOWN_MS - (nowMs - iLast));
  const pairRemainMs = Math.max(sRemainMs, iRemainMs);

  let globalRemainMs = 0;
  if (globalRequestTimestamps.length >= GLOBAL_MAX_PER_MIN) {
    globalRemainMs = Math.max(0, GLOBAL_WINDOW_MS - (nowMs - globalRequestTimestamps[0]));
  }

  return Math.ceil(Math.max(pairRemainMs, globalRemainMs) / 1000);
}

function checkShortTermLimits(
  sessionId: string,
  ipHash: string,
  nowMs: number,
): { allowed: true } | { allowed: false; reason: 'cooldown' | 'global'; cooldownSeconds: number } {
  pruneInMemoryLimits(nowMs);

  const sLast = sessionLastRequest.get(sessionId) ?? 0;
  const iLast = ipLastRequest.get(ipHash) ?? 0;
  const pairRemainMs = Math.max(
    COOLDOWN_MS - (nowMs - sLast),
    COOLDOWN_MS - (nowMs - iLast),
  );
  if (pairRemainMs > 0) {
    return {
      allowed: false,
      reason: 'cooldown',
      cooldownSeconds: Math.ceil(pairRemainMs / 1000),
    };
  }

  if (globalRequestTimestamps.length >= GLOBAL_MAX_PER_MIN) {
    const waitMs = Math.max(1000, GLOBAL_WINDOW_MS - (nowMs - globalRequestTimestamps[0]));
    return {
      allowed: false,
      reason: 'global',
      cooldownSeconds: Math.ceil(waitMs / 1000),
    };
  }

  return { allowed: true };
}

function recordShortTermHit(sessionId: string, ipHash: string, nowMs: number) {
  sessionLastRequest.set(sessionId, nowMs);
  ipLastRequest.set(ipHash, nowMs);
  globalRequestTimestamps.push(nowMs);
}

function signSessionId(sessionId: string): string {
  return crypto.createHmac('sha256', SESSION_SECRET).update(sessionId).digest('hex');
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        out[key] = decodeURIComponent(val);
      } catch {
        out[key] = val;
      }
    }
  }
  return out;
}

function verifySignedSessionCookie(rawValue: string | undefined): string | null {
  if (!rawValue) return null;
  const dotIdx = rawValue.indexOf('.');
  if (dotIdx <= 0 || dotIdx >= rawValue.length - 1) return null;
  const sessionId = rawValue.slice(0, dotIdx);
  const sigHex = rawValue.slice(dotIdx + 1);
  if (!/^[a-f0-9]{32,64}$/i.test(sessionId) || !/^[a-f0-9]{64}$/i.test(sigHex)) {
    return null;
  }
  const expectedHex = signSessionId(sessionId);
  const actualBuf = Buffer.from(sigHex, 'hex');
  const expectedBuf = Buffer.from(expectedHex, 'hex');
  if (actualBuf.length !== expectedBuf.length) return null;
  if (!crypto.timingSafeEqual(actualBuf, expectedBuf)) return null;
  return sessionId;
}

function ensureSignedSessionCookie(req: Request, res: Response): string {
  const cookies = parseCookies(req.headers.cookie);
  const verified = verifySignedSessionCookie(cookies[SESSION_COOKIE_NAME]);
  if (verified) return verified;

  const newSessionId = crypto.randomBytes(16).toString('hex');
  const sig = signSessionId(newSessionId);
  const signedVal = `${newSessionId}.${sig}`;
  // Emit iframe-safe HttpOnly cookie attributes directly via Set-Cookie
  res.append(
    'Set-Cookie',
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(signedVal)}; Path=/; Max-Age=${SESSION_COOKIE_MAX_AGE_SEC}; HttpOnly; Secure; SameSite=None; Partitioned`,
  );
  return newSessionId;
}

function getClientIp(req: Request): string {
  const ip = (req.ip || req.socket.remoteAddress || 'unknown').trim();
  return ip.slice(0, 128);
}

function hashClientIp(clientIp: string): string {
  return crypto
    .createHash('sha256')
    .update(`${IP_HASH_SALT}:${clientIp}`)
    .digest('hex');
}

function isSameOriginOrCustomHeader(req: Request): boolean {
  const xrw = req.headers['x-requested-with'];
  if (typeof xrw === 'string' && xrw.toLowerCase() === 'voltaiclab') {
    return true;
  }
  const origin = req.headers.origin;
  if (!origin) return true;
  try {
    const originHost = new URL(origin).host.toLowerCase();
    const fwdHost = typeof req.headers['x-forwarded-host'] === 'string'
      ? req.headers['x-forwarded-host'].split(',')[0].trim().toLowerCase()
      : '';
    const host = (req.headers.host || '').toLowerCase();
    return originHost === fwdHost || originHost === host;
  } catch {
    return false;
  }
}

function formatQuotaPayload(quota: DailyQuotaSnapshot, cooldownSeconds: number) {
  return {
    remaining: quota.remaining,
    sessionRemaining: quota.sessionRemaining,
    ipRemaining: quota.ipRemaining,
    sessionLimit: quota.sessionLimit,
    ipLimit: quota.ipLimit,
    cooldownSeconds,
    utcDate: quota.utcDate,
  };
}

function parseExistingCircuit(raw: unknown): {
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
} | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const components = Array.isArray(obj.components)
    ? (obj.components.slice(0, MAX_CONTEXT_COMPONENTS) as CircuitComponent[])
    : [];
  const wires = Array.isArray(obj.wires)
    ? (obj.wires.slice(0, MAX_CONTEXT_WIRES) as CircuitWire[])
    : [];
  const probes = Array.isArray(obj.probes)
    ? (obj.probes.slice(0, MAX_CONTEXT_PROBES) as CircuitProbe[])
    : [];
  if (components.length === 0) return null;
  return { components, wires, probes };
}

interface HistoryTurn {
  mode: 'modify' | 'explain';
  prompt: string;
  response: string;
}

const MAX_HISTORY_TURNS = 8;
const MAX_HISTORY_PROMPT_CHARS = 600;
const MAX_HISTORY_RESPONSE_CHARS = 1200;
const MAX_HISTORY_TOTAL_CHARS = 5500;

function parseConversationHistory(raw: unknown): HistoryTurn[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: HistoryTurn[] = [];
  for (const item of raw.slice(-MAX_HISTORY_TURNS)) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const m = obj.mode === 'explain' ? 'explain' : obj.mode === 'modify' ? 'modify' : null;
    if (!m) continue;
    const promptText =
      typeof obj.prompt === 'string' ? obj.prompt.trim().slice(0, MAX_HISTORY_PROMPT_CHARS) : '';
    const responseText =
      typeof obj.response === 'string'
        ? obj.response.trim().slice(0, MAX_HISTORY_RESPONSE_CHARS)
        : '';
    if (!promptText && !responseText) continue;
    cleaned.push({ mode: m, prompt: promptText, response: responseText });
  }
  // Drop oldest entries if combined length exceeds total cap
  let total = cleaned.reduce((sum, t) => sum + t.prompt.length + t.response.length, 0);
  while (cleaned.length > 0 && total > MAX_HISTORY_TOTAL_CHARS) {
    const removed = cleaned.shift()!;
    total -= removed.prompt.length + removed.response.length;
  }
  return cleaned;
}

function formatConversationHistory(turns: HistoryTurn[]): string {
  if (turns.length === 0) return '';
  const lines = turns.map((t) => {
    const tag = t.mode === 'explain' ? 'Explain' : 'Modify';
    return `[${tag}] User: ${t.prompt || '(no prompt text)'}\n[${tag}] Assistant: ${t.response}`;
  });
  return `Recent conversation history (for context; the current request below takes priority):\n${lines.join('\n\n')}\n\n`;
}

async function startServer() {
  const app = express();

  // Trust the first proxy hop so req.ip reflects the real client IP from x-forwarded-for
  app.set('trust proxy', 1);
  app.disable('x-powered-by');
  const defaultJsonParser = express.json({ limit: '256kb' });
  const designCircuitJsonParser = express.json({ limit: '6mb' });
  app.use((req: Request, res: Response, next: express.NextFunction) => {
    const parser = req.path === '/api/design-circuit' ? designCircuitJsonParser : defaultJsonParser;
    parser(req, res, (err?: unknown) => {
      if (err && typeof err === 'object' && 'type' in err && (err as { type?: string }).type === 'entity.too.large') {
        res.status(413).json({
          error:
            req.path === '/api/design-circuit'
              ? 'Image attachment is too large (maximum 4 MB).'
              : 'Request payload is too large.',
        });
        return;
      }
      if (err) {
        res.status(400).json({ error: 'Malformed JSON request body.' });
        return;
      }
      next();
    });
  });

  // Authenticated profile sync endpoint (Cloud SQL + Firebase Auth)
  app.get('/api/auth/me', requireAuth, async (req: AuthRequest, res: Response) => {
    try {
      const uid = req.user!.uid;
      const email = req.user!.email ?? '';
      const user = await getOrCreateUser(uid, email);
      res.json({ user: { id: user.id, uid: user.uid, email: user.email } });
    } catch (error: unknown) {
      console.error('Failed to sync authenticated user:', error);
      res.status(500).json({ error: 'Failed to load user profile.' });
    }
  });

  // --- Admin Mode endpoints (Google Sign-In + ADMIN_UID / ADMIN_EMAIL allowlist) ---
  const validateSchematicBody = (
    body: unknown,
  ):
    | { ok: true; name: string; description: string; documentJson: string }
    | { ok: false; error: string } => {
    if (!body || typeof body !== 'object') {
      return { ok: false, error: 'Invalid schematic payload.' };
    }
    const obj = body as Record<string, unknown>;
    const name = typeof obj['name'] === 'string' ? obj['name'].trim().slice(0, 80) : '';
    if (!name) {
      return { ok: false, error: 'Please provide a schematic name.' };
    }
    const description =
      typeof obj['description'] === 'string' ? obj['description'].trim().slice(0, 240) : '';
    const components = obj['components'];
    const wires = obj['wires'];
    const probes = obj['probes'] ?? [];
    if (!Array.isArray(components) || !Array.isArray(wires) || !Array.isArray(probes)) {
      return { ok: false, error: 'Schematic must include components, wires, and probes arrays.' };
    }
    if (components.length > 500 || wires.length > 2000 || probes.length > 32) {
      return { ok: false, error: 'Schematic exceeds maximum supported element count.' };
    }
    const documentJson = JSON.stringify({ components, wires, probes });
    if (documentJson.length > 512 * 1024) {
      return { ok: false, error: 'Schematic JSON is too large to save (max 512 KB).' };
    }
    return { ok: true, name, description, documentJson };
  };

  const parseSchematicId = (raw: string | string[] | undefined): number | null => {
    const val = Array.isArray(raw) ? raw[0] : raw;
    if (!val || !/^\d+$/.test(val)) return null;
    const id = Number(val);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  };

  // Public read-only endpoints for listing and loading database schematics in the main dropdown
  app.get('/api/schematics', async (_req: Request, res: Response) => {
    try {
      const schematics = await listPublicSchematics();
      res.json({ schematics });
    } catch (error: unknown) {
      console.error('Failed to list public schematics:', error);
      res.status(503).json({ schematics: [], error: 'Database unavailable.' });
    }
  });

  app.get('/api/schematics/:id', async (req: Request, res: Response) => {
    const id = parseSchematicId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid schematic ID.' });
      return;
    }
    try {
      const schematic = await getPublicSchematicById(id);
      if (!schematic) {
        res.status(404).json({ error: 'Saved schematic not found.' });
        return;
      }
      res.json({ schematic });
    } catch (error: unknown) {
      console.error('Failed to load public schematic:', error);
      res.status(503).json({ error: 'Database unavailable.' });
    }
  });

  app.get('/api/admin/status', requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const aiConfig = await getAdminAiConfig();
      res.json({
        ok: true,
        email: req.user!.email ?? '',
        uid: req.user!.uid,
        aiConfig,
        models: ADMIN_AI_MODELS,
      });
    } catch (error: unknown) {
      console.error('Failed to load admin status:', error);
      res.status(500).json({ error: 'Unable to load admin settings.' });
    }
  });

  app.put('/api/admin/ai-config', requireAdmin, async (req: AuthRequest, res: Response) => {
    const check = validateAdminAiConfig(req.body?.model, req.body?.thinkingLevel);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    try {
      const saved = await saveAdminAiConfig(check.config);
      res.json({ aiConfig: saved });
    } catch (error: unknown) {
      console.error('Failed to save admin AI config:', error);
      res.status(500).json({ error: 'Failed to save AI configuration.' });
    }
  });

  app.get('/api/admin/schematics', requireAdmin, async (req: AuthRequest, res: Response) => {
    try {
      const schematics = await listSavedSchematics(req.user!.uid);
      res.json({ schematics });
    } catch (error: unknown) {
      console.error('Failed to list saved schematics:', error);
      res.status(500).json({ error: 'Failed to load saved schematics.' });
    }
  });

  app.get('/api/admin/schematics/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
    const id = parseSchematicId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid schematic ID.' });
      return;
    }
    try {
      const schematic = await getSavedSchematicById(req.user!.uid, id);
      if (!schematic) {
        res.status(404).json({ error: 'Saved schematic not found.' });
        return;
      }
      res.json({ schematic });
    } catch (error: unknown) {
      console.error('Failed to load saved schematic:', error);
      res.status(500).json({ error: 'Failed to load schematic.' });
    }
  });

  app.post('/api/admin/schematics', requireAdmin, async (req: AuthRequest, res: Response) => {
    const check = validateSchematicBody(req.body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    try {
      const schematic = await createSavedSchematic(
        req.user!.uid,
        check.name,
        check.description,
        check.documentJson,
      );
      res.status(201).json({ schematic });
    } catch (error: unknown) {
      console.error('Failed to save schematic:', error);
      res.status(500).json({ error: 'Failed to save schematic to database.' });
    }
  });

  app.put('/api/admin/schematics/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
    const id = parseSchematicId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid schematic ID.' });
      return;
    }
    const check = validateSchematicBody(req.body);
    if (!check.ok) {
      res.status(400).json({ error: check.error });
      return;
    }
    try {
      const schematic = await updateSavedSchematic(
        req.user!.uid,
        id,
        check.name,
        check.description,
        check.documentJson,
      );
      if (!schematic) {
        res.status(404).json({ error: 'Saved schematic not found.' });
        return;
      }
      res.json({ schematic });
    } catch (error: unknown) {
      console.error('Failed to update schematic:', error);
      res.status(500).json({ error: 'Failed to update schematic.' });
    }
  });

  app.delete('/api/admin/schematics/:id', requireAdmin, async (req: AuthRequest, res: Response) => {
    const id = parseSchematicId(req.params.id);
    if (!id) {
      res.status(400).json({ error: 'Invalid schematic ID.' });
      return;
    }
    try {
      const deleted = await deleteSavedSchematic(req.user!.uid, id);
      if (!deleted) {
        res.status(404).json({ error: 'Saved schematic not found.' });
        return;
      }
      res.json({ ok: true, id });
    } catch (error: unknown) {
      console.error('Failed to delete schematic:', error);
      res.status(500).json({ error: 'Failed to delete schematic.' });
    }
  });

  // Return current anonymous session's daily quota and cooldown seconds
  app.get('/api/assistant-quota', async (req: Request, res: Response) => {
    try {
      const sessionId = ensureSignedSessionCookie(req, res);
      const ipHash = hashClientIp(getClientIp(req));
      const nowMs = Date.now();
      const quota = await getDailyQuota(sessionId, ipHash, new Date(nowMs));
      const cooldownSeconds = getCooldownRemainingSeconds(sessionId, ipHash, nowMs);
      res.json(formatQuotaPayload(quota, cooldownSeconds));
    } catch (error: unknown) {
      console.error('Failed to fetch assistant quota:', error);
      res.status(500).json({
        error: 'Unable to check AI assistant quota right now.',
        remaining: 0,
        sessionRemaining: 0,
        ipRemaining: 0,
        sessionLimit: SESSION_DAILY_LIMIT,
        ipLimit: IP_DAILY_LIMIT,
        cooldownSeconds: 0,
      });
    }
  });

  // AI Circuit Assistant endpoint
  app.post('/api/design-circuit', async (req: Request, res: Response) => {
    if (!isSameOriginOrCustomHeader(req)) {
      res.status(403).json({ error: 'Cross-origin request rejected.' });
      return;
    }

    const sessionId = ensureSignedSessionCookie(req, res);
    const ipHash = hashClientIp(getClientIp(req));
    const nowMs = Date.now();

    const rawPrompt = typeof req.body?.prompt === 'string' ? req.body.prompt.trim() : '';
    const mode =
      req.body?.mode === 'new'
        ? 'new'
        : req.body?.mode === 'explain'
        ? 'explain'
        : 'modify';
    const imageCheck = parseUploadedImage(req.body?.image);
    if (!imageCheck.ok) {
      res.status(400).json({ error: imageCheck.error });
      return;
    }
    const uploadedImage = imageCheck.image;

    const existingCircuit =
      mode === 'modify' || mode === 'explain'
        ? parseExistingCircuit(req.body?.currentCircuit)
        : null;
    const hasCircuitComponents =
      existingCircuit !== null && existingCircuit.components.length > 0;

    if (
      rawPrompt.length === 0 &&
      !uploadedImage &&
      !(mode === 'explain' && hasCircuitComponents)
    ) {
      res.status(400).json({
        error:
          mode === 'explain'
            ? 'Please ask a question, load a circuit on the canvas, or attach a schematic image.'
            : 'Please describe the circuit you want to build or attach a schematic image.',
      });
      return;
    }
    if (rawPrompt.length > MAX_PROMPT_LENGTH) {
      res.status(400).json({
        error: `Prompt is too long (maximum ${MAX_PROMPT_LENGTH} characters).`,
      });
      return;
    }

    if (!process.env['GEMINI_API_KEY']) {
      res.status(503).json({
        error: 'Gemini API key is not configured on the server.',
      });
      return;
    }

    const adminUser = await verifyOptionalAdmin(req);
    const isAdminRequest = adminUser !== null;

    // 1. Rate limits & persistent daily quota (bypassed only for verified admin)
    let reservedQuota: DailyQuotaSnapshot | null = null;
    if (!isAdminRequest) {
      const shortCheck = checkShortTermLimits(sessionId, ipHash, nowMs);
      if (!shortCheck.allowed) {
        let quotaSnapshot: DailyQuotaSnapshot | null = null;
        try {
          quotaSnapshot = await getDailyQuota(sessionId, ipHash, new Date(nowMs));
        } catch {
          // Return cooldown error even if DB quota read fails
        }
        const message =
          shortCheck.reason === 'global'
            ? `Assistant is busy (global limit reached). Please wait ${shortCheck.cooldownSeconds}s and try again.`
            : `Please wait ${shortCheck.cooldownSeconds}s before sending another prompt.`;
        res.set('Retry-After', String(shortCheck.cooldownSeconds));
        res.status(429).json({
          error: message,
          ...(quotaSnapshot
            ? formatQuotaPayload(quotaSnapshot, shortCheck.cooldownSeconds)
            : {
                remaining: 0,
                sessionRemaining: 0,
                ipRemaining: 0,
                sessionLimit: SESSION_DAILY_LIMIT,
                ipLimit: IP_DAILY_LIMIT,
                cooldownSeconds: shortCheck.cooldownSeconds,
              }),
        });
        return;
      }

      try {
        const consumeResult = await consumeDailyQuota(sessionId, ipHash, new Date(nowMs));
        if (!consumeResult.allowed) {
          const message =
            consumeResult.reason === 'session'
              ? `Daily session limit reached (${SESSION_DAILY_LIMIT} prompts/day UTC). Try again tomorrow.`
              : `Daily network limit reached (${IP_DAILY_LIMIT} prompts/day UTC). Try again tomorrow.`;
          res.status(429).json({
            error: message,
            ...formatQuotaPayload(consumeResult.quota, 0),
          });
          return;
        }
        reservedQuota = consumeResult.quota;
      } catch (error: unknown) {
        console.error('Rate limit storage error:', error);
        res.status(500).json({ error: 'Unable to verify daily usage quota. Please try again.' });
        return;
      }

      // Record in-memory cooldown and global hit
      recordShortTermHit(sessionId, ipHash, nowMs);
    }

    // 3. Build prompt and call primary model (admin can override model/thinking level; anonymous stays on defaults)
    const adminAiConfig = isAdminRequest ? await getAdminAiConfig() : null;
    const effectivePrimaryModel = adminAiConfig ? adminAiConfig.model : PRIMARY_MODEL;
    const effectiveThinkingLevel = adminAiConfig ? adminAiConfig.thinkingLevel : 'minimal';
    const existingNetlist =
      existingCircuit && existingCircuit.components.length > 0
        ? extractCircuitNetlist(
            existingCircuit.components,
            existingCircuit.wires,
            existingCircuit.probes,
          )
        : null;

    const effectivePrompt =
      rawPrompt.length > 0
        ? rawPrompt
        : mode === 'explain'
        ? uploadedImage
          ? 'Explain this attached schematic diagram in detail: its topology, signal path, key stages, component roles, and expected behavior.'
          : 'Explain the current circuit in detail: its topology, signal path, component roles, approximate operating point/behavior, and any suggestions or caveats.'
        : 'Recreate the attached schematic diagram faithfully as a netlist using the component values and connections shown.';

    const imageGuidance =
      uploadedImage && mode !== 'explain'
        ? '\n\nCarefully read the attached circuit diagram image. Trace every visible component, its label/value, and every wire junction dot to build accurate symbolic nets. Use only supported Voltaic Lab types (3-pin triode G/P/K, 4-pin pentode G1/G2/P/K including EL34/6L6/EL84/6V6GT/EF86, 4-pin transformer P1/P2/S1/S2; approximate dual triodes like 12AX7 as two separate triode parts and note any unsupported rectifier/center-tap simplifications in summary).'
        : '';

    const historyTurns =
      mode === 'modify' || mode === 'explain'
        ? parseConversationHistory(req.body?.history)
        : [];
    const historyBlock = formatConversationHistory(historyTurns);

    const userInput =
      mode === 'explain'
        ? existingNetlist
          ? `${historyBlock}Task: Explain or answer the user's question about the current circuit${uploadedImage ? ' and attached image' : ''}.\nUser question: ${effectivePrompt}\n\nCurrent circuit netlist JSON:\n${JSON.stringify(existingNetlist)}`
          : `${historyBlock}Task: Explain or answer the user's electronics question${uploadedImage ? ' using the attached image' : ''}.\nUser question: ${effectivePrompt}`
        : existingNetlist
        ? `${historyBlock}Task: Modify the current circuit netlist according to the user request. Keep unchanged component IDs and net connections intact.\nUser request: ${effectivePrompt}${imageGuidance}\n\nCurrent circuit netlist JSON:\n${JSON.stringify(existingNetlist)}`
        : `Task: Design a complete new circuit netlist from scratch.\nUser request: ${effectivePrompt}${imageGuidance}`;

    const modelInput = uploadedImage
      ? [
          {
            type: 'image' as const,
            mime_type: uploadedImage.mimeType,
            data: uploadedImage.data,
          },
          {
            type: 'text' as const,
            text: userInput,
          },
        ]
      : userInput;

    const candidateCheckNow = Date.now();
    const isCustomAdminModel =
      isAdminRequest &&
      adminAiConfig !== null &&
      (adminAiConfig.model !== PRIMARY_MODEL || adminAiConfig.thinkingLevel !== 'minimal');
    const primaryCandidate = {
      model: effectivePrimaryModel,
      timeoutMs: isCustomAdminModel ? 45_000 : PRIMARY_TIMEOUT_MS,
      generationConfig: effectiveThinkingLevel
        ? { thinking_level: effectiveThinkingLevel }
        : undefined,
    };
    const fallbackCandidate = {
      model: FALLBACK_MODEL,
      timeoutMs: FALLBACK_TIMEOUT_MS,
      generationConfig: undefined,
    };
    const useFallbackList = effectivePrimaryModel !== FALLBACK_MODEL;
    const fallbackOnCooldown = !isCustomAdminModel && candidateCheckNow < fallbackUnavailableUntil;
    const skipPrimaryFirst =
      !isCustomAdminModel && candidateCheckNow < primaryUnavailableUntil && !fallbackOnCooldown;
    const modelCandidates = isCustomAdminModel
      ? useFallbackList
        ? [primaryCandidate, fallbackCandidate]
        : [primaryCandidate]
      : skipPrimaryFirst
      ? [fallbackCandidate, primaryCandidate]
      : fallbackOnCooldown
      ? [primaryCandidate]
      : [primaryCandidate, fallbackCandidate];

    let modelUsed = modelCandidates[0].model;
    let lastError: unknown = null;
    try {
      if (mode === 'explain') {
        let explanationText = '';
        for (let i = 0; i < modelCandidates.length; i++) {
          const candidate = modelCandidates[i];
          modelUsed = candidate.model;
          try {
            const interaction = await withTimeout(
              ai.interactions.create({
                model: candidate.model,
                input: modelInput,
                system_instruction: EXPLAIN_SYSTEM_INSTRUCTION,
                ...(candidate.generationConfig
                  ? { generation_config: candidate.generationConfig }
                  : {}),
                store: false,
              }),
              candidate.timeoutMs,
              `Model ${candidate.model}`,
            );

            const rawText = interaction.output_text?.trim();
            if (!rawText) {
              throw new Error(`Model ${candidate.model} returned an empty response.`);
            }
            explanationText = rawText;
            if (candidate.model === PRIMARY_MODEL) {
              primaryUnavailableUntil = 0;
            } else if (candidate.model === FALLBACK_MODEL) {
              fallbackUnavailableUntil = 0;
            }
            break;
          } catch (err: unknown) {
            lastError = err;
            if (candidate.model === PRIMARY_MODEL && isUpstreamUnavailableError(err)) {
              primaryUnavailableUntil = Date.now() + PRIMARY_COOLDOWN_MS;
            } else if (
              candidate.model === FALLBACK_MODEL &&
              (isRateLimitError(err) || isUpstreamUnavailableError(err))
            ) {
              fallbackUnavailableUntil = Date.now() + FALLBACK_COOLDOWN_MS;
              primaryUnavailableUntil = 0;
            }
            if (isAuthOrKeyError(err) || i === modelCandidates.length - 1) {
              throw err;
            }
            console.log(
              `[AI fallback] ${candidate.model} unavailable (${err instanceof Error ? err.message : String(err)}); retrying with ${modelCandidates[i + 1].model}.`,
            );
          }
        }

        if (!explanationText) {
          throw lastError ?? new Error('No model returned an explanation.');
        }

        const usedFallback = modelUsed !== effectivePrimaryModel;
        const explanation = usedFallback
          ? `${explanationText}\n\n(Generated with ${modelUsed} while ${effectivePrimaryModel} was temporarily unavailable.)`
          : explanationText;

        res.json({
          mode: 'explain',
          name: existingNetlist
            ? 'Circuit Explanation'
            : uploadedImage
            ? 'Schematic Explanation'
            : 'Explanation',
          summary: explanation,
          explanation,
          modelUsed,
          ...(reservedQuota
            ? formatQuotaPayload(reservedQuota, Math.ceil(COOLDOWN_MS / 1000))
            : { adminBypass: true }),
        });
        return;
      }

      let netlist: ReturnType<typeof sanitizeNetlistPayload> | null = null;
      for (let i = 0; i < modelCandidates.length; i++) {
        const candidate = modelCandidates[i];
        modelUsed = candidate.model;
        try {
          const interaction = await withTimeout(
            ai.interactions.create({
              model: candidate.model,
              input: modelInput,
              system_instruction: CIRCUIT_SYSTEM_INSTRUCTION,
              ...(candidate.generationConfig
                ? { generation_config: candidate.generationConfig }
                : {}),
              store: false,
              response_format: {
                type: 'text',
                mime_type: 'application/json',
                schema: CIRCUIT_NETLIST_JSON_SCHEMA,
              },
            }),
            candidate.timeoutMs,
            `Model ${candidate.model}`,
          );

          const rawText = interaction.output_text?.trim();
          if (!rawText) {
            throw new Error(`Model ${candidate.model} returned an empty response.`);
          }

          const cleanedJson = rawText
            .replace(/^```(?:json)?\s*/i, '')
            .replace(/\s*```$/, '')
            .trim();
          const parsedJson = JSON.parse(cleanedJson);
          netlist = sanitizeNetlistPayload(parsedJson);
          if (candidate.model === PRIMARY_MODEL) {
            primaryUnavailableUntil = 0;
          } else if (candidate.model === FALLBACK_MODEL) {
            fallbackUnavailableUntil = 0;
          }
          break;
        } catch (err: unknown) {
          lastError = err;
          if (candidate.model === PRIMARY_MODEL && isUpstreamUnavailableError(err)) {
            primaryUnavailableUntil = Date.now() + PRIMARY_COOLDOWN_MS;
          } else if (
            candidate.model === FALLBACK_MODEL &&
            (isRateLimitError(err) || isUpstreamUnavailableError(err))
          ) {
            fallbackUnavailableUntil = Date.now() + FALLBACK_COOLDOWN_MS;
            primaryUnavailableUntil = 0;
          }
          if (isAuthOrKeyError(err) || i === modelCandidates.length - 1) {
            throw err;
          }
          console.log(
            `[AI fallback] ${candidate.model} unavailable (${err instanceof Error ? err.message : String(err)}); retrying with ${modelCandidates[i + 1].model}.`,
          );
        }
      }

      if (!netlist) {
        throw lastError ?? new Error('No model returned a valid circuit.');
      }

      const usedFallback = modelUsed !== effectivePrimaryModel;
      const summary = usedFallback
        ? `${netlist.summary} (Generated with ${modelUsed} while ${effectivePrimaryModel} was temporarily unavailable.)`
        : netlist.summary;

      const wantsRelayout =
        netlist.relayout === true ||
        /\b(re[-\s]?arrange|re[-\s]?layout|re[-\s]?organi[sz]e|tidy(\s+up)?|clean\s*up|straighten|re[-\s]?align|align\s+(the\s+)?(parts|components|wires|schematic)|space\s+out|spread\s+out|re[-\s]?draw|re[-\s]?position|re[-\s]?orient|orient\s+vertically|better\s+layout|neater\s+layout|cleaner\s+layout|fresh\s+layout|auto[-\s]?layout|fix\s+(the\s+)?(layout|arrangement|messy\s+wiring))\b/i.test(
          rawPrompt,
        );

      const patched =
        existingCircuit && !wantsRelayout
          ? tryPatchCircuitInPlace(existingCircuit, netlist)
          : null;
      const schematic = patched ?? layoutCircuitNetlist(netlist);

      res.json({
        mode,
        name: netlist.name,
        summary,
        modelUsed,
        relayoutApplied: !patched && Boolean(existingCircuit),
        components: schematic.components,
        wires: schematic.wires,
        probes: schematic.probes,
        ...(reservedQuota
          ? formatQuotaPayload(reservedQuota, Math.ceil(COOLDOWN_MS / 1000))
          : { adminBypass: true }),
      });
    } catch (error: unknown) {
      console.error('Gemini circuit design failed:', error);
      let refundedQuota: DailyQuotaSnapshot | null = null;
      if (reservedQuota) {
        await refundDailyQuota(sessionId, ipHash, reservedQuota.utcDate);
        refundedQuota = {
          ...reservedQuota,
          sessionUsed: Math.max(0, reservedQuota.sessionUsed - 1),
          ipUsed: Math.max(0, reservedQuota.ipUsed - 1),
          sessionRemaining: Math.min(SESSION_DAILY_LIMIT, reservedQuota.sessionRemaining + 1),
          ipRemaining: Math.min(IP_DAILY_LIMIT, reservedQuota.ipRemaining + 1),
          remaining: Math.min(
            Math.min(SESSION_DAILY_LIMIT, reservedQuota.sessionRemaining + 1),
            Math.min(IP_DAILY_LIMIT, reservedQuota.ipRemaining + 1),
          ),
        };
      }

      const errMsg = error instanceof Error ? error.message : String(error);
      const errStatus =
        error && typeof error === 'object' && 'status' in error
          ? Number((error as { status?: unknown }).status)
          : 0;
      const isQuotaOrKeyError = isAuthOrKeyError(error);
      const isUpstreamRate = errStatus === 429 || /RESOURCE_EXHAUSTED|429/i.test(errMsg);
      const isTimeout = /timed out|TimeoutError|APIConnectionTimeoutError|aborted/i.test(errMsg);
      const isUnavailable =
        errStatus === 503 || /UNAVAILABLE|high demand|overloaded|503/i.test(errMsg);

      const statusCode = isUpstreamRate ? 429 : isTimeout ? 504 : isUnavailable ? 503 : 502;
      const userMessage = isQuotaOrKeyError
        ? 'Please verify your Gemini API key in Settings > Secrets.'
        : isUpstreamRate
        ? 'Upstream AI quota temporarily reached. Please try again shortly.'
        : isTimeout
        ? `${effectivePrimaryModel} timed out${useFallbackList ? ` (and fallback ${FALLBACK_MODEL})` : ''}. Please try again shortly.`
        : isUnavailable
        ? `${effectivePrimaryModel}${useFallbackList ? ` and fallback ${FALLBACK_MODEL}` : ''} ${useFallbackList ? 'are' : 'is'} currently experiencing high demand (503). Please try again shortly.`
        : mode === 'explain'
        ? 'Could not generate an explanation for that request. Please try rephrasing.'
        : 'Could not generate a valid circuit for that request. Please try rephrasing.';

      res.status(statusCode).json({
        error: userMessage,
        ...(refundedQuota
          ? formatQuotaPayload(refundedQuota, Math.ceil(COOLDOWN_MS / 1000))
          : { adminBypass: true }),
      });
    }
  });

  // Frontend serving (Vite dev middleware in development, static dist/ in production)
  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true, hmr: false, ws: false },
      appType: 'spa',
    });
    // Vite 8 injects /@vite/client and still attempts a WebSocket connection
    // to port 24678 in middlewareMode even when hmr: false and ws: false.
    app.get('/@vite/client', async (_req: Request, res: Response, next) => {
      try {
        const result = await vite.transformRequest('/@vite/client');
        if (!result?.code) {
          next();
          return;
        }
        const patchedCode = result.code
          .replace(
            'transport.connect(createHMRHandler(handleMessage));',
            '/* HMR WebSocket disabled in middlewareMode */',
          )
          .replace(
            'ws.send(JSON.stringify(data));',
            'if (ws && ws.readyState === ws.OPEN) ws.send(JSON.stringify(data));',
          );
        res.set('Cache-Control', 'no-cache');
        res.type('application/javascript').send(patchedCode);
      } catch (err) {
        next(err);
      }
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const indexHtml = path.join(distDir, 'index.html');
      if (fs.existsSync(indexHtml)) {
        res.sendFile(indexHtml);
      } else {
        res.status(404).send('Build output not found.');
      }
    });
  }

  const readyMs = Math.round(performance.now());
  app.listen(PORT, HOST, () => {
    console.log(`\n  Voltaic Lab ready in ${readyMs} ms\n`);
    const isWildcard = HOST === '0.0.0.0' || HOST === '::';
    const localHost = isWildcard ? 'localhost' : HOST;
    console.log(`  ➜  Local:   http://${localHost}:${PORT}/`);
    if (isWildcard) {
      const nets = os.networkInterfaces();
      const entries: Array<{ url: string; name: string }> = [];
      for (const [name, addrs] of Object.entries(nets)) {
        if (!addrs) continue;
        for (const addr of addrs) {
          const isIPv4 = addr.family === 'IPv4';
          if (isIPv4 && !addr.internal) {
            entries.push({ url: `http://${addr.address}:${PORT}/`, name });
          }
        }
      }
      const maxUrlLen = entries.reduce((m, e) => Math.max(m, e.url.length), 0);
      for (const entry of entries) {
        console.log(`  ➜  Network: ${entry.url.padEnd(maxUrlLen)}  ${entry.name}`);
      }
    }
    console.log('');
  });
}

startServer().catch((err) => {
  console.error('Failed to start Voltaic Lab server:', err);
  process.exit(1);
});
