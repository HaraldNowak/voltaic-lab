import React, { useEffect, useState } from 'react';
import { Check, FolderOpen, Pencil, Trash2, X } from 'lucide-react';
import type { CircuitDocument } from '../types/circuit';

interface LocalCircuitsModalProps {
  isOpen: boolean;
  onClose: () => void;
  circuits: CircuitDocument[];
  activeId: string;
  onLoad: (id: string) => void;
  onRename: (id: string, newName: string) => void;
  onDelete: (id: string) => void;
  onClearAll: () => void;
}

export const LocalCircuitsModal: React.FC<LocalCircuitsModalProps> = ({
  isOpen,
  onClose,
  circuits,
  activeId,
  onLoad,
  onRename,
  onDelete,
  onClearAll,
}) => {
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [confirmClearAll, setConfirmClearAll] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draftName, setDraftName] = useState('');

  useEffect(() => {
    if (!isOpen) return;
    setConfirmDeleteId(null);
    setConfirmClearAll(false);
    setEditingId(null);
    setDraftName('');
  }, [isOpen]);

  useEffect(() => {
    if (!confirmDeleteId) return;
    const t = window.setTimeout(() => setConfirmDeleteId(null), 3500);
    return () => window.clearTimeout(t);
  }, [confirmDeleteId]);

  useEffect(() => {
    if (!confirmClearAll) return;
    const t = window.setTimeout(() => setConfirmClearAll(false), 3500);
    return () => window.clearTimeout(t);
  }, [confirmClearAll]);

  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (editingId) {
          setEditingId(null);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isOpen, editingId, onClose]);

  if (!isOpen) return null;

  const commitRename = (id: string) => {
    const clean = draftName.trim();
    if (clean) onRename(id, clean);
    setEditingId(null);
    setDraftName('');
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 backdrop-blur-xs p-3 sm:p-6"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="local-circuits-title"
    >
      <div
        className="w-full max-w-md max-h-[80vh] flex flex-col rounded-xl bg-white dark:bg-[#111622] border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-3 border-b border-slate-200 dark:border-slate-800 bg-slate-50/80 dark:bg-[#0B0E14]/60">
          <div>
            <h2
              id="local-circuits-title"
              className="text-sm font-semibold text-slate-900 dark:text-slate-100"
            >
              Local Saved Circuits ({circuits.length})
            </h2>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              Stored in this browser&apos;s local storage
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded text-slate-500 dark:text-slate-400 hover:bg-slate-200/70 dark:hover:bg-slate-800"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-3 sm:p-4 space-y-1.5">
          {circuits.length === 0 ? (
            <div className="py-8 text-center text-xs text-slate-500 dark:text-slate-400 border border-dashed border-slate-200 dark:border-slate-800 rounded-lg">
              No locally saved circuits.
            </div>
          ) : (
            circuits.map((item) => {
              const isActive = item.id === activeId;
              const isEditing = editingId === item.id;
              return (
                <div
                  key={item.id}
                  className={`p-2.5 rounded-lg border flex items-center justify-between gap-2 ${
                    isActive
                      ? 'border-cyan-500/50 bg-cyan-500/5'
                      : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0B0E14]/60'
                  }`}
                >
                  {isEditing ? (
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        commitRename(item.id);
                      }}
                      className="flex-1 flex items-center gap-1.5 min-w-0"
                    >
                      <input
                        type="text"
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        maxLength={60}
                        autoFocus
                        className="flex-1 min-w-0 px-2 py-1 text-xs rounded border border-cyan-500 bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100 focus:outline-none"
                        aria-label="New circuit name"
                      />
                      <button
                        type="submit"
                        disabled={!draftName.trim()}
                        className="p-1.5 rounded bg-cyan-500 text-slate-950 disabled:opacity-50 shrink-0"
                        aria-label="Save name"
                      >
                        <Check className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="p-1.5 rounded text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 shrink-0"
                        aria-label="Cancel rename"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    </form>
                  ) : (
                    <>
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                          {item.name}
                        </div>
                        <div className="text-[10px] font-mono text-slate-400 dark:text-slate-500 mt-0.5">
                          {item.components.length} parts · {item.wires.length} wires
                        </div>
                      </div>
                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onLoad(item.id);
                            onClose();
                          }}
                          className="px-2 py-1 rounded text-[11px] font-medium bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/25 flex items-center gap-1"
                          title="Load circuit"
                        >
                          <FolderOpen className="w-3 h-3" />
                          <span>Load</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setEditingId(item.id);
                            setDraftName(item.name);
                            setConfirmDeleteId(null);
                          }}
                          className="p-1.5 rounded text-slate-500 hover:text-cyan-600 dark:hover:text-cyan-400 hover:bg-slate-100 dark:hover:bg-slate-800"
                          title="Rename circuit"
                          aria-label={`Rename ${item.name}`}
                        >
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (confirmDeleteId === item.id) {
                              onDelete(item.id);
                              setConfirmDeleteId(null);
                            } else {
                              setConfirmDeleteId(item.id);
                            }
                          }}
                          className={`px-1.5 py-1 rounded text-[11px] flex items-center gap-1 ${
                            confirmDeleteId === item.id
                              ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300 font-semibold'
                              : 'text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                          title={
                            confirmDeleteId === item.id
                              ? 'Click again to delete permanently'
                              : 'Delete circuit'
                          }
                          aria-label={`Delete ${item.name}`}
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          {confirmDeleteId === item.id && <span>Confirm</span>}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })
          )}
        </div>

        {circuits.length > 0 && (
          <div className="shrink-0 flex items-center justify-between gap-2 px-4 py-2.5 border-t border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-[#0B0E14]/50">
            <button
              type="button"
              onClick={() => {
                if (confirmClearAll) {
                  onClearAll();
                  setConfirmClearAll(false);
                } else {
                  setConfirmClearAll(true);
                }
              }}
              className={`px-2.5 py-1.5 rounded text-xs font-medium flex items-center gap-1.5 transition-colors ${
                confirmClearAll
                  ? 'bg-rose-500/20 text-rose-600 dark:text-rose-300 font-semibold'
                  : 'text-rose-600 dark:text-rose-400 hover:bg-rose-500/10'
              }`}
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>{confirmClearAll ? 'Click again to clear all' : 'Clear all'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-200/60 dark:hover:bg-slate-800"
            >
              Done
            </button>
          </div>
        )}
      </div>
    </div>
  );
};
