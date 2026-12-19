import {
  CircuitComponent,
  CircuitProbe,
  CircuitWire,
  ComponentTelemetry,
  SimulationSnapshot,
  WaveformType,
} from '../types/circuit';
import { getComponentTerminals, LED_VF_MAP } from './components';

interface Netlist {
  nodeCount: number; // number of non-ground nodes (1..nodeCount)
  coordToNode: Map<string, number>; // "x,y" -> nodeId (0 = ground)
  compNodes: Map<string, number[]>; // compId -> terminal nodeIds
}

export interface SolverState {
  time: number;
  nodeVoltages: Map<number, number>; // nodeId -> V
  capVoltages: Map<string, number>; // compId -> Vprev
  indCurrents: Map<string, number>; // compId -> Iprev (also transformer mag I, speaker I)
  bulbTemp: Map<string, number>; // compId -> thermal normalized 0..1.5
  melodyNoteIdx: number;
  melodyNoteElapsed: number;
  melodyPhaseOffset: number;
  lastSnapshot: SimulationSnapshot | null;
}

export function createSolverState(): SolverState {
  return {
    time: 0,
    nodeVoltages: new Map(),
    capVoltages: new Map(),
    indCurrents: new Map(),
    bulbTemp: new Map(),
    melodyNoteIdx: 0,
    melodyNoteElapsed: 0,
    melodyPhaseOffset: 0,
    lastSnapshot: null,
  };
}

function coordKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

function pointOnSegment(px: number, py: number, x1: number, y1: number, x2: number, y2: number): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return px === x1 && py === y1;
  // Cross product near 0
  const cross = (px - x1) * dy - (py - y1) * dx;
  if (Math.abs(cross) > 1e-4) return false;
  const dot = (px - x1) * dx + (py - y1) * dy;
  return dot >= -1e-4 && dot <= lenSq + 1e-4;
}

export function buildNetlist(components: CircuitComponent[], wires: CircuitWire[]): Netlist {
  const parent = new Map<string, string>();

  const find = (k: string): string => {
    let cur = k;
    if (!parent.has(cur)) {
      parent.set(cur, cur);
      return cur;
    }
    while (parent.get(cur) !== cur) {
      cur = parent.get(cur)!;
    }
    // Path compression
    let p = k;
    while (p !== cur) {
      const nxt = parent.get(p)!;
      parent.set(p, cur);
      p = nxt;
    }
    return cur;
  };

  const union = (a: string, b: string) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) {
      parent.set(rb, ra);
    }
  };

  const allPoints: Array<{ key: string; x: number; y: number }> = [];
  const seenPts = new Set<string>();
  const registerPoint = (x: number, y: number) => {
    const k = coordKey(x, y);
    find(k);
    if (!seenPts.has(k)) {
      seenPts.add(k);
      allPoints.push({ key: k, x, y });
    }
    return k;
  };

  for (const w of wires) {
    const k1 = registerPoint(w.x1, w.y1);
    const k2 = registerPoint(w.x2, w.y2);
    union(k1, k2);
  }

  const compTerms = new Map<string, Array<{ x: number; y: number; key: string }>>();
  for (const c of components) {
    const terms = getComponentTerminals(c).map((t) => ({
      x: t.x,
      y: t.y,
      key: registerPoint(t.x, t.y),
    }));
    compTerms.set(c.id, terms);
  }

  // Handle T-junctions where a point lands directly on a wire segment
  for (const w of wires) {
    const k1 = coordKey(w.x1, w.y1);
    for (const pt of allPoints) {
      if (pointOnSegment(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2)) {
        union(k1, pt.key);
      }
    }
  }

  // Identify ground roots
  const groundRoots = new Set<string>();
  for (const c of components) {
    if (c.type === 'ground') {
      const terms = compTerms.get(c.id)!;
      for (const t of terms) {
        groundRoots.add(find(t.key));
      }
    }
  }

  // Fallback virtual ground if no GND component is present
  if (groundRoots.size === 0) {
    const firstSource = components.find((c) => c.type === 'dc_source' || c.type === 'ac_source');
    if (firstSource) {
      const terms = compTerms.get(firstSource.id)!;
      if (terms[1]) {
        groundRoots.add(find(terms[1].key));
      }
    } else if (allPoints.length > 0) {
      groundRoots.add(find(allPoints[0].key));
    }
  }

  const rootToNodeId = new Map<string, number>();
  let nextNodeId = 1;
  for (const pt of allPoints) {
    const r = find(pt.key);
    if (groundRoots.has(r)) {
      rootToNodeId.set(r, 0);
    } else if (!rootToNodeId.has(r)) {
      rootToNodeId.set(r, nextNodeId++);
    }
  }

  const coordToNode = new Map<string, number>();
  for (const pt of allPoints) {
    coordToNode.set(pt.key, rootToNodeId.get(find(pt.key)) ?? 0);
  }

  const compNodes = new Map<string, number[]>();
  for (const c of components) {
    const terms = compTerms.get(c.id)!;
    compNodes.set(
      c.id,
      terms.map((t) => coordToNode.get(t.key) ?? 0)
    );
  }

  return {
    nodeCount: nextNodeId - 1,
    coordToNode,
    compNodes,
  };
}

function deterministicNoise(seedStr: string, time: number): number {
  // Quantize to 0.1us ticks so all NR iterations at the same timestep see identical noise
  const tick = Math.round(time * 1e7);
  let h = 2166136261;
  for (let i = 0; i < seedStr.length; i++) {
    h ^= seedStr.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const nextRand = (salt: number) => {
    let x = (h ^ Math.imul(tick + salt * 1000003, 374761393)) >>> 0;
    x ^= x >>> 13;
    x = Math.imul(x, 1274126177) >>> 0;
    x ^= x >>> 16;
    return (x / 4294967295) * 2 - 1;
  };
  return (nextRand(1) + nextRand(2) + nextRand(3)) / 3;
}

// Pachelbel's Canon in D (32-note arpeggiated sequence in D major, equal temperament A4 = 440 Hz)
export const CANON_IN_D_NOTES: ReadonlyArray<{ name: string; freq: number }> = [
  { name: 'D5', freq: 587.33 },
  { name: 'F#4', freq: 369.99 },
  { name: 'A4', freq: 440.0 },
  { name: 'D5', freq: 587.33 },
  { name: 'C#5', freq: 554.37 },
  { name: 'E4', freq: 329.63 },
  { name: 'A4', freq: 440.0 },
  { name: 'C#5', freq: 554.37 },
  { name: 'B4', freq: 493.88 },
  { name: 'D4', freq: 293.66 },
  { name: 'F#4', freq: 369.99 },
  { name: 'B4', freq: 493.88 },
  { name: 'A4', freq: 440.0 },
  { name: 'C#4', freq: 277.18 },
  { name: 'F#4', freq: 369.99 },
  { name: 'A4', freq: 440.0 },
  { name: 'G4', freq: 392.0 },
  { name: 'B3', freq: 246.94 },
  { name: 'D4', freq: 293.66 },
  { name: 'G4', freq: 392.0 },
  { name: 'F#4', freq: 369.99 },
  { name: 'A3', freq: 220.0 },
  { name: 'D4', freq: 293.66 },
  { name: 'F#4', freq: 369.99 },
  { name: 'G4', freq: 392.0 },
  { name: 'B3', freq: 246.94 },
  { name: 'D4', freq: 293.66 },
  { name: 'G4', freq: 392.0 },
  { name: 'A4', freq: 440.0 },
  { name: 'C#4', freq: 277.18 },
  { name: 'E4', freq: 329.63 },
  { name: 'A4', freq: 440.0 },
];
export const CANON_IN_D_MIN_FREQ = 220.0;

/**
 * Compute per-note duration (in simulation seconds) adapted to simSpeed so the melody
 * plays around ~0.5 s/note in wall-clock time while staying >= 14 ms (enough clean
 * steady-state cycles for even the lowest note A3 = 220 Hz to loop cleanly).
 */
export function getMelodyNoteDuration(simSpeed: number): number {
  const safeSpeed = Number.isFinite(simSpeed) && simSpeed > 0 ? simSpeed : 1;
  return Math.max(0.014, Math.min(0.5, 0.5 * Math.min(1, safeSpeed)));
}

function advanceMelodyPosition(
  noteIdx: number,
  noteElapsed: number,
  phaseOffset: number,
  dt: number,
  noteDur: number
): { noteIdx: number; noteElapsed: number; phaseOffset: number } {
  const len = CANON_IN_D_NOTES.length;
  let idx = ((noteIdx % len) + len) % len;
  let phase = phaseOffset;
  let elapsed = noteElapsed + Math.max(0, dt);

  // If simSpeed was lowered mid-note so elapsed time already exceeds the shorter noteDur,
  // wrap cleanly to the start of the next note while preserving exact phase continuity.
  if (noteElapsed >= noteDur) {
    phase = (phase + 2 * Math.PI * CANON_IN_D_NOTES[idx].freq * noteElapsed) % (2 * Math.PI);
    idx = (idx + 1) % len;
    elapsed = Math.max(0, dt);
  }

  while (elapsed >= noteDur) {
    phase = (phase + 2 * Math.PI * CANON_IN_D_NOTES[idx].freq * noteDur) % (2 * Math.PI);
    elapsed -= noteDur;
    idx = (idx + 1) % len;
  }
  return { noteIdx: idx, noteElapsed: elapsed, phaseOffset: phase };
}

function evalSourceVoltage(
  comp: CircuitComponent,
  time: number,
  dt: number,
  state: SolverState,
  melodyNoteDur: number
): number {
  if (comp.type === 'dc_source') {
    return comp.params.voltage ?? 9;
  }
  const amp = comp.params.voltage ?? 5;
  const freq = Math.max(0.01, comp.params.frequency ?? 60);
  const offset = comp.params.dcOffset ?? 0;
  const phaseRad = ((comp.params.phase ?? 0) * Math.PI) / 180;
  const waveform: WaveformType = comp.params.waveform ?? 'sine';

  let norm = 0;
  if (waveform === 'melody') {
    const pos = advanceMelodyPosition(
      state.melodyNoteIdx,
      state.melodyNoteElapsed,
      state.melodyPhaseOffset,
      dt,
      melodyNoteDur
    );
    const totalPhase =
      pos.phaseOffset +
      2 * Math.PI * CANON_IN_D_NOTES[pos.noteIdx].freq * pos.noteElapsed +
      phaseRad;
    // Scale attack/release shaping proportionally for short slow-speed notes
    const attackDur = Math.min(0.01, melodyNoteDur * 0.12);
    const releaseDur = Math.min(0.025, melodyNoteDur * 0.15);
    const attack = attackDur > 0 ? Math.min(1, pos.noteElapsed / attackDur) : 1;
    const release = releaseDur > 0 ? Math.min(1, (melodyNoteDur - pos.noteElapsed) / releaseDur) : 1;
    const env = Math.max(0, Math.min(attack, release));
    norm = Math.sin(totalPhase) * env;
  } else {
    const theta = 2 * Math.PI * freq * time + phaseRad;
    const cyc = ((theta / (2 * Math.PI)) % 1 + 1) % 1;
    switch (waveform) {
      case 'sine':
        norm = Math.sin(theta);
        break;
      case 'square':
        norm = cyc < 0.5 ? 1 : -1;
        break;
      case 'triangle':
        norm = cyc < 0.25 ? cyc * 4 : cyc < 0.75 ? 2 - cyc * 4 : cyc * 4 - 4;
        break;
      case 'sawtooth':
        norm = 2 * cyc - 1;
        break;
    }
  }
  const noisePct = Math.max(0, comp.params.noisePercent ?? 1);
  const noise = noisePct > 0 ? amp * (noisePct / 100) * deterministicNoise(comp.id, time) : 0;
  return offset + amp * norm + noise;
}

// SPICE PN-junction voltage step limiter
function pnjLim(vNew: number, vOld: number, vt: number, vCrit: number): number {
  if (vNew > vCrit && Math.abs(vNew - vOld) > 2 * vt) {
    if (vOld > 0) {
      const arg = 1 + (vNew - vOld) / vt;
      if (arg > 0) {
        vNew = vOld + vt * Math.log(arg);
      } else {
        vNew = vCrit;
      }
    } else {
      vNew = vt * Math.log(Math.max(1e-12, vNew / vt));
    }
  }
  return Math.max(-50, Math.min(20, vNew));
}

// Koren triode plate current model
function evalTriodeCurrents(
  vpk: number,
  vgk: number,
  mu: number,
  kp: number,
  kvb: number,
  kg1: number,
  ex: number
): { ip: number; ig: number } {
  const safeVpk = Math.max(0, vpk);
  let ip = 0;
  if (safeVpk > 1e-6) {
    const inner = kp * (1 / Math.max(1, mu) + vgk / Math.sqrt(kvb + safeVpk * safeVpk));
    let e1: number;
    if (inner > 40) {
      e1 = (safeVpk / kp) * inner;
    } else if (inner < -40) {
      e1 = 0;
    } else {
      e1 = (safeVpk / kp) * Math.log(1 + Math.exp(inner));
    }
    if (e1 > 0) {
      ip = Math.pow(e1, ex) / Math.max(1, kg1);
    }
  }
  // Grid conduction diode when grid goes positive relative to cathode (C1 linear continuation prevents zero-slope Jacobian blowup)
  const vt = 0.1;
  let ig = 0;
  if (vgk > 0) {
    const x = vgk / vt;
    if (x > 10) {
      const e10 = Math.exp(10);
      ig = 1e-4 * (e10 * (1 + (x - 10)) - 1);
    } else {
      ig = 1e-4 * (Math.exp(x) - 1);
    }
  }
  return { ip, ig };
}

function solveLinearSystem(A: Float64Array[], b: Float64Array, n: number): Float64Array | null {
  const x = new Float64Array(n);
  // Gaussian elimination with partial pivoting
  for (let i = 0; i < n; i++) {
    let maxRow = i;
    let maxVal = Math.abs(A[i][i]);
    for (let k = i + 1; k < n; k++) {
      const val = Math.abs(A[k][i]);
      if (val > maxVal) {
        maxVal = val;
        maxRow = k;
      }
    }
    if (maxVal < 1e-14) {
      return null;
    }
    if (maxRow !== i) {
      const tmpRow = A[i];
      A[i] = A[maxRow];
      A[maxRow] = tmpRow;
      const tmpB = b[i];
      b[i] = b[maxRow];
      b[maxRow] = tmpB;
    }
    const pivot = A[i][i];
    for (let k = i + 1; k < n; k++) {
      const factor = A[k][i] / pivot;
      if (factor === 0) continue;
      A[k][i] = 0;
      for (let j = i + 1; j < n; j++) {
        A[k][j] -= factor * A[i][j];
      }
      b[k] -= factor * b[i];
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    let sum = b[i];
    for (let j = i + 1; j < n; j++) {
      sum -= A[i][j] * x[j];
    }
    x[i] = sum / A[i][i];
    if (!Number.isFinite(x[i])) return null;
  }
  return x;
}

export function stepSimulation(
  components: CircuitComponent[],
  wires: CircuitWire[],
  probes: CircuitProbe[],
  state: SolverState,
  dt: number,
  simSpeed = 1
): SimulationSnapshot {
  const nextTime = state.time + dt;
  const melodyNoteDur = getMelodyNoteDuration(simSpeed);
  const netlist = buildNetlist(components, wires);
  const N = netlist.nodeCount;

  // Assign extra MNA branch variables for voltage sources & transformers
  const branchMap = new Map<string, number>();
  let M = 0;
  for (const c of components) {
    if (c.type === 'dc_source' || c.type === 'ac_source' || c.type === 'transformer') {
      branchMap.set(c.id, N + M);
      M++;
    }
  }

  const dim = N + M;
  if (dim === 0) {
    state.time = nextTime;
    const nextMelody = advanceMelodyPosition(
      state.melodyNoteIdx,
      state.melodyNoteElapsed,
      state.melodyPhaseOffset,
      dt,
      melodyNoteDur
    );
    state.melodyNoteIdx = nextMelody.noteIdx;
    state.melodyNoteElapsed = nextMelody.noteElapsed;
    state.melodyPhaseOffset = nextMelody.phaseOffset;
    const emptySnap: SimulationSnapshot = {
      time: nextTime,
      nodeVoltages: {},
      componentData: {},
      probeValues: {},
      converged: true,
      iterationCount: 0,
    };
    state.lastSnapshot = emptySnap;
    return emptySnap;
  }

  // Helper to get node index in matrix (0-based; -1 for ground)
  const idx = (nodeId: number) => nodeId - 1;

  // Initial guess from previous time step
  let sol: Float64Array<ArrayBufferLike> = new Float64Array(dim);
  for (let nodeId = 1; nodeId <= N; nodeId++) {
    sol[nodeId - 1] = state.nodeVoltages.get(nodeId) ?? 0;
  }

  const MAX_NR = 60;
  let converged = false;
  let iter = 0;

  // Keep track of limited junction voltages for NR stability
  const prevDiodeV = new Map<string, number>();
  const prevBjtV = new Map<string, [number, number]>();

  // Pre-seed nonlinear junction voltages from previous node voltages
  for (const c of components) {
    const nodes = netlist.compNodes.get(c.id)!;
    const vAt = (ni: number) => (ni > 0 ? sol[ni - 1] : 0);
    if (c.type === 'diode' || c.type === 'led') {
      prevDiodeV.set(c.id, vAt(nodes[0]) - vAt(nodes[1]));
    } else if (c.type === 'bjt_npn' || c.type === 'bjt_pnp') {
      const p = c.type === 'bjt_npn' ? 1 : -1;
      prevBjtV.set(c.id, [p * (vAt(nodes[0]) - vAt(nodes[2])), p * (vAt(nodes[0]) - vAt(nodes[1]))]);
    }
  }

  // Allocate reusable matrix rows
  const A: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const b = new Float64Array(dim);

  const stampG = (n1: number, n2: number, g: number) => {
    const i1 = idx(n1);
    const i2 = idx(n2);
    if (i1 >= 0) A[i1][i1] += g;
    if (i2 >= 0) A[i2][i2] += g;
    if (i1 >= 0 && i2 >= 0) {
      A[i1][i2] -= g;
      A[i2][i1] -= g;
    }
  };

  const stampI = (nFrom: number, nTo: number, current: number) => {
    const i1 = idx(nFrom);
    const i2 = idx(nTo);
    if (i1 >= 0) b[i1] -= current;
    if (i2 >= 0) b[i2] += current;
  };

  // Stamp a 3-terminal nonlinear device via its 3x3 Jacobian and operating currents
  const stamp3Terminal = (
    nodes: number[],
    vNodes: [number, number, number],
    currents: [number, number, number],
    jac: [[number, number, number], [number, number, number], [number, number, number]]
  ) => {
    for (let r = 0; r < 3; r++) {
      const nr = idx(nodes[r]);
      if (nr < 0) continue;
      let jv = 0;
      for (let c = 0; c < 3; c++) {
        jv += jac[r][c] * vNodes[c];
        const nc = idx(nodes[c]);
        if (nc >= 0) {
          A[nr][nc] += jac[r][c];
        }
      }
      b[nr] += jv - currents[r];
    }
  };

  for (iter = 0; iter < MAX_NR; iter++) {
    for (let r = 0; r < dim; r++) {
      A[r].fill(0);
    }
    b.fill(0);

    // Tiny node-to-ground Gmin prevents singular matrix on floating/isolated subcircuits
    for (let i = 0; i < N; i++) {
      A[i][i] += 1e-10;
    }

    const vNode = (nodeId: number) => (nodeId > 0 ? sol[nodeId - 1] : 0);

    for (const c of components) {
      const nodes = netlist.compNodes.get(c.id)!;

      switch (c.type) {
        case 'ground':
          break;

        case 'dc_source':
        case 'ac_source': {
          const k = branchMap.get(c.id)!;
          const nPlus = idx(nodes[0]);
          const nMinus = idx(nodes[1]);
          const vs = evalSourceVoltage(c, nextTime, dt, state, melodyNoteDur);
          if (nPlus >= 0) {
            A[nPlus][k] += 1;
            A[k][nPlus] += 1;
          }
          if (nMinus >= 0) {
            A[nMinus][k] -= 1;
            A[k][nMinus] -= 1;
          }
          // Tiny source resistance stabilizes parallel voltage loops
          A[k][k] -= 1e-5;
          b[k] += vs;
          break;
        }

        case 'resistor': {
          const r = Math.max(1e-3, c.params.resistance ?? 1000);
          stampG(nodes[0], nodes[1], 1 / r);
          break;
        }

        case 'potentiometer': {
          const rTotal = Math.max(1, c.params.resistance ?? 10000);
          const wiper = Math.max(0.001, Math.min(0.999, c.params.wiper ?? 0.5));
          const r1 = rTotal * wiper;
          const r2 = rTotal * (1 - wiper);
          stampG(nodes[0], nodes[2], 1 / r1);
          stampG(nodes[2], nodes[1], 1 / r2);
          break;
        }

        case 'switch': {
          const closed = c.params.closed ?? true;
          stampG(nodes[0], nodes[1], closed ? 1e3 : 1e-10);
          break;
        }

        case 'capacitor': {
          const cap = Math.max(1e-15, c.params.capacitance ?? 10e-6);
          const gc = cap / dt;
          const vPrev = state.capVoltages.get(c.id) ?? (c.params.initialVoltage ?? 0);
          const iEq = gc * vPrev;
          stampG(nodes[0], nodes[1], gc);
          stampI(nodes[1], nodes[0], iEq);
          break;
        }

        case 'inductor': {
          const ind = Math.max(1e-12, c.params.inductance ?? 10e-3);
          const rSer = 1e-3;
          const geq = 1 / (rSer + ind / dt);
          const iPrev = state.indCurrents.get(c.id) ?? 0;
          const iEq = geq * (ind / dt) * iPrev;
          stampG(nodes[0], nodes[1], geq);
          stampI(nodes[0], nodes[1], iEq);
          break;
        }

        case 'speaker': {
          const rdc = Math.max(0.5, c.params.impedance ?? 8);
          const lvc = Math.max(1e-6, c.params.inductance ?? 0.5e-3);
          const geq = 1 / (rdc + lvc / dt);
          const iPrev = state.indCurrents.get(c.id) ?? 0;
          const iEq = geq * (lvc / dt) * iPrev;
          stampG(nodes[0], nodes[1], geq);
          stampI(nodes[0], nodes[1], iEq);
          break;
        }

        case 'bulb': {
          const vNom = Math.max(0.5, c.params.nominalVoltage ?? 6);
          const pNom = Math.max(0.05, c.params.nominalPower ?? 3);
          const rHot = (vNom * vNom) / pNom;
          const rCold = rHot / 6;
          const temp = state.bulbTemp.get(c.id) ?? 0;
          const rNow = rCold + (rHot - rCold) * Math.min(1.4, Math.max(0, temp));
          stampG(nodes[0], nodes[1], 1 / rNow);
          break;
        }

        case 'transformer': {
          const nRatio = c.params.turnsRatio ?? 0.5;
          const lp = Math.max(1e-4, c.params.primaryInductance ?? 1.0);
          const rw = 0.05;
          // Magnetizing inductance + small series DCR across primary (nodes[0], nodes[1])
          const geq = 1 / (rw + lp / dt);
          const iMagPrev = state.indCurrents.get(c.id) ?? 0;
          const iEq = geq * (lp / dt) * iMagPrev;
          stampG(nodes[0], nodes[1], geq);
          stampI(nodes[0], nodes[1], iEq);

          // Ideal coupling branch row
          const k = branchMap.get(c.id)!;
          const p1 = idx(nodes[0]);
          const p2 = idx(nodes[1]);
          const s1 = idx(nodes[2]);
          const s2 = idx(nodes[3]);

          if (s1 >= 0) {
            A[s1][k] += 1;
            A[k][s1] += 1;
          }
          if (s2 >= 0) {
            A[s2][k] -= 1;
            A[k][s2] -= 1;
          }
          if (p1 >= 0) {
            A[p1][k] -= nRatio;
            A[k][p1] -= nRatio;
          }
          if (p2 >= 0) {
            A[p2][k] += nRatio;
            A[k][p2] += nRatio;
          }
          // Tiny secondary winding resistance
          A[k][k] -= 0.05;
          break;
        }

        case 'diode':
        case 'led': {
          const is = c.params.saturationCurrent ?? 1e-12;
          const vtBase = 0.02585;
          const vf =
            c.type === 'led'
              ? LED_VF_MAP[c.params.ledColor ?? 'red']
              : c.params.forwardDrop ?? 0.7;
          const nVt =
            c.type === 'led'
              ? vf / Math.log(0.015 / is)
              : (c.params.ideality ?? vf / (vtBase * Math.log(0.01 / is))) * vtBase;
          const vCrit = nVt * Math.log(nVt / (Math.SQRT2 * is));
          const rawVd = vNode(nodes[0]) - vNode(nodes[1]);
          const oldVd = prevDiodeV.get(c.id) ?? rawVd;
          const vd = iter === 0 ? rawVd : pnjLim(rawVd, oldVd, nVt, vCrit);
          prevDiodeV.set(c.id, vd);

          const x = vd / nVt;
          let expVal: number;
          let gd: number;
          if (x > 36) {
            const e36 = Math.exp(36);
            expVal = e36 * (1 + (x - 36));
            gd = (is / nVt) * e36 + 1e-11;
          } else {
            expVal = Math.exp(x);
            gd = (is / nVt) * expVal + 1e-11;
          }
          const id = is * (expVal - 1) + 1e-11 * vd;
          const ieq = id - gd * vd;

          stampG(nodes[0], nodes[1], gd);
          stampI(nodes[0], nodes[1], ieq);
          break;
        }

        case 'bjt_npn':
        case 'bjt_pnp': {
          const p = c.type === 'bjt_npn' ? 1 : -1;
          const bf = Math.max(1, c.params.beta ?? 150);
          const br = 2;
          const va = Math.max(10, c.params.earlyVoltage ?? 100);
          const is = 1e-13;
          const vt = 0.02585;
          const vCrit = vt * Math.log(vt / (Math.SQRT2 * is));

          const vB = vNode(nodes[0]);
          const vC = vNode(nodes[1]);
          const vE = vNode(nodes[2]);

          const rawVbe = p * (vB - vE);
          const rawVbc = p * (vB - vC);
          const [oldVbe, oldVbc] = prevBjtV.get(c.id) ?? [rawVbe, rawVbc];
          const vbe = iter === 0 ? rawVbe : pnjLim(rawVbe, oldVbe, vt, vCrit);
          const vbc = iter === 0 ? rawVbc : pnjLim(rawVbc, oldVbc, vt, vCrit);
          prevBjtV.set(c.id, [vbe, vbc]);

          const safeExp = (arg: number) => {
            if (arg > 34) {
              const e = Math.exp(34);
              return { val: e * (1 + (arg - 34)), deriv: e };
            }
            const e = Math.exp(arg);
            return { val: e, deriv: e };
          };

          const be = safeExp(vbe / vt);
          const bc = safeExp(vbc / vt);
          const ifwd = is * (be.val - 1);
          const irev = is * (bc.val - 1);
          const gmf = (is / vt) * be.deriv;
          const gmr = (is / vt) * bc.deriv;

          const vce = vbe - vbc;
          const early = Math.max(0.5, 1 + vce / va);
          const go = Math.max(1e-11, Math.abs(ifwd - irev) / va);

          const iB = p * (ifwd / bf + irev / br);
          const iC = p * ((ifwd - irev) * early - irev / br) + 1e-11 * (p * vce);
          const iE = -(iB + iC);

          // Partial derivatives wrt [vB, vC, vE]
          const gBB = gmf / bf + gmr / br + 1e-11;
          const gBC = -gmr / br;
          const gBE = -gmf / bf - 1e-11;

          const gCB = gmf * early - gmr * (early + 1 / br);
          const gCC = gmr * (early + 1 / br) + go + 1e-11;
          const gCE = -gmf * early - go - 1e-11;

          const gEB = -(gBB + gCB);
          const gEC = -(gBC + gCC);
          const gEE = -(gBE + gCE);

          // Use node voltages consistent with the limited vbe, vbc operating point
          const vB_eff = vE + p * vbe;
          const vC_eff = vB_eff - p * vbc;

          stamp3Terminal(
            nodes,
            [vB_eff, vC_eff, vE],
            [iB, iC, iE],
            [
              [gBB, gBC, gBE],
              [gCB, gCC, gCE],
              [gEB, gEC, gEE],
            ]
          );
          break;
        }

        case 'mosfet_n':
        case 'mosfet_p': {
          const isN = c.type === 'mosfet_n';
          const p = isN ? 1 : -1;
          const vthAbs = Math.abs(c.params.vth ?? 2.0);
          const kp = Math.max(1e-5, c.params.kp ?? 0.05);
          const lam = Math.max(0, c.params.lambda ?? 0.02);

          const vG = vNode(nodes[0]);
          const vD = vNode(nodes[1]);
          const vS = vNode(nodes[2]);

          const vdsRaw = p * (vD - vS);
          const reversed = vdsRaw < 0;
          const vgs = p * (vG - (reversed ? vD : vS));
          const vds = Math.abs(vdsRaw);

          const vov = vgs - vthAbs;
          let ids = 0;
          let gm = 0;
          let gds = 1e-10;

          if (vov > 0) {
            if (vds < vov) {
              // Triode region
              ids = kp * (vov * vds - 0.5 * vds * vds) * (1 + lam * vds);
              gm = kp * vds * (1 + lam * vds);
              gds = kp * (vov - vds) * (1 + lam * vds) + kp * (vov * vds - 0.5 * vds * vds) * lam + 1e-10;
            } else {
              // Saturation region
              ids = 0.5 * kp * vov * vov * (1 + lam * vds);
              gm = kp * vov * (1 + lam * vds);
              gds = 0.5 * kp * vov * vov * lam + 1e-10;
            }
          }

          const dir = reversed ? -1 : 1;
          const iD = p * dir * ids + 1e-10 * (vD - vS);
          const iS = -iD;
          const iG = 1e-11 * (vG - vS);

          // Construct Jacobian wrt [vG, vD, vS]
          const gDG = dir * gm;
          const gDD = reversed ? gds + gm + 1e-10 : gds + 1e-10;
          const gDS = reversed ? -(gds + 1e-10) : -(gds + gm + 1e-10);

          stamp3Terminal(
            nodes,
            [vG, vD, vS],
            [iG, iD, iS],
            [
              [1e-11, 0, -1e-11],
              [gDG, gDD, gDS],
              [-gDG - 1e-11, -gDD, -gDS + 1e-11],
            ]
          );
          break;
        }

        case 'triode': {
          // Terminals: G (0), P (1), K (2)
          const mu = c.params.mu ?? 100;
          const kp = c.params.korenKp ?? 600;
          const kvb = c.params.korenKvb ?? 300;
          const kg1 = c.params.korenKg1 ?? 1060;
          const ex = c.params.korenEx ?? 1.4;

          const vG = vNode(nodes[0]);
          const vP = vNode(nodes[1]);
          const vK = vNode(nodes[2]);
          const vpk = vP - vK;
          const vgk = vG - vK;

          const base = evalTriodeCurrents(vpk, vgk, mu, kp, kvb, kg1, ex);
          const eps = 1e-4;
          const dVgk = evalTriodeCurrents(vpk, vgk + eps, mu, kp, kvb, kg1, ex);
          const dVpk = evalTriodeCurrents(vpk + eps, vgk, mu, kp, kvb, kg1, ex);

          const gm = (dVgk.ip - base.ip) / eps;
          const gp = (dVpk.ip - base.ip) / eps + 1e-10;
          const gg = (dVgk.ig - base.ig) / eps + 1e-11;

          const iP = base.ip + 1e-10 * vpk;
          const iG = base.ig + 1e-11 * vgk;
          const iK = -(iP + iG);

          stamp3Terminal(
            nodes,
            [vG, vP, vK],
            [iG, iP, iK],
            [
              [gg, 0, -gg],
              [gm, gp, -(gm + gp)],
              [-(gg + gm), -gp, gg + gm + gp],
            ]
          );
          break;
        }
      }
    }

    const nextSol = solveLinearSystem(A, b, dim);
    if (!nextSol) {
      break;
    }

    let maxDelta = 0;
    for (let i = 0; i < N; i++) {
      const d = Math.abs(nextSol[i] - sol[i]);
      if (d > maxDelta) maxDelta = d;
    }
    // Damped update only for extreme jumps in nonlinear circuits
    if (maxDelta > 20 && iter < MAX_NR - 10) {
      const alpha = 0.5;
      for (let i = 0; i < dim; i++) {
        sol[i] = sol[i] + alpha * (nextSol[i] - sol[i]);
      }
    } else {
      sol = nextSol;
    }

    if (maxDelta < 1e-5) {
      converged = true;
      break;
    }
  }

  // Commit time step state
  state.time = nextTime;
  const nextMelody = advanceMelodyPosition(
    state.melodyNoteIdx,
    state.melodyNoteElapsed,
    state.melodyPhaseOffset,
    dt,
    melodyNoteDur
  );
  state.melodyNoteIdx = nextMelody.noteIdx;
  state.melodyNoteElapsed = nextMelody.noteElapsed;
  state.melodyPhaseOffset = nextMelody.phaseOffset;
  state.nodeVoltages.clear();
  for (let nodeId = 1; nodeId <= N; nodeId++) {
    state.nodeVoltages.set(nodeId, sol[nodeId - 1]);
  }

  const getV = (nodeId: number) => (nodeId > 0 ? sol[nodeId - 1] : 0);

  const nodeVoltagesObj: Record<string, number> = {};
  for (const [key, nodeId] of netlist.coordToNode.entries()) {
    nodeVoltagesObj[key] = getV(nodeId);
  }

  // Compute component telemetry & update reactive memory
  const componentData: Record<string, ComponentTelemetry> = {};

  for (const c of components) {
    const nodes = netlist.compNodes.get(c.id)!;
    const tV = nodes.map((nid) => getV(nid));

    let branchCurrent = 0;
    let voltageDrop = tV.length >= 2 ? tV[0] - tV[1] : 0;
    let power = 0;
    let terminalCurrents = tV.map(() => 0);
    let glowIntensity: number | undefined;
    let overloaded = false;
    let coneExcursion: number | undefined;

    switch (c.type) {
      case 'ground':
        break;

      case 'dc_source':
      case 'ac_source': {
        const k = branchMap.get(c.id)!;
        // MNA branch current flows out of + into source? Wait: stamp was A[nPlus][k] = +1, so +I_k leaves nPlus (enters + terminal)
        branchCurrent = sol[k];
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = -voltageDrop * branchCurrent; // Delivered power
        break;
      }

      case 'resistor': {
        const r = Math.max(1e-3, c.params.resistance ?? 1000);
        branchCurrent = voltageDrop / r;
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = voltageDrop * branchCurrent;
        break;
      }

      case 'potentiometer': {
        const rTotal = Math.max(1, c.params.resistance ?? 10000);
        const wiper = Math.max(0.001, Math.min(0.999, c.params.wiper ?? 0.5));
        const r1 = rTotal * wiper;
        const r2 = rTotal * (1 - wiper);
        const iAW = (tV[0] - tV[2]) / r1;
        const iWB = (tV[2] - tV[1]) / r2;
        branchCurrent = iAW;
        terminalCurrents = [iAW, -iWB, iWB - iAW];
        power = iAW * iAW * r1 + iWB * iWB * r2;
        break;
      }

      case 'switch': {
        const closed = c.params.closed ?? true;
        branchCurrent = voltageDrop * (closed ? 1e3 : 1e-10);
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = Math.abs(voltageDrop * branchCurrent);
        break;
      }

      case 'capacitor': {
        const cap = Math.max(1e-15, c.params.capacitance ?? 10e-6);
        const vPrev = state.capVoltages.get(c.id) ?? (c.params.initialVoltage ?? 0);
        branchCurrent = (cap / dt) * (voltageDrop - vPrev);
        state.capVoltages.set(c.id, voltageDrop);
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = voltageDrop * branchCurrent;
        break;
      }

      case 'inductor': {
        const ind = Math.max(1e-12, c.params.inductance ?? 10e-3);
        const rSer = 1e-3;
        const geq = 1 / (rSer + ind / dt);
        const iPrev = state.indCurrents.get(c.id) ?? 0;
        branchCurrent = geq * (voltageDrop + (ind / dt) * iPrev);
        state.indCurrents.set(c.id, branchCurrent);
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = voltageDrop * branchCurrent;
        break;
      }

      case 'speaker': {
        const rdc = Math.max(0.5, c.params.impedance ?? 8);
        const lvc = Math.max(1e-6, c.params.inductance ?? 0.5e-3);
        const geq = 1 / (rdc + lvc / dt);
        const iPrev = state.indCurrents.get(c.id) ?? 0;
        branchCurrent = geq * (voltageDrop + (lvc / dt) * iPrev);
        state.indCurrents.set(c.id, branchCurrent);
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = branchCurrent * branchCurrent * rdc;
        coneExcursion = Math.tanh(branchCurrent * 3.5);
        break;
      }

      case 'bulb': {
        const vNom = Math.max(0.5, c.params.nominalVoltage ?? 6);
        const pNom = Math.max(0.05, c.params.nominalPower ?? 3);
        const rHot = (vNom * vNom) / pNom;
        const rCold = rHot / 6;
        const temp = state.bulbTemp.get(c.id) ?? 0;
        const rNow = rCold + (rHot - rCold) * Math.min(1.4, Math.max(0, temp));
        branchCurrent = voltageDrop / rNow;
        power = voltageDrop * branchCurrent;
        const tau = 0.06;
        const nextTemp = temp + (dt / tau) * (power / pNom - temp);
        state.bulbTemp.set(c.id, Math.max(0, Math.min(2.0, nextTemp)));
        glowIntensity = Math.max(0, Math.min(1.3, nextTemp));
        overloaded = power > pNom * 1.8;
        terminalCurrents = [branchCurrent, -branchCurrent];
        break;
      }

      case 'transformer': {
        const nRatio = c.params.turnsRatio ?? 0.5;
        const lp = Math.max(1e-4, c.params.primaryInductance ?? 1.0);
        const rw = 0.05;
        const geq = 1 / (rw + lp / dt);
        const iMagPrev = state.indCurrents.get(c.id) ?? 0;
        const vp = tV[0] - tV[1];
        const iMag = geq * (vp + (lp / dt) * iMagPrev);
        state.indCurrents.set(c.id, iMag);

        const k = branchMap.get(c.id)!;
        const iS1 = sol[k];
        const iP1 = iMag - nRatio * iS1;
        branchCurrent = iS1;
        voltageDrop = tV[2] - tV[3];
        terminalCurrents = [iP1, -iP1, iS1, -iS1];
        power = Math.abs((tV[2] - tV[3]) * iS1);
        break;
      }

      case 'diode':
      case 'led': {
        const is = c.params.saturationCurrent ?? 1e-12;
        const vtBase = 0.02585;
        const vf =
          c.type === 'led'
            ? LED_VF_MAP[c.params.ledColor ?? 'red']
            : c.params.forwardDrop ?? 0.7;
        const nVt =
          c.type === 'led'
            ? vf / Math.log(0.015 / is)
            : (c.params.ideality ?? vf / (vtBase * Math.log(0.01 / is))) * vtBase;
        const vd = Math.max(-50, Math.min(20, voltageDrop));
        branchCurrent = is * (Math.exp(Math.min(vd / nVt, 42)) - 1);
        terminalCurrents = [branchCurrent, -branchCurrent];
        power = Math.max(0, voltageDrop * branchCurrent);
        if (c.type === 'led') {
          glowIntensity = Math.max(0, Math.min(1.2, branchCurrent / 0.02));
          overloaded = branchCurrent > 0.045;
        }
        break;
      }

      case 'bjt_npn':
      case 'bjt_pnp': {
        const p = c.type === 'bjt_npn' ? 1 : -1;
        const bf = Math.max(1, c.params.beta ?? 150);
        const br = 2;
        const va = Math.max(10, c.params.earlyVoltage ?? 100);
        const is = 1e-13;
        const vt = 0.02585;
        const vbe = p * (tV[0] - tV[2]);
        const vbc = p * (tV[0] - tV[1]);
        const vce = p * (tV[1] - tV[2]);
        const ifwd = is * (Math.exp(Math.min(vbe / vt, 42)) - 1);
        const irev = is * (Math.exp(Math.min(vbc / vt, 42)) - 1);
        const early = Math.max(0.5, 1 + vce / va);
        const iB = p * (ifwd / bf + irev / br);
        const iC = p * ((ifwd - irev) * early - irev / br);
        const iE = -(iB + iC);
        branchCurrent = iC;
        voltageDrop = tV[1] - tV[2];
        terminalCurrents = [iB, iC, iE];
        power = Math.max(0, tV[1] * iC + tV[0] * iB + tV[2] * iE);
        break;
      }

      case 'mosfet_n':
      case 'mosfet_p': {
        const isN = c.type === 'mosfet_n';
        const p = isN ? 1 : -1;
        const vthAbs = Math.abs(c.params.vth ?? 2.0);
        const kp = Math.max(1e-5, c.params.kp ?? 0.05);
        const lam = Math.max(0, c.params.lambda ?? 0.02);
        const vdsRaw = p * (tV[1] - tV[2]);
        const reversed = vdsRaw < 0;
        const vgs = p * (tV[0] - (reversed ? tV[1] : tV[2]));
        const vds = Math.abs(vdsRaw);
        const vov = vgs - vthAbs;
        let ids = 0;
        if (vov > 0) {
          ids =
            vds < vov
              ? kp * (vov * vds - 0.5 * vds * vds) * (1 + lam * vds)
              : 0.5 * kp * vov * vov * (1 + lam * vds);
        }
        const dir = reversed ? -1 : 1;
        const iD = p * dir * ids;
        branchCurrent = iD;
        voltageDrop = tV[1] - tV[2];
        terminalCurrents = [0, iD, -iD];
        power = Math.max(0, (tV[1] - tV[2]) * iD);
        break;
      }

      case 'triode': {
        const mu = c.params.mu ?? 100;
        const kp = c.params.korenKp ?? 600;
        const kvb = c.params.korenKvb ?? 300;
        const kg1 = c.params.korenKg1 ?? 1060;
        const ex = c.params.korenEx ?? 1.4;
        const { ip, ig } = evalTriodeCurrents(tV[1] - tV[2], tV[0] - tV[2], mu, kp, kvb, kg1, ex);
        branchCurrent = ip;
        voltageDrop = tV[1] - tV[2];
        terminalCurrents = [ig, ip, -(ip + ig)];
        power = Math.max(0, (tV[1] - tV[2]) * ip);
        glowIntensity = tV[1] - tV[2] > 5 ? Math.min(1, 0.35 + (ip * 150)) : 0.25;
        break;
      }
    }

    componentData[c.id] = {
      terminalVoltages: tV,
      terminalCurrents,
      branchCurrent,
      voltageDrop,
      power,
      glowIntensity,
      overloaded,
      coneExcursion,
    };
  }

  // Evaluate probes
  const probeValues: Record<string, number> = {};
  for (const probe of probes) {
    if (probe.kind === 'voltage') {
      const k = coordKey(probe.x, probe.y);
      let val = nodeVoltagesObj[k];
      if (val === undefined) {
        for (const w of wires) {
          if (pointOnSegment(probe.x, probe.y, w.x1, w.y1, w.x2, w.y2)) {
            const wk = coordKey(w.x1, w.y1);
            if (nodeVoltagesObj[wk] !== undefined) {
              val = nodeVoltagesObj[wk];
              nodeVoltagesObj[k] = val;
              break;
            }
          }
        }
      }
      probeValues[probe.id] = val ?? 0;
    } else if (probe.kind === 'current' && probe.componentId) {
      const data = componentData[probe.componentId];
      if (data) {
        if (probe.terminalIndex !== undefined && data.terminalCurrents[probe.terminalIndex] !== undefined) {
          probeValues[probe.id] = data.terminalCurrents[probe.terminalIndex];
        } else {
          probeValues[probe.id] = data.branchCurrent;
        }
      } else {
        probeValues[probe.id] = 0;
      }
    }
  }

  const snap: SimulationSnapshot = {
    time: nextTime,
    nodeVoltages: nodeVoltagesObj,
    componentData,
    probeValues,
    converged,
    iterationCount: iter,
  };
  state.lastSnapshot = snap;
  return snap;
}
