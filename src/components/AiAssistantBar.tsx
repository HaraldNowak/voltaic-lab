import React, { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  Check,
  ChevronUp,
  Copy,
  History,
  ImagePlus,
  Loader2,
  MessageSquareText,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { CircuitComponent, CircuitProbe, CircuitWire } from '../types/circuit';

export interface AssistantQuota {
  remaining: number;
  sessionRemaining: number;
  ipRemaining: number;
  sessionLimit: number;
  ipLimit: number;
  cooldownSeconds: number;
}

interface AiAssistantBarProps {
  isOpen: boolean;
  onClose: () => void;
  onSwitchToBlank?: () => void;
  currentCircuit: {
    components: CircuitComponent[];
    wires: CircuitWire[];
    probes: CircuitProbe[];
  };
  onApplyCircuit: (result: {
    name: string;
    summary: string;
    components: CircuitComponent[];
    wires: CircuitWire[];
    probes: CircuitProbe[];
  }) => void;
  isAdmin?: boolean;
  adminAiLabel?: string;
}

const ALLOWED_IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);
const MAX_UPLOAD_BYTES = 4 * 1024 * 1024;
const MAX_IMAGE_DIM = 1600;
const HISTORY_STORAGE_KEY = 'voltaic_ai_history_v1';
const MAX_HISTORY_ENTRIES = 30;
const MAX_SENT_HISTORY_TURNS = 8;

interface AssistantHistoryEntry {
  id: string;
  timestamp: number;
  mode: 'modify' | 'explain';
  prompt: string;
  title: string;
  response: string;
  imageName?: string;
}

function loadAssistantHistory(): AssistantHistoryEntry[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const valid: AssistantHistoryEntry[] = [];
    for (const item of parsed.slice(-MAX_HISTORY_ENTRIES)) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as Record<string, unknown>;
      const mode = obj.mode === 'explain' ? 'explain' : obj.mode === 'modify' ? 'modify' : null;
      if (!mode || typeof obj.response !== 'string' || !obj.response.trim()) continue;
      valid.push({
        id: typeof obj.id === 'string' && obj.id ? obj.id : `h_${Date.now()}_${valid.length}`,
        timestamp: typeof obj.timestamp === 'number' && Number.isFinite(obj.timestamp) ? obj.timestamp : Date.now(),
        mode,
        prompt: typeof obj.prompt === 'string' ? obj.prompt : '',
        title: typeof obj.title === 'string' && obj.title ? obj.title : mode === 'explain' ? 'Explanation' : 'Circuit Updated',
        response: obj.response,
        ...(typeof obj.imageName === 'string' && obj.imageName ? { imageName: obj.imageName } : {}),
      });
    }
    return valid;
  } catch {
    return [];
  }
}

function formatHistoryTime(ts: number): string {
  try {
    const d = new Date(ts);
    const now = new Date();
    const sameDay =
      d.getFullYear() === now.getFullYear() &&
      d.getMonth() === now.getMonth() &&
      d.getDate() === now.getDate();
    return sameDay
      ? d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
      : d.toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

interface AttachedImage {
  name: string;
  mimeType: 'image/png' | 'image/jpeg' | 'image/webp';
  data: string; // raw base64 (without data: prefix)
  sizeBytes: number;
  previewUrl: string;
}

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = typeof reader.result === 'string' ? reader.result : '';
      const commaIdx = result.indexOf(',');
      if (commaIdx === -1) {
        reject(new Error('Could not encode image.'));
        return;
      }
      resolve(result.slice(commaIdx + 1));
    };
    reader.onerror = () => reject(new Error('Failed to read image file.'));
    reader.readAsDataURL(blob);
  });
}

async function prepareImageAttachment(file: File): Promise<AttachedImage> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error('Please choose a PNG, JPEG, or WebP schematic image.');
  }

  // Fast path: keep original crisp diagram untouched when already under 3 MB
  if (file.size <= 3 * 1024 * 1024) {
    const data = await blobToBase64(file);
    return {
      name: file.name || 'schematic-image',
      mimeType: file.type as AttachedImage['mimeType'],
      data,
      sizeBytes: file.size,
      previewUrl: URL.createObjectURL(file),
    };
  }

  // Larger photos: downscale to keep schematic lines sharp while fitting upload limits
  const imgUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not decode image file.'));
      el.src = imgUrl;
    });

    const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(img.width, img.height));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Could not process image in browser.');
    ctx.drawImage(img, 0, 0, width, height);

    const outMime: AttachedImage['mimeType'] = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    let blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, outMime, outMime === 'image/jpeg' ? 0.88 : undefined),
    );
    if (!blob || blob.size > MAX_UPLOAD_BYTES) {
      blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.82));
    }
    if (!blob || blob.size > MAX_UPLOAD_BYTES) {
      throw new Error('Image is still over 4 MB after resizing. Please crop or use a smaller image.');
    }

    const finalMime = blob.type === 'image/png' ? 'image/png' : 'image/jpeg';
    const data = await blobToBase64(blob);
    return {
      name: file.name || 'schematic-image',
      mimeType: finalMime,
      data,
      sizeBytes: blob.size,
      previewUrl: URL.createObjectURL(blob),
    };
  } finally {
    URL.revokeObjectURL(imgUrl);
  }
}

export const AiAssistantBar: React.FC<AiAssistantBarProps> = ({
  isOpen,
  onClose,
  onSwitchToBlank,
  currentCircuit,
  onApplyCircuit,
  isAdmin = false,
  adminAiLabel,
}) => {
  const inputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const historyEndRef = useRef<HTMLDivElement>(null);
  const [prompt, setPrompt] = useState('');
  const [mode, setMode] = useState<'modify' | 'new' | 'explain'>('modify');
  const [attachedImage, setAttachedImage] = useState<AttachedImage | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [quota, setQuota] = useState<AssistantQuota | null>(null);
  const [history, setHistory] = useState<AssistantHistoryEntry[]>(() => loadAssistantHistory());
  const [lastResponse, setLastResponse] = useState<{
    kind: 'explain' | 'circuit';
    title: string;
    body: string;
    isNewCircuit?: boolean;
  } | null>(null);
  const [popupTab, setPopupTab] = useState<'reply' | 'history'>('reply');
  const [isPopupOpen, setIsPopupOpen] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // Persist modify & explain history to localStorage
  useEffect(() => {
    try {
      if (history.length === 0) {
        window.localStorage.removeItem(HISTORY_STORAGE_KEY);
      } else {
        window.localStorage.setItem(
          HISTORY_STORAGE_KEY,
          JSON.stringify(history.slice(-MAX_HISTORY_ENTRIES)),
        );
      }
    } catch {
      // Ignore storage quota or privacy-mode errors
    }
  }, [history]);

  // Auto-scroll history thread to the newest entry when opened
  useEffect(() => {
    if (isPopupOpen && popupTab === 'history') {
      historyEndRef.current?.scrollIntoView({ behavior: 'auto', block: 'end' });
    }
  }, [isPopupOpen, popupTab, history.length]);

  // Reset inline clear confirmation after 3s
  useEffect(() => {
    if (!confirmClear) return;
    const timer = window.setTimeout(() => setConfirmClear(false), 3000);
    return () => window.clearTimeout(timer);
  }, [confirmClear]);

  const attachedPreviewRef = useRef<string | null>(null);
  useEffect(() => {
    attachedPreviewRef.current = attachedImage?.previewUrl ?? null;
  }, [attachedImage]);
  useEffect(() => {
    return () => {
      if (attachedPreviewRef.current) {
        URL.revokeObjectURL(attachedPreviewRef.current);
      }
    };
  }, []);

  const clearAttachedImage = () => {
    setAttachedImage((prev) => {
      if (prev) URL.revokeObjectURL(prev.previewUrl);
      return null;
    });
    if (fileInputRef.current) {
      fileInputRef.current.value = '';
    }
  };

  const handleAttachFile = async (file: File | undefined) => {
    if (!file) return;
    setErrorMsg(null);
    try {
      const prepared = await prepareImageAttachment(file);
      setAttachedImage((prev) => {
        if (prev) URL.revokeObjectURL(prev.previewUrl);
        return prepared;
      });
      inputRef.current?.focus();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not attach that image.');
    }
  };

  const applyQuotaFromResponse = (data: Partial<AssistantQuota>) => {
    if (
      typeof data.remaining === 'number' &&
      typeof data.sessionRemaining === 'number' &&
      typeof data.ipRemaining === 'number'
    ) {
      setQuota({
        remaining: data.remaining,
        sessionRemaining: data.sessionRemaining,
        ipRemaining: data.ipRemaining,
        sessionLimit: typeof data.sessionLimit === 'number' ? data.sessionLimit : 12,
        ipLimit: typeof data.ipLimit === 'number' ? data.ipLimit : 30,
        cooldownSeconds: typeof data.cooldownSeconds === 'number' ? data.cooldownSeconds : 0,
      });
    }
    if (typeof data.cooldownSeconds === 'number' && data.cooldownSeconds > 0) {
      setCooldownSec(Math.ceil(data.cooldownSeconds));
    }
  };

  // Load initial daily quota and cooldown on mount
  useEffect(() => {
    let active = true;
    fetch('/api/assistant-quota', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return;
        const data = (await res.json()) as Partial<AssistantQuota>;
        if (active) applyQuotaFromResponse(data);
      })
      .catch(() => {
        // Ignore silent quota fetch failures during boot
      });
    return () => {
      active = false;
    };
  }, []);

  // Tick down the cooldown timer every second
  useEffect(() => {
    if (cooldownSec <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownSec((c) => Math.max(0, c - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownSec]);

  // Focus prompt input when expanded
  useEffect(() => {
    if (isOpen) {
      inputRef.current?.focus();
    }
  }, [isOpen]);

  // Close response popup with Escape
  useEffect(() => {
    if (!isPopupOpen) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsPopupOpen(false);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isPopupOpen]);

  // Reset copied confirmation after a moment
  useEffect(() => {
    if (!copiedKey) return;
    const timer = window.setTimeout(() => setCopiedKey(null), 1800);
    return () => window.clearTimeout(timer);
  }, [copiedKey]);

  const hasCircuit = currentCircuit.components.length > 0;
  const canExplainEmpty = mode === 'explain' && hasCircuit;
  const isExhausted = !isAdmin && quota !== null && quota.remaining <= 0;
  const isDisabled =
    isLoading ||
    (!isAdmin && cooldownSec > 0) ||
    isExhausted ||
    (prompt.trim().length === 0 && attachedImage === null && !canExplainEmpty);

  const handleCopyText = async (text: string, key: string) => {
    if (!text) return;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedKey(key);
    } catch {
      // Clipboard API may be blocked in restricted contexts
    }
  };

  const appendHistory = (entry: Omit<AssistantHistoryEntry, 'id' | 'timestamp'>) => {
    const record: AssistantHistoryEntry = {
      ...entry,
      id: `h_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      timestamp: Date.now(),
    };
    setHistory((prev) => [...prev, record].slice(-MAX_HISTORY_ENTRIES));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = prompt.trim();
    if (
      (!trimmed && !attachedImage && !canExplainEmpty) ||
      isLoading ||
      (!isAdmin && cooldownSec > 0) ||
      isExhausted
    ) {
      return;
    }

    const submittedMode = mode;
    const submittedPrompt = trimmed;
    const submittedImageName = attachedImage?.name;

    setIsLoading(true);
    setErrorMsg(null);
    setCopiedKey(null);
    setConfirmClear(false);

    try {
      const historyPayload =
        submittedMode === 'modify' || submittedMode === 'explain'
          ? history.slice(-MAX_SENT_HISTORY_TURNS).map((h) => ({
              mode: h.mode,
              prompt: h.prompt,
              response: h.response,
            }))
          : undefined;

      const headers: Record<string, string> = {
        'Content-Type': 'application/json',
        'X-Requested-With': 'VoltaicLab',
      };
      if (isAdmin) {
        try {
          const { auth } = await import('../lib/firebase');
          await auth.authStateReady();
          const token = await auth.currentUser?.getIdToken();
          if (token) headers['Authorization'] = `Bearer ${token}`;
        } catch {
          // Proceed without admin header if token lookup fails
        }
      }

      const res = await fetch('/api/design-circuit', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({
          prompt: submittedPrompt,
          mode: submittedMode,
          history: historyPayload,
          currentCircuit:
            submittedMode === 'modify' || submittedMode === 'explain'
              ? currentCircuit
              : undefined,
          image: attachedImage
            ? {
                mimeType: attachedImage.mimeType,
                data: attachedImage.data,
              }
            : undefined,
        }),
      });

      const rawBody = await res.text();
      let data: Record<string, unknown> = {};
      if (rawBody) {
        try {
          data = JSON.parse(rawBody) as Record<string, unknown>;
        } catch {
          data = {};
        }
      }
      applyQuotaFromResponse(data as Partial<AssistantQuota>);

      if (!res.ok) {
        setErrorMsg(
          typeof data?.error === 'string'
            ? data.error
            : res.status === 504
            ? 'The AI request timed out. Please try again shortly.'
            : res.status === 503
            ? 'The AI model is temporarily overloaded. Please try again shortly.'
            : submittedMode === 'explain'
            ? `Could not get an explanation right now (HTTP ${res.status}).`
            : `Could not generate a circuit right now (HTTP ${res.status}).`,
        );
        return;
      }

      if (data.mode === 'explain' || submittedMode === 'explain') {
        const explanationText =
          typeof data.explanation === 'string' && data.explanation.trim().length > 0
            ? data.explanation.trim()
            : typeof data.summary === 'string' && data.summary.trim().length > 0
            ? data.summary.trim()
            : 'No explanation text was returned.';
        const title =
          typeof data.name === 'string' && data.name.trim().length > 0
            ? data.name.trim()
            : 'Explanation';
        appendHistory({
          mode: 'explain',
          prompt:
            submittedPrompt ||
            (submittedImageName ? 'Explain attached schematic.' : 'Explain the current circuit.'),
          title,
          response: explanationText,
          imageName: submittedImageName,
        });
        setLastResponse({
          kind: 'explain',
          title,
          body: explanationText,
        });
        setPopupTab('reply');
        setIsPopupOpen(true);
        setPrompt('');
        clearAttachedImage();
        return;
      }

      const circuitName = typeof data.name === 'string' ? data.name : 'AI Designed Circuit';
      const summaryText =
        typeof data.summary === 'string' && data.summary.trim().length > 0
          ? data.summary.trim()
          : 'Circuit updated on canvas.';

      onApplyCircuit({
        name: circuitName,
        summary: summaryText,
        components: Array.isArray(data.components) ? data.components : [],
        wires: Array.isArray(data.wires) ? data.wires : [],
        probes: Array.isArray(data.probes) ? data.probes : [],
      });
      if (submittedMode === 'modify') {
        appendHistory({
          mode: 'modify',
          prompt:
            submittedPrompt ||
            (submittedImageName ? 'Modify circuit from attached schematic.' : 'Modify circuit.'),
          title: circuitName,
          response: summaryText,
          imageName: submittedImageName,
        });
      }
      setLastResponse({
        kind: 'circuit',
        title: circuitName,
        body: summaryText,
        isNewCircuit: submittedMode === 'new',
      });
      setPopupTab('reply');
      setIsPopupOpen(true);
      setPrompt('');
      clearAttachedImage();
      if (submittedMode === 'new') {
        setMode('modify');
      }
    } catch {
      setErrorMsg('Network error reaching the AI Circuit Assistant.');
    } finally {
      setIsLoading(false);
    }
  };

  if (!isOpen && !isPopupOpen) return null;

  return (
    <>
      {isOpen && (
        <div className="shrink-0 bg-white/95 dark:bg-[#111622]/95 border-b border-slate-200 dark:border-slate-800 px-2 sm:px-4 py-1.5 select-none">
          <form
            onSubmit={handleSubmit}
            className="flex flex-wrap sm:flex-nowrap items-center gap-1.5 sm:gap-2"
          >
            <div className="flex items-center gap-1.5 shrink-0">
              <Sparkles className="w-3.5 h-3.5 text-cyan-500 shrink-0" />
              <select
                value={mode}
                onChange={(e) => {
                  const val = e.target.value;
                  const nextMode =
                    val === 'new' ? 'new' : val === 'explain' ? 'explain' : 'modify';
                  setMode(nextMode);
                  if (nextMode === 'new' && onSwitchToBlank) {
                    onSwitchToBlank();
                  }
                }}
                disabled={isLoading}
                className="px-1.5 py-1 text-[11px] font-medium bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-200 focus:outline-none focus:border-cyan-500"
                aria-label="Assistant Mode"
                title="Modify the current canvas circuit, build a new schematic, or ask for an explanation"
              >
                <option value="modify">Modify</option>
                <option value="new">New</option>
                <option value="explain">Explain</option>
              </select>
            </div>

        <input
          ref={fileInputRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            void handleAttachFile(file);
            e.target.value = '';
          }}
        />

        <button
          type="button"
          onClick={() => fileInputRef.current?.click()}
          disabled={isLoading}
          className={`p-1.5 rounded border transition-colors shrink-0 ${
            attachedImage
              ? 'border-cyan-500/60 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400'
              : 'border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0E14] text-slate-500 dark:text-slate-400 hover:text-cyan-600 dark:hover:text-cyan-400 hover:border-cyan-500/40'
          } disabled:opacity-50`}
          title="Attach schematic image (PNG, JPEG, WebP up to 4 MB) — or paste from clipboard"
          aria-label="Attach schematic image"
        >
          <ImagePlus className="w-3.5 h-3.5" />
        </button>

        <input
          ref={inputRef}
          type="text"
          value={prompt}
          onChange={(e) => setPrompt(e.target.value)}
          onPaste={(e) => {
            const items = e.clipboardData?.items;
            if (!items) return;
            for (let i = 0; i < items.length; i += 1) {
              const item = items[i];
              if (item.kind === 'file' && ALLOWED_IMAGE_TYPES.has(item.type)) {
                const file = item.getAsFile();
                if (file) {
                  e.preventDefault();
                  void handleAttachFile(file);
                  break;
                }
              }
            }
          }}
          maxLength={1500}
          disabled={isLoading}
          placeholder={
            attachedImage
              ? mode === 'explain'
                ? 'Ask a question about this image (or leave blank to explain it)...'
                : 'Optional note (e.g. "use 12AX7 and B+ 250V")...'
              : mode === 'explain'
              ? hasCircuit
                ? 'Ask to explain the current circuit or any electronics topic...'
                : 'Ask an electronics question or attach a schematic...'
              : mode === 'modify'
              ? 'Ask to modify or attach a schematic image...'
              : 'Describe a new circuit or attach a schematic image...'
          }
          className="flex-1 min-w-[140px] px-2.5 py-1 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
          aria-label="AI Circuit Assistant Prompt"
        />

        <div className="flex items-center gap-2 shrink-0 ml-auto sm:ml-0">
          {isAdmin ? (
            <span
              className="font-mono text-[10px] whitespace-nowrap px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30"
              title="Signed in as Admin — quota & cooldown bypassed"
            >
              {adminAiLabel || 'Admin'}
            </span>
          ) : (
            quota && (
              <span
                className={`font-mono text-[11px] whitespace-nowrap ${
                  quota.remaining <= 2
                    ? 'text-amber-600 dark:text-amber-400 font-semibold'
                    : 'text-slate-500 dark:text-slate-400'
                }`}
                title={`Session: ${quota.sessionRemaining}/${quota.sessionLimit} left today · Network: ${quota.ipRemaining}/${quota.ipLimit} left today (UTC)`}
              >
                {quota.remaining}/{quota.sessionLimit} left
              </span>
            )
          )}

          <button
            type="submit"
            disabled={isDisabled}
            className="px-2.5 py-1 rounded text-xs font-semibold flex items-center gap-1.5 bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 transition-colors whitespace-nowrap"
          >
            {isLoading ? (
              <>
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>{mode === 'explain' ? 'Thinking...' : 'Designing...'}</span>
              </>
            ) : !isAdmin && cooldownSec > 0 ? (
              <span className="font-mono">Wait {cooldownSec}s</span>
            ) : isExhausted ? (
              <span>Limit reached</span>
            ) : (
              <>
                {mode === 'explain' ? (
                  <BookOpen className="w-3 h-3" />
                ) : (
                  <Sparkles className="w-3 h-3" />
                )}
                <span>
                  {mode === 'explain' ? 'Ask' : mode === 'new' ? 'Build' : 'Apply'}
                </span>
              </>
            )}
          </button>
          {lastResponse && lastResponse.isNewCircuit && !isPopupOpen && (
            <button
              type="button"
              onClick={() => {
                setPopupTab('reply');
                setIsPopupOpen(true);
              }}
              className="px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap"
              title="Reopen last assistant response"
              aria-label="Reopen last assistant response"
            >
              <MessageSquareText className="w-3 h-3" />
              <span className="hidden sm:inline">Read reply</span>
            </button>
          )}
          {history.length > 0 && !isPopupOpen && (
            <button
              type="button"
              onClick={() => {
                setPopupTab('history');
                setConfirmClear(false);
                setIsPopupOpen(true);
              }}
              className="px-2 py-1 rounded border border-cyan-500/40 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20 text-[11px] font-medium flex items-center gap-1 transition-colors whitespace-nowrap"
              title="View Modify and Explain conversation history"
              aria-label="View Modify and Explain conversation history"
            >
              <History className="w-3 h-3" />
              <span className="hidden sm:inline">History</span>
              <span className="font-mono text-[10px]">({history.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded border border-slate-200 dark:border-slate-800 text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 hover:text-slate-700 dark:hover:text-slate-200 transition-colors"
            title="Hide AI Circuit Assistant"
            aria-label="Hide AI Circuit Assistant"
          >
            <ChevronUp className="w-3.5 h-3.5" />
          </button>
        </div>
      </form>

      {attachedImage && (
        <div className="mt-1.5 inline-flex items-center gap-2 max-w-full px-2 py-1 rounded border border-cyan-500/30 bg-cyan-500/5 text-[11px] text-slate-700 dark:text-slate-200">
          <img
            src={attachedImage.previewUrl}
            alt="Attached schematic preview"
            className="w-8 h-8 object-cover rounded border border-slate-300 dark:border-slate-700 bg-white shrink-0"
          />
          <div className="min-w-0 leading-tight">
            <div className="truncate font-medium max-w-[200px] sm:max-w-[320px]">
              {attachedImage.name}
            </div>
            <div className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
              {attachedImage.mimeType.replace('image/', '').toUpperCase()} · {formatBytes(attachedImage.sizeBytes)}
            </div>
          </div>
          <button
            type="button"
            onClick={clearAttachedImage}
            disabled={isLoading}
            className="p-0.5 rounded hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-100 shrink-0"
            title="Remove attached image"
            aria-label="Remove attached image"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {errorMsg && (
        <div className="mt-1.5 px-2.5 py-1.5 rounded text-[11px] flex items-start justify-between gap-2 bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 select-text">
          <span className="whitespace-pre-wrap break-words leading-snug">{errorMsg}</span>
          <button
            type="button"
            onClick={() => setErrorMsg(null)}
            className="shrink-0 opacity-70 hover:opacity-100 mt-0.5"
            aria-label="Dismiss error"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
        </div>
      )}

      {isPopupOpen && (lastResponse || history.length > 0) && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-xs p-3 sm:p-6"
          onClick={() => {
            setConfirmClear(false);
            setIsPopupOpen(false);
          }}
          role="dialog"
          aria-modal="true"
          aria-labelledby="ai-response-modal-title"
        >
          <div
            className="w-full max-w-3xl max-h-[82vh] flex flex-col rounded-xl bg-white dark:bg-[#111622] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="shrink-0 flex items-center justify-between gap-3 px-4 sm:px-5 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0E14]/60">
              <div className="flex items-center gap-2.5 min-w-0">
                {popupTab === 'history' ? (
                  <History className="w-4 h-4 text-cyan-500 shrink-0" />
                ) : lastResponse?.kind === 'explain' ? (
                  <BookOpen className="w-4 h-4 text-cyan-500 shrink-0" />
                ) : (
                  <Sparkles className="w-4 h-4 text-cyan-500 shrink-0" />
                )}
                <div className="min-w-0">
                  <h2
                    id="ai-response-modal-title"
                    className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate"
                  >
                    {popupTab === 'history'
                      ? 'Assistant History'
                      : lastResponse?.title ?? 'Assistant Reply'}
                  </h2>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {popupTab === 'history'
                      ? `${history.length} saved ${history.length === 1 ? 'exchange' : 'exchanges'} (Modify & Explain)`
                      : lastResponse?.kind === 'explain'
                      ? 'Assistant Explanation'
                      : 'Circuit Summary'}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                {lastResponse && history.length > 0 && (
                  <div className="flex items-center rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0E14] p-0.5 text-[11px]">
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClear(false);
                        setPopupTab('reply');
                      }}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        popupTab === 'reply'
                          ? 'bg-cyan-500 text-slate-950 font-semibold'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      Reply
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setConfirmClear(false);
                        setPopupTab('history');
                      }}
                      className={`px-2 py-0.5 rounded transition-colors ${
                        popupTab === 'history'
                          ? 'bg-cyan-500 text-slate-950 font-semibold'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      History ({history.length})
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    setIsPopupOpen(false);
                  }}
                  className="p-1.5 rounded-md text-slate-500 dark:text-slate-400 hover:bg-slate-200/80 dark:hover:bg-slate-800 hover:text-slate-800 dark:hover:text-slate-100 transition-colors shrink-0"
                  title="Close (Esc)"
                  aria-label="Close response popup"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            {popupTab === 'reply' && lastResponse ? (
              <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-4 sm:py-5 text-sm sm:text-[15px] leading-relaxed text-slate-800 dark:text-slate-100 whitespace-pre-wrap break-words select-text">
                {lastResponse.body}
              </div>
            ) : (
              <div className="flex-1 overflow-y-auto px-4 sm:px-5 py-4 space-y-4 select-text">
                {history.length === 0 ? (
                  <p className="text-sm text-slate-500 dark:text-slate-400 text-center py-8">
                    No saved Modify or Explain history yet.
                  </p>
                ) : (
                  history.map((entry) => (
                    <div
                      key={entry.id}
                      className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0E14]/70 overflow-hidden"
                    >
                      <div className="flex items-start justify-between gap-2 px-3.5 py-2.5 border-b border-slate-200/80 dark:border-slate-800 bg-white/80 dark:bg-[#111622]/80">
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2 mb-1">
                            <span
                              className={`text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded ${
                                entry.mode === 'explain'
                                  ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300'
                                  : 'bg-amber-500/15 text-amber-700 dark:text-amber-300'
                              }`}
                            >
                              {entry.mode === 'explain' ? 'Explain' : 'Modify'}
                            </span>
                            <span className="text-[11px] font-mono text-slate-400 dark:text-slate-500">
                              {formatHistoryTime(entry.timestamp)}
                            </span>
                          </div>
                          <p className="text-xs sm:text-[13px] font-medium text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words">
                            {entry.prompt}
                          </p>
                          {entry.imageName && (
                            <p className="text-[11px] text-slate-500 dark:text-slate-400 mt-0.5">
                              Attached image: {entry.imageName}
                            </p>
                          )}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleCopyText(entry.response, entry.id)}
                          className="p-1.5 rounded text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/70 dark:hover:bg-slate-800 shrink-0"
                          title="Copy reply"
                          aria-label="Copy reply"
                        >
                          {copiedKey === entry.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-500" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                      <div className="px-3.5 py-3 text-xs sm:text-sm leading-relaxed text-slate-800 dark:text-slate-200 whitespace-pre-wrap break-words">
                        {entry.response}
                      </div>
                    </div>
                  ))
                )}
                <div ref={historyEndRef} />
              </div>
            )}

            <div className="shrink-0 flex items-center justify-between gap-2 px-4 sm:px-5 py-3 border-t border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0E14]/60">
              <div>
                {popupTab === 'history' && history.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      if (!confirmClear) {
                        setConfirmClear(true);
                        return;
                      }
                      setHistory([]);
                      setConfirmClear(false);
                      if (!lastResponse) {
                        setIsPopupOpen(false);
                      }
                    }}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-medium flex items-center gap-1.5 border transition-colors ${
                      confirmClear
                        ? 'border-rose-500/60 bg-rose-500/15 text-rose-700 dark:text-rose-300'
                        : 'border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-500/40'
                    }`}
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>{confirmClear ? 'Confirm clear' : 'Clear history'}</span>
                  </button>
                )}
              </div>
              <div className="flex items-center gap-2">
                {popupTab === 'reply' && lastResponse ? (
                  <button
                    type="button"
                    onClick={() => void handleCopyText(lastResponse.body, 'reply')}
                    className="px-3 py-1.5 rounded-md text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 transition-colors"
                  >
                    {copiedKey === 'reply' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                        <span>Copied</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy</span>
                      </>
                    )}
                  </button>
                ) : history.length > 0 ? (
                  <button
                    type="button"
                    onClick={() => {
                      const transcript = history
                        .map(
                          (e) =>
                            `[${e.mode.toUpperCase()} · ${formatHistoryTime(e.timestamp)}]\nUser: ${e.prompt}\nAssistant: ${e.response}`,
                        )
                        .join('\n\n---\n\n');
                      void handleCopyText(transcript, 'all');
                    }}
                    className="px-3 py-1.5 rounded-md text-xs font-medium border border-slate-300 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1.5 transition-colors"
                  >
                    {copiedKey === 'all' ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-500" />
                        <span>Copied all</span>
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" />
                        <span>Copy all</span>
                      </>
                    )}
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    setConfirmClear(false);
                    setIsPopupOpen(false);
                  }}
                  className="px-4 py-1.5 rounded-md text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 text-slate-950 transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
};
