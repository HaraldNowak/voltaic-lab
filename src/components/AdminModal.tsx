import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  Check,
  Cloud,
  Database,
  FolderOpen,
  Loader2,
  LogOut,
  Save,
  Shield,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { CircuitComponent, CircuitProbe, CircuitWire } from '../types/circuit';

export type AdminThinkingLevel = 'minimal' | 'low' | 'medium' | 'high';

export interface AdminAiModelOption {
  id: string;
  label: string;
  note: string;
  thinkingLevels: AdminThinkingLevel[];
  defaultThinkingLevel: AdminThinkingLevel | null;
}

export interface AdminAiConfig {
  model: string;
  thinkingLevel: AdminThinkingLevel | null;
}

export interface AdminSchematicSummary {
  id: number;
  name: string;
  description: string;
  componentCount: number;
  wireCount: number;
  updatedAt: string;
}

export interface AdminSession {
  email: string;
  uid: string;
  aiConfig: AdminAiConfig;
  models: AdminAiModelOption[];
}

interface AdminModalProps {
  isOpen: boolean;
  onClose: () => void;
  session: AdminSession | null;
  onSessionChange: (session: AdminSession | null) => void;
  currentCircuit: {
    components: CircuitComponent[];
    wires: CircuitWire[];
    probes: CircuitProbe[];
  };
  suggestedName: string;
  activeDbSchematicId: number | null;
  onSchematicsChanged?: (schematics: AdminSchematicSummary[]) => void;
  onLoadSchematic: (schematic: {
    id: number;
    name: string;
    components: CircuitComponent[];
    wires: CircuitWire[];
    probes: CircuitProbe[];
  }) => void;
}

function formatDate(iso: string): string {
  try {
    return new Date(iso).toLocaleString([], {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return '';
  }
}

export const AdminModal: React.FC<AdminModalProps> = ({
  isOpen,
  onClose,
  session,
  onSessionChange,
  currentCircuit,
  suggestedName,
  activeDbSchematicId,
  onSchematicsChanged,
  onLoadSchematic,
}) => {
  const [tab, setTab] = useState<'schematics' | 'ai'>('schematics');
  const [busy, setBusy] = useState(false);
  const [firebaseReady, setFirebaseReady] = useState(false);
  const firebaseModRef = useRef<typeof import('../lib/firebase') | null>(null);
  const onSchematicsChangedRef = useRef(onSchematicsChanged);
  onSchematicsChangedRef.current = onSchematicsChanged;
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [deniedInfo, setDeniedInfo] = useState<{
    message: string;
    email?: string;
    uid?: string;
    reason?: string;
  } | null>(null);

  // Schematics state
  const [schematics, setSchematics] = useState<AdminSchematicSummary[]>([]);
  const [loadingSchematics, setLoadingSchematics] = useState(false);
  const [saveName, setSaveName] = useState('');
  const [saveDesc, setSaveDesc] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<number | null>(null);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  // AI config state
  const [draftModel, setDraftModel] = useState('gemini-3.5-flash-lite');
  const [draftThinking, setDraftThinking] = useState<AdminThinkingLevel | ''>('minimal');
  const [aiSavedOk, setAiSavedOk] = useState(false);

  // Keep draft inputs in sync when modal opens or session changes
  useEffect(() => {
    if (!isOpen) return;
    setErrorMsg(null);
    setSavedBanner(null);
    setConfirmDeleteId(null);
    setAiSavedOk(false);
    if (!saveName && suggestedName) {
      setSaveName(suggestedName);
    }
    if (session) {
      setDraftModel(session.aiConfig.model);
      setDraftThinking(session.aiConfig.thinkingLevel ?? '');
    }
  }, [isOpen, session, suggestedName, saveName]);

  // Preload Firebase module only when the Admin modal is opened so
  // signInWithPopup can run synchronously inside the tap handler on iOS Safari.
  useEffect(() => {
    if (!isOpen || firebaseModRef.current) return;
    let cancelled = false;
    void import('../lib/firebase')
      .then((mod) => {
        firebaseModRef.current = mod;
        if (!cancelled) setFirebaseReady(true);
      })
      .catch(() => {
        if (!cancelled) {
          setErrorMsg('Could not initialize sign-in. Please try again.');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!savedBanner) return;
    const t = window.setTimeout(() => setSavedBanner(null), 2600);
    return () => window.clearTimeout(t);
  }, [savedBanner]);

  useEffect(() => {
    if (!aiSavedOk) return;
    const t = window.setTimeout(() => setAiSavedOk(false), 2600);
    return () => window.clearTimeout(t);
  }, [aiSavedOk]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 3500);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  const fetchSchematics = useCallback(async () => {
    setLoadingSchematics(true);
    try {
      const { authFetch } = await import('../lib/firebase');
      const res = await authFetch('/api/admin/schematics');
      const data = (await res.json()) as { schematics?: AdminSchematicSummary[]; error?: string };
      if (!res.ok) {
        setErrorMsg(data.error ?? 'Could not load saved schematics.');
        return;
      }
      const nextList = Array.isArray(data.schematics) ? data.schematics : [];
      setSchematics(nextList);
      onSchematicsChangedRef.current?.(nextList);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to load saved schematics.');
    } finally {
      setLoadingSchematics(false);
    }
  }, []);

  useEffect(() => {
    if (isOpen && session && tab === 'schematics') {
      void fetchSchematics();
    }
  }, [isOpen, session, tab, fetchSchematics]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, onClose]);

  const verifyAdminSession = async () => {
    const { authFetch } = await import('../lib/firebase');
    const res = await authFetch('/api/admin/status');
    const data = (await res.json()) as {
      ok?: boolean;
      email?: string;
      uid?: string;
      aiConfig?: AdminAiConfig;
      models?: AdminAiModelOption[];
      error?: string;
      reason?: string;
    };
    if (!res.ok) {
      onSessionChange(null);
      if (data.reason === 'forbidden') {
        try {
          const { logOut } = await import('../lib/firebase');
          await logOut();
        } catch {
          // Ignore sign-out errors
        }
        setDeniedInfo({
          message: 'Access denied.',
          reason: data.reason,
        });
      } else {
        setDeniedInfo({
          message: data.error ?? 'Access denied.',
          email: data.email,
          uid: data.uid,
          reason: data.reason,
        });
      }
      return;
    }
    setDeniedInfo(null);
    const nextSession: AdminSession = {
      email: data.email ?? '',
      uid: data.uid ?? '',
      aiConfig: data.aiConfig ?? { model: 'gemini-3.5-flash-lite', thinkingLevel: 'minimal' },
      models: Array.isArray(data.models) ? data.models : [],
    };
    onSessionChange(nextSession);
    setDraftModel(nextSession.aiConfig.model);
    setDraftThinking(nextSession.aiConfig.thinkingLevel ?? '');
  };

  const handleGoogleSignIn = async () => {
    const fb = firebaseModRef.current;
    if (!fb) {
      setErrorMsg('Sign-in is still loading. Please tap again in a moment.');
      return;
    }
    // Call signInWithGoogle() synchronously inside the user gesture so iOS Safari
    // preserves the transient activation token and allows the OAuth pop-up.
    const signInPromise = fb.signInWithGoogle();
    setBusy(true);
    setErrorMsg(null);
    setDeniedInfo(null);
    try {
      await signInPromise;
      await verifyAdminSession();
    } catch (err: unknown) {
      const code =
        err && typeof err === 'object' && 'code' in err ? String((err as { code?: unknown }).code) : '';
      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        setErrorMsg('Sign-in cancelled.');
      } else if (code === 'auth/popup-blocked') {
        setErrorMsg(
          'Sign-in pop-up was blocked by your browser. Please allow pop-ups for this site and tap again.',
        );
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Google sign-in failed.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleSignOut = async () => {
    setBusy(true);
    setErrorMsg(null);
    setDeniedInfo(null);
    try {
      const { logOut } = await import('../lib/firebase');
      await logOut();
    } catch {
      // Ignore sign-out errors
    } finally {
      onSessionChange(null);
      setSchematics([]);
      setBusy(false);
    }
  };

  const handleSaveNewSchematic = async (e: React.FormEvent) => {
    e.preventDefault();
    const name = saveName.trim();
    if (!name || busy) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const { authFetch } = await import('../lib/firebase');
      const res = await authFetch('/api/admin/schematics', {
        method: 'POST',
        body: JSON.stringify({
          name,
          description: saveDesc.trim(),
          components: currentCircuit.components,
          wires: currentCircuit.wires,
          probes: currentCircuit.probes,
        }),
      });
      const data = (await res.json()) as { schematic?: AdminSchematicSummary; error?: string };
      if (!res.ok || !data.schematic) {
        setErrorMsg(data.error ?? 'Failed to save schematic.');
        return;
      }
      setSchematics((prev) => {
        const next = [data.schematic!, ...prev];
        onSchematicsChangedRef.current?.(next);
        return next;
      });
      setSaveDesc('');
      setSavedBanner(`Saved "${data.schematic.name}" to database.`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to save schematic.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateSchematic = async (item: AdminSchematicSummary) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const { authFetch } = await import('../lib/firebase');
      const res = await authFetch(`/api/admin/schematics/${item.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          name: item.name,
          description: item.description,
          components: currentCircuit.components,
          wires: currentCircuit.wires,
          probes: currentCircuit.probes,
        }),
      });
      const data = (await res.json()) as { schematic?: AdminSchematicSummary; error?: string };
      if (!res.ok || !data.schematic) {
        setErrorMsg(data.error ?? 'Failed to update schematic.');
        return;
      }
      setSchematics((prev) => {
        const next = [data.schematic!, ...prev.filter((s) => s.id !== data.schematic!.id)];
        onSchematicsChangedRef.current?.(next);
        return next;
      });
      setSavedBanner(`Updated "${data.schematic.name}".`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to update schematic.');
    } finally {
      setBusy(false);
    }
  };

  const handleLoadItem = async (id: number) => {
    setBusy(true);
    setErrorMsg(null);
    try {
      const { authFetch } = await import('../lib/firebase');
      const res = await authFetch(`/api/admin/schematics/${id}`);
      const data = (await res.json()) as {
        schematic?: {
          id: number;
          name: string;
          components: CircuitComponent[];
          wires: CircuitWire[];
          probes: CircuitProbe[];
        };
        error?: string;
      };
      if (!res.ok || !data.schematic) {
        setErrorMsg(data.error ?? 'Could not load schematic.');
        return;
      }
      onLoadSchematic(data.schematic);
      setSaveName(data.schematic.name);
      onClose();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not load schematic.');
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteItem = async (id: number) => {
    if (confirmDeleteId !== id) {
      setConfirmDeleteId(id);
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const { authFetch } = await import('../lib/firebase');
      const res = await authFetch(`/api/admin/schematics/${id}`, { method: 'DELETE' });
      const data = (await res.json()) as { ok?: boolean; error?: string };
      if (!res.ok) {
        setErrorMsg(data.error ?? 'Could not delete schematic.');
        return;
      }
      setSchematics((prev) => {
        const next = prev.filter((s) => s.id !== id);
        onSchematicsChangedRef.current?.(next);
        return next;
      });
      setConfirmDeleteId(null);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not delete schematic.');
    } finally {
      setBusy(false);
    }
  };

  const selectedModelDef =
    session?.models.find((m) => m.id === draftModel) ?? session?.models[0] ?? null;

  const handleModelChange = (nextModelId: string) => {
    setDraftModel(nextModelId);
    const def = session?.models.find((m) => m.id === nextModelId);
    if (!def || def.thinkingLevels.length === 0) {
      setDraftThinking('');
    } else if (!draftThinking || !def.thinkingLevels.includes(draftThinking)) {
      setDraftThinking(def.defaultThinkingLevel ?? def.thinkingLevels[0]);
    }
  };

  const handleSaveAiConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session || busy) return;
    setBusy(true);
    setErrorMsg(null);
    setAiSavedOk(false);
    try {
      const { authFetch } = await import('../lib/firebase');
      const res = await authFetch('/api/admin/ai-config', {
        method: 'PUT',
        body: JSON.stringify({
          model: draftModel,
          thinkingLevel: draftThinking || null,
        }),
      });
      const data = (await res.json()) as { aiConfig?: AdminAiConfig; error?: string };
      if (!res.ok || !data.aiConfig) {
        setErrorMsg(data.error ?? 'Could not save AI settings.');
        return;
      }
      onSessionChange({ ...session, aiConfig: data.aiConfig });
      setAiSavedOk(true);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save AI settings.');
    } finally {
      setBusy(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="admin-modal-title"
    >
      <div
        className="w-full max-w-xl max-h-[85vh] flex flex-col rounded-xl bg-white dark:bg-[#111622] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="shrink-0 flex items-center justify-between gap-3 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0E14]/60">
          <div className="flex items-center gap-2 min-w-0">
            {session ? (
              <ShieldCheck className="w-4 h-4 text-emerald-500 shrink-0" />
            ) : deniedInfo ? (
              <ShieldAlert className="w-4 h-4 text-amber-500 shrink-0" />
            ) : (
              <Shield className="w-4 h-4 text-cyan-500 shrink-0" />
            )}
            <div className="min-w-0">
              <h2
                id="admin-modal-title"
                className="text-sm font-semibold text-slate-900 dark:text-slate-100 truncate"
              >
                Admin Mode
              </h2>
              {session && (
                <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                  Signed in as {session.email}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            {session && (
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={busy}
                className="px-2 py-1 rounded text-[11px] font-medium border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 flex items-center gap-1 disabled:opacity-50"
              >
                <LogOut className="w-3 h-3" />
                <span>Sign out</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800"
              aria-label="Close Admin panel"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4">
          {errorMsg && (
            <div className="px-3 py-2 rounded-lg text-xs bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {savedBanner && (
            <div className="px-3 py-2 rounded-lg text-xs bg-emerald-500/10 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 flex items-center gap-1.5">
              <Check className="w-3.5 h-3.5 shrink-0" />
              <span>{savedBanner}</span>
            </div>
          )}

          {!session ? (
            <div className="py-4 space-y-4">
              {deniedInfo && (
                <div className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3.5 text-xs text-amber-800 dark:text-amber-200 space-y-2">
                  <p className="font-semibold">{deniedInfo.message}</p>
                  {deniedInfo.reason === 'not_configured' && deniedInfo.email && (
                    <p className="text-[11px] opacity-90">
                      Signed in email: <span className="font-mono">{deniedInfo.email}</span>
                    </p>
                  )}
                  {deniedInfo.reason === 'not_configured' && deniedInfo.uid && (
                    <p className="text-[11px] opacity-90 break-all">
                      Account UID: <span className="font-mono">{deniedInfo.uid}</span>
                    </p>
                  )}
                  {deniedInfo.reason === 'not_configured' && (
                    <div className="pt-1">
                      <button
                        type="button"
                        onClick={() => void handleSignOut()}
                        disabled={busy}
                        className="px-2.5 py-1 rounded border border-amber-500/40 bg-white/70 dark:bg-[#0B0E14] text-amber-800 dark:text-amber-200 hover:bg-white text-[11px] font-medium"
                      >
                        Sign out and switch account
                      </button>
                    </div>
                  )}
                </div>
              )}

              <button
                type="button"
                onClick={() => void handleGoogleSignIn()}
                disabled={busy || !firebaseReady}
                className="w-full py-2.5 px-4 rounded-lg text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 flex items-center justify-center gap-2 transition-colors"
              >
                {busy || !firebaseReady ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Shield className="w-4 h-4" />
                )}
                <span>Sign in with Google</span>
              </button>
            </div>
          ) : (
            <>
              {/* Tabs */}
              <div className="flex items-center gap-1 p-0.5 rounded-lg bg-slate-100 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800">
                <button
                  type="button"
                  onClick={() => setTab('schematics')}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    tab === 'schematics'
                      ? 'bg-white dark:bg-[#182032] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Database className="w-3.5 h-3.5" />
                  <span>Cloud Schematics</span>
                </button>
                <button
                  type="button"
                  onClick={() => setTab('ai')}
                  className={`flex-1 py-1.5 px-3 rounded-md text-xs font-medium flex items-center justify-center gap-1.5 transition-colors ${
                    tab === 'ai'
                      ? 'bg-white dark:bg-[#182032] text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>AI Model</span>
                </button>
              </div>

              {tab === 'schematics' ? (
                <div className="space-y-4">
                  <form
                    onSubmit={(e) => void handleSaveNewSchematic(e)}
                    className="rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0E14]/60 p-3 space-y-2.5"
                  >
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                      <Cloud className="w-3.5 h-3.5 text-cyan-500" />
                      <span>Save Current Canvas</span>
                    </div>
                    <input
                      type="text"
                      value={saveName}
                      onChange={(e) => setSaveName(e.target.value)}
                      maxLength={80}
                      placeholder="Schematic name"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                    />
                    <input
                      type="text"
                      value={saveDesc}
                      onChange={(e) => setSaveDesc(e.target.value)}
                      maxLength={240}
                      placeholder="Optional note"
                      className="w-full px-2.5 py-1.5 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                    />
                    <div className="flex items-center justify-between gap-2 pt-0.5">
                      <span className="text-[11px] text-slate-500 dark:text-slate-400">
                        {currentCircuit.components.length} parts · {currentCircuit.wires.length} wires
                      </span>
                      <button
                        type="submit"
                        disabled={busy || !saveName.trim()}
                        className="px-3 py-1.5 rounded text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 flex items-center gap-1.5"
                      >
                        {busy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Save className="w-3.5 h-3.5" />
                        )}
                        <span>Save New</span>
                      </button>
                    </div>
                  </form>

                  <div className="space-y-2">
                    <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                      Saved in Database ({schematics.length})
                    </div>
                    {loadingSchematics ? (
                      <div className="py-6 flex items-center justify-center text-xs text-slate-500 gap-2">
                        <Loader2 className="w-4 h-4 animate-spin" />
                        <span>Loading schematics...</span>
                      </div>
                    ) : schematics.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
                        No schematics saved to the database yet.
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {schematics.map((item) => {
                          const isActive = activeDbSchematicId === item.id;
                          return (
                            <div
                              key={item.id}
                              className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                                isActive
                                  ? 'border-cyan-500/50 bg-cyan-500/5'
                                  : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0E14]/60'
                              }`}
                            >
                              <div className="min-w-0 flex-1">
                                <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                                  {item.name}
                                </div>
                                {item.description && (
                                  <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                                    {item.description}
                                  </div>
                                )}
                                <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 mt-0.5">
                                  {item.componentCount} parts · {item.wireCount} wires ·{' '}
                                  {formatDate(item.updatedAt)}
                                </div>
                              </div>
                              <div className="flex items-center gap-1 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => void handleLoadItem(item.id)}
                                  disabled={busy}
                                  className="px-2 py-1 rounded text-[11px] font-medium bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/25 flex items-center gap-1"
                                  title="Load schematic onto canvas"
                                >
                                  <FolderOpen className="w-3 h-3" />
                                  <span>Load</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleUpdateSchematic(item)}
                                  disabled={busy}
                                  className="p-1.5 rounded text-slate-500 hover:text-cyan-600 dark:hover:text-cyan-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                                  title="Overwrite with current canvas"
                                  aria-label={`Overwrite ${item.name}`}
                                >
                                  <Save className="w-3.5 h-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleDeleteItem(item.id)}
                                  disabled={busy}
                                  className={`px-1.5 py-1 rounded text-[11px] flex items-center gap-1 ${
                                    confirmDeleteId === item.id
                                      ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300 font-semibold'
                                      : 'text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                                  }`}
                                  title={
                                    confirmDeleteId === item.id
                                      ? 'Click again to delete permanently'
                                      : 'Delete schematic'
                                  }
                                  aria-label={`Delete ${item.name}`}
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                  {confirmDeleteId === item.id && <span>Confirm</span>}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                </div>
              ) : (
                <form onSubmit={(e) => void handleSaveAiConfig(e)} className="space-y-4">
                  <div className="space-y-1.5">
                    <label
                      htmlFor="admin-ai-model"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      Admin AI Model
                    </label>
                    <select
                      id="admin-ai-model"
                      value={draftModel}
                      onChange={(e) => handleModelChange(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0E14] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                    >
                      {session.models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.label} ({m.id})
                        </option>
                      ))}
                    </select>
                    {selectedModelDef && (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400">
                        {selectedModelDef.note}
                      </p>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <label
                      htmlFor="admin-ai-thinking"
                      className="block text-xs font-medium text-slate-700 dark:text-slate-200"
                    >
                      Thinking Level
                    </label>
                    {selectedModelDef && selectedModelDef.thinkingLevels.length > 0 ? (
                      <select
                        id="admin-ai-thinking"
                        value={draftThinking}
                        onChange={(e) => setDraftThinking(e.target.value as AdminThinkingLevel)}
                        className="w-full px-2.5 py-2 text-xs rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#0B0E14] text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                      >
                        {selectedModelDef.thinkingLevels.map((lvl) => (
                          <option key={lvl} value={lvl}>
                            {lvl.charAt(0).toUpperCase() + lvl.slice(1)}
                          </option>
                        ))}
                      </select>
                    ) : (
                      <div className="px-2.5 py-2 text-xs rounded border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0E14]/50 text-slate-500 dark:text-slate-400">
                        Not applicable for {selectedModelDef?.label ?? draftModel}.
                      </div>
                    )}
                  </div>

                  <p className="text-[11px] leading-relaxed text-slate-500 dark:text-slate-400 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0E14]/50 px-3 py-2">
                    Applies only to your signed-in admin requests (which also bypass the daily
                    session limit and cooldown). Anonymous visitors always use{' '}
                    <span className="font-mono">gemini-3.5-flash-lite</span> (minimal) with{' '}
                    <span className="font-mono">gemma-4-31b-it</span> fallback.
                  </p>

                  <div className="flex items-center justify-end gap-2">
                    {aiSavedOk && (
                      <span className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1">
                        <Check className="w-3.5 h-3.5" />
                        <span>Saved</span>
                      </span>
                    )}
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-3.5 py-1.5 rounded text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:opacity-50 text-slate-950 flex items-center gap-1.5"
                    >
                      {busy ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Save className="w-3.5 h-3.5" />
                      )}
                      <span>Save AI Settings</span>
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
