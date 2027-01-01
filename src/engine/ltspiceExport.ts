import {
  CircuitComponent,
  CircuitDocument,
  CircuitProbe,
  CircuitWire,
  WaveformType,
} from '../types/circuit';
import { getComponentTerminals, LED_VF_MAP } from './components';
import { buildNetlist } from './solver';

const ASC_SCALE = 2; // Voltaic 20px grid -> LTspice 40px (160px per component span, 1/4th of previous length)

type LtOrient = 'R0' | 'R90' | 'R180' | 'R270' | 'M0' | 'M90' | 'M180' | 'M270';

interface Point {
  x: number;
  y: number;
}

function sanitizeSpiceName(raw: string, fallback = 'N'): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (!cleaned) return fallback;
  return /^[A-Za-z_]/.test(cleaned) ? cleaned : `${fallback}_${cleaned}`;
}

export function formatSpiceNum(val: number): string {
  if (!Number.isFinite(val)) return '0';
  if (val === 0) return '0';
  const sign = val < 0 ? '-' : '';
  const abs = Math.abs(val);

  const units: Array<{ threshold: number; scale: number; suffix: string }> = [
    { threshold: 1e12, scale: 1e12, suffix: 'T' },
    { threshold: 1e9, scale: 1e9, suffix: 'G' },
    { threshold: 1e6, scale: 1e6, suffix: 'MEG' },
    { threshold: 1e3, scale: 1e3, suffix: 'k' },
    { threshold: 1, scale: 1, suffix: '' },
    { threshold: 1e-3, scale: 1e-3, suffix: 'm' },
    { threshold: 1e-6, scale: 1e-6, suffix: 'u' },
    { threshold: 1e-9, scale: 1e-9, suffix: 'n' },
    { threshold: 1e-12, scale: 1e-12, suffix: 'p' },
    { threshold: 1e-15, scale: 1e-15, suffix: 'f' },
  ];

  for (const u of units) {
    if (abs >= u.threshold * 0.999999) {
      const scaled = abs / u.scale;
      const numStr = parseFloat(scaled.toPrecision(5)).toString();
      return `${sign}${numStr}${u.suffix}`;
    }
  }
  return `${sign}${abs.toExponential(4)}`;
}

function computeTranStopTime(components: CircuitComponent[]): number {
  const freqs = components
    .filter((c) => c.type === 'ac_source')
    .map((c) => Math.max(0.01, c.params.frequency ?? 60));
  if (freqs.length === 0) return 0.05;
  const minFreq = Math.min(...freqs);
  const raw = 4 / minFreq;
  return Math.max(1e-3, Math.min(0.25, raw));
}

function formatAcWaveformValue(comp: CircuitComponent): string {
  const amp = comp.params.voltage ?? 5;
  const freq = Math.max(0.01, comp.params.frequency ?? 60);
  const dcOffset = comp.params.dcOffset ?? 0;
  const phase = comp.params.phase ?? 0;
  const waveform: WaveformType = comp.params.waveform ?? 'sine';
  const period = 1 / freq;
  const halfPeriod = period / 2;

  switch (waveform) {
    case 'sine':
      return `SINE(${formatSpiceNum(dcOffset)} ${formatSpiceNum(amp)} ${formatSpiceNum(freq)} 0 0 ${formatSpiceNum(phase)})`;
    case 'square':
      return `PULSE(${formatSpiceNum(dcOffset - amp)} ${formatSpiceNum(dcOffset + amp)} 0 1n 1n ${formatSpiceNum(halfPeriod)} ${formatSpiceNum(period)})`;
    case 'triangle':
      return `PULSE(${formatSpiceNum(dcOffset - amp)} ${formatSpiceNum(dcOffset + amp)} 0 ${formatSpiceNum(halfPeriod)} ${formatSpiceNum(halfPeriod)} 1n ${formatSpiceNum(period)})`;
    case 'sawtooth':
      return `PULSE(${formatSpiceNum(dcOffset - amp)} ${formatSpiceNum(dcOffset + amp)} 0 ${formatSpiceNum(period)} 1n 1n ${formatSpiceNum(period)})`;
    case 'melody':
      return `SINE(${formatSpiceNum(dcOffset)} ${formatSpiceNum(amp)} 587.33 0 0 ${formatSpiceNum(phase)})`;
    case 'sweet_child':
      return `SINE(${formatSpiceNum(dcOffset)} ${formatSpiceNum(amp)} 293.66 0 0 ${formatSpiceNum(phase)})`;
    case 'sweep':
      return `SINE(${formatSpiceNum(dcOffset)} ${formatSpiceNum(amp)} ${formatSpiceNum(Math.max(0.1, comp.params.sweepStartHz ?? 20))}) AC ${formatSpiceNum(amp)}`;
  }
}

interface SpiceDefinitions {
  models: Map<string, string>;
  subckts: Map<string, string[]>;
  compModelNames: Map<string, string>;
}

function buildSpiceDefinitions(components: CircuitComponent[]): SpiceDefinitions {
  const models = new Map<string, string>();
  const subckts = new Map<string, string[]>();
  const compModelNames = new Map<string, string>();

  const modelSigToName = new Map<string, string>();
  const tubeSigToName = new Map<string, string>();
  let customTubeIdx = 1;

  const registerModel = (prefix: string, sig: string, defLineFactory: (name: string) => string): string => {
    const existing = modelSigToName.get(sig);
    if (existing) return existing;
    let idx = 1;
    let candidate = prefix;
    while (models.has(candidate)) {
      idx++;
      candidate = `${prefix}_${idx}`;
    }
    modelSigToName.set(sig, candidate);
    models.set(candidate, defLineFactory(candidate));
    return candidate;
  };

  for (const c of components) {
    const p = c.params;
    if (c.type === 'diode') {
      const is = p.saturationCurrent ?? 1e-12;
      const vf = p.forwardDrop ?? 0.7;
      const n = p.ideality ?? vf / (0.02585 * Math.log(0.01 / is));
      const sig = `D:${is}:${n.toFixed(4)}`;
      const name = registerModel('D_DIODE', sig, (m) => `.model ${m} D(IS=${is.toExponential(3)} N=${n.toFixed(3)} RS=0.05)`);
      compModelNames.set(c.id, name);
    } else if (c.type === 'led') {
      const color = p.ledColor ?? 'red';
      const is = p.saturationCurrent ?? 1e-12;
      const vf = LED_VF_MAP[color];
      const n = vf / (0.02585 * Math.log(0.015 / is));
      const sig = `LED:${color}:${is}:${n.toFixed(4)}`;
      const name = registerModel(`D_LED_${color.toUpperCase()}`, sig, (m) => `.model ${m} D(IS=${is.toExponential(3)} N=${n.toFixed(3)} RS=1)`);
      compModelNames.set(c.id, name);
    } else if (c.type === 'bjt_npn' || c.type === 'bjt_pnp') {
      const isNpn = c.type === 'bjt_npn';
      const bf = Math.max(1, p.beta ?? 150);
      const va = Math.max(10, p.earlyVoltage ?? 100);
      const kind = isNpn ? 'NPN' : 'PNP';
      const sig = `${kind}:${bf}:${va}`;
      const name = registerModel(`Q_${kind}_${Math.round(bf)}`, sig, (m) => `.model ${m} ${kind}(IS=1E-13 BF=${bf} VAF=${va} BR=2)`);
      compModelNames.set(c.id, name);
    } else if (c.type === 'mosfet_n' || c.type === 'mosfet_p') {
      const isN = c.type === 'mosfet_n';
      const vthAbs = Math.abs(p.vth ?? 2.0);
      const vto = isN ? vthAbs : -vthAbs;
      const kp = Math.max(1e-5, p.kp ?? 0.05);
      const lam = Math.max(0, p.lambda ?? 0.02);
      const kind = isN ? 'NMOS' : 'PMOS';
      const sig = `${kind}:${vto}:${kp}:${lam}`;
      const name = registerModel(`M_${kind}`, sig, (m) => `.model ${m} ${kind}(LEVEL=1 VTO=${vto} KP=${kp} LAMBDA=${lam})`);
      compModelNames.set(c.id, name);
    } else if (c.type === 'triode') {
      const tubeModel = p.tubeModel ?? '12AX7';
      const mu = Math.max(1, p.mu ?? 100);
      const kp = Math.max(1, p.korenKp ?? 600);
      const kvb = Math.max(1, p.korenKvb ?? 300);
      const kg1 = Math.max(1, p.korenKg1 ?? 1060);
      const ex = Math.max(0.5, p.korenEx ?? 1.4);
      const sig = `TRIODE:${mu}:${kp}:${kvb}:${kg1}:${ex}`;

      let subName = tubeSigToName.get(sig);
      if (!subName) {
        const cleanTube = tubeModel
          .trim()
          .replace(/[^A-Za-z0-9_]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_+|_+$/g, '');
        const baseName =
          tubeModel === 'custom' || !cleanTube
            ? `TUBE_CUSTOM_${customTubeIdx++}`
            : `TUBE_${cleanTube}`;
        subName = baseName;
        let idx = 2;
        while (subckts.has(subName)) {
          subName = `${baseName}_${idx++}`;
        }
        tubeSigToName.set(sig, subName);

        const innerExpr = `${kp}*(1/${mu}+V(G,K)/SQRT(${kvb}+MAX(V(P,K),0)**2))`;
        const lines = [
          `.subckt ${subName} P G K`,
          `B_E1 N_E1 0 V=MAX(V(P,K),0)/${kp}*IF((${innerExpr})>40,(${innerExpr}),LN(1+EXP(${innerExpr})))`,
          `R_E1 N_E1 0 1G`,
          `B_IP P K I=IF(V(N_E1)>0,(MAX(V(N_E1),0)**${ex})/${kg1},0)`,
          `R_PK P K 1G`,
          `B_IG G K I=IF(V(G,K)>0,IF(V(G,K)>1,1E-4*(EXP(10)*(1+(V(G,K)/0.1-10))-1),1E-4*(EXP(V(G,K)/0.1)-1)),0)`,
          `R_GK G K 1G`,
          `.ends ${subName}`,
        ];
        subckts.set(subName, lines);
      }
      compModelNames.set(c.id, subName);
    } else if (c.type === 'pentode') {
      const tubeModel = p.tubeModel ?? 'EL34';
      const mu = Math.max(1, p.mu ?? 11);
      const kp = Math.max(1, p.korenKp ?? 60);
      const kvb = Math.max(1, p.korenKvb ?? 24);
      const kg1 = Math.max(1, p.korenKg1 ?? 650);
      const kg2 = Math.max(1, p.korenKg2 ?? 2700);
      const ex = Math.max(0.5, p.korenEx ?? 1.35);
      const sig = `PENTODE:${mu}:${kp}:${kvb}:${kg1}:${kg2}:${ex}`;

      let subName = tubeSigToName.get(sig);
      if (!subName) {
        const cleanTube = tubeModel
          .trim()
          .replace(/[^A-Za-z0-9_]/g, '_')
          .replace(/_+/g, '_')
          .replace(/^_+|_+$/g, '');
        const baseName =
          tubeModel === 'custom' || !cleanTube
            ? `PENTODE_CUSTOM_${customTubeIdx++}`
            : `PENTODE_${cleanTube}`;
        subName = baseName;
        let idx = 2;
        while (subckts.has(subName)) {
          subName = `${baseName}_${idx++}`;
        }
        tubeSigToName.set(sig, subName);

        const innerExpr = `${kp}*(1/${mu}+V(G1,K)/MAX(V(G2,K),1))`;
        const lines = [
          `.subckt ${subName} P G2 G1 K`,
          `B_E1 N_E1 0 V=MAX(V(G2,K),0)/${kp}*IF((${innerExpr})>40,(${innerExpr}),LN(1+EXP(${innerExpr})))`,
          `R_E1 N_E1 0 1G`,
          `B_IP P K I=IF(V(N_E1)>0,(MAX(V(N_E1),0)**${ex})/${kg1}*ATAN(MAX(V(P,K),0)/${kvb}),0)`,
          `B_IG2 G2 K I=IF(V(N_E1)>0,((MAX(V(N_E1),0)**${ex})/${kg2})*(1.6-0.6*(2/PI)*ATAN(MAX(V(P,K),0)/${kvb})),0)`,
          `R_PK P K 1G`,
          `R_G2K G2 K 1G`,
          `B_IG1 G1 K I=IF(V(G1,K)>0,IF(V(G1,K)>1,1E-4*(EXP(10)*(1+(V(G1,K)/0.1-10))-1),1E-4*(EXP(V(G1,K)/0.1)-1)),0)`,
          `R_G1K G1 K 1G`,
          `.ends ${subName}`,
        ];
        subckts.set(subName, lines);
      }
      compModelNames.set(c.id, subName);
    } else if (c.type === 'opamp') {
      const aol = Math.max(10, p.openLoopGain ?? 1e5);
      const railPos = p.railPos ?? 15;
      const railNeg = p.railNeg ?? -15;
      const rOut = Math.max(1, p.outputResistance ?? 50);
      const rIn = Math.max(1e3, p.inputImpedance ?? 1e7);
      const vMin = Math.min(railNeg, railPos - 0.2);
      const vMax = Math.max(railPos, vMin + 0.2);
      const vMid = 0.5 * (vMax + vMin);
      const vHalf = 0.5 * (vMax - vMin);
      const sig = `OPAMP:${aol}:${vMin}:${vMax}:${rOut}:${rIn}`;

      let subName = tubeSigToName.get(sig);
      if (!subName) {
        let idx = 1;
        subName = `OPAMP_GENERIC`;
        while (subckts.has(subName)) {
          subName = `OPAMP_GENERIC_${++idx}`;
        }
        tubeSigToName.set(sig, subName);
        subckts.set(subName, [
          `.subckt ${subName} INP INM OUT`,
          `R_IN INP INM ${formatSpiceNum(rIn)}`,
          `B_OUT N_INT 0 V=${vMid}+${vHalf}*TANH((${aol}*V(INP,INM)-(${vMid}))/${vHalf})`,
          `R_OUT N_INT OUT ${formatSpiceNum(rOut)}`,
          `.ends ${subName}`,
        ]);
      }
      compModelNames.set(c.id, subName);
    }
  }

  return { models, subckts, compModelNames };
}

function makeUniqueNameAllocator() {
  const used = new Set<string>();
  return (preferred: string, fallbackPrefix: string): string => {
    let base = sanitizeSpiceName(preferred, fallbackPrefix);
    if (!base.toUpperCase().startsWith(fallbackPrefix.toUpperCase())) {
      base = `${fallbackPrefix}_${base}`;
    }
    if (!used.has(base.toUpperCase())) {
      used.add(base.toUpperCase());
      return base;
    }
    let i = 2;
    while (used.has(`${base}_${i}`.toUpperCase())) {
      i++;
    }
    const unique = `${base}_${i}`;
    used.add(unique.toUpperCase());
    return unique;
  };
}

// ============================================================================
// 1. LTspice Schematic (.asc) Export
// ============================================================================

const ALL_ORIENTS: LtOrient[] = ['R0', 'R90', 'R180', 'R270', 'M0', 'M90', 'M180', 'M270'];

function transformLtPoint(px: number, py: number, ox: number, oy: number, orient: LtOrient): Point {
  const mirrored = orient.startsWith('M');
  const angle = parseInt(orient.slice(1), 10);
  const mx = mirrored ? -px : px;
  const my = py;

  let rx = mx;
  let ry = my;
  switch (angle) {
    case 90:
      rx = -my;
      ry = mx;
      break;
    case 180:
      rx = -mx;
      ry = -my;
      break;
    case 270:
      rx = my;
      ry = -mx;
      break;
    default:
      break;
  }
  return { x: ox + rx, y: oy + ry };
}

function snapGrid(v: number): number {
  return Math.round(v / 8) * 8;
}

// Verified pin coordinates in LTspice's standard .asy symbol library
const LTSPICE_PINS: Record<string, Point[]> = {
  res: [{ x: 16, y: 16 }, { x: 16, y: 96 }],
  cap: [{ x: 16, y: 0 }, { x: 16, y: 64 }],
  ind: [{ x: 16, y: 16 }, { x: 16, y: 96 }],
  voltage: [{ x: 0, y: 16 }, { x: 0, y: 96 }],
  diode: [{ x: 16, y: 0 }, { x: 16, y: 64 }],
  LED: [{ x: 16, y: 0 }, { x: 16, y: 64 }],
  // Ordered [B, C, E] to match Voltaic Lab terminals
  npn: [{ x: 0, y: 48 }, { x: 64, y: 0 }, { x: 64, y: 96 }],
  pnp: [{ x: 0, y: 48 }, { x: 64, y: 0 }, { x: 64, y: 96 }],
  // Ordered [G, D, S] to match Voltaic Lab terminals
  nmos: [{ x: 0, y: 80 }, { x: 48, y: 0 }, { x: 48, y: 96 }],
  pmos: [{ x: 0, y: 80 }, { x: 48, y: 0 }, { x: 48, y: 96 }],
  // Ordered [G, P, K] to match Voltaic Lab terminals
  'Misc\\triode': [{ x: -48, y: 0 }, { x: 0, y: -48 }, { x: -32, y: 48 }],
  'Misc\\tetrode': [{ x: -48, y: 0 }, { x: 0, y: -48 }, { x: -32, y: 48 }, { x: 48, y: 0 }],
  // Ordered [IN+, IN-, OUT] to match Voltaic Lab terminals
  'Opamps\\opamp': [{ x: -32, y: 80 }, { x: -32, y: 48 }, { x: 32, y: 64 }],
};

function findBestPlacement(
  symbolKey: string,
  targetPts: Point[],
  allowMirror = true
): { ox: number; oy: number; orient: LtOrient; pinWorld: Point[] } {
  const localPins = LTSPICE_PINS[symbolKey];
  const avgTarget = targetPts.reduce(
    (acc, p) => ({ x: acc.x + p.x / targetPts.length, y: acc.y + p.y / targetPts.length }),
    { x: 0, y: 0 }
  );

  const candidates = allowMirror ? ALL_ORIENTS : ALL_ORIENTS.slice(0, 4);
  let best: {
    score: number;
    ox: number;
    oy: number;
    orient: LtOrient;
    pinWorld: Point[];
  } | null = null;

  for (const orient of candidates) {
    const rotPins = localPins.map((p) => transformLtPoint(p.x, p.y, 0, 0, orient));
    const avgLocal = rotPins.reduce(
      (acc, p) => ({ x: acc.x + p.x / rotPins.length, y: acc.y + p.y / rotPins.length }),
      { x: 0, y: 0 }
    );
    const ox = snapGrid(avgTarget.x - avgLocal.x);
    const oy = snapGrid(avgTarget.y - avgLocal.y);
    const pinWorld = rotPins.map((p) => ({ x: ox + p.x, y: oy + p.y }));

    let score = 0;
    for (let i = 0; i < targetPts.length; i++) {
      const dx = pinWorld[i].x - targetPts[i].x;
      const dy = pinWorld[i].y - targetPts[i].y;
      score += dx * dx + dy * dy;
    }

    if (!best || score < best.score) {
      best = { score, ox, oy, orient, pinWorld };
    }
  }

  return best!;
}

function addWireSegment(lines: string[], x1: number, y1: number, x2: number, y2: number) {
  const rx1 = Math.round(x1);
  const ry1 = Math.round(y1);
  const rx2 = Math.round(x2);
  const ry2 = Math.round(y2);
  if (rx1 === rx2 && ry1 === ry2) return;
  lines.push(`WIRE ${rx1} ${ry1} ${rx2} ${ry2}`);
}

function routeStub(lines: string[], from: Point, to: Point, horizontalFirst: boolean) {
  if (from.x === to.x || from.y === to.y) {
    addWireSegment(lines, from.x, from.y, to.x, to.y);
    return;
  }
  if (horizontalFirst) {
    addWireSegment(lines, from.x, from.y, to.x, from.y);
    addWireSegment(lines, to.x, from.y, to.x, to.y);
  } else {
    addWireSegment(lines, from.x, from.y, from.x, to.y);
    addWireSegment(lines, from.x, to.y, to.x, to.y);
  }
}

export function exportToLtspiceAsc(doc: CircuitDocument): string {
  const { components, wires, probes } = doc;
  const defs = buildSpiceDefinitions(components);
  const allocName = makeUniqueNameAllocator();

  const wireLines: string[] = [];
  const flagLines: string[] = [];
  const symbolLines: string[] = [];
  const textLines: string[] = [];

  // Track bounding box in LTspice coordinates for SHEET & bottom directive placement
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  const trackPt = (x: number, y: number) => {
    if (x < minX) minX = x;
    if (y < minY) minY = y;
    if (x > maxX) maxX = x;
    if (y > maxY) maxY = y;
  };

  for (const w of wires) {
    const x1 = Math.round(w.x1 * ASC_SCALE);
    const y1 = Math.round(w.y1 * ASC_SCALE);
    const x2 = Math.round(w.x2 * ASC_SCALE);
    const y2 = Math.round(w.y2 * ASC_SCALE);
    trackPt(x1, y1);
    trackPt(x2, y2);
    addWireSegment(wireLines, x1, y1, x2, y2);
  }

  const hasExplicitGround = components.some((c) => c.type === 'ground');
  if (!hasExplicitGround) {
    const netlist = buildNetlist(components, wires);
    for (const [coord, nodeId] of netlist.coordToNode.entries()) {
      if (nodeId === 0) {
        const [gx, gy] = coord.split(',').map(Number);
        const sx = Math.round(gx * ASC_SCALE);
        const sy = Math.round(gy * ASC_SCALE);
        trackPt(sx, sy);
        flagLines.push(`FLAG ${sx} ${sy} 0`);
        break;
      }
    }
  }

  const emitSymbol = (
    symbolKey: string,
    targetPts: Point[],
    instName: string,
    value: string,
    opts?: {
      prefix?: string;
      spiceLine?: string;
      allowMirror?: boolean;
      stubModes?: boolean[];
      windowLines?: string[];
    }
  ) => {
    const { ox, oy, orient, pinWorld } = findBestPlacement(
      symbolKey,
      targetPts,
      opts?.allowMirror ?? true
    );
    symbolLines.push(`SYMBOL ${symbolKey} ${ox} ${oy} ${orient}`);
    if (opts?.windowLines) {
      symbolLines.push(...opts.windowLines);
    }
    if (opts?.prefix) {
      symbolLines.push(`SYMATTR Prefix ${opts.prefix}`);
    }
    symbolLines.push(`SYMATTR InstName ${instName}`);
    symbolLines.push(`SYMATTR Value ${value}`);
    if (opts?.spiceLine) {
      symbolLines.push(`SYMATTR SpiceLine ${opts.spiceLine}`);
    }

    for (let i = 0; i < targetPts.length; i++) {
      trackPt(targetPts[i].x, targetPts[i].y);
      trackPt(pinWorld[i].x, pinWorld[i].y);
      const horizFirst = opts?.stubModes ? opts.stubModes[i] : true;
      routeStub(wireLines, pinWorld[i], targetPts[i], horizFirst);
    }
  };

  for (const c of components) {
    const terms = getComponentTerminals(c).map((t) => ({
      x: Math.round(t.x * ASC_SCALE),
      y: Math.round(t.y * ASC_SCALE),
    }));
    const cx = Math.round(c.x * ASC_SCALE);
    const cy = Math.round(c.y * ASC_SCALE);
    trackPt(cx, cy);

    switch (c.type) {
      case 'ground': {
        flagLines.push(`FLAG ${terms[0].x} ${terms[0].y} 0`);
        trackPt(terms[0].x, terms[0].y);
        break;
      }

      case 'dc_source': {
        const inst = allocName(c.label, 'V');
        const v = c.params.voltage ?? 9;
        emitSymbol('voltage', terms, inst, formatSpiceNum(v));
        break;
      }

      case 'ac_source': {
        const inst = allocName(c.label, 'V');
        emitSymbol('voltage', terms, inst, formatAcWaveformValue(c));
        break;
      }

      case 'resistor': {
        const inst = allocName(c.label, 'R');
        const r = Math.max(1e-3, c.params.resistance ?? 1000);
        emitSymbol('res', terms, inst, formatSpiceNum(r));
        break;
      }

      case 'capacitor': {
        const inst = allocName(c.label, 'C');
        const cap = Math.max(1e-15, c.params.capacitance ?? 10e-6);
        const ic = c.params.initialVoltage ?? 0;
        emitSymbol('cap', terms, inst, formatSpiceNum(cap), {
          spiceLine: ic !== 0 ? `ic=${formatSpiceNum(ic)}` : undefined,
        });
        break;
      }

      case 'inductor': {
        const inst = allocName(c.label, 'L');
        const ind = Math.max(1e-12, c.params.inductance ?? 10e-3);
        emitSymbol('ind', terms, inst, formatSpiceNum(ind), {
          spiceLine: 'Rser=1m',
        });
        break;
      }

      case 'potentiometer': {
        // Split 3-terminal pot into 2 series resistors meeting at the wiper node
        const rTotal = Math.max(1, c.params.resistance ?? 10000);
        const wiper = Math.max(0.001, Math.min(0.999, c.params.wiper ?? 0.5));
        const rA = rTotal * wiper;
        const rB = rTotal * (1 - wiper);
        const instA = allocName(`${c.label}_A`, 'R');
        const instB = allocName(`${c.label}_B`, 'R');
        const midPt = { x: cx, y: cy };

        emitSymbol('res', [terms[0], midPt], instA, formatSpiceNum(rA));
        emitSymbol('res', [midPt, terms[1]], instB, formatSpiceNum(rB));
        addWireSegment(wireLines, midPt.x, midPt.y, terms[2].x, terms[2].y);
        trackPt(terms[2].x, terms[2].y);
        break;
      }

      case 'transformer': {
        const lp = Math.max(1e-4, c.params.primaryInductance ?? 1.0);
        const nRatio = Math.max(1e-4, c.params.turnsRatio ?? 0.5);
        const ls = lp * nRatio * nRatio;
        const instP = allocName(`${c.label}_P`, 'L');
        const instS = allocName(`${c.label}_S`, 'L');

        // Place L_P centered between P1/P2 shifted inward toward center, and L_S toward S1/S2
        const pMid = { x: snapGrid((terms[0].x + terms[1].x + cx * 2) / 4), y: snapGrid((terms[0].y + terms[1].y) / 2) };
        const sMid = { x: snapGrid((terms[2].x + terms[3].x + cx * 2) / 4), y: snapGrid((terms[2].y + terms[3].y) / 2) };
        const pDx = (terms[1].x - terms[0].x) / 2;
        const pDy = (terms[1].y - terms[0].y) / 2;
        const sDx = (terms[3].x - terms[2].x) / 2;
        const sDy = (terms[3].y - terms[2].y) / 2;

        const pT1 = { x: pMid.x - pDx, y: pMid.y - pDy };
        const pT2 = { x: pMid.x + pDx, y: pMid.y + pDy };
        const sT1 = { x: sMid.x - sDx, y: sMid.y - sDy };
        const sT2 = { x: sMid.x + sDx, y: sMid.y + sDy };

        emitSymbol('ind', [pT1, pT2], instP, formatSpiceNum(lp), {
          spiceLine: 'Rser=50m',
          windowLines: ['WINDOW 0 -8 40 Right 2', 'WINDOW 3 -8 76 Right 2'],
        });
        emitSymbol('ind', [sT1, sT2], instS, formatSpiceNum(ls), {
          spiceLine: 'Rser=50m',
        });

        addWireSegment(wireLines, terms[0].x, terms[0].y, pT1.x, pT1.y);
        addWireSegment(wireLines, terms[1].x, terms[1].y, pT2.x, pT2.y);
        addWireSegment(wireLines, terms[2].x, terms[2].y, sT1.x, sT1.y);
        addWireSegment(wireLines, terms[3].x, terms[3].y, sT2.x, sT2.y);

        const kName = allocName(c.label, 'K');
        textLines.push(`TEXT ${cx - 48} ${cy - 80} Left 2 !${kName} ${instP} ${instS} 0.999`);
        break;
      }

      case 'diode': {
        const inst = allocName(c.label, 'D');
        const modelName = defs.compModelNames.get(c.id) ?? 'D_DIODE';
        emitSymbol('diode', terms, inst, modelName);
        break;
      }

      case 'led': {
        const inst = allocName(c.label, 'D');
        const modelName = defs.compModelNames.get(c.id) ?? 'D_LED_RED';
        emitSymbol('LED', terms, inst, modelName);
        break;
      }

      case 'bulb': {
        const inst = allocName(c.label, 'R');
        const vNom = Math.max(0.5, c.params.nominalVoltage ?? 6);
        const pNom = Math.max(0.05, c.params.nominalPower ?? 3);
        const rHot = (vNom * vNom) / pNom;
        emitSymbol('res', terms, inst, formatSpiceNum(rHot));
        break;
      }

      case 'speaker': {
        const rdc = Math.max(0.5, c.params.impedance ?? 8);
        const lvc = Math.max(1e-6, c.params.inductance ?? 0.5e-3);
        const instR = allocName(`${c.label}_R`, 'R');
        const instL = allocName(`${c.label}_L`, 'L');
        const midPt = { x: cx, y: cy };
        emitSymbol('res', [terms[0], midPt], instR, formatSpiceNum(rdc));
        emitSymbol('ind', [midPt, terms[1]], instL, formatSpiceNum(lvc));
        break;
      }

      case 'switch':
      case 'push_button': {
        const inst = allocName(c.label, 'R');
        const defaultClosed = c.type === 'push_button' ? Boolean(c.params.normallyClosed) : true;
        const closed = c.params.closed ?? defaultClosed;
        emitSymbol('res', terms, inst, closed ? '1m' : '1G');
        break;
      }

      case 'bjt_npn':
      case 'bjt_pnp': {
        const sym = c.type === 'bjt_npn' ? 'npn' : 'pnp';
        const inst = allocName(c.label, 'Q');
        const modelName = defs.compModelNames.get(c.id) ?? (c.type === 'bjt_npn' ? 'Q_NPN' : 'Q_PNP');
        const isVertBase = Math.abs(terms[0].y - cy) > Math.abs(terms[0].x - cx);
        // Base exits along its primary axis first; Collector/Emitter exit horizontally to target X then vertically
        emitSymbol(sym, terms, inst, modelName, {
          stubModes: isVertBase ? [false, false, false] : [true, true, true],
        });
        break;
      }

      case 'mosfet_n':
      case 'mosfet_p': {
        const sym = c.type === 'mosfet_n' ? 'nmos' : 'pmos';
        const inst = allocName(c.label, 'M');
        const modelName = defs.compModelNames.get(c.id) ?? (c.type === 'mosfet_n' ? 'M_NMOS' : 'M_PMOS');
        const isVertGate = Math.abs(terms[0].y - cy) > Math.abs(terms[0].x - cx);
        emitSymbol(sym, terms, inst, modelName, {
          stubModes: isVertGate ? [false, false, false] : [true, true, true],
        });
        break;
      }

      case 'triode': {
        const inst = allocName(c.label, 'X');
        const subName = defs.compModelNames.get(c.id) ?? 'TUBE_12AX7';
        const isVertGrid = Math.abs(terms[0].y - cy) > Math.abs(terms[0].x - cx);
        emitSymbol('Misc\\triode', terms, inst, subName, {
          prefix: 'X',
          stubModes: isVertGrid ? [false, false, false] : [true, true, true],
        });
        break;
      }

      case 'pentode': {
        // Voltaic terminals: [G1, G2, P, K] -> LTspice tetrode order: [G1, P, K, G2]
        const inst = allocName(c.label, 'X');
        const subName = defs.compModelNames.get(c.id) ?? 'PENTODE_EL34';
        const mappedTerms = [terms[0], terms[2], terms[3], terms[1]];
        emitSymbol('Misc\\tetrode', mappedTerms, inst, subName, {
          prefix: 'X',
          stubModes: [true, true, true, true],
        });
        break;
      }

      case 'opamp': {
        const inst = allocName(c.label, 'X');
        const subName = defs.compModelNames.get(c.id) ?? 'OPAMP_GENERIC';
        emitSymbol('Opamps\\opamp', terms, inst, subName, {
          prefix: 'X',
          stubModes: [true, true, true],
        });
        break;
      }
    }
  }

  // Place voltage probe net labels (if not on ground)
  const usedFlags = new Set<string>();
  const netlist = buildNetlist(components, wires);
  for (const probe of probes) {
    if (probe.kind !== 'voltage' || !probe.visible) continue;
    const key = `${Math.round(probe.x)},${Math.round(probe.y)}`;
    const nodeId = netlist.coordToNode.get(key);
    if (nodeId === undefined || nodeId === 0) continue;
    const label = sanitizeSpiceName(probe.label, 'PROBE');
    if (usedFlags.has(label.toUpperCase())) continue;
    usedFlags.add(label.toUpperCase());
    const px = Math.round(probe.x * ASC_SCALE);
    const py = Math.round(probe.y * ASC_SCALE);
    trackPt(px, py);
    flagLines.push(`FLAG ${px} ${py} ${label}`);
  }

  if (!Number.isFinite(minX)) {
    minX = 0;
    minY = 0;
    maxX = 800;
    maxY = 600;
  }

  // Place .tran, .model, and .subckt directives cleanly below the schematic
  const dirX = snapGrid(minX);
  let dirY = snapGrid(maxY + 96);

  const tranStop = computeTranStopTime(components);
  const hasInitialCond = components.some(
    (c) => c.type === 'capacitor' && (c.params.initialVoltage ?? 0) !== 0
  );
  textLines.push(
    `TEXT ${dirX} ${dirY} Left 2 !.tran ${formatSpiceNum(tranStop)}${hasInitialCond ? ' uic' : ''}`
  );
  dirY += 40;

  for (const modelLine of defs.models.values()) {
    textLines.push(`TEXT ${dirX} ${dirY} Left 2 !${modelLine}`);
    dirY += 32;
  }

  for (const subLines of defs.subckts.values()) {
    textLines.push(`TEXT ${dirX} ${dirY} Left 2 !${subLines.join('\\n')}`);
    dirY += 32 * (subLines.length + 1);
  }

  const sheetW = Math.max(880, snapGrid(maxX - Math.min(0, minX) + 160));
  const sheetH = Math.max(680, snapGrid(dirY - Math.min(0, minY) + 96));

  const out: string[] = [
    'Version 4',
    `SHEET 1 ${sheetW} ${sheetH}`,
    ...wireLines,
    ...flagLines,
    ...symbolLines,
    ...textLines,
  ];
  return out.join('\n') + '\n';
}

// ============================================================================
// 2. LTspice Netlist (.cir) Export
// ============================================================================

export function exportToLtspiceCir(doc: CircuitDocument): string {
  const { name, components, wires, probes } = doc;
  const netlist = buildNetlist(components, wires);
  const defs = buildSpiceDefinitions(components);
  const allocName = makeUniqueNameAllocator();

  // Map nodeId -> readable net name (prefer visible voltage probe labels where available)
  const nodeNames = new Map<number, string>();
  nodeNames.set(0, '0');
  const usedNodeNames = new Set<string>(['0']);

  for (const p of probes) {
    if (p.kind !== 'voltage') continue;
    const key = `${Math.round(p.x)},${Math.round(p.y)}`;
    const nodeId = netlist.coordToNode.get(key);
    if (nodeId && nodeId > 0 && !nodeNames.has(nodeId)) {
      let candidate = sanitizeSpiceName(p.label, 'N');
      if (usedNodeNames.has(candidate.toUpperCase())) {
        candidate = `${candidate}_${nodeId}`;
      }
      usedNodeNames.add(candidate.toUpperCase());
      nodeNames.set(nodeId, candidate);
    }
  }

  const nodeStr = (nodeId: number): string => {
    const existing = nodeNames.get(nodeId);
    if (existing) return existing;
    const n = `N${String(nodeId).padStart(3, '0')}`;
    nodeNames.set(nodeId, n);
    return n;
  };

  const lines: string[] = [
    `* ${name || 'Voltaic Lab Circuit'} - LTspice Netlist`,
    `* Exported from Voltaic Lab`,
    '',
  ];

  const probeSaveTargets: string[] = [];

  for (const c of components) {
    const nodes = (netlist.compNodes.get(c.id) ?? []).map(nodeStr);

    switch (c.type) {
      case 'ground':
        break;

      case 'dc_source': {
        const inst = allocName(c.label, 'V');
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${formatSpiceNum(c.params.voltage ?? 9)}`);
        break;
      }

      case 'ac_source': {
        const inst = allocName(c.label, 'V');
        const noise = c.params.noisePercent ?? 0;
        const note = noise > 0 ? ` ; ${noise}% noise omitted in deterministic AC source` : '';
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${formatAcWaveformValue(c)}${note}`);
        break;
      }

      case 'resistor': {
        const inst = allocName(c.label, 'R');
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${formatSpiceNum(Math.max(1e-3, c.params.resistance ?? 1000))}`);
        break;
      }

      case 'potentiometer': {
        const rTotal = Math.max(1, c.params.resistance ?? 10000);
        const wiper = Math.max(0.001, Math.min(0.999, c.params.wiper ?? 0.5));
        const instA = allocName(`${c.label}_A`, 'R');
        const instB = allocName(`${c.label}_B`, 'R');
        lines.push(`${instA} ${nodes[0]} ${nodes[2]} ${formatSpiceNum(rTotal * wiper)}`);
        lines.push(`${instB} ${nodes[2]} ${nodes[1]} ${formatSpiceNum(rTotal * (1 - wiper))}`);
        break;
      }

      case 'capacitor': {
        const inst = allocName(c.label, 'C');
        const cap = Math.max(1e-15, c.params.capacitance ?? 10e-6);
        const ic = c.params.initialVoltage ?? 0;
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${formatSpiceNum(cap)}${ic !== 0 ? ` IC=${formatSpiceNum(ic)}` : ''}`);
        break;
      }

      case 'inductor': {
        const inst = allocName(c.label, 'L');
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${formatSpiceNum(Math.max(1e-12, c.params.inductance ?? 10e-3))} Rser=1m`);
        break;
      }

      case 'transformer': {
        const lp = Math.max(1e-4, c.params.primaryInductance ?? 1.0);
        const nRatio = Math.max(1e-4, c.params.turnsRatio ?? 0.5);
        const ls = lp * nRatio * nRatio;
        const instP = allocName(`${c.label}_P`, 'L');
        const instS = allocName(`${c.label}_S`, 'L');
        const kName = allocName(c.label, 'K');
        lines.push(`${instP} ${nodes[0]} ${nodes[1]} ${formatSpiceNum(lp)} Rser=50m`);
        lines.push(`${instS} ${nodes[2]} ${nodes[3]} ${formatSpiceNum(ls)} Rser=50m`);
        lines.push(`${kName} ${instP} ${instS} 0.999`);
        break;
      }

      case 'diode': {
        const inst = allocName(c.label, 'D');
        const modelName = defs.compModelNames.get(c.id) ?? 'D_DIODE';
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${modelName}`);
        break;
      }

      case 'led': {
        const inst = allocName(c.label, 'D');
        const modelName = defs.compModelNames.get(c.id) ?? 'D_LED_RED';
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${modelName}`);
        break;
      }

      case 'bulb': {
        const inst = allocName(c.label, 'R');
        const vNom = Math.max(0.5, c.params.nominalVoltage ?? 6);
        const pNom = Math.max(0.05, c.params.nominalPower ?? 3);
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${formatSpiceNum((vNom * vNom) / pNom)} ; Lamp ${vNom}V ${pNom}W`);
        break;
      }

      case 'speaker': {
        const rdc = Math.max(0.5, c.params.impedance ?? 8);
        const lvc = Math.max(1e-6, c.params.inductance ?? 0.5e-3);
        const instR = allocName(`${c.label}_R`, 'R');
        const instL = allocName(`${c.label}_L`, 'L');
        const midNode = `${instR}_MID`;
        lines.push(`${instR} ${nodes[0]} ${midNode} ${formatSpiceNum(rdc)}`);
        lines.push(`${instL} ${midNode} ${nodes[1]} ${formatSpiceNum(lvc)}`);
        break;
      }

      case 'switch':
      case 'push_button': {
        const inst = allocName(c.label, 'R');
        const defaultClosed = c.type === 'push_button' ? Boolean(c.params.normallyClosed) : true;
        const closed = c.params.closed ?? defaultClosed;
        const kind =
          c.type === 'push_button'
            ? `Momentary button ${c.params.normallyClosed ? 'NC' : 'NO'}`
            : 'Switch';
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${closed ? '1m' : '1G'} ; ${kind} (${closed ? 'closed' : 'open'})`);
        break;
      }

      case 'bjt_npn':
      case 'bjt_pnp': {
        // SPICE Qxxx Collector Base Emitter Model (Voltaic terminals: [B, C, E])
        const inst = allocName(c.label, 'Q');
        const modelName = defs.compModelNames.get(c.id) ?? 'Q_NPN';
        lines.push(`${inst} ${nodes[1]} ${nodes[0]} ${nodes[2]} ${modelName}`);
        break;
      }

      case 'mosfet_n':
      case 'mosfet_p': {
        // SPICE Mxxx Drain Gate Source Bulk Model (Voltaic terminals: [G, D, S])
        const inst = allocName(c.label, 'M');
        const modelName = defs.compModelNames.get(c.id) ?? 'M_NMOS';
        lines.push(`${inst} ${nodes[1]} ${nodes[0]} ${nodes[2]} ${nodes[2]} ${modelName}`);
        break;
      }

      case 'triode': {
        // Subckt Xxxx Plate Grid Cathode SubcktName (Voltaic terminals: [G, P, K])
        const inst = allocName(c.label, 'X');
        const subName = defs.compModelNames.get(c.id) ?? 'TUBE_12AX7';
        lines.push(`${inst} ${nodes[1]} ${nodes[0]} ${nodes[2]} ${subName}`);
        break;
      }

      case 'pentode': {
        // Subckt Xxxx Plate Screen Grid1 Cathode SubcktName (Voltaic terminals: [G1, G2, P, K])
        const inst = allocName(c.label, 'X');
        const subName = defs.compModelNames.get(c.id) ?? 'PENTODE_EL34';
        lines.push(`${inst} ${nodes[2]} ${nodes[1]} ${nodes[0]} ${nodes[3]} ${subName}`);
        break;
      }

      case 'opamp': {
        // Subckt Xxxx IN+ IN- OUT SubcktName
        const inst = allocName(c.label, 'X');
        const subName = defs.compModelNames.get(c.id) ?? 'OPAMP_GENERIC';
        lines.push(`${inst} ${nodes[0]} ${nodes[1]} ${nodes[2]} ${subName}`);
        break;
      }
    }
  }

  for (const p of probes) {
    if (p.kind === 'voltage' && p.visible) {
      const key = `${Math.round(p.x)},${Math.round(p.y)}`;
      const nodeId = netlist.coordToNode.get(key);
      if (nodeId && nodeId > 0) {
        probeSaveTargets.push(`V(${nodeStr(nodeId)})`);
      }
    }
  }

  if (defs.models.size > 0) {
    lines.push('', '* Semiconductor & Diode Models');
    for (const m of defs.models.values()) {
      lines.push(m);
    }
  }

  if (defs.subckts.size > 0) {
    lines.push('', '* Vacuum Tube Subcircuits (Koren Triode Model)');
    for (const subLines of defs.subckts.values()) {
      lines.push(...subLines);
    }
  }

  const tranStop = computeTranStopTime(components);
  const hasInitialCond = components.some(
    (c) => c.type === 'capacitor' && (c.params.initialVoltage ?? 0) !== 0
  );

  lines.push('');
  lines.push(`.tran ${formatSpiceNum(tranStop)}${hasInitialCond ? ' uic' : ''}`);
  if (probeSaveTargets.length > 0) {
    lines.push(`.save ${Array.from(new Set(probeSaveTargets)).join(' ')}`);
  }
  lines.push('.end', '');

  return lines.join('\n');
}
