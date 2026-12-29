import { and, desc, eq } from 'drizzle-orm';
import { db } from './index.ts';
import { adminSettings, savedSchematics } from './schema.ts';

export type AdminThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface AdminAiModelOption {
  id: string;
  label: string;
  note: string;
  thinkingLevels: AdminThinkingLevel[];
  defaultThinkingLevel: AdminThinkingLevel | null;
}

export const ADMIN_AI_MODELS: AdminAiModelOption[] = [
  {
    id: 'gemini-3.5-flash-lite',
    label: 'Gemini 3.5 Flash Lite',
    note: 'Default · high free-tier quota · fast',
    thinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'minimal',
  },
  {
    id: 'gemma-4-31b-it',
    label: 'Gemma 4 31B',
    note: 'Fallback · no thinking level setting',
    thinkingLevels: [],
    defaultThinkingLevel: null,
  },
  {
    id: 'gemini-helium',
    label: 'Gemini Helium',
    note: 'Low free-tier daily cap · strong quality',
    thinkingLevels: ['minimal', 'low', 'medium', 'high'],
    defaultThinkingLevel: 'minimal',
  },
  {
    id: 'gemini-4-hydrogen',
    label: 'Gemini 4 Hydrogen',
    note: 'Higher latency · can spike under load',
    thinkingLevels: ['low', 'medium', 'high'],
    defaultThinkingLevel: 'low',
  },
];

export interface AdminAiConfig {
  model: string;
  thinkingLevel: AdminThinkingLevel | null;
}

export const DEFAULT_ADMIN_AI_CONFIG: AdminAiConfig = {
  model: 'gemini-3.5-flash-lite',
  thinkingLevel: 'minimal',
};

const AI_MODEL_KEY = 'ai_model';
const AI_THINKING_KEY = 'ai_thinking_level';

export function validateAdminAiConfig(
  rawModel: unknown,
  rawThinkingLevel: unknown,
): { ok: true; config: AdminAiConfig } | { ok: false; error: string } {
  const modelId = typeof rawModel === 'string' ? rawModel.trim() : '';
  const modelDef = ADMIN_AI_MODELS.find((m) => m.id === modelId);
  if (!modelDef) {
    return { ok: false, error: 'Unsupported AI model selected.' };
  }
  if (modelDef.thinkingLevels.length === 0) {
    return { ok: true, config: { model: modelDef.id, thinkingLevel: null } };
  }
  const levelStr =
    typeof rawThinkingLevel === 'string' ? rawThinkingLevel.trim().toLowerCase() : '';
  if (!levelStr) {
    return {
      ok: true,
      config: { model: modelDef.id, thinkingLevel: modelDef.defaultThinkingLevel },
    };
  }
  if (!modelDef.thinkingLevels.includes(levelStr as AdminThinkingLevel)) {
    return {
      ok: false,
      error: `Thinking level "${levelStr}" is not supported for ${modelDef.label}.`,
    };
  }
  return {
    ok: true,
    config: { model: modelDef.id, thinkingLevel: levelStr as AdminThinkingLevel },
  };
}

export async function getAdminAiConfig(): Promise<AdminAiConfig> {
  try {
    const rows = await db
      .select({ key: adminSettings.key, value: adminSettings.value })
      .from(adminSettings);
    const map = new Map(rows.map((r) => [r.key, r.value]));
    const savedModel = map.get(AI_MODEL_KEY);
    const savedThinking = map.get(AI_THINKING_KEY);
    if (!savedModel) return { ...DEFAULT_ADMIN_AI_CONFIG };
    const validated = validateAdminAiConfig(savedModel, savedThinking);
    return validated.ok ? validated.config : { ...DEFAULT_ADMIN_AI_CONFIG };
  } catch (error) {
    console.error('Failed to load admin AI config:', error);
    return { ...DEFAULT_ADMIN_AI_CONFIG };
  }
}

export async function saveAdminAiConfig(config: AdminAiConfig): Promise<AdminAiConfig> {
  const now = new Date();
  await db
    .insert(adminSettings)
    .values({ key: AI_MODEL_KEY, value: config.model, updatedAt: now })
    .onConflictDoUpdate({
      target: adminSettings.key,
      set: { value: config.model, updatedAt: now },
    });
  await db
    .insert(adminSettings)
    .values({
      key: AI_THINKING_KEY,
      value: config.thinkingLevel ?? '',
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: adminSettings.key,
      set: { value: config.thinkingLevel ?? '', updatedAt: now },
    });
  return config;
}

export interface SavedSchematicSummary {
  id: number;
  name: string;
  description: string;
  componentCount: number;
  wireCount: number;
  updatedAt: string;
}

export interface SavedSchematicDetail extends SavedSchematicSummary {
  components: unknown[];
  wires: unknown[];
  probes: unknown[];
}

function parseDocStats(documentJson: string): {
  components: unknown[];
  wires: unknown[];
  probes: unknown[];
} {
  try {
    const parsed = JSON.parse(documentJson) as Record<string, unknown>;
    return {
      components: Array.isArray(parsed.components) ? parsed.components : [],
      wires: Array.isArray(parsed.wires) ? parsed.wires : [],
      probes: Array.isArray(parsed.probes) ? parsed.probes : [],
    };
  } catch {
    return { components: [], wires: [], probes: [] };
  }
}

export async function listSavedSchematics(ownerUid: string): Promise<SavedSchematicSummary[]> {
  const rows = await db
    .select()
    .from(savedSchematics)
    .where(eq(savedSchematics.ownerUid, ownerUid))
    .orderBy(desc(savedSchematics.updatedAt));
  return rows.map((row) => {
    const doc = parseDocStats(row.documentJson);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      componentCount: doc.components.length,
      wireCount: doc.wires.length,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function getSavedSchematicById(
  ownerUid: string,
  id: number,
): Promise<SavedSchematicDetail | null> {
  const rows = await db
    .select()
    .from(savedSchematics)
    .where(and(eq(savedSchematics.id, id), eq(savedSchematics.ownerUid, ownerUid)))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const doc = parseDocStats(row.documentJson);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    componentCount: doc.components.length,
    wireCount: doc.wires.length,
    updatedAt: row.updatedAt.toISOString(),
    components: doc.components,
    wires: doc.wires,
    probes: doc.probes,
  };
}

export async function createSavedSchematic(
  ownerUid: string,
  name: string,
  description: string,
  documentJson: string,
): Promise<SavedSchematicSummary> {
  const now = new Date();
  const inserted = await db
    .insert(savedSchematics)
    .values({ ownerUid, name, description, documentJson, createdAt: now, updatedAt: now })
    .returning();
  const row = inserted[0];
  const doc = parseDocStats(row.documentJson);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    componentCount: doc.components.length,
    wireCount: doc.wires.length,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function updateSavedSchematic(
  ownerUid: string,
  id: number,
  name: string,
  description: string,
  documentJson: string,
): Promise<SavedSchematicSummary | null> {
  const now = new Date();
  const updated = await db
    .update(savedSchematics)
    .set({ name, description, documentJson, updatedAt: now })
    .where(and(eq(savedSchematics.id, id), eq(savedSchematics.ownerUid, ownerUid)))
    .returning();
  const row = updated[0];
  if (!row) return null;
  const doc = parseDocStats(row.documentJson);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    componentCount: doc.components.length,
    wireCount: doc.wires.length,
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function deleteSavedSchematic(ownerUid: string, id: number): Promise<boolean> {
  const deleted = await db
    .delete(savedSchematics)
    .where(and(eq(savedSchematics.id, id), eq(savedSchematics.ownerUid, ownerUid)))
    .returning({ id: savedSchematics.id });
  return deleted.length > 0;
}

export async function listPublicSchematics(): Promise<SavedSchematicSummary[]> {
  const rows = await db
    .select({
      id: savedSchematics.id,
      name: savedSchematics.name,
      description: savedSchematics.description,
      documentJson: savedSchematics.documentJson,
      updatedAt: savedSchematics.updatedAt,
    })
    .from(savedSchematics)
    .orderBy(desc(savedSchematics.updatedAt))
    .limit(100);
  return rows.map((row) => {
    const doc = parseDocStats(row.documentJson);
    return {
      id: row.id,
      name: row.name,
      description: row.description,
      componentCount: doc.components.length,
      wireCount: doc.wires.length,
      updatedAt: row.updatedAt.toISOString(),
    };
  });
}

export async function getPublicSchematicById(id: number): Promise<SavedSchematicDetail | null> {
  const rows = await db
    .select({
      id: savedSchematics.id,
      name: savedSchematics.name,
      description: savedSchematics.description,
      documentJson: savedSchematics.documentJson,
      updatedAt: savedSchematics.updatedAt,
    })
    .from(savedSchematics)
    .where(eq(savedSchematics.id, id))
    .limit(1);
  const row = rows[0];
  if (!row) return null;
  const doc = parseDocStats(row.documentJson);
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    componentCount: doc.components.length,
    wireCount: doc.wires.length,
    updatedAt: row.updatedAt.toISOString(),
    components: doc.components,
    wires: doc.wires,
    probes: doc.probes,
  };
}

