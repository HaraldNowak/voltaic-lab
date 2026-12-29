import React, { useEffect, useRef, useState } from 'react';
import { CircuitProbe, ScopeSample } from '../types/circuit';
import { BodeSweepResult } from '../engine/bode';
import { formatCurrent, formatEng, formatTime, formatVoltage } from '../engine/units';
import { ChevronDown, ChevronUp, Eraser } from 'lucide-react';

interface OscilloscopeProps {
  probes: CircuitProbe[];
  samples: ScopeSample[];
  timeWindowSec: number;
  onChangeTimeWindow: (sec: number) => void;
  onClearSamples: () => void;
  bodeResult?: BodeSweepResult | null;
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

const VERTICAL_DIVS = 6;
const VERTICAL_HALF_DIVS = VERTICAL_DIVS / 2;

// Classic 1-2-5 oscilloscope vertical attenuator steps (units per division)
const V_DIV_STEPS = [0.001, 0.002, 0.005, 0.01, 0.02, 0.05, 0.1, 0.2, 0.5, 1, 2, 5, 10, 20, 50, 100, 200];
const I_DIV_STEPS = [
  1e-6, 2e-6, 5e-6,
  1e-5, 2e-5, 5e-5,
  1e-4, 2e-4, 5e-4,
  1e-3, 2e-3, 5e-3,
  0.01, 0.02, 0.05,
  0.1, 0.2, 0.5,
  1, 2, 5,
];

function findAutoDivStep(steps: number[], maxAbs: number): number {
  const neededPerDiv = Math.max(0, maxAbs * 1.08) / VERTICAL_HALF_DIVS;
  for (const s of steps) {
    if (s >= neededPerDiv) return s;
  }
  return steps[steps.length - 1];
}

function findClosestStep(steps: number[], target: number): number {
  let best = steps[0];
  let bestDist = Infinity;
  const safeTarget = Math.max(1e-9, target);
  for (const s of steps) {
    const d = Math.abs(Math.log(s / safeTarget));
    if (d < bestDist) {
      bestDist = d;
      best = s;
    }
  }
  return best;
}

function formatFreqShort(hz: number): string {
  if (hz >= 1e6) return `${(hz / 1e6).toFixed(hz >= 1e7 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (hz >= 1e3) return `${(hz / 1e3).toFixed(hz >= 1e4 ? 0 : 1).replace(/\.0$/, '')}k`;
  if (hz >= 10) return `${Math.round(hz)}`;
  return `${hz.toFixed(1).replace(/\.0$/, '')}`;
}

const BODE_DB_OPTIONS = [-120, -100, -80, -60, -40, -30, -20, -10, 0, 10, 20, 30, 40, 60, 80, 100, 120];

// Vintage cathode ray oscilloscope (CRO) screen palette — medium-dark phosphor gray with glowing light-green graticule
const CRO_BG_CENTER = '#58615F';
const CRO_BG_EDGE = '#3E4544';
const CRO_GRID_LIGHT_GREEN = 'rgba(124, 235, 148, 0.58)';
const CRO_GRID_MINOR_GREEN = 'rgba(124, 235, 148, 0.24)';
const CRO_GRID_CENTER_GREEN = 'rgba(134, 242, 158, 0.85)';
const CRO_TEXT_DARK = '#ECF1EF';
const CRO_TEXT_MUTED = '#CBD5D1';

// Map probe colors to luminous, high-contrast trace tones over the medium-dark gray CRO screen
const CRO_TRACE_COLOR_MAP: Record<string, string> = {
  '#06B6D4': '#22D3EE', // Bright cyan
  '#F59E0B': '#FBBF24', // Warm amber
  '#10B981': '#6EE7B7', // Bright mint-emerald (stands out over softer green grid)
  '#F43F5E': '#FB7185', // Bright rose
  '#8B5CF6': '#C4B5FD', // Soft violet
  '#3B82F6': '#60A5FA', // Bright cobalt-sky
};

function croTraceColor(color: string): string {
  const mapped = CRO_TRACE_COLOR_MAP[color.toUpperCase()];
  if (mapped) return mapped;
  return color;
}

function drawCroBackground(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const grad = ctx.createRadialGradient(w * 0.5, h * 0.5, Math.min(w, h) * 0.1, w * 0.5, h * 0.5, Math.max(w, h) * 0.75);
  grad.addColorStop(0, CRO_BG_CENTER);
  grad.addColorStop(1, CRO_BG_EDGE);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}

// Compute the time-weighted DC component for each probe over [startTime, endTime]
// using a reference-shifted trapezoidal rule so huge DC rails (e.g. 250V tube plates)
// with tiny AC ripple stay accurate with zero floating-point cancellation.
function computeWindowOffsets(
  samples: ScopeSample[],
  visibleProbes: CircuitProbe[],
  timeWindowSec: number,
  startTime?: number,
  endTime?: number
): Record<string, number> {
  const offsets: Record<string, number> = {};
  if (samples.length === 0 || visibleProbes.length === 0) return offsets;

  const latestTime = samples[samples.length - 1].time;
  const effEnd = endTime ?? latestTime;
  const effStart = startTime ?? effEnd - timeWindowSec;

  // Gather window indices once in chronological order
  let firstIdx = samples.length;
  let lastIdx = -1;
  for (let i = samples.length - 1; i >= 0; i--) {
    const t = samples[i].time;
    if (t > effEnd) continue;
    if (t < effStart) break;
    firstIdx = i;
    if (lastIdx === -1) lastIdx = i;
  }
  if (lastIdx === -1 || firstIdx > lastIdx) return offsets;

  for (const p of visibleProbes) {
    let refV: number | null = null;
    let prevT = 0;
    let prevV = 0;
    let weightedDelta = 0;
    let totalDt = 0;
    let fallbackSum = 0;
    let count = 0;

    for (let i = firstIdx; i <= lastIdx; i++) {
      const s = samples[i];
      const v = s.values[p.id];
      if (v === undefined || !Number.isFinite(v)) continue;
      if (refV === null) {
        refV = v;
        prevT = s.time;
        prevV = v;
        fallbackSum = 0;
        count = 1;
        continue;
      }
      const dt = s.time - prevT;
      if (dt > 0) {
        weightedDelta += (0.5 * (prevV + v) - refV) * dt;
        totalDt += dt;
      }
      fallbackSum += v - refV;
      count++;
      prevT = s.time;
      prevV = v;
    }

    if (refV === null) {
      offsets[p.id] = 0;
    } else if (totalDt > 0) {
      offsets[p.id] = refV + weightedDelta / totalDt;
    } else {
      offsets[p.id] = refV + fallbackSum / count;
    }
  }
  return offsets;
}

export const Oscilloscope: React.FC<OscilloscopeProps> = ({
  probes,
  samples,
  timeWindowSec,
  onChangeTimeWindow,
  onClearSamples,
  bodeResult = null,
}) => {
  const [collapsed, setCollapsed] = useState(false);
  const [viewMode, setViewMode] = useState<'time' | 'bode'>('time');
  const [showPhase, setShowPhase] = useState(true);
  const [triggerRising, setTriggerRising] = useState(false);
  const [acCoupling, setAcCoupling] = useState(false);
  const [autoScale, setAutoScale] = useState(true);
  const [manualVDiv, setManualVDiv] = useState(5);
  const [manualIDiv, setManualIDiv] = useState(0.02);
  const [bodeAutoScale, setBodeAutoScale] = useState(true);
  const [manualBodeMinDb, setManualBodeMinDb] = useState(-40);
  const [manualBodeMaxDb, setManualBodeMaxDb] = useState(20);
  const [hoverX, setHoverX] = useState<number | null>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const bodeCanvasRef = useRef<HTMLCanvasElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const lastAutoVDivRef = useRef(5);
  const lastAutoIDivRef = useRef(0.02);
  const lastAutoBodeBoundsRef = useRef({ minDb: -40, maxDb: 20 });
  const prevHasBodeRef = useRef(false);

  const hasBode = bodeResult !== null;

  // Automatically reveal Bode view when Frequency Sweep is enabled on the AC generator
  useEffect(() => {
    if (hasBode && !prevHasBodeRef.current) {
      setViewMode('bode');
      setCollapsed(false);
      setHoverX(null);
    } else if (!hasBode && prevHasBodeRef.current) {
      setViewMode('time');
      setHoverX(null);
    }
    prevHasBodeRef.current = hasBode;
  }, [hasBode]);

  const effectiveMode: 'time' | 'bode' = hasBode ? viewMode : 'time';
  const visibleProbes = probes.filter((p) => p.visible);
  const hasVisibleVoltage = visibleProbes.some((p) => p.kind === 'voltage');
  const hasVisibleCurrent = visibleProbes.some((p) => p.kind === 'current');
  const headerOffsets =
    acCoupling && effectiveMode === 'time'
      ? computeWindowOffsets(samples, probes, timeWindowSec)
      : {};

  // Draw crisp 60fps time-domain oscilloscope trace on canvas
  useEffect(() => {
    if (collapsed || effectiveMode !== 'time') return;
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

    drawCroBackground(ctx, w, h);

    // Draw vintage light-green CRT graticule (10 x 6 grid)
    ctx.strokeStyle = CRO_GRID_LIGHT_GREEN;
    ctx.lineWidth = 1;
    const cols = 10;
    const rows = 6;
    for (let i = 1; i < cols; i++) {
      const gx = Math.round((i / cols) * w) + 0.5;
      ctx.beginPath();
      ctx.moveTo(gx, 0);
      ctx.lineTo(gx, h);
      ctx.stroke();
    }
    for (let j = 1; j < rows; j++) {
      const gy = Math.round((j / rows) * h) + 0.5;
      ctx.beginPath();
      ctx.moveTo(0, gy);
      ctx.lineTo(w, gy);
      ctx.stroke();
    }

    // Center zero horizontal and vertical crosshair lines with classic CRO subdivision ticks
    const midX = Math.round(w / 2) + 0.5;
    const midY = Math.round(h / 2) + 0.5;
    ctx.strokeStyle = CRO_GRID_CENTER_GREEN;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(0, midY);
    ctx.lineTo(w, midY);
    ctx.moveTo(midX, 0);
    ctx.lineTo(midX, h);
    ctx.stroke();

    ctx.lineWidth = 1;
    const tickHalf = 3;
    ctx.beginPath();
    for (let i = 0; i < cols; i++) {
      for (let s = 1; s < 5; s++) {
        const tx = Math.round(((i + s / 5) / cols) * w) + 0.5;
        ctx.moveTo(tx, midY - tickHalf);
        ctx.lineTo(tx, midY + tickHalf);
      }
    }
    for (let j = 0; j < rows; j++) {
      for (let s = 1; s < 5; s++) {
        const ty = Math.round(((j + s / 5) / rows) * h) + 0.5;
        ctx.moveTo(midX - tickHalf, ty);
        ctx.lineTo(midX + tickHalf, ty);
      }
    }
    ctx.stroke();

    if (samples.length >= 2 && visibleProbes.length > 0) {
      const latestTime = samples[samples.length - 1].time;
      let endTime = latestTime;
      let startTime = endTime - timeWindowSec;

      if (triggerRising && visibleProbes[0]) {
        const ch0 = visibleProbes[0].id;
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
        const minTrigSpan = visibleProbes[0].kind === 'current' ? 1e-7 : 1e-4;
        if (maxV - minV > minTrigSpan) {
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

      let firstIdx = 0;
      while (firstIdx < samples.length - 1 && samples[firstIdx + 1].time < startTime) {
        firstIdx++;
      }
      let lastIdx = samples.length - 1;
      while (lastIdx > firstIdx && samples[lastIdx - 1].time > endTime) {
        lastIdx--;
      }
      const windowSamples = samples.slice(firstIdx, lastIdx + 1);

      const dcOffsets: Record<string, number> = acCoupling
        ? computeWindowOffsets(windowSamples, visibleProbes, timeWindowSec, startTime, endTime)
        : {};

      const computePerDiv = (kind: 'voltage' | 'current') => {
        const kindProbes = visibleProbes.filter((p) => p.kind === kind);
        const steps = kind === 'voltage' ? V_DIV_STEPS : I_DIV_STEPS;
        if (kindProbes.length === 0) return 1;
        if (!autoScale) {
          return kind === 'voltage' ? manualVDiv : manualIDiv;
        }
        let maxAbs = 0;
        for (const s of windowSamples) {
          for (const p of kindProbes) {
            const raw = s.values[p.id];
            if (raw === undefined || !Number.isFinite(raw)) continue;
            const v = Math.abs(raw - (dcOffsets[p.id] ?? 0));
            if (v > maxAbs) maxAbs = v;
          }
        }
        const minAbs = kind === 'voltage' ? 0.05 : 1e-6;
        return findAutoDivStep(steps, Math.max(minAbs, maxAbs));
      };

      const vPerDiv = computePerDiv('voltage');
      const iPerDiv = computePerDiv('current');
      if (autoScale) {
        if (hasVisibleVoltage) lastAutoVDivRef.current = vPerDiv;
        if (hasVisibleCurrent) lastAutoIDivRef.current = iPerDiv;
      }

      const pxPerDivY = h / VERTICAL_DIVS;
      for (const probe of visibleProbes) {
        const perDiv = probe.kind === 'voltage' ? vPerDiv : iPerDiv;
        const offset = dcOffsets[probe.id] ?? 0;
        ctx.strokeStyle = croTraceColor(probe.color);
        ctx.lineWidth = 2;
        ctx.beginPath();
        let started = false;
        for (const s of windowSamples) {
          const val = s.values[probe.id];
          if (val === undefined || !Number.isFinite(val)) continue;
          const x = ((s.time - startTime) / timeWindowSec) * w;
          const y = h / 2 - ((val - offset) / perDiv) * pxPerDivY;
          if (!started) {
            ctx.moveTo(x, y);
            started = true;
          } else {
            ctx.lineTo(x, y);
          }
        }
        ctx.stroke();
      }

      ctx.fillStyle = CRO_TEXT_DARK;
      ctx.font = '600 10px "JetBrains Mono", monospace';
      const scaleParts: string[] = [];
      scaleParts.push(acCoupling ? 'AC' : 'DC');
      if (hasVisibleVoltage) scaleParts.push(`${formatVoltage(vPerDiv)}/div`);
      if (hasVisibleCurrent) scaleParts.push(`${formatCurrent(iPerDiv)}/div`);
      scaleParts.push(`${formatTime(timeWindowSec / 10)}/div`);
      const scaleText = scaleParts.join('  |  ');
      const tw = ctx.measureText(scaleText).width;
      ctx.fillStyle = 'rgba(54, 62, 60, 0.8)';
      ctx.fillRect(6, 4, tw + 8, 15);
      ctx.fillStyle = CRO_TEXT_DARK;
      ctx.fillText(scaleText, 10, 15);

      if (hoverX !== null && windowSamples.length > 0) {
        const cx = Math.max(0, Math.min(w, hoverX));
        const targetTime = startTime + (cx / w) * timeWindowSec;
        let nearest = windowSamples[0];
        let bestDt = Math.abs(nearest.time - targetTime);
        for (const s of windowSamples) {
          const d = Math.abs(s.time - targetTime);
          if (d < bestDt) {
            bestDt = d;
            nearest = s;
          }
        }

        ctx.strokeStyle = 'rgba(236, 241, 239, 0.55)';
        ctx.lineWidth = 1;
        ctx.setLineDash([3, 3]);
        ctx.beginPath();
        ctx.moveTo(cx, 0);
        ctx.lineTo(cx, h);
        ctx.stroke();
        ctx.setLineDash([]);

        const lines: string[] = [`t = ${formatTime(nearest.time)}${acCoupling ? ' (AC)' : ''}`];
        visibleProbes.forEach((p) => {
          const raw = nearest.values[p.id] ?? 0;
          const offset = dcOffsets[p.id] ?? 0;
          const coupled = raw - offset;
          const fmt = p.kind === 'voltage' ? formatVoltage : formatCurrent;
          const dcNote =
            acCoupling && Math.abs(offset) > (p.kind === 'voltage' ? 1e-3 : 1e-7)
              ? ` (DC ${fmt(offset)})`
              : '';
          lines.push(`${p.label}: ${fmt(coupled)}${dcNote}`);
        });
        ctx.font = '10px "JetBrains Mono", monospace';
        let maxLineW = 0;
        for (const ln of lines) maxLineW = Math.max(maxLineW, ctx.measureText(ln).width);
        const boxW = Math.min(w - 16, Math.max(140, maxLineW + 16));
        const boxH = 12 + lines.length * 14;
        const bx = cx + boxW + 12 > w ? Math.max(4, cx - boxW - 8) : cx + 8;
        ctx.fillStyle = 'rgba(42, 48, 47, 0.94)';
        ctx.strokeStyle = 'rgba(124, 235, 148, 0.6)';
        ctx.fillRect(bx, 8, boxW, boxH);
        ctx.strokeRect(bx, 8, boxW, boxH);

        lines.forEach((ln, idx) => {
          ctx.fillStyle =
            idx === 0
              ? CRO_TEXT_MUTED
              : croTraceColor(visibleProbes[idx - 1]?.color ?? CRO_TEXT_DARK);
          ctx.fillText(ln, bx + 8, 22 + idx * 14);
        });
      }
    } else {
      const idleMsg =
        probes.length === 0
          ? 'Attach Voltage (P) or Current (I) probes on the circuit to view live waveforms'
          : 'Press Run to stream oscilloscope waveforms';
      ctx.font = '11px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'left';
      const maxTextW = Math.max(80, w - 28);
      const measuredW = Math.min(maxTextW, ctx.measureText(idleMsg).width);
      ctx.fillStyle = 'rgba(54, 62, 60, 0.8)';
      ctx.fillRect(8, h - 25, measuredW + 12, 19);
      ctx.fillStyle = CRO_TEXT_MUTED;
      ctx.fillText(idleMsg, 14, h - 12, maxTextW);
    }

    ctx.restore();
  }, [
    collapsed,
    effectiveMode,
    samples,
    visibleProbes,
    hasVisibleVoltage,
    hasVisibleCurrent,
    timeWindowSec,
    triggerRising,
    acCoupling,
    autoScale,
    manualVDiv,
    manualIDiv,
    hoverX,
    probes.length,
  ]);

  // Draw exact small-signal AC Bode Plot (Magnitude dB + optional Phase °)
  useEffect(() => {
    if (collapsed || effectiveMode !== 'bode' || !bodeResult) return;
    const canvas = bodeCanvasRef.current;
    const wrap = wrapRef.current;
    if (!canvas || !wrap) return;

    const rect = wrap.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(120, Math.floor(rect.width));
    const h = Math.max(100, Math.floor(rect.height));

    if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
      canvas.width = w * dpr;
      canvas.height = h * dpr;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    ctx.save();
    ctx.scale(dpr, dpr);

    drawCroBackground(ctx, w, h);

    const activeTraces = bodeResult.traces.filter((t) => t.points.length >= 2);
    if (bodeResult.error || activeTraces.length === 0) {
      ctx.fillStyle = CRO_TEXT_MUTED;
      ctx.font = '12px "Plus Jakarta Sans", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(
        bodeResult.error ?? 'Attach a Voltage Probe (P) on the output node to display the Bode plot.',
        w / 2,
        h / 2 + 4
      );
      ctx.restore();
      return;
    }

    const padL = 44;
    const padR = showPhase ? 44 : 14;
    const padT = 14;
    const padB = 22;
    const pw = Math.max(40, w - padL - padR);
    const ph = Math.max(40, h - padT - padB);

    const logMin = Math.log10(bodeResult.startHz);
    const logMax = Math.log10(bodeResult.stopHz);
    const xOfFreq = (f: number) =>
      padL + ((Math.log10(Math.max(bodeResult.startHz, f)) - logMin) / Math.max(1e-6, logMax - logMin)) * pw;

    // Determine Magnitude dB bounds cleanly snapped to 10/20 dB steps
    let rawMinDb = Infinity;
    let rawMaxDb = -Infinity;
    let rawMinPh = Infinity;
    let rawMaxPh = -Infinity;

    for (const tr of activeTraces) {
      for (const pt of tr.points) {
        const clampedDb = Math.max(-120, Math.min(120, pt.magDb));
        if (clampedDb < rawMinDb) rawMinDb = clampedDb;
        if (clampedDb > rawMaxDb) rawMaxDb = clampedDb;
        if (pt.phaseDeg < rawMinPh) rawMinPh = pt.phaseDeg;
        if (pt.phaseDeg > rawMaxPh) rawMaxPh = pt.phaseDeg;
      }
    }

    if (!Number.isFinite(rawMinDb) || !Number.isFinite(rawMaxDb)) {
      rawMinDb = -40;
      rawMaxDb = 20;
    }
    const autoSpan = Math.max(12, rawMaxDb - rawMinDb);
    const autoStep = autoSpan > 80 ? 20 : autoSpan > 40 ? 10 : autoSpan > 20 ? 10 : 5;
    let autoMinDb = Math.floor((rawMinDb - autoStep * 0.4) / autoStep) * autoStep;
    let autoMaxDb = Math.ceil((rawMaxDb + autoStep * 0.4) / autoStep) * autoStep;
    if (autoMaxDb - autoMinDb < autoStep * 2) {
      autoMinDb -= autoStep;
      autoMaxDb += autoStep;
    }
    // Keep soft floor at -80 dB unless signal has active dynamic range below
    if (rawMaxDb > -20 && autoMinDb < -80 && rawMinDb < -60) {
      autoMinDb = -80;
    }
    lastAutoBodeBoundsRef.current = { minDb: autoMinDb, maxDb: autoMaxDb };

    let minDb = autoMinDb;
    let maxDb = autoMaxDb;
    let dbStep = autoStep;
    if (!bodeAutoScale) {
      minDb = Math.min(manualBodeMinDb, manualBodeMaxDb - 10);
      maxDb = Math.max(manualBodeMaxDb, minDb + 10);
      const span = maxDb - minDb;
      dbStep = span > 120 ? 40 : span > 80 ? 20 : span > 20 ? 10 : 5;
    }

    const yOfDb = (db: number) =>
      padT + (1 - (Math.max(minDb, Math.min(maxDb, db)) - minDb) / Math.max(1e-6, maxDb - minDb)) * ph;

    // Phase bounds snapped to 90° ticks (at least -180..+180)
    let minPh = Math.min(-180, Math.floor((rawMinPh - 15) / 90) * 90);
    let maxPh = Math.max(180, Math.ceil((rawMaxPh + 15) / 90) * 90);
    if (maxPh - minPh > 720) {
      minPh = Math.floor(rawMinPh / 180) * 180;
      maxPh = Math.ceil(rawMaxPh / 180) * 180;
    }
    const phStep = maxPh - minPh > 360 ? 180 : 90;
    const yOfPh = (deg: number) =>
      padT + (1 - (Math.max(minPh, Math.min(maxPh, deg)) - minPh) / Math.max(1e-6, maxPh - minPh)) * ph;

    // Plot area border
    ctx.strokeStyle = CRO_GRID_CENTER_GREEN;
    ctx.lineWidth = 1;
    ctx.strokeRect(padL, padT, pw, ph);

    // Log-decade vertical grid lines & frequency labels
    ctx.font = '10px "JetBrains Mono", monospace';
    ctx.textAlign = 'center';
    const startDec = Math.floor(logMin);
    const endDec = Math.ceil(logMax);
    for (let dec = startDec; dec <= endDec; dec++) {
      const base = Math.pow(10, dec);
      // Minor ticks (2..9)
      ctx.strokeStyle = CRO_GRID_MINOR_GREEN;
      for (let m = 2; m <= 9; m++) {
        const f = base * m;
        if (f <= bodeResult.startHz || f >= bodeResult.stopHz) continue;
        const gx = xOfFreq(f);
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + ph);
        ctx.stroke();
      }
      // Major decade line
      if (base >= bodeResult.startHz * 0.999 && base <= bodeResult.stopHz * 1.001) {
        const gx = xOfFreq(base);
        ctx.strokeStyle = CRO_GRID_LIGHT_GREEN;
        ctx.beginPath();
        ctx.moveTo(gx, padT);
        ctx.lineTo(gx, padT + ph);
        ctx.stroke();
        ctx.fillStyle = CRO_TEXT_DARK;
        ctx.fillText(formatFreqShort(base), gx, padT + ph + 13);
      }
    }
    // Edge labels if start/stop aren't exact decades
    ctx.fillStyle = CRO_TEXT_MUTED;
    ctx.textAlign = 'left';
    if (Math.abs(logMin - Math.round(logMin)) > 0.12) {
      ctx.fillText(`${formatFreqShort(bodeResult.startHz)}Hz`, padL, padT + ph + 13);
    }
    ctx.textAlign = 'right';
    if (Math.abs(logMax - Math.round(logMax)) > 0.12) {
      ctx.fillText(`${formatFreqShort(bodeResult.stopHz)}Hz`, padL + pw, padT + ph + 13);
    }

    // Horizontal Magnitude dB grid lines & left axis labels
    ctx.textAlign = 'right';
    for (let db = minDb; db <= maxDb + 1e-6; db += dbStep) {
      const gy = yOfDb(db);
      const isZero = Math.abs(db) < 1e-6;
      ctx.strokeStyle = isZero ? CRO_GRID_CENTER_GREEN : CRO_GRID_LIGHT_GREEN;
      ctx.lineWidth = isZero ? 1.4 : 1;
      ctx.beginPath();
      ctx.moveTo(padL, gy);
      ctx.lineTo(padL + pw, gy);
      ctx.stroke();
      ctx.lineWidth = 1;

      ctx.fillStyle = isZero ? '#86EFAC' : CRO_TEXT_DARK;
      ctx.fillText(`${db > 0 ? '+' : ''}${db}`, padL - 5, gy + 3);
    }
    // Axis unit tag
    ctx.fillStyle = CRO_TEXT_MUTED;
    ctx.fillText('dB', padL - 5, padT - 3);

    // Right axis Phase labels
    if (showPhase) {
      ctx.textAlign = 'left';
      for (let deg = minPh; deg <= maxPh + 1e-6; deg += phStep) {
        const gy = yOfPh(deg);
        ctx.fillStyle = CRO_TEXT_MUTED;
        ctx.fillText(`${deg}°`, padL + pw + 5, gy + 3);
      }
      ctx.fillStyle = CRO_TEXT_MUTED;
      ctx.fillText('Phase', padL + pw + 2, padT - 3);
    }

    // Clip curves to plot box
    ctx.save();
    ctx.beginPath();
    ctx.rect(padL, padT, pw, ph);
    ctx.clip();

    // Draw dashed Phase traces first (behind Magnitude)
    if (showPhase) {
      ctx.setLineDash([4, 3]);
      ctx.lineWidth = 1.25;
      for (const tr of activeTraces) {
        ctx.strokeStyle = croTraceColor(tr.color);
        ctx.globalAlpha = 0.65;
        ctx.beginPath();
        tr.points.forEach((pt, idx) => {
          const x = xOfFreq(pt.freqHz);
          const y = yOfPh(pt.phaseDeg);
          if (idx === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        });
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }

    // Draw solid Magnitude traces
    ctx.lineWidth = 2;
    for (const tr of activeTraces) {
      ctx.strokeStyle = croTraceColor(tr.color);
      ctx.beginPath();
      tr.points.forEach((pt, idx) => {
        const x = xOfFreq(pt.freqHz);
        const y = yOfDb(pt.magDb);
        if (idx === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      });
      ctx.stroke();
    }

    // Mark -3 dB bandwidth cutoff points on primary summary trace
    if (bodeResult.summary) {
      const targetDb = bodeResult.summary.peakGainDb - 3;
      const summaryTrace = activeTraces.find((t) => t.probeId === bodeResult.summary?.probeId);
      const markerColor = croTraceColor(summaryTrace?.color ?? '#0369A1');
      const cutoffs = [bodeResult.summary.lowCutoffHz, bodeResult.summary.highCutoffHz];
      for (const cf of cutoffs) {
        if (cf === null) continue;
        const mx = xOfFreq(cf);
        const my = yOfDb(targetDb);
        ctx.strokeStyle = markerColor;
        ctx.globalAlpha = 0.55;
        ctx.setLineDash([2, 2]);
        ctx.beginPath();
        ctx.moveTo(mx, padT);
        ctx.lineTo(mx, padT + ph);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.fillStyle = markerColor;
        ctx.beginPath();
        ctx.arc(mx, my, 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    ctx.restore();

    // Hover crosshair readout
    if (hoverX !== null && hoverX >= padL && hoverX <= padL + pw) {
      const frac = (hoverX - padL) / pw;
      const targetLogF = logMin + frac * (logMax - logMin);
      const targetF = Math.pow(10, targetLogF);

      let nearestIdx = 0;
      let bestDist = Infinity;
      const refPts = activeTraces[0].points;
      for (let i = 0; i < refPts.length; i++) {
        const d = Math.abs(Math.log10(refPts[i].freqHz) - targetLogF);
        if (d < bestDist) {
          bestDist = d;
          nearestIdx = i;
        }
      }
      const snappedF = refPts[nearestIdx]?.freqHz ?? targetF;
      const cx = xOfFreq(snappedF);

      ctx.strokeStyle = 'rgba(236, 241, 239, 0.55)';
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(cx, padT);
      ctx.lineTo(cx, padT + ph);
      ctx.stroke();
      ctx.setLineDash([]);

      // Draw marker dots
      activeTraces.forEach((tr) => {
        const pt = tr.points[nearestIdx];
        if (!pt) return;
        ctx.fillStyle = croTraceColor(tr.color);
        ctx.beginPath();
        ctx.arc(cx, yOfDb(pt.magDb), 3.5, 0, Math.PI * 2);
        ctx.fill();
        if (showPhase) {
          ctx.beginPath();
          ctx.arc(cx, yOfPh(pt.phaseDeg), 2.5, 0, Math.PI * 2);
          ctx.fill();
        }
      });

      const lines: Array<{ text: string; color: string }> = [
        {
          text: `f = ${formatEng(snappedF, 'Hz', 1)}`,
          color: CRO_TEXT_DARK,
        },
      ];
      activeTraces.forEach((tr) => {
        const pt = tr.points[nearestIdx];
        if (!pt) return;
        const dbStr = `${pt.magDb >= 0 ? '+' : ''}${pt.magDb.toFixed(1)} dB`;
        const gainStr = pt.gainLin >= 0.01 ? `${pt.gainLin.toFixed(pt.gainLin >= 10 ? 1 : 2)}×` : `${(pt.gainLin * 1000).toFixed(1)}m×`;
        lines.push({
          text: `${tr.label}: ${dbStr} (${gainStr}) · ${pt.phaseDeg.toFixed(0)}°`,
          color: croTraceColor(tr.color),
        });
      });

      ctx.font = '10px "JetBrains Mono", monospace';
      let maxLineW = 0;
      for (const ln of lines) {
        maxLineW = Math.max(maxLineW, ctx.measureText(ln.text).width);
      }
      const boxW = Math.min(w - 16, maxLineW + 16);
      const boxH = 10 + lines.length * 14;
      const bx = cx + boxW + 12 > padL + pw ? Math.max(padL + 4, cx - boxW - 8) : cx + 8;
      const by = padT + 4;

      ctx.fillStyle = 'rgba(42, 48, 47, 0.94)';
      ctx.strokeStyle = 'rgba(124, 235, 148, 0.6)';
      ctx.fillRect(bx, by, boxW, boxH);
      ctx.strokeRect(bx, by, boxW, boxH);

      ctx.textAlign = 'left';
      lines.forEach((ln, idx) => {
        ctx.fillStyle = ln.color;
        ctx.fillText(ln.text, bx + 8, by + 13 + idx * 14);
      });
    }

    ctx.restore();
  }, [collapsed, effectiveMode, bodeResult, showPhase, hoverX, bodeAutoScale, manualBodeMinDb, manualBodeMaxDb]);

  return (
    <section className="shrink-0 bg-white dark:bg-[#111622] border-t border-slate-200 dark:border-slate-800 flex flex-col">
      {/* Oscilloscope / Bode Header Bar */}
      <div className="h-9 px-2.5 sm:px-3 flex items-center justify-between gap-2 sm:gap-3 border-b border-slate-200/80 dark:border-slate-800/80 select-none">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0">
          <button
            onClick={() => setCollapsed((c) => !c)}
            className="flex items-center gap-1.5 text-xs font-semibold text-slate-800 dark:text-slate-100 hover:text-cyan-500 whitespace-nowrap shrink-0"
          >
            {collapsed ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
            <span className={collapsed ? '' : 'hidden sm:inline'}>
              {effectiveMode === 'bode' ? 'Bode Plot' : 'Oscilloscope'}
            </span>
            {!collapsed && (
              <span className="sm:hidden">{effectiveMode === 'bode' ? 'Bode' : 'Scope'}</span>
            )}
          </button>

          {hasBode && !collapsed && (
            <div className="flex items-center bg-slate-100 dark:bg-[#0B0E14] rounded p-0.5 border border-slate-200/80 dark:border-slate-800 shrink-0">
              <button
                onClick={() => {
                  setViewMode('time');
                  setHoverX(null);
                }}
                className={`px-1.5 py-0.5 text-[10px] font-medium rounded transition-colors ${
                  effectiveMode === 'time'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Time
              </button>
              <button
                onClick={() => {
                  setViewMode('bode');
                  setHoverX(null);
                }}
                className={`px-1.5 py-0.5 text-[10px] font-medium rounded transition-colors ${
                  effectiveMode === 'bode'
                    ? 'bg-cyan-500 text-slate-950 font-semibold shadow-sm'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                Bode
              </button>
            </div>
          )}

          {/* Channel readouts or Bode bandwidth summary */}
          {effectiveMode === 'bode' && bodeResult?.summary ? (
            <div className="flex items-center gap-2.5 sm:gap-3 overflow-x-auto text-[11px] font-mono min-w-0 text-slate-600 dark:text-slate-300">
              <span className="whitespace-nowrap">
                <span className="text-slate-400">Peak </span>
                <span className="text-cyan-600 dark:text-cyan-400 font-semibold">
                  {bodeResult.summary.peakGainDb >= 0 ? '+' : ''}
                  {bodeResult.summary.peakGainDb.toFixed(1)} dB
                </span>
                <span className="text-slate-400 hidden sm:inline">
                  {' '}@ {formatEng(bodeResult.summary.peakFreqHz, 'Hz', 0)}
                </span>
              </span>
              {(bodeResult.summary.lowCutoffHz !== null || bodeResult.summary.highCutoffHz !== null) && (
                <span className="whitespace-nowrap hidden md:inline">
                  <span className="text-slate-400">-3dB: </span>
                  <span className="font-semibold">
                    {bodeResult.summary.lowCutoffHz !== null
                      ? formatEng(bodeResult.summary.lowCutoffHz, 'Hz', 0)
                      : `<${formatFreqShort(bodeResult.startHz)}Hz`}
                    {' – '}
                    {bodeResult.summary.highCutoffHz !== null
                      ? formatEng(bodeResult.summary.highCutoffHz, 'Hz', 0)
                      : `>${formatFreqShort(bodeResult.stopHz)}Hz`}
                  </span>
                </span>
              )}
              {!bodeResult.dcConverged && (
                <span className="text-amber-500 whitespace-nowrap">DC bias approx.</span>
              )}
            </div>
          ) : (
            <div className="flex items-center gap-2.5 sm:gap-3 overflow-x-auto text-xs font-mono min-w-0">
              {probes.map((p) => {
                const rawLatest = samples.length > 0 ? samples[samples.length - 1].values[p.id] : undefined;
                const latest =
                  rawLatest === undefined
                    ? undefined
                    : acCoupling
                    ? rawLatest - (headerOffsets[p.id] ?? 0)
                    : rawLatest;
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
          )}
        </div>

        {!collapsed && effectiveMode === 'bode' ? (
          <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
            <span className="hidden sm:inline font-mono text-[10px] text-slate-500 dark:text-slate-400">
              {formatFreqShort(bodeResult!.startHz)}Hz–{formatFreqShort(bodeResult!.stopHz)}Hz
            </span>
            <button
              onClick={() => {
                if (bodeAutoScale) {
                  setManualBodeMinDb(lastAutoBodeBoundsRef.current.minDb);
                  setManualBodeMaxDb(lastAutoBodeBoundsRef.current.maxDb);
                  setBodeAutoScale(false);
                } else {
                  setBodeAutoScale(true);
                }
              }}
              className={`px-1.5 sm:px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                bodeAutoScale
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
              title="Toggle Bode magnitude auto-scale"
            >
              <span className="hidden sm:inline">Auto-Scale</span>
              <span className="sm:hidden">Auto</span>
            </button>
            <button
              onClick={() => setShowPhase((s) => !s)}
              className={`px-1.5 sm:px-2 py-0.5 text-[11px] font-medium rounded border transition-colors whitespace-nowrap ${
                showPhase
                  ? 'border-cyan-500/40 bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-500'
              }`}
              title="Toggle dashed phase (°) overlay"
            >
              Phase
            </button>
          </div>
        ) : !collapsed ? (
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

            <div
              className="flex items-center bg-slate-100 dark:bg-[#0B0E14] rounded p-0.5 border border-slate-200 dark:border-slate-800 shrink-0"
              role="group"
              aria-label="Input coupling"
              title="Switch oscilloscope input coupling between DC and AC (blocks DC component)"
            >
              <button
                type="button"
                onClick={() => setAcCoupling(false)}
                aria-pressed={!acCoupling}
                className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded transition-colors leading-none ${
                  !acCoupling
                    ? 'bg-white dark:bg-slate-700 text-slate-900 dark:text-white shadow-sm'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                DC
              </button>
              <button
                type="button"
                onClick={() => setAcCoupling(true)}
                aria-pressed={acCoupling}
                className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold rounded transition-colors leading-none ${
                  acCoupling
                    ? 'bg-emerald-500 text-slate-950 shadow-sm'
                    : 'text-slate-500 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                AC
              </button>
            </div>

            <button
              onClick={() => {
                if (autoScale) {
                  if (hasVisibleVoltage) {
                    setManualVDiv(findClosestStep(V_DIV_STEPS, lastAutoVDivRef.current));
                  }
                  if (hasVisibleCurrent) {
                    setManualIDiv(findClosestStep(I_DIV_STEPS, lastAutoIDivRef.current));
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
        ) : null}
      </div>

      {/* Waveform / Bode Canvas */}
      {!collapsed && (
        <div
          ref={wrapRef}
          className="h-32 sm:h-44 w-full relative cursor-crosshair border-t border-slate-400/50 dark:border-slate-700/80 shadow-inner"
          onMouseMove={(e) => {
            const r = wrapRef.current?.getBoundingClientRect();
            if (r) setHoverX(e.clientX - r.left);
          }}
          onMouseLeave={() => setHoverX(null)}
          onWheel={(e) => {
            if (effectiveMode === 'bode') {
              if (bodeAutoScale) return;
              e.preventDefault();
              const delta = e.deltaY > 0 ? 10 : -10;
              const nextMin = Math.max(-120, manualBodeMinDb - delta);
              const nextMax = Math.min(120, manualBodeMaxDb + delta);
              if (nextMax - nextMin < 10) return;
              setManualBodeMinDb(nextMin);
              setManualBodeMaxDb(nextMax);
              return;
            }
            if (autoScale) return;
            e.preventDefault();
            const dir = e.deltaY > 0 ? 1 : -1;
            if (hasVisibleVoltage || !hasVisibleCurrent) {
              setManualVDiv((cur) => {
                const idx = V_DIV_STEPS.indexOf(cur);
                const nextIdx = Math.max(0, Math.min(V_DIV_STEPS.length - 1, (idx === -1 ? 11 : idx) + dir));
                return V_DIV_STEPS[nextIdx];
              });
            }
            if (hasVisibleCurrent) {
              setManualIDiv((cur) => {
                const idx = I_DIV_STEPS.indexOf(cur);
                const nextIdx = Math.max(0, Math.min(I_DIV_STEPS.length - 1, (idx === -1 ? 13 : idx) + dir));
                return I_DIV_STEPS[nextIdx];
              });
            }
          }}
        >
          {effectiveMode === 'bode' ? (
            <canvas ref={bodeCanvasRef} className="w-full h-full block" />
          ) : (
            <canvas ref={canvasRef} className="w-full h-full block" />
          )}

          {effectiveMode === 'bode' && !bodeAutoScale && (
            <div
              className="absolute top-1.5 right-2 flex items-center gap-1.5 bg-white/90 dark:bg-[#111622]/90 backdrop-blur border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 shadow-sm"
              onMouseEnter={() => setHoverX(null)}
              onMouseMove={(e) => e.stopPropagation()}
            >
              <label className="flex items-center gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                <span>dB:</span>
                <select
                  value={manualBodeMinDb}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    setManualBodeMinDb(Math.min(v, manualBodeMaxDb - 10));
                  }}
                  className="bg-transparent text-cyan-600 dark:text-cyan-400 font-semibold focus:outline-none cursor-pointer"
                  title="Minimum Magnitude (dB)"
                >
                  {BODE_DB_OPTIONS.filter((db) => db <= manualBodeMaxDb - 10).map((db) => (
                    <option key={db} value={db} className="bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100">
                      {db > 0 ? `+${db}` : db}
                    </option>
                  ))}
                </select>
                <span>to</span>
                <select
                  value={manualBodeMaxDb}
                  onChange={(e) => {
                    const v = parseInt(e.target.value, 10);
                    setManualBodeMaxDb(Math.max(v, manualBodeMinDb + 10));
                  }}
                  className="bg-transparent text-cyan-600 dark:text-cyan-400 font-semibold focus:outline-none cursor-pointer"
                  title="Maximum Magnitude (dB)"
                >
                  {BODE_DB_OPTIONS.filter((db) => db >= manualBodeMinDb + 10).map((db) => (
                    <option key={db} value={db} className="bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100">
                      {db > 0 ? `+${db}` : db}
                    </option>
                  ))}
                </select>
              </label>
            </div>
          )}

          {effectiveMode === 'time' && !autoScale && (
            <div
              className="absolute top-1.5 right-2 flex items-center gap-1.5 bg-white/90 dark:bg-[#111622]/90 backdrop-blur border border-slate-200 dark:border-slate-700 rounded px-1.5 py-0.5 shadow-sm"
              onMouseEnter={() => setHoverX(null)}
              onMouseMove={(e) => e.stopPropagation()}
            >
              {(hasVisibleVoltage || !hasVisibleCurrent) && (
                <label className="flex items-center gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>V/div:</span>
                  <select
                    value={manualVDiv}
                    onChange={(e) => setManualVDiv(parseFloat(e.target.value))}
                    className="bg-transparent text-cyan-600 dark:text-cyan-400 font-semibold focus:outline-none cursor-pointer"
                    title="Manual Voltage per Division"
                  >
                    {V_DIV_STEPS.map((vd) => (
                      <option key={vd} value={vd} className="bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100">
                        {formatVoltage(vd)}/div
                      </option>
                    ))}
                  </select>
                </label>
              )}
              {hasVisibleCurrent && (
                <label className="flex items-center gap-1 text-[10px] font-mono text-slate-500 dark:text-slate-400">
                  <span>I/div:</span>
                  <select
                    value={manualIDiv}
                    onChange={(e) => setManualIDiv(parseFloat(e.target.value))}
                    className="bg-transparent text-amber-600 dark:text-amber-400 font-semibold focus:outline-none cursor-pointer"
                    title="Manual Current per Division"
                  >
                    {I_DIV_STEPS.map((id) => (
                      <option key={id} value={id} className="bg-white dark:bg-[#111622] text-slate-900 dark:text-slate-100">
                        {formatCurrent(id)}/div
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
