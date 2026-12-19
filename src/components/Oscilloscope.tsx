import React, { useEffect, useRef, useState } from 'react';
import { CircuitProbe, ScopeSample } from '../types/circuit';
import { formatCurrent, formatTime, formatVoltage } from '../engine/units';
import { ChevronDown, ChevronUp, Eraser } from 'lucide-react';

interface OscilloscopeProps {
  probes: CircuitProbe[];
  samples: ScopeSample[];
  timeWindowSec: number;
  onChangeTimeWindow: (sec: number) => void;
  onClearSamples: () => void;
}

const TIME_WINDOWS = [
  { label: '10 ms', sec: 0.01 },
  { label: '25 ms', sec: 0.025 },
  { label: '50 ms', sec: 0.05 },
  { label: '100 ms', sec: 0.1 },
  { label: '250 ms', sec: 0.25 },
  { label: '1 s', sec: 1.0 },
  { label: '3 s', sec: 3.0 },
];

const V_RANGES = [0.2, 0.5, 1, 2.5, 5, 10, 15, 30, 60, 150, 300, 500];
const I_RANGES = [0.001, 0.005, 0.01, 0.05, 0.1, 0.5, 1, 5, 10];

function findClosestRange(ranges: number[], target: number): number {
  let best = ranges[0];
  let bestDist = Infinity;
  const safeTarget = Math.max(1e-9, target);
  for (const r of ranges) {
    const d = Math.abs(Math.log(r / safeTarget));
    if (d < bestDist) {
      bestDist = d;
      best = r;
    }
  }
  return best;
}

export const Oscilloscope: React.FC<OscilloscopeProps> = ({
  probes,
  samples,
  timeWindowSec,
  onChangeTimeWindow,
  onClearSamples,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [triggerRising, setTriggerRising] = useState(false);
  const [autoScale, setAutoScale] = useState(true);
  const [manualVRange, setManualVRange] = useState(15);
  const [manualIRange, setManualIRange] = useState(0.05);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const lastAutoVRef = useRef(15);
  const lastAutoIRef = useRef(0.05);

  const visibleProbes = probes.filter((p) => p.visible);
  const hasVisibleVoltage = visibleProbes.some((p) => p.kind === 'voltage');
  const hasVisibleCurrent = visibleProbes.some((p) => p.kind === 'current');

  // Draw crisp 60fps oscilloscope trace on canvas
  useEffect(() => {
    if (collapsed) return;
    const canvas = canvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(100, Math.floor(rect.width));
    const h = Math.max(80, Math.floor(rect.height));

    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    const isDark = document.documentElement.classList.contains('dark');
    ctx.fillStyle = isDark ? '#080B10' : '#F8FAFC';
    ctx.fillRect(0, 0, w, h);

    // Draw graticule (10 x 6 grid)
    ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.1)' : 'rgba(15, 23, 42, 0.08)';
    ctx.lineWidth = 1;
    const cols = 10;
    const rows = 6;
    for (let i = 1; i < cols; i++) {
      const gx = (i / cols) * w;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let j = 1; j < rows; j++) {
      const gy = (j / rows) * h;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }
    // Center zero line
    ctx.strokeStyle = isDark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(15, 23, 42, 0.2)';
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();

    if (samples.length >= 2 && visibleProbes.length > 0) {
      const latestTime = samples[samples.length - 1].time;
      let endTime = latestTime;
      let startTime = endTime - timeWindowSec;

      // Optional rising-edge trigger on first visible probe
      if (triggerRising && visibleProbes[0]) {
        const ch0 = visibleProbes[0].id;
        // Find min/max over at least one full window so slow signals find true midpoint
        let minV = Infinity;
        let maxV = -Infinity;
        const statsCutoff = latestTime - Math.max(timeWindowSec * 1.5, 0.05);
        for (let i = samples.length - 1; i >= 0; i--) {
          if (samples[i].time < statsCutoff && samples.length - i > 200) break;
          const v = samples[i].values[ch0];
          if (v !== undefined) {
            if (v < minV) minV = v;
            if (v > maxV) maxV = v;
          }
        }
        const mid = (minV + maxV) / 2;
        if (maxV - minV > 1e-4) {
          // Find the newest rising crossing at or before (latestTime - timeWindowSec)
          // so the entire [startTime, startTime + timeWindowSec] window is filled with samples.
          const maxTriggerTime = latestTime - timeWindowSec;
          const minTriggerTime = latestTime - timeWindowSec * 2.5;
          for (let i = samples.length - 1; i >= 1; i--) {
            if (samples[i].time < minTriggerTime) break;
            if (samples[i].time > maxTriggerTime) continue;
            const prev = samples[i - 1].values[ch0] ?? 0;
            const cur = samples[i].values[ch0] ?? 0;
            if (prev < mid && cur >= mid) {
              const dt = samples[i].time - samples[i - 1].time;
              const frac = cur !== prev ? (mid - prev) / (cur - prev) : 0;
              startTime = samples[i - 1].time + frac * dt;
              endTime = startTime + timeWindowSec;
              break;
            }
          }
        }
      }

      // Include one bracketing sample outside [startTime, endTime] so traces reach exact left/right edges
      let firstIdx = 0;
      while (firstIdx < samples.length - 1 && samples[firstIdx + 1].time < startTime) {
        firstIdx++;
      }
      let lastIdx = samples.length - 1;
      while (lastIdx > firstIdx && samples[lastIdx - 1].time > endTime) {
        lastIdx--;
      }
      const windowSamples = samples.slice(firstIdx, lastIdx + 1);

      // Compute separate scales for voltage and current channels
      const computeRange = (kind: 'voltage' | 'current') => {
        const kindProbes = visibleProbes.filter((p) => p.kind === kind);
        if (kindProbes.length === 0) return 1;
        let maxAbs = 0;
        for (const s of windowSamples) {
          for (const p of kindProbes) {
            const v = Math.abs(s.values[p.id] ?? 0);
            if (v > maxAbs) maxAbs = v;
          }
        }
        if (!autoScale) {
          return kind === 'voltage' ? manualVRange : manualIRange;
        }
        return Math.max(kind === 'voltage' ? 0.05 : 0.0005, maxAbs * 1.25);
      };

      const vMaxAbs = computeRange('voltage');
      const iMaxAbs = computeRange('current');
      if (autoScale) {
        if (hasVisibleVoltage) lastAutoVRef.current = vMaxAbs;
        if (hasVisibleCurrent) lastAutoIRef.current = iMaxAbs;
      }

      for (const probe of visibleProbes) {
        const scaleAbs = probe.kind === 'voltage' ? vMaxAbs : iMaxAbs;
        ctx.strokeStyle = probe.color;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        let started = false;
        for (const s of windowSamples) {
          const val = s.values[probe.id];
          if (val === undefined || !Number.isFinite(val)) continue;
          const x = ((s.time - startTime) / timeWindowSec) * w;
          const normY = val / scaleAbs;
          const y = h / 2 - normY * (h * 0.44);
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }

      // Scale watermark label in top-left corner of scope
      ctx.fillStyle = isDark ? 'rgba(148, 163, 184, 0.7)' : 'rgba(51, 65, 85, 0.75)';
      ctx.font = '10px "JetBrains Mono", monospace';
      const hasV = visibleProbes.some((p) => p.kind === 'voltage');
      const hasI = visibleProbes.some((p) => p.kind === 'current');
      const scaleParts: string[] = [];
      if (hasV) scaleParts.push(`V: ±${formatVoltage(vMaxAbs)}`);
      if (hasI) scaleParts.push(`I: ±${formatCurrent(iMaxAbs)}`);
      scaleParts.push(`T: ${formatTime(timeWindowSec / 10)}/div`);
      ctx.fillText(scaleParts.join('  |  '), 10, 15);

      // Hover crosshair readout
      if (hoverX !== null && windowSamples.length > 0) {
        const cx = Math.max(0, Math.min(w, hoverX));
        const targetTime = startTime + (cx / w) * timeWindowSec;
        // Find nearest sample
        let nearest = windowSamples[0];
        let bestDt = Math.abs(nearest.time - targetTime);
        for (const s of windowSamples) {
          const d = Math.abs(s.time - targetTime);
          if (d < bestDt) {
            bestDt = d;
            nearest = s;
          }
        }

        ctx.strokeStyle = isDark ? 'rgba(255,255,255,0.35)' : 'rgba(15,23,42,0.35)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, h);
        ctx.stroke();
        ctx.setLineDash([]);

        // Draw dot & readout box
        const lines: string[] = [`t = ${formatTime(nearest.time)}`];
        visibleProbes.forEach((p) => {
          const val = nearest.values[p.id] ?? 0;
          lines.push(
            `${p.label}: ${p.kind === 'voltage' ? formatVoltage(val) : formatCurrent(val)}`
          );
        });
        const boxW = 165;
        const boxH = 12 + lines.length * 14;
        const bx = cx + boxW + 12 > w ? cx - boxW - 8 : cx + 8;
        ctx.fillStyle = isDark ? 'rgba(17, 22, 34, 0.92)' : 'rgba(255, 255, 255, 0.94)';
        ctx.strokeStyle = isDark ? '#334155' : '#CBD5E1';
        ctx.fillRect(bx, 8, boxW, boxH);
        ctx.strokeRect(bx, 8, boxW, boxH);

        lines.forEach((ln, idx) => {
          ctx.fillStyle =
            idx === 0
              ? isDark
                ? '#94A3B8'
                : '#475569'
              : visibleProbes[idx - 1]?.color ?? '#FFFFFF';
          ctx.fillText(ln, bx + 8, 22 + idx * 14);
        });
      }
    } else {
      ctx.fillStyle = isDark ? '#64748B' : '#94A3B8';
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        probes.length === 0
          ? 'Attach Voltage (P) or Current (I) probes on the circuit to view live waveforms'
          : 'Press Run to stream oscilloscope waveforms',
        w / 2,
        h / 2 + 4
      );
    }

    ctx.restore();
  }, [collapsed, samples, visibleProbes, timeWindowSec, triggerRising, autoScale, manualVRange, manualIRange, hoverX, probes.length]);

  return (
    <section className="shrink-0 bg-white dark:bg-[#111622] border-t border-slate-200 dark:border-slate-800 flex flex-col">
      {/* Oscilloscope Header Bar */}
      <div className="h-9 px-2.5 sm:px-3 flex items-center justify-between gap-2 sm:gap-4 border-b border-slate-200/80 dark:border-slate-800/80 select-none">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-cyan-500 whitespace-nowrap shrink-0"
          >
            {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span className={collapsed ? '' : 'hidden sm:inline'}>Oscilloscope</span>
            {!collapsed && <span className="sm:hidden">Scope</span>}
          </button>

          {/* Channel readouts */}
          <div className="flex items-center gap-2.5 sm:gap-3 overflow-x-auto text-xs font-mono min-w-0">
            {probes.map((p) => {
              const latest = samples.length > 0 ? samples[samples.length - 1].values[p.id] : undefined;
              return (
                <span
                  key={p.id}
                  className={`flex items-center gap-1.5 whitespace-nowrap ${
                    p.visible ? 'opacity-100' : 'opacity-40'
                  }`}
                >
                  <span className="w-2 h-2 rounded-full" style={{ backgroundColor: p.color }} />
                  <span className="text-slate-600 dark:text-slate-300">{p.label}:</span>
                  <span style={{ color: p.color }} className="font-semibold">
                    {latest === undefined
                      ? '—'
                      : p.kind === 'voltage'
                      ? formatVoltage(latest)
                      : formatCurrent(latest)}
                  </span>
                </span>
              );
            })}
          </div>
        </div>

        {!collapsed && (
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <select
              value={timeWindowSec}
              onChange={(e) => onChangeTimeWindow(parseFloat(e.target.value))}
              className="px-1.5 sm:px-2 py-0.5 text-[11px] font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-200 focus:outline-none"
              title="Horizontal Time Span"
            >
              {TIME_WINDOWS.map((tw) => (
                <option key={tw.sec} value={tw.sec}>
                  {tw.label}
                </option>
              ))}
            </select>

            <button
              onClick={() => {
                if (autoScale) {
                  if (hasVisibleVoltage) {
                    setManualVRange(findClosestRange(V_RANGES, lastAutoVRef.current));
                  }
                  if (hasVisibleCurrent) {
                    setManualIRange(findClosestRange(I_RANGES, lastAutoIRef.current));
                  }
                  setAutoScale(false);
                } else {
                  setAutoScale(true);
                }
              }}
              className={`px-1.5 sm:px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                autoScale
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
            >
              <span className="hidden sm:inline">Auto-Scale</span>
              <span className="sm:hidden">Auto</span>
            </button>

            <button
              onClick={() => setTriggerRising((t) => !t)}
              className={`inline-flex px-1.5 sm:px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                triggerRising
                  ? 'border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
              title="Toggle Rising-Edge Trigger"
            >
              <span className="hidden sm:inline">{triggerRising ? 'Trig: Edge' : 'Trig: Free'}</span>
              <span className="sm:hidden">{triggerRising ? 'Edge' : 'Free'}</span>
            </button>

            <button
              onClick={onClearSamples}
              className="p-1 text-slate-500 hover:text-slate-900 dark:hover:text-white rounded"
              title="Clear Oscilloscope Buffer"
            >
              <Eraser className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Waveform Canvas */}
      {!collapsed && (
        <div
          ref={wrapRef}
          className="h-32 sm:h-44 w-full relative cursor-crosshair"
          onMouseMove={(e) => {
            const r = wrapRef.current?.getBoundingClientRect();
            if (r) setHoverX(e.clientX - r.left);
          }}
          onMouseLeave={() => setHoverX(null)}
          onWheel={(e) => {
            if (autoScale) return;
            e.preventDefault();
            const dir = e.deltaY > 0 ? 1 : -1;
            if (hasVisibleVoltage || !hasVisibleCurrent) {
              setManualVRange((cur) => {
                const idx = V_RANGES.indexOf(cur);
                const nextIdx = Math.max(0, Math.min(V_RANGES.length - 1, (idx === -1 ? 6 : idx) + dir));
                return V_RANGES[nextIdx];
              });
            }
            if (hasVisibleCurrent) {
              setManualIRange((cur) => {
                const idx = I_RANGES.indexOf(cur);
                const nextIdx = Math.max(0, Math.min(I_RANGES.length - 1, (idx === -1 ? 3 : idx) + dir));
                return I_RANGES[nextIdx];
              });
            }
          }}
        >
          <canvas ref={canvasRef} className="w-full h-full block" />
          {!autoScale && (
            <div
              className="absolute top-1.5 right-2 flex items-center gap-1.5 bg-white/90 dark:bg-[#111622]/90 backdrop-blur border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 shadow-sm"
              onMouseEnter={() => setHoverX(null)}
              onMouseMove={(e) => e.stopPropagation()}
            >
              {(hasVisibleVoltage || !hasVisibleCurrent) && (
                <label className="flex items-center gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>V:</span>
                  <select
                    value={manualVRange}
                    onChange={(e) => setManualVRange(parseFloat(e.target.value))}
                    className="bg-transparent text-cyan-600 dark:text-cyan-400 font-semibold focus:outline-none cursor-pointer"
                    title="Manual Voltage Vertical Range"
                  >
                    {V_RANGES.map((vr) => (
                      <option key={vr} value={vr} className="bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100">
                        ±{formatVoltage(vr)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {hasVisibleCurrent && (
                <label className="flex items-center gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>I:</span>
                  <select
                    value={manualIRange}
                    onChange={(e) => setManualIRange(parseFloat(e.target.value))}
                    className="bg-transparent text-amber-600 dark:text-amber-400 font-semibold focus:outline-none cursor-pointer"
                    title="Manual Current Vertical Range"
                  >
                    {I_RANGES.map((ir) => (
                      <option key={ir} value={ir} className="bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100">
                        ±{formatCurrent(ir)}
                      </option>
                    ))}
                  </select>
                </label>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
};
