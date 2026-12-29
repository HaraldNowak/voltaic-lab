import React, { useEffect, useRef, useState } from 'react';
import {
  CircuitComponent,
  CircuitProbe,
  ComponentParams,
  LedColor,
  MultiSelection,
  ScopeSample,
  SimulationSnapshot,
  TubeModelId,
  WaveformType,
} from '../types/circuit';
import {
  COMPONENT_CATALOG,
  getComponentTerminals,
  LED_VF_MAP,
  PENTODE_PRESETS,
  PentodeModelId,
  TUBE_PRESETS,
} from '../engine/components';
import { getMelodyNoteDuration } from '../engine/solver';
import {
  formatCurrent,
  formatEng,
  formatPower,
  formatVoltage,
  parseEngInput,
  PROBE_COLORS,
} from '../engine/units';
import {
  FlipHorizontal,
  Gauge,
  RotateCw,
  Trash2,
  Eye,
  EyeOff,
  Power,
  X,
} from 'lucide-react';

interface InspectorPanelProps {
  selectedKind: 'component' | 'wire' | 'probe' | null;
  selectedComponent: CircuitComponent | null;
  selectedProbe: CircuitProbe | null;
  selectedWireId: string | null;
  multiSelection?: MultiSelection;
  probes: CircuitProbe[];
  snapshot: SimulationSnapshot | null;
  scopeSamples: ScopeSample[];
  componentCount: number;
  wireCount: number;
  simSpeed?: number;
  onUpdateComponent: (id: string, patch: Partial<CircuitComponent>) => void;
  onUpdateParams: (id: string, params: Partial<ComponentParams>) => void;
  onSetMomentaryState?: (id: string, closed: boolean) => void;
  onRotateComponent: (id: string) => void;
  onFlipComponent: (id: string) => void;
  onDeleteItem: (kind: 'component' | 'wire' | 'probe', id: string) => void;
  onDeleteMany?: (sel: MultiSelection) => void;
  onClearSelection?: () => void;
  onAddCurrentProbe: (compId: string) => void;
  onUpdateProbe: (id: string, patch: Partial<CircuitProbe>) => void;
  onSelectProbe: (id: string) => void;
  onClose?: () => void;
}

const EngField: React.FC<{
  label: string;
  value: number;
  unit: string;
  min?: number;
  max?: number;
  onChange: (val: number) => void;
}> = ({ label, value, unit, min = -1e12, max = 1e12, onChange }) => {
  const [text, setText] = useState(formatEng(value, unit, 3));
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    if (!editing) {
      setText(formatEng(value, unit, 3));
    }
  }, [value, unit, editing]);

  const commit = () => {
    setEditing(false);
    const parsed = parseEngInput(text);
    if (parsed !== null) {
      onChange(Math.max(min, Math.min(max, parsed)));
    } else {
      setText(formatEng(value, unit, 3));
    }
  };

  return (
    <div>
      <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
        {label}
      </label>
      <input
        type="text"
        value={text}
        onFocus={(e) => {
          setEditing(true);
          e.target.select();
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commit();
            (e.target as HTMLInputElement).blur();
          }
        }}
        className="w-full px-2.5 py-1.5 text-xs font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
      />
    </div>
  );
};

function computeProbeStats(samples: ScopeSample[], probeId: string) {
  if (samples.length === 0) return null;
  let min = Infinity;
  let max = -Infinity;
  let sum = 0;
  let sumSq = 0;
  let count = 0;
  for (const s of samples) {
    const v = s.values[probeId];
    if (v === undefined || !Number.isFinite(v)) continue;
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
    sumSq += v * v;
    count++;
  }
  if (count === 0) return null;
  return {
    avg: sum / count,
    rms: Math.sqrt(sumSq / count),
    vpp: max - min,
    min,
    max,
  };
}

const PushButtonControls: React.FC<{
  compId: string;
  normallyClosed: boolean;
  closed: boolean;
  onUpdateParams: (id: string, params: Partial<ComponentParams>) => void;
  onSetMomentaryState?: (id: string, closed: boolean) => void;
}> = ({ compId, normallyClosed: nc, closed, onUpdateParams, onSetMomentaryState }) => {
  const pressed = closed !== nc;
  const holdingRef = useRef(false);
  const pulseTimerRef = useRef<number | null>(null);
  const latestRef = useRef({ compId, nc, onSetMomentaryState, onUpdateParams });
  latestRef.current = { compId, nc, onSetMomentaryState, onUpdateParams };

  const applyState = (isDown: boolean) => {
    const cur = latestRef.current;
    const targetClosed = isDown ? !cur.nc : cur.nc;
    if (cur.onSetMomentaryState) {
      cur.onSetMomentaryState(cur.compId, targetClosed);
    } else {
      cur.onUpdateParams(cur.compId, { closed: targetClosed });
    }
  };

  const clearPulseTimer = () => {
    if (pulseTimerRef.current !== null) {
      window.clearTimeout(pulseTimerRef.current);
      pulseTimerRef.current = null;
    }
  };

  const endHold = (e?: React.PointerEvent<HTMLButtonElement>) => {
    if (e) {
      try {
        e.currentTarget.releasePointerCapture?.(e.pointerId);
      } catch {
        // ignore pointer capture issues
      }
    }
    if (!holdingRef.current) return;
    holdingRef.current = false;
    applyState(false);
  };

  useEffect(() => {
    const onRelease = () => {
      if (!holdingRef.current) return;
      holdingRef.current = false;
      applyState(false);
    };
    window.addEventListener('blur', onRelease);
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('pointercancel', onRelease);
    return () => {
      window.removeEventListener('blur', onRelease);
      window.removeEventListener('pointerup', onRelease);
      window.removeEventListener('pointercancel', onRelease);
      const hadPulse = pulseTimerRef.current !== null;
      clearPulseTimer();
      if (holdingRef.current || hadPulse) {
        holdingRef.current = false;
        applyState(false);
      }
    };
  }, [compId]);

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => {
            clearPulseTimer();
            holdingRef.current = false;
            onUpdateParams(compId, { normallyClosed: false, closed: false });
          }}
          className={`py-1.5 px-2 rounded text-[11px] font-semibold border transition-colors ${
            !nc
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/40'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
          }`}
        >
          Normally Open
        </button>
        <button
          type="button"
          onClick={() => {
            clearPulseTimer();
            holdingRef.current = false;
            onUpdateParams(compId, { normallyClosed: true, closed: true });
          }}
          className={`py-1.5 px-2 rounded text-[11px] font-semibold border transition-colors ${
            nc
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 border-cyan-500/40'
              : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border-slate-300 dark:border-slate-700'
          }`}
        >
          Normally Closed
        </button>
      </div>
      <button
        type="button"
        onPointerDown={(e) => {
          e.preventDefault();
          clearPulseTimer();
          holdingRef.current = true;
          try {
            e.currentTarget.setPointerCapture?.(e.pointerId);
          } catch {
            // ignore pointer capture issues
          }
          applyState(true);
        }}
        onPointerUp={endHold}
        onPointerCancel={endHold}
        onLostPointerCapture={() => {
          if (holdingRef.current) {
            holdingRef.current = false;
            applyState(false);
          }
        }}
        className={`w-full py-2 px-3 rounded text-xs font-semibold flex items-center justify-center gap-2 transition-colors select-none touch-none ${
          pressed
            ? 'bg-cyan-500 text-slate-950 border border-cyan-400'
            : 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30 hover:bg-emerald-500/25'
        }`}
      >
        <Power className="w-3.5 h-3.5" />
        <span>{pressed ? 'TRIGGERED (Release to reset)' : 'Hold to Trigger'}</span>
      </button>
      <button
        type="button"
        onClick={() => {
          clearPulseTimer();
          holdingRef.current = false;
          applyState(true);
          pulseTimerRef.current = window.setTimeout(() => {
            pulseTimerRef.current = null;
            applyState(false);
          }, 120);
        }}
        className="w-full py-1.5 px-3 rounded text-[11px] font-medium bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 border border-slate-300 dark:border-slate-700 transition-colors"
      >
        Send Trigger Pulse (120 ms)
      </button>
    </div>
  );
};

export const InspectorPanel: React.FC<InspectorPanelProps> = ({
  selectedKind,
  selectedComponent,
  selectedProbe,
  selectedWireId,
  multiSelection,
  probes,
  snapshot,
  scopeSamples,
  componentCount,
  wireCount,
  simSpeed = 1,
  onUpdateComponent,
  onUpdateParams,
  onSetMomentaryState,
  onRotateComponent,
  onFlipComponent,
  onDeleteItem,
  onDeleteMany,
  onClearSelection,
  onAddCurrentProbe,
  onUpdateProbe,
  onSelectProbe,
  onClose,
}) => {
  // 0. Multi-Selection Summary
  const multiCompCount = multiSelection?.componentIds.length ?? 0;
  const multiWireCount = multiSelection?.wireIds.length ?? 0;
  const multiProbeCount = multiSelection?.probeIds.length ?? 0;
  const multiTotal = multiCompCount + multiWireCount + multiProbeCount;

  if (multiTotal >= 2 && multiSelection) {
    return (
      <aside className="w-[48vw] max-w-72 lg:w-72 h-full shrink-0 flex flex-col bg-white dark:bg-[#111622] border-l border-slate-200 dark:border-slate-800 p-2.5 sm:p-4 space-y-3 sm:space-y-4 overflow-x-hidden">
        <div className="flex items-center justify-between gap-1.5">
          <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
            {multiTotal} Items Selected
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="lg:hidden p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
              aria-label="Close Inspector"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>

        <div className="grid grid-cols-3 gap-1.5 text-center font-mono">
          <div className="bg-slate-50 dark:bg-[#0B0E14] p-2 rounded border border-slate-200/80 dark:border-slate-800">
            <div className="text-sm font-semibold text-cyan-600 dark:text-cyan-400">{multiCompCount}</div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Parts</div>
          </div>
          <div className="bg-slate-50 dark:bg-[#0B0E14] p-2 rounded border border-slate-200/80 dark:border-slate-800">
            <div className="text-sm font-semibold text-cyan-600 dark:text-cyan-400">{multiWireCount}</div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Wires</div>
          </div>
          <div className="bg-slate-50 dark:bg-[#0B0E14] p-2 rounded border border-slate-200/80 dark:border-slate-800">
            <div className="text-sm font-semibold text-cyan-600 dark:text-cyan-400">{multiProbeCount}</div>
            <div className="text-[10px] text-slate-500 dark:text-slate-400">Probes</div>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          {onDeleteMany && (
            <button
              onClick={() => onDeleteMany(multiSelection)}
              className="w-full px-3 py-2 rounded text-xs font-semibold bg-rose-500/15 text-rose-600 dark:text-rose-400 hover:bg-rose-500/25 flex items-center justify-center gap-1.5 transition-colors"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Selected</span>
            </button>
          )}
          {onClearSelection && (
            <button
              onClick={onClearSelection}
              className="w-full px-3 py-1.5 rounded text-xs font-medium border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Clear Selection
            </button>
          )}
        </div>

        <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed">
          Drag any selected part or wire to move the group together. Press <span className="font-mono text-slate-700 dark:text-slate-200">Delete</span> to remove, or hold <span className="font-mono text-slate-700 dark:text-slate-200">Shift</span> while clicking or lassoing to adjust the selection.
        </p>
      </aside>
    );
  }

  // 1. Selected Component Inspector
  if (selectedKind === 'component' && selectedComponent) {
    const comp = selectedComponent;
    const def = COMPONENT_CATALOG[comp.type];
    const tel = snapshot?.componentData[comp.id];
    const terminals = getComponentTerminals(comp);
    const p = comp.params;

    return (
      <aside className="w-[48vw] max-w-72 lg:w-72 h-full shrink-0 flex flex-col bg-white dark:bg-[#111622] border-l border-slate-200 dark:border-slate-800 overflow-y-auto overflow-x-hidden">
        <div className="p-2.5 sm:p-3.5 border-b border-slate-200 dark:border-slate-800">
          <div className="flex flex-wrap items-center justify-between gap-1.5 mb-1.5">
            <input
              type="text"
              value={comp.label}
              onChange={(e) => onUpdateComponent(comp.id, { label: e.target.value })}
              className="text-sm font-semibold bg-transparent border-b border-transparent hover:border-slate-300 dark:hover:border-slate-700 focus:border-cyan-500 focus:outline-none text-slate-900 dark:text-white min-w-0 flex-1"
            />
            {onClose && (
              <button
                onClick={onClose}
                className="lg:hidden p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
                aria-label="Close Inspector"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
          <div className="flex items-center justify-between gap-1 mb-1">
            <div className="flex items-center gap-0.5 sm:gap-1">
              <button
                onClick={() => onRotateComponent(comp.id)}
                title="Rotate 90° (R)"
                className="p-1 sm:p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => onFlipComponent(comp.id)}
                title="Flip Horizontally (F)"
                className="p-1 sm:p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <FlipHorizontal className="w-3.5 h-3.5" />
              </button>
              {comp.type !== 'ground' && (
                <button
                  onClick={() => onAddCurrentProbe(comp.id)}
                  title="Attach Current Probe"
                  className="p-1 sm:p-1.5 rounded text-slate-500 hover:text-cyan-500 hover:bg-slate-100 dark:hover:bg-slate-800"
                >
                  <Gauge className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => onDeleteItem('component', comp.id)}
                title="Delete Component (Del)"
                className="p-1 sm:p-1.5 rounded text-slate-500 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
          <div className="text-[11px] sm:text-xs text-slate-500 dark:text-slate-400 truncate">
            {def.name} · {comp.rotation}°
          </div>
        </div>

        {/* Live Telemetry Readout */}
        {tel && comp.type !== 'ground' && (
          <div className="p-2.5 sm:p-3.5 border-b border-slate-200 dark:border-slate-800 space-y-2">
            <div className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
              Live Telemetry
            </div>
            <div className="grid grid-cols-2 gap-1.5 sm:gap-2 text-[11px] sm:text-xs font-mono">
              <div className="bg-slate-50 dark:bg-[#0B0E14] p-1.5 sm:p-2 rounded border border-slate-200/80 dark:border-slate-800 min-w-0">
                <div className="text-[10px] text-slate-400 truncate">Voltage</div>
                <div className="text-cyan-600 dark:text-cyan-400 font-semibold mt-0.5 truncate">
                  {formatVoltage(tel.voltageDrop)}
                </div>
              </div>
              <div className="bg-slate-50 dark:bg-[#0B0E14] p-1.5 sm:p-2 rounded border border-slate-200/80 dark:border-slate-800 min-w-0">
                <div className="text-[10px] text-slate-400 truncate">Current</div>
                <div className="text-amber-600 dark:text-amber-400 font-semibold mt-0.5 truncate">
                  {formatCurrent(tel.branchCurrent)}
                </div>
              </div>
              <div className="col-span-2 bg-slate-50 dark:bg-[#0B0E14] p-1.5 sm:p-2 rounded border border-slate-200/80 dark:border-slate-800 flex items-center justify-between gap-1">
                <span className="text-[10px] text-slate-400">Power</span>
                <span className="text-emerald-600 dark:text-emerald-400 font-semibold truncate">
                  {formatPower(tel.power)}
                </span>
              </div>
            </div>
            {terminals.length > 1 && (
              <div className="pt-1 space-y-1">
                {terminals.map((t, idx) => (
                  <div
                    key={t.name}
                    className="flex items-center justify-between gap-1 text-[10px] sm:text-[11px] font-mono text-slate-500 dark:text-slate-400"
                  >
                    <span className="shrink-0">Pin {t.name}</span>
                    <span className="truncate">
                      {formatVoltage(tel.terminalVoltages[idx] ?? 0)} ·{' '}
                      {formatCurrent(tel.terminalCurrents[idx] ?? 0)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Component-Specific Parameters */}
        <div className="p-2.5 sm:p-3.5 space-y-3 sm:space-y-3.5">
          <div className="text-[11px] font-semibold tracking-wider uppercase text-slate-500 dark:text-slate-400">
            Parameters
          </div>

          {comp.type === 'dc_source' && (
            <>
              <EngField
                label="DC Voltage"
                value={p.voltage ?? 9}
                unit="V"
                min={-1000}
                max={1000}
                onChange={(v) => onUpdateParams(comp.id, { voltage: v })}
              />
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                  Quick Rails
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
                  {[3.3, 5, 9, 12, 24, 48, 120, 250].map((v) => (
                    <button
                      key={v}
                      onClick={() => onUpdateParams(comp.id, { voltage: v })}
                      className="px-1.5 py-1 text-[11px] font-mono rounded border border-slate-200 dark:border-slate-800 hover:border-cyan-500 text-slate-700 dark:text-slate-300"
                    >
                      {v}V
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {comp.type === 'ac_source' && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Waveform
                </label>
                <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 dark:bg-[#0B0E14] rounded">
                  {(
                    [
                      'sine',
                      'square',
                      'triangle',
                      'sawtooth',
                      'melody',
                      'sweep',
                      'sweet_child',
                    ] as WaveformType[]
                  ).map((wf) => (
                    <button
                      key={wf}
                      onClick={() =>
                        onUpdateParams(
                          comp.id,
                          wf === 'sweep'
                            ? {
                                waveform: wf,
                                sweepStartHz: p.sweepStartHz ?? 20,
                                sweepStopHz: p.sweepStopHz ?? 20000,
                                sweepDuration: p.sweepDuration ?? 0.5,
                              }
                            : { waveform: wf }
                        )
                      }
                      className={`py-1 text-xs rounded transition-colors ${
                        wf === 'sweet_child' ? 'col-span-2' : ''
                      } ${
                        wf === 'melody' || wf === 'sweep' || wf === 'sweet_child'
                          ? ''
                          : 'capitalize'
                      } ${
                        (p.waveform ?? 'sine') === wf
                          ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white font-medium shadow-sm'
                          : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                      }`}
                    >
                      {wf === 'melody'
                        ? 'Melody'
                        : wf === 'sweep'
                        ? 'Freq Sweep'
                        : wf === 'sweet_child'
                        ? "Sweet Child O' Mine"
                        : wf}
                    </button>
                  ))}
                </div>
              </div>
              <EngField
                label="Peak Amplitude"
                value={p.voltage ?? 5}
                unit="V"
                min={0}
                max={1000}
                onChange={(v) => onUpdateParams(comp.id, { voltage: v })}
              />
              {(p.waveform ?? 'sine') === 'melody' ? (
                <div className="rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0E14] p-2 space-y-1">
                  <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Pachelbel&apos;s Canon in D (
                    {(() => {
                      const noteDur = getMelodyNoteDuration(simSpeed);
                      return noteDur >= 0.1
                        ? `${noteDur.toFixed(2).replace(/\.?0+$/, '')} s`
                        : `${Math.round(noteDur * 1000)} ms`;
                    })()}{' '}
                    / note)
                  </div>
                  <div className="font-mono text-[10px] leading-relaxed text-cyan-600 dark:text-cyan-400">
                    D5 F#4 A4 D5 · C#5 E4 A4 C#5 · B4 D4 F#4 B4 · A4 C#4 F#4 A4 · G4 B3 D4 G4 · F#4 A3 D4 F#4 · G4 B3 D4 G4 · A4 C#4 E4 A4
                  </div>
                </div>
              ) : (p.waveform ?? 'sine') === 'sweet_child' ? (
                <div className="rounded border border-slate-200/80 dark:border-slate-800 bg-slate-50 dark:bg-[#0B0E14] p-2 space-y-1">
                  <div className="text-[11px] font-medium text-slate-600 dark:text-slate-300">
                    Sweet Child O&apos; Mine · Intro (
                    {(() => {
                      const noteDur = getMelodyNoteDuration(simSpeed);
                      return noteDur >= 0.1
                        ? `${noteDur.toFixed(2).replace(/\.?0+$/, '')} s`
                        : `${Math.round(noteDur * 1000)} ms`;
                    })()}{' '}
                    / note)
                  </div>
                  <div className="font-mono text-[10px] leading-relaxed text-cyan-600 dark:text-cyan-400 space-y-0.5">
                    <div>M1–2: D4 D5 A4 G4 G5 A4 F#5 A4 (×2)</div>
                    <div>M3–4: E4 D5 A4 G4 G5 A4 F#5 A4 (×2)</div>
                    <div>M5–6: G4 D5 A4 G4 G5 A4 F#5 A4 (×2)</div>
                    <div>M7–8: D4 D5 A4 G4 G5 A4 F#5 A4 (×2)</div>
                  </div>
                </div>
              ) : (p.waveform ?? 'sine') === 'sweep' ? (
                <div className="space-y-2.5 rounded border border-cyan-500/25 bg-cyan-500/5 p-2">
                  <div className="text-[10px] leading-snug text-cyan-700 dark:text-cyan-300">
                    Logarithmic AC sweep. View the exact magnitude &amp; phase Bode plot in the Oscilloscope panel below.
                  </div>
                  <EngField
                    label="Start Frequency"
                    value={p.sweepStartHz ?? 20}
                    unit="Hz"
                    min={0.1}
                    max={1e6}
                    onChange={(v) => onUpdateParams(comp.id, { sweepStartHz: v })}
                  />
                  <EngField
                    label="Stop Frequency"
                    value={p.sweepStopHz ?? 20000}
                    unit="Hz"
                    min={1}
                    max={1e7}
                    onChange={(v) => onUpdateParams(comp.id, { sweepStopHz: v })}
                  />
                  <EngField
                    label="Sweep Period"
                    value={p.sweepDuration ?? 0.5}
                    unit="s"
                    min={0.01}
                    max={10}
                    onChange={(v) => onUpdateParams(comp.id, { sweepDuration: v })}
                  />
                </div>
              ) : (
                <EngField
                  label="Frequency"
                  value={p.frequency ?? 60}
                  unit="Hz"
                  min={0.1}
                  max={1e6}
                  onChange={(v) => onUpdateParams(comp.id, { frequency: v })}
                />
              )}
              <EngField
                label="DC Offset"
                value={p.dcOffset ?? 0}
                unit="V"
                min={-500}
                max={500}
                onChange={(v) => onUpdateParams(comp.id, { dcOffset: v })}
              />
              <EngField
                label="Phase"
                value={p.phase ?? 0}
                unit="°"
                min={-360}
                max={360}
                onChange={(v) => onUpdateParams(comp.id, { phase: v })}
              />
              <div>
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-slate-500 dark:text-slate-400">Noise</span>
                  <span className="font-mono text-cyan-600 dark:text-cyan-400 font-semibold">
                    {(p.noisePercent ?? 1).toFixed(1).replace(/\.0$/, '')}%
                  </span>
                </div>
                <input
                  type="range"
                  min={0}
                  max={50}
                  step={0.5}
                  value={p.noisePercent ?? 1}
                  onChange={(e) =>
                    onUpdateParams(comp.id, { noisePercent: parseFloat(e.target.value) })
                  }
                  className="w-full accent-cyan-500"
                />
                <div className="grid grid-cols-4 gap-1 mt-1.5">
                  {[0, 1, 5, 20].map((np) => (
                    <button
                      key={np}
                      onClick={() => onUpdateParams(comp.id, { noisePercent: np })}
                      className={`px-1 py-0.5 text-[10px] font-mono rounded border transition-colors ${
                        (p.noisePercent ?? 1) === np
                          ? 'border-cyan-500 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 font-semibold'
                          : 'border-slate-200 dark:border-slate-800 hover:border-cyan-500 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {np}%
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {comp.type === 'resistor' && (
            <>
              <EngField
                label="Resistance"
                value={p.resistance ?? 1000}
                unit="Ω"
                min={0.01}
                max={1e9}
                onChange={(v) => onUpdateParams(comp.id, { resistance: v })}
              />
              <div>
                <div className="text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
                  Standard Values
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-1">
                  {[10, 100, 330, 470, 1000, 4700, 10000, 100000].map((r) => (
                    <button
                      key={r}
                      onClick={() => onUpdateParams(comp.id, { resistance: r })}
                      className="px-1 py-1 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-800 hover:border-cyan-500 text-slate-700 dark:text-slate-300"
                    >
                      {formatEng(r, 'Ω', 0)}
                    </button>
                  ))}
                </div>
              </div>
            </>
          )}

          {comp.type === 'potentiometer' && (() => {
            const terms = getComponentTerminals(comp);
            const termA = terms[0];
            const termB = terms[1];
            const isVertical = Math.abs(termA.y - termB.y) > Math.abs(termA.x - termB.x);
            // Invert slider mapping so dragging right ALWAYS moves the wiper UP (vertical) or RIGHT (horizontal)
            const invertSlider = isVertical ? termA.y < termB.y : termA.x > termB.x;
            const rawWiper = p.wiper ?? 0.5;
            const sliderVal = invertSlider ? 1 - rawWiper : rawWiper;
            const leftLabel = isVertical
              ? invertSlider
                ? 'Bottom (Pin B)'
                : 'Bottom (Pin A)'
              : invertSlider
              ? 'Left (Pin B)'
              : 'Left (Pin A)';
            const rightLabel = isVertical
              ? invertSlider
                ? 'Top (Pin A)'
                : 'Top (Pin B)'
              : invertSlider
              ? 'Right (Pin A)'
              : 'Right (Pin B)';

            return (
              <>
                <EngField
                  label="Total Resistance"
                  value={p.resistance ?? 10000}
                  unit="Ω"
                  min={1}
                  max={1e8}
                  onChange={(v) => onUpdateParams(comp.id, { resistance: v })}
                />
                <div>
                  <div className="flex items-center justify-between text-[11px] mb-1">
                    <span className="text-slate-500 dark:text-slate-400">Wiper Position</span>
                    <span className="font-mono text-cyan-600 dark:text-cyan-400 font-semibold">
                      {Math.round(sliderVal * 100)}%
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0.01}
                    max={0.99}
                    step={0.01}
                    value={sliderVal}
                    onChange={(e) => {
                      const nextSlider = parseFloat(e.target.value);
                      const nextWiper = invertSlider ? 1 - nextSlider : nextSlider;
                      onUpdateParams(comp.id, { wiper: Math.round(nextWiper * 100) / 100 });
                    }}
                    className="w-full accent-cyan-500"
                  />
                  <div className="flex justify-between text-[10px] font-mono text-slate-400 mt-0.5">
                    <span>{leftLabel}</span>
                    <span>{rightLabel}</span>
                  </div>
                </div>
              </>
            );
          })()}

          {comp.type === 'capacitor' && (
            <>
              <EngField
                label="Capacitance"
                value={p.capacitance ?? 10e-6}
                unit="F"
                min={1e-13}
                max={10}
                onChange={(v) => onUpdateParams(comp.id, { capacitance: v })}
              />
              <div className="grid grid-cols-3 gap-1">
                {[100e-12, 10e-9, 100e-9, 1e-6, 10e-6, 470e-6].map((cVal) => (
                  <button
                    key={cVal}
                    onClick={() => onUpdateParams(comp.id, { capacitance: cVal })}
                    className="px-1.5 py-1 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-800 hover:border-cyan-500 text-slate-700 dark:text-slate-300"
                  >
                    {formatEng(cVal, 'F', 0)}
                  </button>
                ))}
              </div>
            </>
          )}

          {comp.type === 'inductor' && (
            <>
              <EngField
                label="Inductance"
                value={p.inductance ?? 10e-3}
                unit="H"
                min={1e-9}
                max={1000}
                onChange={(v) => onUpdateParams(comp.id, { inductance: v })}
              />
              <div className="grid grid-cols-3 gap-1">
                {[100e-6, 1e-3, 10e-3, 100e-3, 0.5, 1].map((lVal) => (
                  <button
                    key={lVal}
                    onClick={() => onUpdateParams(comp.id, { inductance: lVal })}
                    className="px-1.5 py-1 text-[10px] font-mono rounded border border-slate-200 dark:border-slate-800 hover:border-cyan-500 text-slate-700 dark:text-slate-300"
                  >
                    {formatEng(lVal, 'H', 0)}
                  </button>
                ))}
              </div>
            </>
          )}

          {comp.type === 'transformer' && (
            <>
              <div>
                <div className="flex items-center justify-between text-[11px] mb-1">
                  <span className="text-slate-500 dark:text-slate-400">Turns Ratio (N2 / N1)</span>
                  <span className="font-mono text-cyan-600 dark:text-cyan-400 font-semibold">
                    1 : {(p.turnsRatio ?? 0.5).toFixed(2)}
                  </span>
                </div>
                <input
                  type="range"
                  min={0.05}
                  max={5}
                  step={0.05}
                  value={p.turnsRatio ?? 0.5}
                  onChange={(e) =>
                    onUpdateParams(comp.id, { turnsRatio: parseFloat(e.target.value) })
                  }
                  className="w-full accent-cyan-500"
                />
              </div>
              <EngField
                label="Primary Inductance"
                value={p.primaryInductance ?? 1.0}
                unit="H"
                min={1e-3}
                max={100}
                onChange={(v) => onUpdateParams(comp.id, { primaryInductance: v })}
              />
            </>
          )}

          {comp.type === 'diode' && (
            <EngField
              label="Forward Voltage (Vf)"
              value={p.forwardDrop ?? 0.7}
              unit="V"
              min={0.15}
              max={5}
              onChange={(v) => onUpdateParams(comp.id, { forwardDrop: v })}
            />
          )}

          {comp.type === 'led' && (
            <div>
              <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1.5">
                LED Color (Vf)
              </label>
              <div className="grid grid-cols-1 gap-1">
                {(['red', 'amber', 'green', 'blue', 'white'] as LedColor[]).map((c) => (
                  <button
                    key={c}
                    onClick={() =>
                      onUpdateParams(comp.id, { ledColor: c, forwardDrop: LED_VF_MAP[c] })
                    }
                    className={`flex items-center justify-between px-2.5 py-1.5 text-xs rounded border transition-colors capitalize ${
                      (p.ledColor ?? 'red') === c
                        ? 'border-cyan-500 bg-cyan-500/10 text-slate-900 dark:text-white font-medium'
                        : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                    }`}
                  >
                    <span>{c}</span>
                    <span className="font-mono text-[11px] text-slate-400">
                      {LED_VF_MAP[c].toFixed(1)}V
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}

          {comp.type === 'bulb' && (
            <>
              <EngField
                label="Nominal Voltage"
                value={p.nominalVoltage ?? 6}
                unit="V"
                min={0.5}
                max={240}
                onChange={(v) => onUpdateParams(comp.id, { nominalVoltage: v })}
              />
              <EngField
                label="Rated Power"
                value={p.nominalPower ?? 3}
                unit="W"
                min={0.05}
                max={500}
                onChange={(v) => onUpdateParams(comp.id, { nominalPower: v })}
              />
            </>
          )}

          {comp.type === 'speaker' && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Impedance
                </label>
                <div className="grid grid-cols-3 gap-1">
                  {[4, 8, 16].map((imp) => (
                    <button
                      key={imp}
                      onClick={() => onUpdateParams(comp.id, { impedance: imp })}
                      className={`py-1.5 text-xs font-mono rounded border ${
                        (p.impedance ?? 8) === imp
                          ? 'border-cyan-500 bg-cyan-500/10 text-cyan-600 dark:text-cyan-400 font-semibold'
                          : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
                      }`}
                    >
                      {imp} Ω
                    </button>
                  ))}
                </div>
              </div>
              <EngField
                label="Voice Coil Inductance"
                value={p.inductance ?? 0.5e-3}
                unit="H"
                min={1e-6}
                max={0.1}
                onChange={(v) => onUpdateParams(comp.id, { inductance: v })}
              />
            </>
          )}

          {comp.type === 'switch' && (
            <button
              onClick={() => onUpdateParams(comp.id, { closed: !(p.closed ?? true) })}
              className={`w-full py-2 px-3 rounded text-xs font-semibold flex items-center justify-center gap-2 transition-colors ${
                p.closed ?? true
                  ? 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30'
                  : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-300 dark:border-slate-700'
              }`}
            >
              <Power className="w-3.5 h-3.5" />
              <span>{p.closed ?? true ? 'Switch CLOSED (Click to Open)' : 'Switch OPEN (Click to Close)'}</span>
            </button>
          )}

          {comp.type === 'push_button' && (
            <PushButtonControls
              compId={comp.id}
              normallyClosed={Boolean(p.normallyClosed)}
              closed={p.closed ?? Boolean(p.normallyClosed)}
              onUpdateParams={onUpdateParams}
              onSetMomentaryState={onSetMomentaryState}
            />
          )}

          {(comp.type === 'bjt_npn' || comp.type === 'bjt_pnp') && (
            <>
              <EngField
                label="Current Gain (β / hFE)"
                value={p.beta ?? 150}
                unit=""
                min={5}
                max={1000}
                onChange={(v) => onUpdateParams(comp.id, { beta: v })}
              />
              <EngField
                label="Early Voltage (VA)"
                value={p.earlyVoltage ?? 100}
                unit="V"
                min={10}
                max={500}
                onChange={(v) => onUpdateParams(comp.id, { earlyVoltage: v })}
              />
            </>
          )}

          {(comp.type === 'mosfet_n' || comp.type === 'mosfet_p') && (
            <>
              <EngField
                label="Threshold Voltage (Vth)"
                value={p.vth ?? (comp.type === 'mosfet_n' ? 2.0 : -2.0)}
                unit="V"
                min={-15}
                max={15}
                onChange={(v) => onUpdateParams(comp.id, { vth: v })}
              />
              <EngField
                label="Transconductance (kp)"
                value={p.kp ?? 0.05}
                unit="A/V²"
                min={1e-4}
                max={50}
                onChange={(v) => onUpdateParams(comp.id, { kp: v })}
              />
              <EngField
                label="Channel Modulation (λ)"
                value={p.lambda ?? 0.02}
                unit="1/V"
                min={0}
                max={0.5}
                onChange={(v) => onUpdateParams(comp.id, { lambda: v })}
              />
            </>
          )}

          {comp.type === 'triode' && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Vacuum Tube Model
                </label>
                <select
                  value={p.tubeModel ?? '12AX7'}
                  onChange={(e) => {
                    const model = e.target.value as TubeModelId;
                    if (model === 'custom') {
                      onUpdateParams(comp.id, { tubeModel: 'custom' });
                    } else {
                      const preset = TUBE_PRESETS[model];
                      onUpdateParams(comp.id, {
                        tubeModel: model,
                        mu: preset.mu,
                        korenKp: preset.korenKp,
                        korenKvb: preset.korenKvb,
                        korenKg1: preset.korenKg1,
                        korenEx: preset.korenEx,
                      });
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                >
                  <option value="12AX7">12AX7 (ECC83) High-Mu</option>
                  <option value="12AY7">12AY7 (6072A) Input Triode</option>
                  <option value="6SN7">6SN7 Medium-Mu</option>
                  <option value="6L6">6L6GC Beam Power (Triode)</option>
                  <option value="EL34">EL34 Triode Power</option>
                  <option value="custom">Custom Koren Parameters</option>
                </select>
              </div>
              <EngField
                label="Amplification Factor (μ)"
                value={p.mu ?? 100}
                unit=""
                min={2}
                max={200}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', mu: v })}
              />
              <EngField
                label="Koren Kp"
                value={p.korenKp ?? 600}
                unit=""
                min={10}
                max={3000}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', korenKp: v })}
              />
              <EngField
                label="Koren Kg1"
                value={p.korenKg1 ?? 1060}
                unit=""
                min={50}
                max={5000}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', korenKg1: v })}
              />
            </>
          )}

          {comp.type === 'pentode' && (
            <>
              <div>
                <label className="block text-[11px] font-medium text-slate-500 dark:text-slate-400 mb-1">
                  Pentode / Beam Power Model
                </label>
                <select
                  value={p.tubeModel ?? 'EL34'}
                  onChange={(e) => {
                    const model = e.target.value as TubeModelId;
                    if (model === 'custom') {
                      onUpdateParams(comp.id, { tubeModel: 'custom' });
                    } else if (model in PENTODE_PRESETS) {
                      const preset = PENTODE_PRESETS[model as PentodeModelId];
                      onUpdateParams(comp.id, {
                        tubeModel: model,
                        mu: preset.mu,
                        korenKp: preset.korenKp,
                        korenKvb: preset.korenKvb,
                        korenKg1: preset.korenKg1,
                        korenKg2: preset.korenKg2,
                        korenEx: preset.korenEx,
                      });
                    }
                  }}
                  className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-slate-100 focus:outline-none focus:border-cyan-500"
                >
                  <option value="EL34">EL34 Power Pentode</option>
                  <option value="6L6">6L6GC Beam Power Pentode</option>
                  <option value="EL84">EL84 (6BQ5) Power Pentode</option>
                  <option value="6V6GT">6V6GT Beam Power Pentode</option>
                  <option value="EF86">EF86 Audio Preamp Pentode</option>
                  <option value="custom">Custom Koren Parameters</option>
                </select>
                <div className="mt-1 text-[10px] text-slate-500 dark:text-slate-400">
                  Suppressor grid (G3) is tied internally to cathode (K).
                </div>
              </div>
              <EngField
                label="Screen Mu (μ)"
                value={p.mu ?? 11}
                unit=""
                min={2}
                max={200}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', mu: v })}
              />
              <EngField
                label="Koren Kp"
                value={p.korenKp ?? 60}
                unit=""
                min={5}
                max={3000}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', korenKp: v })}
              />
              <EngField
                label="Koren Kg1 (Plate)"
                value={p.korenKg1 ?? 650}
                unit=""
                min={50}
                max={5000}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', korenKg1: v })}
              />
              <EngField
                label="Koren Kg2 (Screen)"
                value={p.korenKg2 ?? 2700}
                unit=""
                min={50}
                max={20000}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', korenKg2: v })}
              />
              <EngField
                label="Knee Voltage (Kvb)"
                value={p.korenKvb ?? 24}
                unit="V"
                min={1}
                max={500}
                onChange={(v) => onUpdateParams(comp.id, { tubeModel: 'custom', korenKvb: v })}
              />
            </>
          )}

          {comp.type === 'opamp' && (
            <>
              <EngField
                label="Open-Loop Gain (Aol)"
                value={p.openLoopGain ?? 1e5}
                unit=""
                min={10}
                max={1e7}
                onChange={(v) => onUpdateParams(comp.id, { openLoopGain: v })}
              />
              <div className="grid grid-cols-2 gap-1.5">
                <EngField
                  label="Rail V+"
                  value={p.railPos ?? 15}
                  unit="V"
                  min={-1000}
                  max={1000}
                  onChange={(v) => onUpdateParams(comp.id, { railPos: v })}
                />
                <EngField
                  label="Rail V-"
                  value={p.railNeg ?? -15}
                  unit="V"
                  min={-1000}
                  max={1000}
                  onChange={(v) => onUpdateParams(comp.id, { railNeg: v })}
                />
              </div>
              <EngField
                label="Output Impedance (Rout)"
                value={p.outputResistance ?? 50}
                unit="Ω"
                min={1}
                max={1e5}
                onChange={(v) => onUpdateParams(comp.id, { outputResistance: v })}
              />
              <EngField
                label="Input Impedance (Rin)"
                value={p.inputImpedance ?? 1e7}
                unit="Ω"
                min={1e3}
                max={1e11}
                onChange={(v) => onUpdateParams(comp.id, { inputImpedance: v })}
              />
            </>
          )}
        </div>
      </aside>
    );
  }

  // 2. Selected Probe Inspector
  if (selectedKind === 'probe' && selectedProbe) {
    const val = snapshot?.probeValues[selectedProbe.id];
    return (
      <aside className="w-[48vw] max-w-72 lg:w-72 h-full shrink-0 flex flex-col bg-white dark:bg-[#111622] border-l border-slate-200 dark:border-slate-800 p-2.5 sm:p-4 space-y-3 sm:space-y-4 overflow-y-auto overflow-x-hidden">
        <div className="flex items-center justify-between gap-1">
          <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white truncate">
            {selectedProbe.kind === 'voltage' ? 'Voltage Probe' : 'Current Probe'}
          </div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => onDeleteItem('probe', selectedProbe.id)}
              className="p-1.5 rounded text-slate-500 hover:text-rose-500 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Remove Probe"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            {onClose && (
              <button
                onClick={onClose}
                className="lg:hidden p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white"
                aria-label="Close Inspector"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>

        <div>
          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1">
            Channel Label
          </label>
          <input
            type="text"
            value={selectedProbe.label}
            onChange={(e) => onUpdateProbe(selectedProbe.id, { label: e.target.value })}
            className="w-full px-2.5 py-1.5 text-xs bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-900 dark:text-white"
          />
        </div>

        <div>
          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
            Trace Color
          </label>
          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
            {PROBE_COLORS.map((c) => (
              <button
                key={c}
                onClick={() => onUpdateProbe(selectedProbe.id, { color: c })}
                className={`w-6 h-6 rounded-full border-2 transition-transform ${
                  selectedProbe.color === c ? 'scale-110 border-white' : 'border-transparent'
                }`}
                style={{ backgroundColor: c }}
              />
            ))}
          </div>
        </div>

        <div>
          <label className="block text-[11px] text-slate-500 dark:text-slate-400 mb-1.5">
            Oscilloscope Trace
          </label>
          <button
            type="button"
            onClick={() => onUpdateProbe(selectedProbe.id, { visible: !selectedProbe.visible })}
            className={`w-full px-3 py-2 rounded border text-xs font-medium flex items-center justify-center gap-2 transition-colors ${
              selectedProbe.visible
                ? 'border-cyan-500/50 bg-cyan-500/10 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/20'
                : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0E14] text-slate-500 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {selectedProbe.visible ? (
              <>
                <Eye className="w-3.5 h-3.5" />
                <span>Trace Visible</span>
              </>
            ) : (
              <>
                <EyeOff className="w-3.5 h-3.5" />
                <span>Trace Hidden</span>
              </>
            )}
          </button>
        </div>

        {(() => {
          const stats = computeProbeStats(scopeSamples, selectedProbe.id);
          const fmt = selectedProbe.kind === 'voltage' ? formatVoltage : formatCurrent;
          return (
            <div className="bg-slate-50 dark:bg-[#0B0E14] p-3 rounded border border-slate-200 dark:border-slate-800 font-mono space-y-2">
              <div>
                <div className="text-[10px] text-slate-400">Instantaneous Reading</div>
                <div className="text-lg font-semibold mt-0.5" style={{ color: selectedProbe.color }}>
                  {val === undefined ? '—' : fmt(val)}
                </div>
              </div>
              {stats && (
                <div className="grid grid-cols-3 gap-1 pt-2 border-t border-slate-200/70 dark:border-slate-800/80 text-[9px] sm:text-[10px] text-slate-500 dark:text-slate-400">
                  <div className="min-w-0">
                    <div className="text-slate-400">AVG</div>
                    <div className="truncate">{fmt(stats.avg)}</div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-slate-400">RMS</div>
                    <div className="truncate">{fmt(stats.rms)}</div>
                  </div>
                  <div className="min-w-0">
                    <div className="text-slate-400">P-P</div>
                    <div className="truncate">{fmt(stats.vpp)}</div>
                  </div>
                </div>
              )}
            </div>
          );
        })()}
      </aside>
    );
  }

  // 3. Selected Wire Inspector
  if (selectedKind === 'wire' && selectedWireId) {
    return (
      <aside className="w-[48vw] max-w-72 lg:w-72 h-full shrink-0 flex flex-col bg-white dark:bg-[#111622] border-l border-slate-200 dark:border-slate-800 p-2.5 sm:p-4 space-y-3 sm:space-y-4 overflow-x-hidden">
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="text-xs sm:text-sm font-semibold text-slate-900 dark:text-white">Wire Segment</div>
          <div className="flex items-center gap-1">
            <button
              onClick={() => onDeleteItem('wire', selectedWireId)}
              className="px-2.5 py-1 rounded text-xs font-medium bg-rose-500/15 text-rose-500 hover:bg-rose-500/25 flex items-center gap-1.5"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Wire</span>
            </button>
            {onClose && (
              <button
                onClick={onClose}
                className="lg:hidden p-1.5 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white"
                aria-label="Close Inspector"
              >
                <X className="w-4 h-4" />
              </button>
            )}
          </div>
        </div>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Ideal conductor connecting schematic nodes. Press Delete or Backspace to remove this segment.
        </p>
      </aside>
    );
  }

  // 4. Default Overview: Probes & Multimeter Summary
  return (
    <aside className="w-[48vw] max-w-72 lg:w-72 h-full shrink-0 flex flex-col bg-white dark:bg-[#111622] border-l border-slate-200 dark:border-slate-800 overflow-y-auto overflow-x-hidden">
      <div className="p-2.5 sm:p-3.5 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between gap-1">
          <div className="text-xs font-semibold text-slate-900 dark:text-white truncate">
            Probes &amp; Multimeter
          </div>
          {onClose && (
            <button
              onClick={onClose}
              className="lg:hidden p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white shrink-0"
              aria-label="Close Inspector"
            >
              <X className="w-4 h-4" />
            </button>
          )}
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[10px] sm:text-[11px] font-mono text-slate-500 dark:text-slate-400">
          <span>{componentCount} parts</span>
          <span>·</span>
          <span>{wireCount} wires</span>
          <span>·</span>
          <span
            className={
              snapshot?.converged === false ? 'text-amber-500' : 'text-emerald-600 dark:text-emerald-400'
            }
          >
            {snapshot?.converged === false ? '▲ Unstable' : '● Solved'}
          </span>
        </div>
      </div>

      <div className="p-2.5 sm:p-3.5 space-y-2.5 sm:space-y-3 flex-1">
        {probes.length === 0 ? (
          <div className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed bg-slate-50 dark:bg-[#0B0E14] p-3 rounded border border-slate-200/80 dark:border-slate-800">
            Select <span className="font-semibold text-slate-700 dark:text-slate-200">Voltage Probe (P)</span> or{' '}
            <span className="font-semibold text-slate-700 dark:text-slate-200">Current Probe (I)</span> from the left palette and click any wire or component to stream live measurements to the oscilloscope.
          </div>
        ) : (
          probes.map((probe) => {
            const inst = snapshot?.probeValues[probe.id];
            const stats = computeProbeStats(scopeSamples, probe.id);
            const fmt = probe.kind === 'voltage' ? formatVoltage : formatCurrent;

            return (
              <div
                key={probe.id}
                onClick={() => onSelectProbe(probe.id)}
                className="p-2.5 rounded bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 hover:border-slate-300 dark:hover:border-slate-700 cursor-pointer space-y-1.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span
                      className="w-2.5 h-2.5 rounded-full shrink-0"
                      style={{ backgroundColor: probe.color }}
                    />
                    <span className="text-xs font-semibold text-slate-900 dark:text-white truncate">
                      {probe.label}
                    </span>
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onUpdateProbe(probe.id, { visible: !probe.visible });
                      }}
                      className="p-1 text-slate-400 hover:text-slate-700 dark:hover:text-white"
                      title={probe.visible ? 'Hide trace' : 'Show trace'}
                    >
                      {probe.visible ? <Eye className="w-3 h-3" /> : <EyeOff className="w-3 h-3" />}
                    </button>
                    <button
                      onClick={(e) => {
                        e.stopPropagation();
                        onDeleteItem('probe', probe.id);
                      }}
                      className="p-1 text-slate-400 hover:text-rose-500"
                      title="Remove probe"
                    >
                      <Trash2 className="w-3 h-3" />
                    </button>
                  </div>
                </div>

                <div className="font-mono text-base font-semibold" style={{ color: probe.color }}>
                  {inst === undefined ? '—' : fmt(inst)}
                </div>

                {stats && (
                  <div className="grid grid-cols-3 gap-1 pt-1 border-t border-slate-200/70 dark:border-slate-800/80 text-[9px] sm:text-[10px] font-mono text-slate-500 dark:text-slate-400">
                    <div className="min-w-0">
                      <div className="text-slate-400">AVG</div>
                      <div className="truncate">{fmt(stats.avg)}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-slate-400">RMS</div>
                      <div className="truncate">{fmt(stats.rms)}</div>
                    </div>
                    <div className="min-w-0">
                      <div className="text-slate-400">P-P</div>
                      <div className="truncate">{fmt(stats.vpp)}</div>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
};
