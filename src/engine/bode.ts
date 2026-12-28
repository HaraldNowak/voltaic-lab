import { CircuitComponent, CircuitProbe, CircuitWire } from '../types/circuit';
import { LED_VF_MAP } from './components';
import { buildNetlist, evalOpamp, evalPentodeCurrents } from './solver';

export interface BodeTracePoint {
  freqHz: number;
  magDb: number;
  gainLin: number;
  phaseDeg: number;
}

export interface BodeTrace {
  probeId: string;
  label: string;
  color: string;
  points: BodeTracePoint[];
}

export interface BodeSummary {
  probeId: string;
  label: string;
  peakGainDb: number;
  peakFreqHz: number;
  lowCutoffHz: number | null;
  highCutoffHz: number | null;
}

export interface BodeSweepResult {
  sourceId: string;
  sourceLabel: string;
  startHz: number;
  stopHz: number;
  freqs: number[];
  traces: BodeTrace[];
  summary: BodeSummary | null;
  dcConverged: boolean;
  error?: string;
}

function coordKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

function pointOnSegment(
  px: number,
  py: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return px === x1 && py === y1;
  const cross = (px - x1) * dy - (py - y1) * dx;
  if (Math.abs(cross) > 1e-4) return false;
  const dot = (px - x1) * dx + (py - y1) * dy;
  return dot >= -1e-4 && dot <= lenSq + 1e-4;
}

function evalTriodeCurrentsLocal(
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

function pnjLim(vNew: number, vOld: number, vt: number, vCrit: number): number {
  if (vNew > vCrit && Math.abs(vNew - vOld) > 2 * vt) {
    if (vOld > 0) {
      const arg = 1 + (vNew - vOld) / vt;
      vNew = arg > 0 ? vOld + vt * Math.log(arg) : vCrit;
    } else {
      vNew = vt * Math.log(Math.max(1e-12, vNew / vt));
    }
  }
  return Math.max(-50, Math.min(20, vNew));
}

function solveRealLinear(A: Float64Array[], b: Float64Array, n: number): Float64Array | null {
  const x = new Float64Array(n);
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
    if (maxVal < 1e-14) return null;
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

function solveComplexLinear(
  Ar: Float64Array[],
  Ai: Float64Array[],
  br: Float64Array,
  bi: Float64Array,
  n: number
): { xr: Float64Array; xi: Float64Array } | null {
  const xr = new Float64Array(n);
  const xi = new Float64Array(n);

  for (let i = 0; i < n; i++) {
    let maxRow = i;
    let maxMagSq = Ar[i][i] * Ar[i][i] + Ai[i][i] * Ai[i][i];
    for (let k = i + 1; k < n; k++) {
      const magSq = Ar[k][i] * Ar[k][i] + Ai[k][i] * Ai[k][i];
      if (magSq > maxMagSq) {
        maxMagSq = magSq;
        maxRow = k;
      }
    }
    if (maxMagSq < 1e-28) return null;
    if (maxRow !== i) {
      [Ar[i], Ar[maxRow]] = [Ar[maxRow], Ar[i]];
      [Ai[i], Ai[maxRow]] = [Ai[maxRow], Ai[i]];
      const tr = br[i];
      br[i] = br[maxRow];
      br[maxRow] = tr;
      const ti = bi[i];
      bi[i] = bi[maxRow];
      bi[maxRow] = ti;
    }

    const pr = Ar[i][i];
    const pi = Ai[i][i];
    const denom = pr * pr + pi * pi;

    for (let k = i + 1; k < n; k++) {
      const akr = Ar[k][i];
      const aki = Ai[k][i];
      if (akr === 0 && aki === 0) continue;
      // factor = A[k][i] / A[i][i]
      const fr = (akr * pr + aki * pi) / denom;
      const fi = (aki * pr - akr * pi) / denom;
      Ar[k][i] = 0;
      Ai[k][i] = 0;
      for (let j = i + 1; j < n; j++) {
        const ajr = Ar[i][j];
        const aji = Ai[i][j];
        Ar[k][j] -= fr * ajr - fi * aji;
        Ai[k][j] -= fr * aji + fi * ajr;
      }
      const bir = br[i];
      const bii = bi[i];
      br[k] -= fr * bir - fi * bii;
      bi[k] -= fr * bii + fi * bir;
    }
  }

  for (let i = n - 1; i >= 0; i--) {
    let sr = br[i];
    let si = bi[i];
    for (let j = i + 1; j < n; j++) {
      const aijr = Ar[i][j];
      const aiji = Ai[i][j];
      const xjr = xr[j];
      const xji = xi[j];
      sr -= aijr * xjr - aiji * xji;
      si -= aijr * xji + aiji * xjr;
    }
    const pr = Ar[i][i];
    const pi = Ai[i][i];
    const denom = pr * pr + pi * pi;
    xr[i] = (sr * pr + si * pi) / denom;
    xi[i] = (si * pr - sr * pi) / denom;
    if (!Number.isFinite(xr[i]) || !Number.isFinite(xi[i])) return null;
  }

  return { xr, xi };
}

function findProbeNodeId(
  probe: CircuitProbe,
  wires: CircuitWire[],
  coordToNode: Map<string, number>
): number | null {
  const k = coordKey(probe.x, probe.y);
  const direct = coordToNode.get(k);
  if (direct !== undefined) return direct;
  for (const w of wires) {
    if (pointOnSegment(probe.x, probe.y, w.x1, w.y1, w.x2, w.y2)) {
      const wk = coordKey(w.x1, w.y1);
      const found = coordToNode.get(wk);
      if (found !== undefined) return found;
    }
  }
  return null;
}

export function findSweepSource(components: CircuitComponent[]): CircuitComponent | null {
  return (
    components.find((c) => c.type === 'ac_source' && c.params.waveform === 'sweep') ?? null
  );
}

/**
 * Compute exact DC operating point + small-signal linearized AC Bode frequency sweep
 * for all visible voltage probes across the sweep source's logarithmic frequency range.
 */
export function computeBodeSweep(
  components: CircuitComponent[],
  wires: CircuitWire[],
  probes: CircuitProbe[],
  numPoints = 81
): BodeSweepResult | null {
  const source = findSweepSource(components);
  if (!source) return null;

  const startHz = Math.max(0.1, Math.min(1e6, source.params.sweepStartHz ?? 20));
  const stopHz = Math.max(startHz * 1.05, Math.min(1e7, source.params.sweepStopHz ?? 20000));

  const voltageProbes = probes.filter((p) => p.visible && p.kind === 'voltage');
  if (voltageProbes.length === 0) {
    return {
      sourceId: source.id,
      sourceLabel: source.label,
      startHz,
      stopHz,
      freqs: [],
      traces: [],
      summary: null,
      dcConverged: true,
      error: 'Attach at least one visible Voltage Probe (P) to plot its Bode response.',
    };
  }

  const netlist = buildNetlist(components, wires);
  const N = netlist.nodeCount;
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
    return {
      sourceId: source.id,
      sourceLabel: source.label,
      startHz,
      stopHz,
      freqs: [],
      traces: [],
      summary: null,
      dcConverged: false,
      error: 'Circuit has no active nodes.',
    };
  }

  const idx = (nodeId: number) => nodeId - 1;

  // --- Phase 1: Solve DC Operating Point (capacitors open, inductors/transformers at DCR) ---
  let sol: Float64Array<ArrayBufferLike> = new Float64Array(dim);
  const A: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const b = new Float64Array(dim);
  const prevDiodeV = new Map<string, number>();
  const prevBjtV = new Map<string, [number, number]>();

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
  const stampMat = (nodes: number[], vNodes: number[], currents: number[], jac: number[][]) => {
    const sz = nodes.length;
    for (let r = 0; r < sz; r++) {
      const nr = idx(nodes[r]);
      if (nr < 0) continue;
      let jv = 0;
      for (let c = 0; c < sz; c++) {
        jv += jac[r][c] * vNodes[c];
        const nc = idx(nodes[c]);
        if (nc >= 0) A[nr][nc] += jac[r][c];
      }
      b[nr] += jv - currents[r];
    }
  };

  let dcConverged = false;
  const MAX_DC_NR = 100;
  for (let iter = 0; iter < MAX_DC_NR; iter++) {
    for (let r = 0; r < dim; r++) A[r].fill(0);
    b.fill(0);
    for (let i = 0; i < N; i++) A[i][i] += 1e-10;

    const vNode = (nodeId: number) => (nodeId > 0 ? sol[nodeId - 1] : 0);

    for (const c of components) {
      const nodes = netlist.compNodes.get(c.id)!;
      switch (c.type) {
        case 'ground':
        case 'capacitor': // Open circuit at DC (tiny leakage stabilizes isolated coupling caps)
          if (c.type === 'capacitor') stampG(nodes[0], nodes[1], 1e-11);
          break;
        case 'dc_source':
        case 'ac_source': {
          const k = branchMap.get(c.id)!;
          const nPlus = idx(nodes[0]);
          const nMinus = idx(nodes[1]);
          const vs = c.type === 'dc_source' ? c.params.voltage ?? 9 : c.params.dcOffset ?? 0;
          if (nPlus >= 0) {
            A[nPlus][k] += 1;
            A[k][nPlus] += 1;
          }
          if (nMinus >= 0) {
            A[nMinus][k] -= 1;
            A[k][nMinus] -= 1;
          }
          A[k][k] -= 1e-5;
          b[k] += vs;
          break;
        }
        case 'resistor':
          stampG(nodes[0], nodes[1], 1 / Math.max(1e-3, c.params.resistance ?? 1000));
          break;
        case 'potentiometer': {
          const rTotal = Math.max(1, c.params.resistance ?? 10000);
          const wiper = Math.max(0.001, Math.min(0.999, c.params.wiper ?? 0.5));
          stampG(nodes[0], nodes[2], 1 / (rTotal * wiper));
          stampG(nodes[2], nodes[1], 1 / (rTotal * (1 - wiper)));
          break;
        }
        case 'switch':
        case 'push_button': {
          const defaultClosed = c.type === 'push_button' ? Boolean(c.params.normallyClosed) : true;
          stampG(nodes[0], nodes[1], (c.params.closed ?? defaultClosed) ? 1e3 : 1e-10);
          break;
        }
        case 'inductor':
          stampG(nodes[0], nodes[1], 1 / 1e-3);
          break;
        case 'speaker':
          stampG(nodes[0], nodes[1], 1 / Math.max(0.5, c.params.impedance ?? 8));
          break;
        case 'bulb': {
          const vNom = Math.max(0.5, c.params.nominalVoltage ?? 6);
          const pNom = Math.max(0.05, c.params.nominalPower ?? 3);
          const rHot = (vNom * vNom) / pNom;
          stampG(nodes[0], nodes[1], 1 / rHot);
          break;
        }
        case 'transformer': {
          const nRatio = c.params.turnsRatio ?? 0.5;
          stampG(nodes[0], nodes[1], 1 / 0.05);
          const k = branchMap.get(c.id)!;
          const p1 = idx(nodes[0]);
          const p2 = idx(nodes[1]);
          const s1 = idx(nodes[2]);
          const s2 = idx(nodes[3]);
          if (s1 >= 0) { A[s1][k] += 1; A[k][s1] += 1; }
          if (s2 >= 0) { A[s2][k] -= 1; A[k][s2] -= 1; }
          if (p1 >= 0) { A[p1][k] -= nRatio; A[k][p1] -= nRatio; }
          if (p2 >= 0) { A[p2][k] += nRatio; A[k][p2] += nRatio; }
          A[k][k] -= 0.05;
          break;
        }
        case 'diode':
        case 'led': {
          const is = c.params.saturationCurrent ?? 1e-12;
          const vtBase = 0.02585;
          const vf =
            c.type === 'led' ? LED_VF_MAP[c.params.ledColor ?? 'red'] : c.params.forwardDrop ?? 0.7;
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
          const expVal = x > 36 ? Math.exp(36) * (1 + (x - 36)) : Math.exp(x);
          const gd = (is / nVt) * (x > 36 ? Math.exp(36) : expVal) + 1e-11;
          const id = is * (expVal - 1) + 1e-11 * vd;
          stampG(nodes[0], nodes[1], gd);
          stampI(nodes[0], nodes[1], id - gd * vd);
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
          const safeExp = (arg: number) =>
            arg > 34
              ? { val: Math.exp(34) * (1 + (arg - 34)), deriv: Math.exp(34) }
              : { val: Math.exp(arg), deriv: Math.exp(arg) };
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
          const gBB = gmf / bf + gmr / br + 1e-11;
          const gBC = -gmr / br;
          const gBE = -gmf / bf - 1e-11;
          const gCB = gmf * early - gmr * (early + 1 / br);
          const gCC = gmr * (early + 1 / br) + go + 1e-11;
          const gCE = -gmf * early - go - 1e-11;
          const vB_eff = vE + p * vbe;
          const vC_eff = vB_eff - p * vbc;
          stampMat(
            nodes,
            [vB_eff, vC_eff, vE],
            [iB, iC, iE],
            [
              [gBB, gBC, gBE],
              [gCB, gCC, gCE],
              [-(gBB + gCB), -(gBC + gCC), -(gBE + gCE)],
            ]
          );
          break;
        }
        case 'mosfet_n':
        case 'mosfet_p': {
          const p = c.type === 'mosfet_n' ? 1 : -1;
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
              ids = kp * (vov * vds - 0.5 * vds * vds) * (1 + lam * vds);
              gm = kp * vds * (1 + lam * vds);
              gds = kp * (vov - vds) * (1 + lam * vds) + kp * (vov * vds - 0.5 * vds * vds) * lam + 1e-10;
            } else {
              ids = 0.5 * kp * vov * vov * (1 + lam * vds);
              gm = kp * vov * (1 + lam * vds);
              gds = 0.5 * kp * vov * vov * lam + 1e-10;
            }
          }
          const dir = reversed ? -1 : 1;
          const iD = p * dir * ids + 1e-10 * (vD - vS);
          const iS = -iD;
          const iG = 1e-11 * (vG - vS);
          const gDG = dir * gm;
          const gDD = reversed ? gds + gm + 1e-10 : gds + 1e-10;
          const gDS = reversed ? -(gds + 1e-10) : -(gds + gm + 1e-10);
          stampMat(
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
          const base = evalTriodeCurrentsLocal(vpk, vgk, mu, kp, kvb, kg1, ex);
          const eps = 1e-4;
          const dG = evalTriodeCurrentsLocal(vpk, vgk + eps, mu, kp, kvb, kg1, ex);
          const dP = evalTriodeCurrentsLocal(vpk + eps, vgk, mu, kp, kvb, kg1, ex);
          const gm = (dG.ip - base.ip) / eps;
          const gp = (dP.ip - base.ip) / eps + 1e-10;
          const gg = (dG.ig - base.ig) / eps + 1e-11;
          const iP = base.ip + 1e-10 * vpk;
          const iG = base.ig + 1e-11 * vgk;
          stampMat(
            nodes,
            [vG, vP, vK],
            [iG, iP, -(iP + iG)],
            [
              [gg, 0, -gg],
              [gm, gp, -(gm + gp)],
              [-(gg + gm), -gp, gg + gm + gp],
            ]
          );
          break;
        }
        case 'pentode': {
          const mu = c.params.mu ?? 11;
          const kp = c.params.korenKp ?? 60;
          const kvb = c.params.korenKvb ?? 24;
          const kg1 = c.params.korenKg1 ?? 650;
          const kg2 = c.params.korenKg2 ?? 2700;
          const ex = c.params.korenEx ?? 1.35;
          const vG1 = vNode(nodes[0]);
          const vG2 = vNode(nodes[1]);
          const vP = vNode(nodes[2]);
          const vK = vNode(nodes[3]);
          const vpk = vP - vK;
          const vg2k = vG2 - vK;
          const vg1k = vG1 - vK;
          const base = evalPentodeCurrents(vpk, vg2k, vg1k, mu, kp, kvb, kg1, kg2, ex);
          const eps = 1e-4;
          const dG1 = evalPentodeCurrents(vpk, vg2k, vg1k + eps, mu, kp, kvb, kg1, kg2, ex);
          const dG2 = evalPentodeCurrents(vpk, vg2k + eps, vg1k, mu, kp, kvb, kg1, kg2, ex);
          const dP = evalPentodeCurrents(vpk + eps, vg2k, vg1k, mu, kp, kvb, kg1, kg2, ex);
          const g11 = (dG1.ig1 - base.ig1) / eps + 1e-11;
          const g21 = (dG1.ig2 - base.ig2) / eps;
          const g22 = (dG2.ig2 - base.ig2) / eps + 1e-10;
          const g2p = (dP.ig2 - base.ig2) / eps;
          const gp1 = (dG1.ip - base.ip) / eps;
          const gp2 = (dG2.ip - base.ip) / eps;
          const gpp = (dP.ip - base.ip) / eps + 1e-10;
          const iG1 = base.ig1 + 1e-11 * vg1k;
          const iG2 = base.ig2 + 1e-10 * vg2k;
          const iP = base.ip + 1e-10 * vpk;
          const g1k = -g11;
          const g2k = -(g21 + g22 + g2p);
          const gpk = -(gp1 + gp2 + gpp);
          stampMat(
            nodes,
            [vG1, vG2, vP, vK],
            [iG1, iG2, iP, -(iG1 + iG2 + iP)],
            [
              [g11, 0, 0, g1k],
              [g21, g22, g2p, g2k],
              [gp1, gp2, gpp, gpk],
              [-(g11 + g21 + gp1), -(g22 + gp2), -(g2p + gpp), -(g1k + g2k + gpk)],
            ]
          );
          break;
        }
        case 'opamp': {
          const gain = Math.max(10, c.params.openLoopGain ?? 1e5);
          const railPos = c.params.railPos ?? 15;
          const railNeg = c.params.railNeg ?? -15;
          const gOut = 1 / Math.max(1, c.params.outputResistance ?? 50);
          const gIn = 1 / Math.max(1e3, c.params.inputImpedance ?? 1e7);
          const vP = vNode(nodes[0]);
          const vM = vNode(nodes[1]);
          const vOut = vNode(nodes[2]);
          const vd = vP - vM;
          const { vTarget, dv } = evalOpamp(vd, gain, railPos, railNeg);
          const iIn = gIn * vd;
          const iOut = gOut * (vOut - vTarget);
          stampMat(
            nodes,
            [vP, vM, vOut],
            [iIn, -iIn, iOut],
            [
              [gIn, -gIn, 0],
              [-gIn, gIn, 0],
              [-gOut * dv, gOut * dv, gOut],
            ]
          );
          break;
        }
      }
    }

    const nextSol = solveRealLinear(A, b, dim);
    if (!nextSol) break;
    let maxDelta = 0;
    for (let i = 0; i < N; i++) {
      const d = Math.abs(nextSol[i] - sol[i]);
      if (d > maxDelta) maxDelta = d;
    }
    if (maxDelta > 15 && iter < MAX_DC_NR - 15) {
      for (let i = 0; i < dim; i++) sol[i] += 0.5 * (nextSol[i] - sol[i]);
    } else {
      sol = nextSol;
    }
    if (maxDelta < 1e-5) {
      dcConverged = true;
      break;
    }
  }

  // --- Phase 2: Precompute constant real small-signal conductance matrix G at DC op point ---
  const vDc = (nodeId: number) => (nodeId > 0 ? sol[nodeId - 1] : 0);
  const G: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const stampRealG = (n1: number, n2: number, g: number) => {
    const i1 = idx(n1);
    const i2 = idx(n2);
    if (i1 >= 0) G[i1][i1] += g;
    if (i2 >= 0) G[i2][i2] += g;
    if (i1 >= 0 && i2 >= 0) {
      G[i1][i2] -= g;
      G[i2][i1] -= g;
    }
  };
  const stampRealJac = (nodes: number[], jac: number[][]) => {
    for (let r = 0; r < nodes.length; r++) {
      const nr = idx(nodes[r]);
      if (nr < 0) continue;
      for (let c = 0; c < nodes.length; c++) {
        const nc = idx(nodes[c]);
        if (nc >= 0) G[nr][nc] += jac[r][c];
      }
    }
  };

  for (let i = 0; i < N; i++) G[i][i] += 1e-10;

  for (const c of components) {
    const nodes = netlist.compNodes.get(c.id)!;
    switch (c.type) {
      case 'dc_source':
      case 'ac_source': {
        const k = branchMap.get(c.id)!;
        const nPlus = idx(nodes[0]);
        const nMinus = idx(nodes[1]);
        if (nPlus >= 0) { G[nPlus][k] += 1; G[k][nPlus] += 1; }
        if (nMinus >= 0) { G[nMinus][k] -= 1; G[k][nMinus] -= 1; }
        G[k][k] -= 1e-5;
        break;
      }
      case 'resistor':
        stampRealG(nodes[0], nodes[1], 1 / Math.max(1e-3, c.params.resistance ?? 1000));
        break;
      case 'potentiometer': {
        const rTotal = Math.max(1, c.params.resistance ?? 10000);
        const wiper = Math.max(0.001, Math.min(0.999, c.params.wiper ?? 0.5));
        stampRealG(nodes[0], nodes[2], 1 / (rTotal * wiper));
        stampRealG(nodes[2], nodes[1], 1 / (rTotal * (1 - wiper)));
        break;
      }
      case 'switch':
      case 'push_button': {
        const defaultClosed = c.type === 'push_button' ? Boolean(c.params.normallyClosed) : true;
        stampRealG(nodes[0], nodes[1], (c.params.closed ?? defaultClosed) ? 1e3 : 1e-10);
        break;
      }
      case 'bulb': {
        const vNom = Math.max(0.5, c.params.nominalVoltage ?? 6);
        const pNom = Math.max(0.05, c.params.nominalPower ?? 3);
        stampRealG(nodes[0], nodes[1], pNom / (vNom * vNom));
        break;
      }
      case 'transformer': {
        const nRatio = c.params.turnsRatio ?? 0.5;
        const k = branchMap.get(c.id)!;
        const p1 = idx(nodes[0]);
        const p2 = idx(nodes[1]);
        const s1 = idx(nodes[2]);
        const s2 = idx(nodes[3]);
        if (s1 >= 0) { G[s1][k] += 1; G[k][s1] += 1; }
        if (s2 >= 0) { G[s2][k] -= 1; G[k][s2] -= 1; }
        if (p1 >= 0) { G[p1][k] -= nRatio; G[k][p1] -= nRatio; }
        if (p2 >= 0) { G[p2][k] += nRatio; G[k][p2] += nRatio; }
        G[k][k] -= 0.05;
        break;
      }
      case 'diode':
      case 'led': {
        const is = c.params.saturationCurrent ?? 1e-12;
        const vtBase = 0.02585;
        const vf =
          c.type === 'led' ? LED_VF_MAP[c.params.ledColor ?? 'red'] : c.params.forwardDrop ?? 0.7;
        const nVt =
          c.type === 'led'
            ? vf / Math.log(0.015 / is)
            : (c.params.ideality ?? vf / (vtBase * Math.log(0.01 / is))) * vtBase;
        const vd = vDc(nodes[0]) - vDc(nodes[1]);
        const x = Math.min(36, vd / nVt);
        const gd = (is / nVt) * Math.exp(x) + 1e-11;
        stampRealG(nodes[0], nodes[1], gd);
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
        const vbe = p * (vDc(nodes[0]) - vDc(nodes[2]));
        const vbc = p * (vDc(nodes[0]) - vDc(nodes[1]));
        const be = Math.exp(Math.min(34, vbe / vt));
        const bc = Math.exp(Math.min(34, vbc / vt));
        const ifwd = is * (be - 1);
        const irev = is * (bc - 1);
        const gmf = (is / vt) * be;
        const gmr = (is / vt) * bc;
        const early = Math.max(0.5, 1 + (vbe - vbc) / va);
        const go = Math.max(1e-11, Math.abs(ifwd - irev) / va);
        const gBB = gmf / bf + gmr / br + 1e-11;
        const gBC = -gmr / br;
        const gBE = -gmf / bf - 1e-11;
        const gCB = gmf * early - gmr * (early + 1 / br);
        const gCC = gmr * (early + 1 / br) + go + 1e-11;
        const gCE = -gmf * early - go - 1e-11;
        stampRealJac(nodes, [
          [gBB, gBC, gBE],
          [gCB, gCC, gCE],
          [-(gBB + gCB), -(gBC + gCC), -(gBE + gCE)],
        ]);
        break;
      }
      case 'mosfet_n':
      case 'mosfet_p': {
        const p = c.type === 'mosfet_n' ? 1 : -1;
        const vthAbs = Math.abs(c.params.vth ?? 2.0);
        const kp = Math.max(1e-5, c.params.kp ?? 0.05);
        const lam = Math.max(0, c.params.lambda ?? 0.02);
        const vdsRaw = p * (vDc(nodes[1]) - vDc(nodes[2]));
        const reversed = vdsRaw < 0;
        const vgs = p * (vDc(nodes[0]) - (reversed ? vDc(nodes[1]) : vDc(nodes[2])));
        const vds = Math.abs(vdsRaw);
        const vov = vgs - vthAbs;
        let gm = 0;
        let gds = 1e-10;
        if (vov > 0) {
          if (vds < vov) {
            gm = kp * vds * (1 + lam * vds);
            gds = kp * (vov - vds) * (1 + lam * vds) + kp * (vov * vds - 0.5 * vds * vds) * lam + 1e-10;
          } else {
            gm = kp * vov * (1 + lam * vds);
            gds = 0.5 * kp * vov * vov * lam + 1e-10;
          }
        }
        const dir = reversed ? -1 : 1;
        const gDG = dir * gm;
        const gDD = reversed ? gds + gm + 1e-10 : gds + 1e-10;
        const gDS = reversed ? -(gds + 1e-10) : -(gds + gm + 1e-10);
        stampRealJac(nodes, [
          [1e-11, 0, -1e-11],
          [gDG, gDD, gDS],
          [-gDG - 1e-11, -gDD, -gDS + 1e-11],
        ]);
        break;
      }
      case 'triode': {
        const mu = c.params.mu ?? 100;
        const kp = c.params.korenKp ?? 600;
        const kvb = c.params.korenKvb ?? 300;
        const kg1 = c.params.korenKg1 ?? 1060;
        const ex = c.params.korenEx ?? 1.4;
        const vpk = vDc(nodes[1]) - vDc(nodes[2]);
        const vgk = vDc(nodes[0]) - vDc(nodes[2]);
        const eps = 1e-4;
        const base = evalTriodeCurrentsLocal(vpk, vgk, mu, kp, kvb, kg1, ex);
        const dG = evalTriodeCurrentsLocal(vpk, vgk + eps, mu, kp, kvb, kg1, ex);
        const dP = evalTriodeCurrentsLocal(vpk + eps, vgk, mu, kp, kvb, kg1, ex);
        const gm = (dG.ip - base.ip) / eps;
        const gp = (dP.ip - base.ip) / eps + 1e-10;
        const gg = (dG.ig - base.ig) / eps + 1e-11;
        stampRealJac(nodes, [
          [gg, 0, -gg],
          [gm, gp, -(gm + gp)],
          [-(gg + gm), -gp, gg + gm + gp],
        ]);
        break;
      }
      case 'pentode': {
        const mu = c.params.mu ?? 11;
        const kp = c.params.korenKp ?? 60;
        const kvb = c.params.korenKvb ?? 24;
        const kg1 = c.params.korenKg1 ?? 650;
        const kg2 = c.params.korenKg2 ?? 2700;
        const ex = c.params.korenEx ?? 1.35;
        const vpk = vDc(nodes[2]) - vDc(nodes[3]);
        const vg2k = vDc(nodes[1]) - vDc(nodes[3]);
        const vg1k = vDc(nodes[0]) - vDc(nodes[3]);
        const eps = 1e-4;
        const base = evalPentodeCurrents(vpk, vg2k, vg1k, mu, kp, kvb, kg1, kg2, ex);
        const dG1 = evalPentodeCurrents(vpk, vg2k, vg1k + eps, mu, kp, kvb, kg1, kg2, ex);
        const dG2 = evalPentodeCurrents(vpk, vg2k + eps, vg1k, mu, kp, kvb, kg1, kg2, ex);
        const dP = evalPentodeCurrents(vpk + eps, vg2k, vg1k, mu, kp, kvb, kg1, kg2, ex);
        const g11 = (dG1.ig1 - base.ig1) / eps + 1e-11;
        const g21 = (dG1.ig2 - base.ig2) / eps;
        const g22 = (dG2.ig2 - base.ig2) / eps + 1e-10;
        const g2p = (dP.ig2 - base.ig2) / eps;
        const gp1 = (dG1.ip - base.ip) / eps;
        const gp2 = (dG2.ip - base.ip) / eps;
        const gpp = (dP.ip - base.ip) / eps + 1e-10;
        const g1k = -g11;
        const g2k = -(g21 + g22 + g2p);
        const gpk = -(gp1 + gp2 + gpp);
        stampRealJac(nodes, [
          [g11, 0, 0, g1k],
          [g21, g22, g2p, g2k],
          [gp1, gp2, gpp, gpk],
          [-(g11 + g21 + gp1), -(g22 + gp2), -(g2p + gpp), -(g1k + g2k + gpk)],
        ]);
        break;
      }
      case 'opamp': {
        const gain = Math.max(10, c.params.openLoopGain ?? 1e5);
        const railPos = c.params.railPos ?? 15;
        const railNeg = c.params.railNeg ?? -15;
        const gOut = 1 / Math.max(1, c.params.outputResistance ?? 50);
        const gIn = 1 / Math.max(1e3, c.params.inputImpedance ?? 1e7);
        const vd = vDc(nodes[0]) - vDc(nodes[1]);
        const { dv } = evalOpamp(vd, gain, railPos, railNeg);
        stampRealJac(nodes, [
          [gIn, -gIn, 0],
          [-gIn, gIn, 0],
          [-gOut * dv, gOut * dv, gOut],
        ]);
        break;
      }
    }
  }

  // --- Phase 3: Complex AC sweep across log-spaced frequencies ---
  const logStart = Math.log10(startHz);
  const logStop = Math.log10(stopHz);
  const freqs: number[] = [];
  for (let i = 0; i < numPoints; i++) {
    const t = numPoints === 1 ? 0 : i / (numPoints - 1);
    freqs.push(Math.pow(10, logStart + t * (logStop - logStart)));
  }

  const probeNodes = voltageProbes.map((p) => ({
    probe: p,
    nodeId: findProbeNodeId(p, wires, netlist.coordToNode),
  }));

  const traces: BodeTrace[] = probeNodes.map(({ probe }) => ({
    probeId: probe.id,
    label: probe.label,
    color: probe.color,
    points: [],
  }));

  const prevPhaseDeg: Array<number | null> = traces.map(() => null);
  const srcBranch = branchMap.get(source.id)!;

  const Ar: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const Ai: Float64Array[] = Array.from({ length: dim }, () => new Float64Array(dim));
  const br = new Float64Array(dim);
  const bi = new Float64Array(dim);

  const stampComplexY = (n1: number, n2: number, yr: number, yi: number) => {
    const i1 = idx(n1);
    const i2 = idx(n2);
    if (i1 >= 0) { Ar[i1][i1] += yr; Ai[i1][i1] += yi; }
    if (i2 >= 0) { Ar[i2][i2] += yr; Ai[i2][i2] += yi; }
    if (i1 >= 0 && i2 >= 0) {
      Ar[i1][i2] -= yr; Ai[i1][i2] -= yi;
      Ar[i2][i1] -= yr; Ai[i2][i1] -= yi;
    }
  };

  for (let fIdx = 0; fIdx < freqs.length; fIdx++) {
    const f = freqs[fIdx];
    const omega = 2 * Math.PI * f;

    for (let r = 0; r < dim; r++) {
      Ar[r].set(G[r]);
      Ai[r].fill(0);
    }
    br.fill(0);
    bi.fill(0);
    br[srcBranch] = 1.0; // Unit AC stimulus => V(node) directly equals H(jω) = Vout / Vin

    for (const c of components) {
      const nodes = netlist.compNodes.get(c.id)!;
      if (c.type === 'capacitor') {
        const cap = Math.max(1e-15, c.params.capacitance ?? 10e-6);
        stampComplexY(nodes[0], nodes[1], 0, omega * cap);
      } else if (c.type === 'inductor') {
        const rSer = 1e-3;
        const xL = omega * Math.max(1e-12, c.params.inductance ?? 10e-3);
        const denom = rSer * rSer + xL * xL;
        stampComplexY(nodes[0], nodes[1], rSer / denom, -xL / denom);
      } else if (c.type === 'speaker') {
        const rdc = Math.max(0.5, c.params.impedance ?? 8);
        const xL = omega * Math.max(1e-6, c.params.inductance ?? 0.5e-3);
        const denom = rdc * rdc + xL * xL;
        stampComplexY(nodes[0], nodes[1], rdc / denom, -xL / denom);
      } else if (c.type === 'transformer') {
        const rw = 0.05;
        const xL = omega * Math.max(1e-4, c.params.primaryInductance ?? 1.0);
        const denom = rw * rw + xL * xL;
        stampComplexY(nodes[0], nodes[1], rw / denom, -xL / denom);
      }
    }

    const res = solveComplexLinear(Ar, Ai, br, bi, dim);
    if (!res) continue;

    for (let tIdx = 0; tIdx < probeNodes.length; tIdx++) {
      const nodeId = probeNodes[tIdx].nodeId;
      const vr = nodeId && nodeId > 0 ? res.xr[nodeId - 1] : 0;
      const vi = nodeId && nodeId > 0 ? res.xi[nodeId - 1] : 0;
      const mag = Math.hypot(vr, vi);
      const magDb = 20 * Math.log10(Math.max(1e-10, mag));
      let phaseDeg = (Math.atan2(vi, vr) * 180) / Math.PI;
      // Unwrap phase smoothly across adjacent frequency bins
      const prev = prevPhaseDeg[tIdx];
      if (prev !== null && Number.isFinite(phaseDeg) && Number.isFinite(prev)) {
        phaseDeg -= 360 * Math.round((phaseDeg - prev) / 360);
      }
      prevPhaseDeg[tIdx] = phaseDeg;

      traces[tIdx].points.push({
        freqHz: f,
        magDb,
        gainLin: mag,
        phaseDeg,
      });
    }
  }

  // Pick primary output trace (prefer last visible voltage probe not on source '+' terminal)
  const srcPlusNode = netlist.compNodes.get(source.id)?.[0] ?? -1;
  let summaryIdx = -1;
  for (let i = probeNodes.length - 1; i >= 0; i--) {
    if (probeNodes[i].nodeId !== srcPlusNode && traces[i].points.length > 0) {
      summaryIdx = i;
      break;
    }
  }
  if (summaryIdx === -1 && traces.length > 0 && traces[0].points.length > 0) {
    summaryIdx = 0;
  }

  let summary: BodeSummary | null = null;
  if (summaryIdx !== -1) {
    const tr = traces[summaryIdx];
    let peakIdx = 0;
    for (let i = 1; i < tr.points.length; i++) {
      if (tr.points[i].magDb > tr.points[peakIdx].magDb) peakIdx = i;
    }
    const peakGainDb = tr.points[peakIdx].magDb;
    const peakFreqHz = tr.points[peakIdx].freqHz;
    const targetDb = peakGainDb - 3.0;

    // Interpolate -3 dB low cutoff (searching left from peak)
    let lowCutoffHz: number | null = null;
    for (let i = peakIdx - 1; i >= 0; i--) {
      const p0 = tr.points[i];
      const p1 = tr.points[i + 1];
      if (p0.magDb <= targetDb && p1.magDb >= targetDb) {
        const frac = p1.magDb !== p0.magDb ? (targetDb - p0.magDb) / (p1.magDb - p0.magDb) : 0;
        lowCutoffHz = Math.pow(10, Math.log10(p0.freqHz) + frac * (Math.log10(p1.freqHz) - Math.log10(p0.freqHz)));
        break;
      }
    }

    // Interpolate -3 dB high cutoff (searching right from peak)
    let highCutoffHz: number | null = null;
    for (let i = peakIdx + 1; i < tr.points.length; i++) {
      const p0 = tr.points[i - 1];
      const p1 = tr.points[i];
      if (p0.magDb >= targetDb && p1.magDb <= targetDb) {
        const frac = p0.magDb !== p1.magDb ? (p0.magDb - targetDb) / (p0.magDb - p1.magDb) : 0;
        highCutoffHz = Math.pow(10, Math.log10(p0.freqHz) + frac * (Math.log10(p1.freqHz) - Math.log10(p0.freqHz)));
        break;
      }
    }

    summary = {
      probeId: tr.probeId,
      label: tr.label,
      peakGainDb,
      peakFreqHz,
      lowCutoffHz,
      highCutoffHz,
    };
  }

  return {
    sourceId: source.id,
    sourceLabel: source.label,
    startHz,
    stopHz,
    freqs,
    traces,
    summary,
    dcConverged,
  };
}
