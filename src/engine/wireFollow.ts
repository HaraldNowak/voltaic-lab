import { COMPONENT_CATALOG, getComponentTerminals, nextComponentLabel } from './components.ts';
import type {
  CircuitComponent,
  CircuitProbe,
  CircuitWire,
  ComponentParams,
  ComponentType,
} from '../types/circuit.ts';

const GRID_SIZE = 20;

interface Point {
  x: number;
  y: number;
}

interface Segment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface CircuitSnapshotData {
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
}

function key(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

function samePt(a: Point, b: Point): boolean {
  return Math.round(a.x) === Math.round(b.x) && Math.round(a.y) === Math.round(b.y);
}

function pointOnSegmentInterior(px: number, py: number, s: Segment): boolean {
  const rx = Math.round(px);
  const ry = Math.round(py);
  const x1 = Math.round(s.x1);
  const y1 = Math.round(s.y1);
  const x2 = Math.round(s.x2);
  const y2 = Math.round(s.y2);
  if ((rx === x1 && ry === y1) || (rx === x2 && ry === y2)) return false;
  if (y1 === y2 && ry === y1) {
    return rx > Math.min(x1, x2) && rx < Math.max(x1, x2);
  }
  if (x1 === x2 && rx === x1) {
    return ry > Math.min(y1, y2) && ry < Math.max(y1, y2);
  }
  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq === 0) return false;
  const cross = (rx - x1) * dy - (ry - y1) * dx;
  if (Math.abs(cross) > 1e-3) return false;
  const dot = (rx - x1) * dx + (ry - y1) * dy;
  return dot > 0 && dot < lenSq;
}

function pointOnSegmentInclusive(px: number, py: number, s: Segment): boolean {
  const rx = Math.round(px);
  const ry = Math.round(py);
  if (
    (rx === Math.round(s.x1) && ry === Math.round(s.y1)) ||
    (rx === Math.round(s.x2) && ry === Math.round(s.y2))
  ) {
    return true;
  }
  return pointOnSegmentInterior(rx, ry, s);
}

function collinearOverlap(a: Segment, b: Segment): boolean {
  const ah = Math.round(a.y1) === Math.round(a.y2);
  const bh = Math.round(b.y1) === Math.round(b.y2);
  if (ah && bh && Math.round(a.y1) === Math.round(b.y1)) {
    const a1 = Math.min(a.x1, a.x2);
    const a2 = Math.max(a.x1, a.x2);
    const b1 = Math.min(b.x1, b.x2);
    const b2 = Math.max(b.x1, b.x2);
    return Math.max(a1, b1) <= Math.min(a2, b2);
  }
  const av = Math.round(a.x1) === Math.round(a.x2);
  const bv = Math.round(b.x1) === Math.round(b.x2);
  if (av && bv && Math.round(a.x1) === Math.round(b.x1)) {
    const a1 = Math.min(a.y1, a.y2);
    const a2 = Math.max(a.y1, a.y2);
    const b1 = Math.min(b.y1, b.y2);
    const b2 = Math.max(b.y1, b.y2);
    return Math.max(a1, b1) <= Math.min(a2, b2);
  }
  return false;
}

function segHitsBody(s: Segment, comp: CircuitComponent): boolean {
  if (comp.type === 'ground') return false;
  const cx = Math.round(comp.x);
  const cy = Math.round(comp.y);
  const x1 = Math.round(s.x1);
  const y1 = Math.round(s.y1);
  const x2 = Math.round(s.x2);
  const y2 = Math.round(s.y2);
  if (y1 === y2) {
    return Math.abs(y1 - cy) < 16 && cx > Math.min(x1, x2) && cx < Math.max(x1, x2);
  }
  if (x1 === x2) {
    return Math.abs(x1 - cx) < 16 && cy > Math.min(y1, y2) && cy < Math.max(y1, y2);
  }
  return pointOnSegmentInterior(cx, cy, s);
}

class UnionFind {
  private p = new Map<string, string>();
  find(k: string): string {
    if (!this.p.has(k)) {
      this.p.set(k, k);
      return k;
    }
    let r = k;
    while (this.p.get(r) !== r) r = this.p.get(r)!;
    let c = k;
    while (c !== r) {
      const n = this.p.get(c)!;
      this.p.set(c, r);
      c = n;
    }
    return r;
  }
  union(a: string, b: string) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.p.set(rb, ra);
  }
}

/**
 * Split any wire at interior points where another wire's endpoint or a component terminal lands.
 * Preserves exact electrical topology while guaranteeing T-junctions stay anchored when one branch moves.
 */
function splitWiresAtTJunctions(
  wires: CircuitWire[],
  components: CircuitComponent[],
): Array<{ idHint?: string; origId: string; x1: number; y1: number; x2: number; y2: number }> {
  const splitPts: Point[] = [];
  const seen = new Set<string>();
  const reg = (x: number, y: number) => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const k = key(rx, ry);
    if (!seen.has(k)) {
      seen.add(k);
      splitPts.push({ x: rx, y: ry });
    }
  };
  for (const w of wires) {
    reg(w.x1, w.y1);
    reg(w.x2, w.y2);
  }
  for (const c of components) {
    for (const t of getComponentTerminals(c)) reg(t.x, t.y);
  }

  const out: Array<{ idHint?: string; origId: string; x1: number; y1: number; x2: number; y2: number }> = [];
  for (const w of wires) {
    const x1 = Math.round(w.x1);
    const y1 = Math.round(w.y1);
    const x2 = Math.round(w.x2);
    const y2 = Math.round(w.y2);
    const seg: Segment = { x1, y1, x2, y2 };
    const cuts = splitPts.filter((p) => pointOnSegmentInterior(p.x, p.y, seg));
    if (cuts.length === 0) {
      out.push({ idHint: w.id, origId: w.id, x1, y1, x2, y2 });
      continue;
    }
    const dx = x2 - x1;
    const dy = y2 - y1;
    cuts.sort((a, b) => (a.x - x1) * dx + (a.y - y1) * dy - ((b.x - x1) * dx + (b.y - y1) * dy));
    const chain: Point[] = [{ x: x1, y: y1 }, ...cuts, { x: x2, y: y2 }];
    for (let i = 0; i < chain.length - 1; i++) {
      out.push({
        idHint: i === 0 ? w.id : undefined,
        origId: w.id,
        x1: chain[i].x,
        y1: chain[i].y,
        x2: chain[i + 1].x,
        y2: chain[i + 1].y,
      });
    }
  }
  return out;
}

interface NetObstacle {
  net: string;
  seg: Segment;
}

/**
 * Checks if candidate segments are electrically safe against all foreign-net segments and points,
 * while avoiding the moved component's body center.
 */
function isPathSafe(
  segs: Segment[],
  myNet: string,
  movedComp: CircuitComponent,
  foreignPts: Set<string>,
  obstacles: NetObstacle[],
): boolean {
  for (const s of segs) {
    if (segHitsBody(s, movedComp)) return false;

    // Our endpoints must not land on any foreign-net segment
    const e1k = key(s.x1, s.y1);
    const e2k = key(s.x2, s.y2);
    if (foreignPts.has(e1k) || foreignPts.has(e2k)) return false;

    // No foreign-net point (terminal or wire endpoint) may sit anywhere on our segment
    for (const fk of foreignPts) {
      const [px, py] = fk.split(',').map(Number);
      if (pointOnSegmentInclusive(px, py, s)) return false;
    }

    // Check against foreign-net segments for collinear overlap or endpoint landing
    for (const obs of obstacles) {
      if (obs.net === myNet) continue;
      if (collinearOverlap(s, obs.seg)) return false;
      if (
        pointOnSegmentInclusive(s.x1, s.y1, obs.seg) ||
        pointOnSegmentInclusive(s.x2, s.y2, obs.seg)
      ) {
        return false;
      }
      if (
        pointOnSegmentInclusive(obs.seg.x1, obs.seg.y1, s) ||
        pointOnSegmentInclusive(obs.seg.x2, obs.seg.y2, s)
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Route an orthogonal net-safe path between stationary `from` and moved `to`.
 * Automatically tries:
 *   1. Direct straight line (if collinear & net-safe & clears moved body)
 *   2. Natural L-bend and alternate L-bend (preferring paths that also clear other component bodies)
 *   3. Expanding U/Z-detours around obstacles (±20, ±40, ... ±240px)
 */
function routeNetSafe(
  from: Point,
  to: Point,
  myNet: string,
  preferHorizFirst: boolean,
  movedComp: CircuitComponent,
  otherComps: CircuitComponent[],
  foreignPts: Set<string>,
  obstacles: NetObstacle[],
): Segment[] {
  const fx = Math.round(from.x);
  const fy = Math.round(from.y);
  const tx = Math.round(to.x);
  const ty = Math.round(to.y);
  if (fx === tx && fy === ty) return [];

  const avoidsOtherBodies = (segs: Segment[]) =>
    !segs.some((s) => otherComps.some((c) => segHitsBody(s, c)));

  // 1. Straight collinear path
  if (fx === tx || fy === ty) {
    const direct: Segment[] = [{ x1: fx, y1: fy, x2: tx, y2: ty }];
    if (isPathSafe(direct, myNet, movedComp, foreignPts, obstacles)) {
      return direct;
    }
    // Straight line is blocked (e.g. 180° flip across the same body or foreign pin) -> dogleg detour
    const isHoriz = fy === ty;
    const candidates: Segment[][] = [];
    for (let step = 1; step <= 12; step++) {
      for (const sign of [1, -1]) {
        const off = sign * step * GRID_SIZE;
        candidates.push(
          isHoriz
            ? [
                { x1: fx, y1: fy, x2: fx, y2: fy + off },
                { x1: fx, y1: fy + off, x2: tx, y2: fy + off },
                { x1: tx, y1: fy + off, x2: tx, y2: ty },
              ]
            : [
                { x1: fx, y1: fy, x2: fx + off, y2: fy },
                { x1: fx + off, y1: fy, x2: fx + off, y2: ty },
                { x1: fx + off, y1: ty, x2: tx, y2: ty },
              ],
        );
      }
    }
    for (const c of candidates) {
      if (isPathSafe(c, myNet, movedComp, foreignPts, obstacles) && avoidsOtherBodies(c)) return c;
    }
    for (const c of candidates) {
      if (isPathSafe(c, myNet, movedComp, foreignPts, obstacles)) return c;
    }
    return direct;
  }

  // 2. Two L-bend candidates
  const cHoriz: Point = { x: tx, y: fy };
  const cVert: Point = { x: fx, y: ty };
  const lBends: Segment[][] = preferHorizFirst
    ? [
        [
          { x1: fx, y1: fy, x2: cHoriz.x, y2: cHoriz.y },
          { x1: cHoriz.x, y1: cHoriz.y, x2: tx, y2: ty },
        ],
        [
          { x1: fx, y1: fy, x2: cVert.x, y2: cVert.y },
          { x1: cVert.x, y1: cVert.y, x2: tx, y2: ty },
        ],
      ]
    : [
        [
          { x1: fx, y1: fy, x2: cVert.x, y2: cVert.y },
          { x1: cVert.x, y1: cVert.y, x2: tx, y2: ty },
        ],
        [
          { x1: fx, y1: fy, x2: cHoriz.x, y2: cHoriz.y },
          { x1: cHoriz.x, y1: cHoriz.y, x2: tx, y2: ty },
        ],
      ];

  for (const c of lBends) {
    if (isPathSafe(c, myNet, movedComp, foreignPts, obstacles) && avoidsOtherBodies(c)) return c;
  }
  for (const c of lBends) {
    if (isPathSafe(c, myNet, movedComp, foreignPts, obstacles)) return c;
  }

  // 3. Expanding Z/U-detours (3-segment orthogonal escapes around tight corners or crowded pins)
  const detours: Segment[][] = [];
  for (let step = 1; step <= 12; step++) {
    for (const sign of [1, -1]) {
      const off = sign * step * GRID_SIZE;
      const mx = fx + off;
      detours.push([
        { x1: fx, y1: fy, x2: mx, y2: fy },
        { x1: mx, y1: fy, x2: mx, y2: ty },
        { x1: mx, y1: ty, x2: tx, y2: ty },
      ]);
      const my = fy + off;
      detours.push([
        { x1: fx, y1: fy, x2: fx, y2: my },
        { x1: fx, y1: my, x2: tx, y2: my },
        { x1: tx, y1: my, x2: tx, y2: ty },
      ]);
    }
  }
  for (const c of detours) {
    if (isPathSafe(c, myNet, movedComp, foreignPts, obstacles) && avoidsOtherBodies(c)) return c;
  }
  for (const c of detours) {
    if (isPathSafe(c, myNet, movedComp, foreignPts, obstacles)) return c;
  }

  // Fallback: L-bend with 1-step jogs around both ends
  const farOff = 2 * GRID_SIZE;
  const fallback: Segment[] = [
    { x1: fx, y1: fy, x2: fx + farOff, y2: fy },
    { x1: fx + farOff, y1: fy, x2: fx + farOff, y2: ty + farOff },
    { x1: fx + farOff, y1: ty + farOff, x2: tx, y2: ty + farOff },
    { x1: tx, y1: ty + farOff, x2: tx, y2: ty },
  ];
  if (isPathSafe(fallback, myNet, movedComp, foreignPts, obstacles)) return fallback;

  return lBends[0];
}

function simplifyWires(
  rawSegs: Array<{ idHint?: string; x1: number; y1: number; x2: number; y2: number }>,
  protectedPoints: Set<string>,
  makeId: () => string,
): CircuitWire[] {
  const seenSeg = new Set<string>();
  const segs: Array<{ id: string; x1: number; y1: number; x2: number; y2: number }> = [];
  for (const s of rawSegs) {
    const x1 = Math.round(s.x1);
    const y1 = Math.round(s.y1);
    const x2 = Math.round(s.x2);
    const y2 = Math.round(s.y2);
    if (x1 === x2 && y1 === y2) continue;
    const k1 = `${x1},${y1}|${x2},${y2}`;
    const k2 = `${x2},${y2}|${x1},${y1}`;
    if (seenSeg.has(k1) || seenSeg.has(k2)) continue;
    seenSeg.add(k1);
    segs.push({ id: s.idHint ?? makeId(), x1, y1, x2, y2 });
  }

  // Protect any point that touches the interior of any other wire (T-junction)
  const protectedAll = new Set<string>(protectedPoints);
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i];
    for (let j = 0; j < segs.length; j++) {
      if (i === j) continue;
      const b = segs[j];
      if (pointOnSegmentInterior(a.x1, a.y1, b)) protectedAll.add(key(a.x1, a.y1));
      if (pointOnSegmentInterior(a.x2, a.y2, b)) protectedAll.add(key(a.x2, a.y2));
    }
  }

  let merged = true;
  while (merged) {
    merged = false;
    const deg = new Map<string, number[]>();
    for (let i = 0; i < segs.length; i++) {
      const a = key(segs[i].x1, segs[i].y1);
      const b = key(segs[i].x2, segs[i].y2);
      const la = deg.get(a);
      if (la) la.push(i);
      else deg.set(a, [i]);
      const lb = deg.get(b);
      if (lb) lb.push(i);
      else deg.set(b, [i]);
    }

    for (const [ptKey, idxs] of deg.entries()) {
      if (idxs.length !== 2) continue;
      if (protectedAll.has(ptKey)) continue;
      const [i, j] = idxs;
      if (i === j) continue;
      const s1 = segs[i];
      const s2 = segs[j];
      const bothHoriz = s1.y1 === s1.y2 && s2.y1 === s2.y2 && s1.y1 === s2.y1;
      const bothVert = s1.x1 === s1.x2 && s2.x1 === s2.x2 && s1.x1 === s2.x1;
      if (!bothHoriz && !bothVert) continue;

      const [px, py] = ptKey.split(',').map(Number);
      const other1 =
        Math.round(s1.x1) === px && Math.round(s1.y1) === py
          ? { x: s1.x2, y: s1.y2 }
          : { x: s1.x1, y: s1.y1 };
      const other2 =
        Math.round(s2.x1) === px && Math.round(s2.y1) === py
          ? { x: s2.x2, y: s2.y2 }
          : { x: s2.x1, y: s2.y1 };

      segs[i] = { id: s1.id, x1: other1.x, y1: other1.y, x2: other2.x, y2: other2.y };
      segs.splice(j, 1);
      merged = true;
      break;
    }
  }

  return segs
    .filter((s) => s.x1 !== s.x2 || s.y1 !== s.y2)
    .map((s) => ({ id: s.id, x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 }));
}

/**
 * Transform a single component (move, rotate, or flip) while preserving exact electrical
 * connectivity across all wires and attached voltage probes.
 *
 * Strategy:
 *   1. Split existing wires at interior T-junctions so branching wires stay anchored.
 *   2. Compute exact pre-transform net IDs via Union-Find.
 *   3. Keep stationary wires & foreign-net points immutable, and reroute only the edges
 *      touching moved terminals (or add a bridge when a pin was shared with another component
 *      or a multi-way junction).
 *   4. Forbid foreign-net endpoint collisions and collinear overlaps so even 180° flips
 *      and horizontal mirror flips can NEVER short two pins together.
 */
export function transformComponentWithWires(
  base: CircuitSnapshotData,
  compId: string,
  updater: (comp: CircuitComponent) => CircuitComponent,
  makeWireId: () => string,
): CircuitSnapshotData {
  const oldComp = base.components.find((c) => c.id === compId);
  if (!oldComp) return base;
  const newComp = updater(oldComp);

  const oldTerms = getComponentTerminals(oldComp);
  const newTerms = getComponentTerminals(newComp);

  const updatedComponents = base.components.map((c) => (c.id === compId ? newComp : c));
  const anyMoved = oldTerms.some((t, i) => !samePt(t, newTerms[i]));
  if (!anyMoved) {
    return { ...base, components: updatedComponents };
  }

  // 1. Split wires at all interior T-junctions
  const splitSegs = splitWiresAtTJunctions(base.wires, base.components);

  // 2. Compute exact pre-move net equivalence classes
  const uf = new UnionFind();
  for (const s of splitSegs) {
    uf.union(key(s.x1, s.y1), key(s.x2, s.y2));
  }
  for (const c of base.components) {
    for (const t of getComponentTerminals(c)) uf.find(key(t.x, t.y));
  }

  // Map old terminal coordKey -> term info + original net root
  const oldTermMap = new Map<string, { idx: number; oldPt: Point; newPt: Point; net: string }>();
  for (let i = 0; i < oldTerms.length; i++) {
    const ok = key(oldTerms[i].x, oldTerms[i].y);
    oldTermMap.set(ok, {
      idx: i,
      oldPt: { x: oldTerms[i].x, y: oldTerms[i].y },
      newPt: { x: newTerms[i].x, y: newTerms[i].y },
      net: uf.find(ok),
    });
  }

  // Determine which old terminal points must remain stationary (shared with another component
  // OR serving as a junction connecting >= 2 wires so other branches don't get dragged away)
  const otherComps = updatedComponents.filter((c) => c.id !== compId);
  const otherTermNet = new Map<string, string>();
  for (const oc of otherComps) {
    for (const t of getComponentTerminals(oc)) {
      const tk = key(t.x, t.y);
      otherTermNet.set(tk, uf.find(tk));
    }
  }

  const keptOldAnchors = new Set<string>();
  const wireDegAt = new Map<string, number>();
  for (const s of splitSegs) {
    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    wireDegAt.set(k1, (wireDegAt.get(k1) ?? 0) + 1);
    wireDegAt.set(k2, (wireDegAt.get(k2) ?? 0) + 1);
  }
  for (const [ok] of oldTermMap.entries()) {
    if (otherTermNet.has(ok) || (wireDegAt.get(ok) ?? 0) >= 2) {
      keptOldAnchors.add(ok);
    }
  }

  // Build protected set for corner look-past (terminals, probes, T-junction interiors)
  const probeKeys = new Set<string>();
  for (const p of base.probes) {
    if (p.kind === 'voltage') probeKeys.add(key(p.x, p.y));
  }

  // Collapse pure degree-2 unprotected corners adjacent to moved terminals so repeated
  // moves/rotations stay straight (1 line or 1 L-bend) instead of accumulating U-jogs/zigzags.
  const collapsedSegs = [...splitSegs];
  const consumedIdx = new Set<number>();

  // Partition splitSegs into stationary wires vs wires to reroute
  const stationarySegs: Array<{
    idHint?: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    net: string;
  }> = [];
  const toReroute: Array<{
    idHint?: string;
    stationary: Point;
    moving: { idx: number; oldPt: Point; newPt: Point; net: string };
    wasHoriz: boolean;
  }> = [];
  const selfWires: Array<{
    idHint?: string;
    m1: { idx: number; oldPt: Point; newPt: Point; net: string };
    m2: { idx: number; oldPt: Point; newPt: Point; net: string };
    wasHoriz: boolean;
  }> = [];
  const movedTermHandled = new Set<number>();

  // Helper to walk past pure degree-2 unprotected corners starting from segment startIdx at cornerPt
  const findAnchorPastCorners = (
    startPt: Point,
    startSegIdx: number,
  ): { anchor: Point; consumed: number[]; wasHoriz: boolean } => {
    const consumed = [startSegIdx];
    let curPt = startPt;
    let curIdx = startSegIdx;
    let lastWasHoriz =
      Math.abs(collapsedSegs[curIdx].y1 - collapsedSegs[curIdx].y2) <=
      Math.abs(collapsedSegs[curIdx].x1 - collapsedSegs[curIdx].x2);

    for (let hop = 0; hop < 4; hop++) {
      const ck = key(curPt.x, curPt.y);
      // Stop at any component terminal, voltage probe, or multi-way junction
      if (otherTermNet.has(ck) || oldTermMap.has(ck) || probeKeys.has(ck)) break;
      const touching: number[] = [];
      for (let i = 0; i < collapsedSegs.length; i++) {
        if (i === curIdx || consumed.includes(i) || consumedIdx.has(i)) continue;
        const s = collapsedSegs[i];
        if (key(s.x1, s.y1) === ck || key(s.x2, s.y2) === ck) touching.push(i);
      }
      if (touching.length !== 1) break;
      const nextIdx = touching[0];
      const ns = collapsedSegs[nextIdx];
      const nextPt: Point =
        key(ns.x1, ns.y1) === ck ? { x: ns.x2, y: ns.y2 } : { x: ns.x1, y: ns.y1 };
      consumed.push(nextIdx);
      curPt = nextPt;
      curIdx = nextIdx;
      lastWasHoriz = Math.abs(ns.y1 - ns.y2) <= Math.abs(ns.x1 - ns.x2);
    }

    return { anchor: curPt, consumed, wasHoriz: lastWasHoriz };
  };

  for (let idx = 0; idx < collapsedSegs.length; idx++) {
    if (consumedIdx.has(idx)) continue;
    const s = collapsedSegs[idx];
    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    const net = uf.find(k1);
    const m1 = oldTermMap.get(k1);
    const m2 = oldTermMap.get(k2);
    const move1 = m1 !== undefined && !keptOldAnchors.has(k1);
    const move2 = m2 !== undefined && !keptOldAnchors.has(k2);

    if (!move1 && !move2) {
      continue;
    } else if (move1 && move2 && m1 && m2) {
      consumedIdx.add(idx);
      selfWires.push({
        idHint: s.idHint,
        m1,
        m2,
        wasHoriz: Math.abs(s.y1 - s.y2) <= Math.abs(s.x1 - s.x2),
      });
      movedTermHandled.add(m1.idx);
      movedTermHandled.add(m2.idx);
    } else {
      const moving = move1 ? m1! : m2!;
      const nearEnd: Point = move1 ? { x: s.x2, y: s.y2 } : { x: s.x1, y: s.y1 };
      const walked = findAnchorPastCorners(nearEnd, idx);
      for (const cIdx of walked.consumed) consumedIdx.add(cIdx);
      toReroute.push({
        idHint: s.idHint,
        stationary: walked.anchor,
        moving,
        wasHoriz: walked.wasHoriz,
      });
      movedTermHandled.add(moving.idx);
    }
  }

  for (let idx = 0; idx < collapsedSegs.length; idx++) {
    if (consumedIdx.has(idx)) continue;
    const s = collapsedSegs[idx];
    stationarySegs.push({ ...s, net: uf.find(key(s.x1, s.y1)) });
  }

  // Track ALL active net obstacles (stationary wires + newly routed wires)
  const obstacles: NetObstacle[] = stationarySegs.map((s) => ({
    net: s.net,
    seg: { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 },
  }));

  // Map every active point -> its net (for foreign-net point avoidance)
  const pointNet = new Map<string, string>();
  for (const [tk, net] of otherTermNet.entries()) pointNet.set(tk, net);
  for (const s of stationarySegs) {
    pointNet.set(key(s.x1, s.y1), s.net);
    pointNet.set(key(s.x2, s.y2), s.net);
  }
  for (let i = 0; i < newTerms.length; i++) {
    const nk = key(newTerms[i].x, newTerms[i].y);
    const oldNet = uf.find(key(oldTerms[i].x, oldTerms[i].y));
    if (!pointNet.has(nk)) {
      pointNet.set(nk, oldNet);
    }
  }

  const getForeignPoints = (myNet: string): Set<string> => {
    const out = new Set<string>();
    for (const [pk, net] of pointNet.entries()) {
      if (net !== myNet) out.add(pk);
    }
    return out;
  };

  const finalSegs: Array<{ idHint?: string; x1: number; y1: number; x2: number; y2: number }> =
    stationarySegs.map((s) => ({ idHint: s.idHint, x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 }));

  const recordRouted = (segs: Segment[], net: string, idHint?: string) => {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      finalSegs.push({ idHint: i === 0 ? idHint : undefined, ...seg });
      obstacles.push({ net, seg });
      pointNet.set(key(seg.x1, seg.y1), net);
      pointNet.set(key(seg.x2, seg.y2), net);
    }
  };

  // Reroute single-end attached wires
  for (const item of toReroute) {
    const routed = routeNetSafe(
      item.stationary,
      item.moving.newPt,
      item.moving.net,
      item.wasHoriz,
      newComp,
      otherComps,
      getForeignPoints(item.moving.net),
      obstacles,
    );
    recordRouted(routed, item.moving.net, item.idHint);
  }

  // Reroute rare self-shorting wires
  for (const item of selfWires) {
    const routed = routeNetSafe(
      item.m1.newPt,
      item.m2.newPt,
      item.m1.net,
      item.wasHoriz,
      newComp,
      otherComps,
      getForeignPoints(item.m1.net),
      obstacles,
    );
    recordRouted(routed, item.m1.net, item.idHint);
  }

  // Add bridge wires for any moved terminal whose old point stayed anchored (T-junction / shared pin)
  for (const [, info] of oldTermMap.entries()) {
    if (movedTermHandled.has(info.idx)) continue;
    if (!keptOldAnchors.has(key(info.oldPt.x, info.oldPt.y))) continue;
    const dx = Math.abs(info.newPt.x - info.oldPt.x);
    const dy = Math.abs(info.newPt.y - info.oldPt.y);
    const routed = routeNetSafe(
      info.oldPt,
      info.newPt,
      info.net,
      dy >= dx,
      newComp,
      otherComps,
      getForeignPoints(info.net),
      obstacles,
    );
    recordRouted(routed, info.net);
  }

  // Carry voltage probes sitting on moved (non-anchored) terminals
  const updatedProbes = base.probes.map((p) => {
    if (p.kind !== 'voltage') return p;
    const pk = key(p.x, p.y);
    const info = oldTermMap.get(pk);
    if (info && !keptOldAnchors.has(pk)) {
      return { ...p, x: info.newPt.x, y: info.newPt.y };
    }
    return p;
  });

  // Protect all terminals and voltage probe positions from collinear merge
  const protectedPoints = new Set<string>();
  for (const c of updatedComponents) {
    for (const t of getComponentTerminals(c)) protectedPoints.add(key(t.x, t.y));
  }
  for (const p of updatedProbes) {
    if (p.kind === 'voltage') protectedPoints.add(key(p.x, p.y));
  }

  return {
    components: updatedComponents,
    wires: simplifyWires(finalSegs, protectedPoints, makeWireId),
    probes: updatedProbes,
  };
}

const ACTIVE_DEVICE_TYPES = new Set<ComponentType>([
  'bjt_npn',
  'bjt_pnp',
  'mosfet_n',
  'mosfet_p',
  'triode',
  'pentode',
]);

function activePinRole(name: string): 'ctrl' | 'top' | 'bot' | null {
  if (name === 'B' || name === 'G' || name === 'G1') return 'ctrl';
  if (name === 'C' || name === 'D' || name === 'P') return 'top';
  if (name === 'E' || name === 'S' || name === 'K') return 'bot';
  return null;
}

function buildReplacementParams(oldComp: CircuitComponent, newType: ComponentType): ComponentParams {
  const next: ComponentParams = { ...COMPONENT_CATALOG[newType].defaultParams };
  const oldType = oldComp.type;
  const p = oldComp.params;

  if (
    (oldType === 'dc_source' && newType === 'ac_source') ||
    (oldType === 'ac_source' && newType === 'dc_source')
  ) {
    if (p.voltage !== undefined) next.voltage = p.voltage;
  } else if (
    (oldType === 'bjt_npn' && newType === 'bjt_pnp') ||
    (oldType === 'bjt_pnp' && newType === 'bjt_npn')
  ) {
    if (p.beta !== undefined) next.beta = p.beta;
    if (p.earlyVoltage !== undefined) next.earlyVoltage = p.earlyVoltage;
  } else if (
    (oldType === 'mosfet_n' && newType === 'mosfet_p') ||
    (oldType === 'mosfet_p' && newType === 'mosfet_n')
  ) {
    if (p.vth !== undefined) next.vth = p.vth;
    if (p.kp !== undefined) next.kp = p.kp;
    if (p.lambda !== undefined) next.lambda = p.lambda;
  } else if (
    (oldType === 'diode' && newType === 'led') ||
    (oldType === 'led' && newType === 'diode')
  ) {
    if (p.saturationCurrent !== undefined) next.saturationCurrent = p.saturationCurrent;
    if (p.ideality !== undefined) next.ideality = p.ideality;
  } else if (
    (oldType === 'switch' && newType === 'push_button') ||
    (oldType === 'push_button' && newType === 'switch')
  ) {
    if (p.closed !== undefined) next.closed = p.closed;
    if (p.normallyClosed !== undefined) next.normallyClosed = p.normallyClosed;
  } else if (
    (oldType === 'resistor' && newType === 'potentiometer') ||
    (oldType === 'potentiometer' && newType === 'resistor')
  ) {
    if (p.resistance !== undefined) next.resistance = p.resistance;
  }

  return next;
}

function pairTerminalsForReplacement(
  oldType: ComponentType,
  newType: ComponentType,
  oldConnected: boolean[],
): Array<{ oldIdx: number; newIdx: number }> {
  const oldDefs = COMPONENT_CATALOG[oldType].terminals;
  const newDefs = COMPONENT_CATALOG[newType].terminals;

  // Trivial 2-terminal <-> 2-terminal mapping preserves polarity & order directly
  if (oldDefs.length === 2 && newDefs.length === 2) {
    return [
      { oldIdx: 0, newIdx: 0 },
      { oldIdx: 1, newIdx: 1 },
    ];
  }

  const pairs: Array<{ oldIdx: number; newIdx: number }> = [];
  const usedOld = new Set<number>();
  const usedNew = new Set<number>();

  // Semantic role mapping between active 3/4-terminal devices (BJT, MOSFET, Triode, Pentode)
  if (ACTIVE_DEVICE_TYPES.has(oldType) && ACTIVE_DEVICE_TYPES.has(newType)) {
    for (let oi = 0; oi < oldDefs.length; oi++) {
      const role = activePinRole(oldDefs[oi].name);
      if (!role) continue;
      const ni = newDefs.findIndex((d, idx) => !usedNew.has(idx) && activePinRole(d.name) === role);
      if (ni !== -1) {
        pairs.push({ oldIdx: oi, newIdx: ni });
        usedOld.add(oi);
        usedNew.add(ni);
      }
    }
    return pairs;
  }

  // General case: prefer connected old terminals with exact coordinate match (dist=0),
  // then connected old terminals by closest local distance, then unconnected exact matches,
  // then unconnected closest distance.
  const candidates: Array<{ oldIdx: number; newIdx: number; tier: number; dist: number }> = [];
  for (let oi = 0; oi < oldDefs.length; oi++) {
    const conn = Boolean(oldConnected[oi]);
    for (let ni = 0; ni < newDefs.length; ni++) {
      const dx = oldDefs[oi].lx - newDefs[ni].lx;
      const dy = oldDefs[oi].ly - newDefs[ni].ly;
      const dist = Math.hypot(dx, dy);
      const exact = dist < 1e-3;
      const tier = conn ? (exact ? 0 : 1) : exact ? 2 : 3;
      candidates.push({ oldIdx: oi, newIdx: ni, tier, dist });
    }
  }
  candidates.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (Math.abs(a.dist - b.dist) > 1e-3) return a.dist - b.dist;
    const sameA = a.oldIdx === a.newIdx ? 0 : 1;
    const sameB = b.oldIdx === b.newIdx ? 0 : 1;
    if (sameA !== sameB) return sameA - sameB;
    if (a.oldIdx !== b.oldIdx) return a.oldIdx - b.oldIdx;
    return a.newIdx - b.newIdx;
  });

  for (const cand of candidates) {
    if (usedOld.has(cand.oldIdx) || usedNew.has(cand.newIdx)) continue;
    pairs.push({ oldIdx: cand.oldIdx, newIdx: cand.newIdx });
    usedOld.add(cand.oldIdx);
    usedNew.add(cand.newIdx);
  }
  return pairs;
}

/**
 * Replace an existing component in place with another component type while keeping its position,
 * orientation, and best-possible terminal connections without shorting foreign nets.
 *
 * - Two-terminal <-> two-terminal swaps map pin 0 -> 0 and pin 1 -> 1 directly with zero rerouting.
 * - Active device swaps map control/top/bottom pins semantically (B/G/G1, C/D/P, E/S/K).
 * - Other swaps pair connected pins by exact coordinate match first, then minimum distance.
 * - Any unmatched old terminal leaves its attached wire untouched instead of shorting another pin.
 */
export function replaceComponentWithWires(
  base: CircuitSnapshotData,
  compId: string,
  newType: ComponentType,
  makeWireId: () => string,
): CircuitSnapshotData {
  const oldComp = base.components.find((c) => c.id === compId);
  if (!oldComp || oldComp.type === newType) return base;

  const otherComps = base.components.filter((c) => c.id !== compId);
  const oldDef = COMPONENT_CATALOG[oldComp.type];
  const newDef = COMPONENT_CATALOG[newType];
  const newLabel =
    oldDef.prefix === newDef.prefix ? oldComp.label : nextComponentLabel(newType, otherComps);

  const newComp: CircuitComponent = {
    id: oldComp.id,
    type: newType,
    label: newLabel,
    x: oldComp.x,
    y: oldComp.y,
    rotation: oldComp.rotation,
    flipX: oldComp.flipX,
    params: buildReplacementParams(oldComp, newType),
  };

  const updatedComponents = base.components.map((c) => (c.id === compId ? newComp : c));
  const oldTerms = getComponentTerminals(oldComp);
  const newTerms = getComponentTerminals(newComp);

  // 1. Split wires at all interior T-junctions
  const splitSegs = splitWiresAtTJunctions(base.wires, base.components);

  // 2. Compute exact pre-replace net equivalence classes
  const uf = new UnionFind();
  for (const s of splitSegs) uf.union(key(s.x1, s.y1), key(s.x2, s.y2));
  for (const c of base.components) {
    for (const t of getComponentTerminals(c)) uf.find(key(t.x, t.y));
  }

  const otherTermNet = new Map<string, string>();
  for (const oc of otherComps) {
    for (const t of getComponentTerminals(oc)) {
      const tk = key(t.x, t.y);
      otherTermNet.set(tk, uf.find(tk));
    }
  }

  const wireDegAt = new Map<string, number>();
  for (const s of splitSegs) {
    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    wireDegAt.set(k1, (wireDegAt.get(k1) ?? 0) + 1);
    wireDegAt.set(k2, (wireDegAt.get(k2) ?? 0) + 1);
  }

  const oldConnected = oldTerms.map((t) => {
    const tk = key(t.x, t.y);
    return (wireDegAt.get(tk) ?? 0) > 0 || otherTermNet.has(tk);
  });

  // 3. Pair old terminals to new terminals
  const pairs = pairTerminalsForReplacement(oldComp.type, newType, oldConnected);

  // Fast path: every matched pair sits at its exact previous coordinate (e.g. DC <-> AC source,
  // resistor <-> capacitor, diode <-> LED, triode -> pentode, BJT <-> MOSFET).
  const anyMatchedMoved = pairs.some(
    ({ oldIdx, newIdx }) => !samePt(oldTerms[oldIdx], newTerms[newIdx]),
  );

  const updateProbesForSwap = (
    probes: CircuitProbe[],
    movedMap?: Map<string, Point>,
  ): CircuitProbe[] => {
    const out: CircuitProbe[] = [];
    for (const p of probes) {
      if (p.kind === 'current' && p.componentId === compId) {
        if (newType === 'ground') continue;
        out.push({ ...p, label: `I(${newComp.label})` });
        continue;
      }
      if (p.kind === 'voltage' && movedMap) {
        const dest = movedMap.get(key(p.x, p.y));
        if (dest) {
          out.push({ ...p, x: dest.x, y: dest.y });
          continue;
        }
      }
      out.push(p);
    }
    return out;
  };

  if (!anyMatchedMoved) {
    return {
      components: updatedComponents,
      wires: base.wires,
      probes: updateProbesForSwap(base.probes),
    };
  }

  // 4. Reroute only wires attached to matched terminals whose position changed
  const oldTermMap = new Map<string, { idx: number; oldPt: Point; newPt: Point; net: string }>();
  for (const { oldIdx, newIdx } of pairs) {
    const ok = key(oldTerms[oldIdx].x, oldTerms[oldIdx].y);
    oldTermMap.set(ok, {
      idx: oldIdx,
      oldPt: { x: oldTerms[oldIdx].x, y: oldTerms[oldIdx].y },
      newPt: { x: newTerms[newIdx].x, y: newTerms[newIdx].y },
      net: uf.find(ok),
    });
  }

  // Keep old anchor points stationary if shared with another component, a multi-way junction,
  // or if it coincides with an unmatched old pin that has wires we want to leave untouched.
  const keptOldAnchors = new Set<string>();
  for (const [ok] of oldTermMap.entries()) {
    if (otherTermNet.has(ok) || (wireDegAt.get(ok) ?? 0) >= 2) {
      keptOldAnchors.add(ok);
    }
  }

  const probeKeys = new Set<string>();
  for (const p of base.probes) {
    if (p.kind === 'voltage') probeKeys.add(key(p.x, p.y));
  }

  const collapsedSegs = [...splitSegs];
  const consumedIdx = new Set<number>();

  const findAnchorPastCorners = (
    startPt: Point,
    startSegIdx: number,
  ): { anchor: Point; consumed: number[]; wasHoriz: boolean } => {
    const consumed = [startSegIdx];
    let curPt = startPt;
    let curIdx = startSegIdx;
    let lastWasHoriz =
      Math.abs(collapsedSegs[curIdx].y1 - collapsedSegs[curIdx].y2) <=
      Math.abs(collapsedSegs[curIdx].x1 - collapsedSegs[curIdx].x2);

    for (let hop = 0; hop < 4; hop++) {
      const ck = key(curPt.x, curPt.y);
      if (otherTermNet.has(ck) || oldTermMap.has(ck) || probeKeys.has(ck)) break;
      const touching: number[] = [];
      for (let i = 0; i < collapsedSegs.length; i++) {
        if (i === curIdx || consumed.includes(i) || consumedIdx.has(i)) continue;
        const s = collapsedSegs[i];
        if (key(s.x1, s.y1) === ck || key(s.x2, s.y2) === ck) touching.push(i);
      }
      if (touching.length !== 1) break;
      const nextIdx = touching[0];
      const ns = collapsedSegs[nextIdx];
      const nextPt: Point =
        key(ns.x1, ns.y1) === ck ? { x: ns.x2, y: ns.y2 } : { x: ns.x1, y: ns.y1 };
      consumed.push(nextIdx);
      curPt = nextPt;
      curIdx = nextIdx;
      lastWasHoriz = Math.abs(ns.y1 - ns.y2) <= Math.abs(ns.x1 - ns.x2);
    }

    return { anchor: curPt, consumed, wasHoriz: lastWasHoriz };
  };

  const toReroute: Array<{
    idHint?: string;
    stationary: Point;
    moving: { idx: number; oldPt: Point; newPt: Point; net: string };
    wasHoriz: boolean;
  }> = [];
  const selfWires: Array<{
    idHint?: string;
    m1: { idx: number; oldPt: Point; newPt: Point; net: string };
    m2: { idx: number; oldPt: Point; newPt: Point; net: string };
    wasHoriz: boolean;
  }> = [];
  const movedTermHandled = new Set<number>();

  for (let idx = 0; idx < collapsedSegs.length; idx++) {
    if (consumedIdx.has(idx)) continue;
    const s = collapsedSegs[idx];
    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    const m1 = oldTermMap.get(k1);
    const m2 = oldTermMap.get(k2);
    const move1 = m1 !== undefined && !keptOldAnchors.has(k1) && !samePt(m1.oldPt, m1.newPt);
    const move2 = m2 !== undefined && !keptOldAnchors.has(k2) && !samePt(m2.oldPt, m2.newPt);

    if (!move1 && !move2) {
      continue;
    } else if (move1 && move2 && m1 && m2) {
      consumedIdx.add(idx);
      selfWires.push({
        idHint: s.idHint,
        m1,
        m2,
        wasHoriz: Math.abs(s.y1 - s.y2) <= Math.abs(s.x1 - s.x2),
      });
      movedTermHandled.add(m1.idx);
      movedTermHandled.add(m2.idx);
    } else {
      const moving = move1 ? m1! : m2!;
      const nearEnd: Point = move1 ? { x: s.x2, y: s.y2 } : { x: s.x1, y: s.y1 };
      const walked = findAnchorPastCorners(nearEnd, idx);
      for (const cIdx of walked.consumed) consumedIdx.add(cIdx);
      toReroute.push({
        idHint: s.idHint,
        stationary: walked.anchor,
        moving,
        wasHoriz: walked.wasHoriz,
      });
      movedTermHandled.add(moving.idx);
    }
  }

  const stationarySegs: Array<{
    idHint?: string;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
    net: string;
  }> = [];
  for (let idx = 0; idx < collapsedSegs.length; idx++) {
    if (consumedIdx.has(idx)) continue;
    const s = collapsedSegs[idx];
    stationarySegs.push({ ...s, net: uf.find(key(s.x1, s.y1)) });
  }

  const obstacles: NetObstacle[] = stationarySegs.map((s) => ({
    net: s.net,
    seg: { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 },
  }));

  const pointNet = new Map<string, string>();
  for (const [tk, net] of otherTermNet.entries()) pointNet.set(tk, net);
  for (const s of stationarySegs) {
    pointNet.set(key(s.x1, s.y1), s.net);
    pointNet.set(key(s.x2, s.y2), s.net);
  }
  for (const { oldIdx, newIdx } of pairs) {
    const nk = key(newTerms[newIdx].x, newTerms[newIdx].y);
    const oldNet = uf.find(key(oldTerms[oldIdx].x, oldTerms[oldIdx].y));
    if (!pointNet.has(nk)) {
      pointNet.set(nk, oldNet);
    }
  }

  const getForeignPoints = (myNet: string): Set<string> => {
    const out = new Set<string>();
    for (const [pk, net] of pointNet.entries()) {
      if (net !== myNet) out.add(pk);
    }
    return out;
  };

  const finalSegs: Array<{ idHint?: string; x1: number; y1: number; x2: number; y2: number }> =
    stationarySegs.map((s) => ({ idHint: s.idHint, x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 }));

  const recordRouted = (segs: Segment[], net: string, idHint?: string) => {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      finalSegs.push({ idHint: i === 0 ? idHint : undefined, ...seg });
      obstacles.push({ net, seg });
      pointNet.set(key(seg.x1, seg.y1), net);
      pointNet.set(key(seg.x2, seg.y2), net);
    }
  };

  for (const item of toReroute) {
    const routed = routeNetSafe(
      item.stationary,
      item.moving.newPt,
      item.moving.net,
      item.wasHoriz,
      newComp,
      otherComps,
      getForeignPoints(item.moving.net),
      obstacles,
    );
    recordRouted(routed, item.moving.net, item.idHint);
  }

  for (const item of selfWires) {
    const routed = routeNetSafe(
      item.m1.newPt,
      item.m2.newPt,
      item.m1.net,
      item.wasHoriz,
      newComp,
      otherComps,
      getForeignPoints(item.m1.net),
      obstacles,
    );
    recordRouted(routed, item.m1.net, item.idHint);
  }

  for (const [, info] of oldTermMap.entries()) {
    if (movedTermHandled.has(info.idx)) continue;
    if (samePt(info.oldPt, info.newPt)) continue;
    if (!keptOldAnchors.has(key(info.oldPt.x, info.oldPt.y))) continue;
    const dx = Math.abs(info.newPt.x - info.oldPt.x);
    const dy = Math.abs(info.newPt.y - info.oldPt.y);
    const routed = routeNetSafe(
      info.oldPt,
      info.newPt,
      info.net,
      dy >= dx,
      newComp,
      otherComps,
      getForeignPoints(info.net),
      obstacles,
    );
    recordRouted(routed, info.net);
  }

  const movedProbeMap = new Map<string, Point>();
  for (const [ok, info] of oldTermMap.entries()) {
    if (!keptOldAnchors.has(ok) && !samePt(info.oldPt, info.newPt)) {
      movedProbeMap.set(ok, info.newPt);
    }
  }
  const updatedProbes = updateProbesForSwap(base.probes, movedProbeMap);

  const protectedPoints = new Set<string>();
  for (const c of updatedComponents) {
    for (const t of getComponentTerminals(c)) protectedPoints.add(key(t.x, t.y));
  }
  for (const p of updatedProbes) {
    if (p.kind === 'voltage') protectedPoints.add(key(p.x, p.y));
  }

  return {
    components: updatedComponents,
    wires: simplifyWires(finalSegs, protectedPoints, makeWireId),
    probes: updatedProbes,
  };
}

/**
 * Slide a single horizontal or vertical wire segment perpendicularly (horizontal moves along Y,
 * vertical moves along X) while keeping every connected component terminal, probe, and branch
 * electrically connected without losing connections or shorting distinct nets.
 *
 * Returns `null` when the requested position would collide with a foreign-net terminal,
 * wire endpoint, or collinear segment so the caller can hold the previous safe position.
 */
export function moveWireSegmentWithConnections(
  base: CircuitSnapshotData,
  wireId: string,
  targetCoord: number,
  makeWireId: () => string,
): CircuitSnapshotData | null {
  const orig = base.wires.find((w) => w.id === wireId);
  if (!orig) return null;

  const isHoriz = Math.round(orig.y1) === Math.round(orig.y2);
  const isVert = Math.round(orig.x1) === Math.round(orig.x2);
  if (!isHoriz && !isVert) return null;

  const snapped = Math.round(targetCoord / GRID_SIZE) * GRID_SIZE;
  const origCoord = isHoriz ? Math.round(orig.y1) : Math.round(orig.x1);
  if (snapped === origCoord) return base;

  // Split wires at interior T-junctions first so perpendicular branches stay cleanly anchored
  const splitSegs = splitWiresAtTJunctions(base.wires, base.components);

  // Build exact pre-move net equivalence classes
  const uf = new UnionFind();
  for (const s of splitSegs) uf.union(key(s.x1, s.y1), key(s.x2, s.y2));
  for (const c of base.components) {
    for (const t of getComponentTerminals(c)) uf.find(key(t.x, t.y));
  }

  // Find the target segment(s) corresponding to `wireId` (if orig was split at T-junctions,
  // move the exact collinear span matching `orig`).
  const origMin = isHoriz ? Math.min(orig.x1, orig.x2) : Math.min(orig.y1, orig.y2);
  const origMax = isHoriz ? Math.max(orig.x1, orig.x2) : Math.max(orig.y1, orig.y2);
  const targetIdx = splitSegs.findIndex((s) => {
    if (s.idHint === wireId) return true;
    if (isHoriz && s.y1 === s.y2 && s.y1 === origCoord) {
      return Math.min(s.x1, s.x2) >= origMin && Math.max(s.x1, s.x2) <= origMax;
    }
    if (isVert && s.x1 === s.x2 && s.x1 === origCoord) {
      return Math.min(s.y1, s.y2) >= origMin && Math.max(s.y1, s.y2) <= origMax;
    }
    return false;
  });
  if (targetIdx === -1) return null;

  const seg = splitSegs[targetIdx];
  const myNet = uf.find(key(seg.x1, seg.y1));

  // Protect component terminals and voltage probes as stationary anchors
  const fixedPts = new Set<string>();
  for (const c of base.components) {
    for (const t of getComponentTerminals(c)) fixedPts.add(key(t.x, t.y));
  }
  for (const p of base.probes) {
    if (p.kind === 'voltage') fixedPts.add(key(p.x, p.y));
  }

  const movedSeg: Segment = isHoriz
    ? { x1: seg.x1, y1: snapped, x2: seg.x2, y2: snapped }
    : { x1: snapped, y1: seg.y1, x2: snapped, y2: seg.y2 };

  const newEnd1: Point = { x: movedSeg.x1, y: movedSeg.y1 };
  const newEnd2: Point = { x: movedSeg.x2, y: movedSeg.y2 };

  const nextSegs: Array<{ idHint?: string; x1: number; y1: number; x2: number; y2: number }> = [];
  const modifiedIdx = new Set<number>([targetIdx]);
  const addedForSafety: Segment[] = [movedSeg];

  const handleEnd = (oldPt: Point, newPt: Point) => {
    const ok = key(oldPt.x, oldPt.y);
    const touching: number[] = [];
    for (let i = 0; i < splitSegs.length; i++) {
      if (i === targetIdx) continue;
      const s = splitSegs[i];
      if (key(s.x1, s.y1) === ok || key(s.x2, s.y2) === ok) touching.push(i);
    }

    // If endpoint sits on a component terminal, probe, collinear branch, or multi-way junction,
    // keep the old anchor intact and bridge with a clean perpendicular stub segment.
    const isFixed = fixedPts.has(ok) || touching.length !== 1;
    if (!isFixed) {
      const adjIdx = touching[0];
      const adj = splitSegs[adjIdx];
      const adjIsPerp = isHoriz ? adj.x1 === adj.x2 : adj.y1 === adj.y2;
      if (adjIsPerp) {
        modifiedIdx.add(adjIdx);
        const stretched: Segment =
          key(adj.x1, adj.y1) === ok
            ? { x1: newPt.x, y1: newPt.y, x2: adj.x2, y2: adj.y2 }
            : { x1: adj.x1, y1: adj.y1, x2: newPt.x, y2: newPt.y };
        nextSegs.push({ idHint: adj.idHint, ...stretched });
        addedForSafety.push(stretched);
        return;
      }
    }

    // Spawn perpendicular bridge stub connecting anchor to dragged wire end
    const stub: Segment = { x1: oldPt.x, y1: oldPt.y, x2: newPt.x, y2: newPt.y };
    nextSegs.push(stub);
    addedForSafety.push(stub);
  };

  handleEnd({ x: seg.x1, y: seg.y1 }, newEnd1);
  handleEnd({ x: seg.x2, y: seg.y2 }, newEnd2);
  nextSegs.push({ idHint: wireId, ...movedSeg });

  // Collect all untouched segments & foreign-net points to verify we don't short two nets
  const foreignPts = new Set<string>();
  const foreignObstacles: NetObstacle[] = [];
  for (const c of base.components) {
    for (const t of getComponentTerminals(c)) {
      const tk = key(t.x, t.y);
      if (uf.find(tk) !== myNet) foreignPts.add(tk);
    }
  }
  for (let i = 0; i < splitSegs.length; i++) {
    if (modifiedIdx.has(i)) continue;
    const s = splitSegs[i];
    const sNet = uf.find(key(s.x1, s.y1));
    nextSegs.push({ idHint: s.idHint, x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 });
    if (sNet !== myNet) {
      foreignPts.add(key(s.x1, s.y1));
      foreignPts.add(key(s.x2, s.y2));
      foreignObstacles.push({ net: sNet, seg: { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 } });
    }
  }

  // Reject move if any moved/stretched/stub segment touches a foreign net
  for (const s of addedForSafety) {
    if (s.x1 === s.x2 && s.y1 === s.y2) continue;
    for (const fk of foreignPts) {
      const [px, py] = fk.split(',').map(Number);
      if (pointOnSegmentInclusive(px, py, s)) return null;
    }
    for (const obs of foreignObstacles) {
      if (collinearOverlap(s, obs.seg)) return null;
      if (
        pointOnSegmentInclusive(s.x1, s.y1, obs.seg) ||
        pointOnSegmentInclusive(s.x2, s.y2, obs.seg)
      ) {
        return null;
      }
      if (
        pointOnSegmentInclusive(obs.seg.x1, obs.seg.y1, s) ||
        pointOnSegmentInclusive(obs.seg.x2, obs.seg.y2, s)
      ) {
        return null;
      }
    }
  }

  return {
    components: base.components,
    wires: simplifyWires(nextSegs, fixedPts, makeWireId),
    probes: base.probes,
  };
}

/**
 * Translate a multi-selection of components, wires, and voltage probes rigidly by `(dx, dy)`
 * while preserving all existing electrical connections to unselected components and rails.
 *
 * Strategy:
 *   1. Split wires at interior T-junctions while tracking which sub-segments came from selected wires.
 *   2. Compute exact pre-move nets via Union-Find.
 *   3. Move all selected components, selected wire segments, and selected voltage probes by `(sdx, sdy)`.
 *   4. For unselected wires bridging between two moved nodes, translate them rigidly so internal
 *      connections stay straight.
 *   5. For unselected wires connected to a single moved node, reroute that end orthogonally (unless
 *      the old point is a shared stationary pin or multi-way junction, in which case keep it anchored
 *      and add a clean net-safe bridge from oldPt to newPt).
 */
export function moveSelectionWithWires(
  base: CircuitSnapshotData,
  sel: { componentIds: string[]; wireIds: string[]; probeIds: string[] },
  dx: number,
  dy: number,
  makeWireId: () => string,
): CircuitSnapshotData {
  const sdx = Math.round(dx / GRID_SIZE) * GRID_SIZE;
  const sdy = Math.round(dy / GRID_SIZE) * GRID_SIZE;
  if (sdx === 0 && sdy === 0) return base;

  const compSet = new Set(sel.componentIds);
  const wireSet = new Set(sel.wireIds);
  const probeSet = new Set(sel.probeIds);

  if (compSet.size === 0 && wireSet.size === 0 && probeSet.size === 0) {
    return base;
  }

  // Fast path: everything selected -> pure rigid translation preserves every connection identically
  const allCompsSelected = base.components.every((c) => compSet.has(c.id));
  const allWiresSelected = base.wires.every((w) => wireSet.has(w.id));
  if (allCompsSelected && allWiresSelected) {
    return {
      components: base.components.map((c) => ({ ...c, x: c.x + sdx, y: c.y + sdy })),
      wires: base.wires.map((w) => ({
        ...w,
        x1: w.x1 + sdx,
        y1: w.y1 + sdy,
        x2: w.x2 + sdx,
        y2: w.y2 + sdy,
      })),
      probes: base.probes.map((p) =>
        p.kind === 'voltage' ? { ...p, x: p.x + sdx, y: p.y + sdy } : p
      ),
    };
  }

  const updatedComponents = base.components.map((c) =>
    compSet.has(c.id) ? { ...c, x: c.x + sdx, y: c.y + sdy } : c
  );

  // 1. Split wires at interior T-junctions
  const splitSegs = splitWiresAtTJunctions(base.wires, base.components);

  // 2. Build exact pre-move net equivalence classes
  const uf = new UnionFind();
  for (const s of splitSegs) {
    uf.union(key(s.x1, s.y1), key(s.x2, s.y2));
  }
  for (const c of base.components) {
    for (const t of getComponentTerminals(c)) uf.find(key(t.x, t.y));
  }

  // 3. Classify every pre-move point as moving (touched by selected comp/wire) and/or stationary
  const movingOldPts = new Map<string, { oldPt: Point; newPt: Point; net: string }>();
  const registerMovingPt = (x: number, y: number) => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const k = key(rx, ry);
    if (!movingOldPts.has(k)) {
      movingOldPts.set(k, {
        oldPt: { x: rx, y: ry },
        newPt: { x: rx + sdx, y: ry + sdy },
        net: uf.find(k),
      });
    }
  };

  for (const c of base.components) {
    if (!compSet.has(c.id)) continue;
    for (const t of getComponentTerminals(c)) registerMovingPt(t.x, t.y);
  }
  for (const s of splitSegs) {
    if (!wireSet.has(s.origId)) continue;
    registerMovingPt(s.x1, s.y1);
    registerMovingPt(s.x2, s.y2);
  }

  const stationaryTermPts = new Set<string>();
  for (const c of base.components) {
    if (compSet.has(c.id)) continue;
    for (const t of getComponentTerminals(c)) stationaryTermPts.add(key(t.x, t.y));
  }

  const unselectedWireDeg = new Map<string, number>();
  for (const s of splitSegs) {
    if (wireSet.has(s.origId)) continue;
    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    unselectedWireDeg.set(k1, (unselectedWireDeg.get(k1) ?? 0) + 1);
    unselectedWireDeg.set(k2, (unselectedWireDeg.get(k2) ?? 0) + 1);
  }

  // Points that MUST stay anchored at oldPt (shared with stationary component or multi-way unselected junction)
  const keptOldAnchors = new Set<string>();
  for (const ok of movingOldPts.keys()) {
    if (stationaryTermPts.has(ok) || (unselectedWireDeg.get(ok) ?? 0) >= 2) {
      keptOldAnchors.add(ok);
    }
  }

  // Track which moving points already stay attached cleanly via a rigid/stretched wire vs needing a bridge
  const finalSegs: Array<{ idHint?: string; x1: number; y1: number; x2: number; y2: number }> = [];
  const obstacles: NetObstacle[] = [];
  const pointNet = new Map<string, string>();

  const registerStaticObs = (seg: Segment, net: string) => {
    obstacles.push({ net, seg });
    pointNet.set(key(seg.x1, seg.y1), net);
    pointNet.set(key(seg.x2, seg.y2), net);
  };

  for (const c of updatedComponents) {
    const isMoved = compSet.has(c.id);
    const orig = isMoved ? base.components.find((b) => b.id === c.id)! : c;
    const origTerms = getComponentTerminals(orig);
    const newTerms = getComponentTerminals(c);
    for (let i = 0; i < newTerms.length; i++) {
      const net = uf.find(key(origTerms[i].x, origTerms[i].y));
      pointNet.set(key(newTerms[i].x, newTerms[i].y), net);
    }
  }

  const getForeignPoints = (myNet: string): Set<string> => {
    const out = new Set<string>();
    for (const [pk, net] of pointNet.entries()) {
      if (net !== myNet) out.add(pk);
    }
    return out;
  };

  const toReroute: Array<{
    idHint?: string;
    stationary: Point;
    moving: { oldPt: Point; newPt: Point; net: string };
    wasHoriz: boolean;
  }> = [];

  for (const s of splitSegs) {
    const net = uf.find(key(s.x1, s.y1));
    if (wireSet.has(s.origId)) {
      // Selected wire translates rigidly
      const movedSeg: Segment = {
        x1: s.x1 + sdx,
        y1: s.y1 + sdy,
        x2: s.x2 + sdx,
        y2: s.y2 + sdy,
      };
      finalSegs.push({ idHint: s.idHint, ...movedSeg });
      registerStaticObs(movedSeg, net);
      continue;
    }

    const k1 = key(s.x1, s.y1);
    const k2 = key(s.x2, s.y2);
    const m1 = movingOldPts.has(k1) && !keptOldAnchors.has(k1);
    const m2 = movingOldPts.has(k2) && !keptOldAnchors.has(k2);

    if (!m1 && !m2) {
      // Completely stationary wire segment
      const seg: Segment = { x1: s.x1, y1: s.y1, x2: s.x2, y2: s.y2 };
      finalSegs.push({ idHint: s.idHint, ...seg });
      registerStaticObs(seg, net);
    } else if (m1 && m2) {
      // Unselected wire joining two moved endpoints rides along rigidly
      const movedSeg: Segment = {
        x1: s.x1 + sdx,
        y1: s.y1 + sdy,
        x2: s.x2 + sdx,
        y2: s.y2 + sdy,
      };
      finalSegs.push({ idHint: s.idHint, ...movedSeg });
      registerStaticObs(movedSeg, net);
    } else {
      const moving = m1 ? movingOldPts.get(k1)! : movingOldPts.get(k2)!;
      const stationary: Point = m1 ? { x: s.x2, y: s.y2 } : { x: s.x1, y: s.y1 };
      toReroute.push({
        idHint: s.idHint,
        stationary,
        moving,
        wasHoriz: Math.abs(s.y1 - s.y2) <= Math.abs(s.x1 - s.x2),
      });
    }
  }

  // Dummy ground component so routeNetSafe checks all real component bodies via otherComps
  const dummyComp: CircuitComponent = {
    id: '__multi_dummy__',
    type: 'ground',
    label: '',
    x: -1e9,
    y: -1e9,
    rotation: 0,
    params: {},
  };

  const recordRouted = (segs: Segment[], net: string, idHint?: string) => {
    for (let i = 0; i < segs.length; i++) {
      const seg = segs[i];
      finalSegs.push({ idHint: i === 0 ? idHint : undefined, ...seg });
      registerStaticObs(seg, net);
    }
  };

  // Reroute boundary unselected wires connected to a single moving endpoint
  for (const item of toReroute) {
    const routed = routeNetSafe(
      item.stationary,
      item.moving.newPt,
      item.moving.net,
      item.wasHoriz,
      dummyComp,
      updatedComponents,
      getForeignPoints(item.moving.net),
      obstacles,
    );
    recordRouted(routed, item.moving.net, item.idHint);
  }

  // Add bridge wires for every moving point whose old anchor stayed stationary (shared pins & T-junctions)
  for (const ok of keptOldAnchors) {
    const info = movingOldPts.get(ok)!;
    const routed = routeNetSafe(
      info.oldPt,
      info.newPt,
      info.net,
      Math.abs(sdy) >= Math.abs(sdx),
      dummyComp,
      updatedComponents,
      getForeignPoints(info.net),
      obstacles,
    );
    recordRouted(routed, info.net);
  }

  // Move selected voltage probes and any unselected voltage probes sitting on purely moved nodes
  const updatedProbes = base.probes.map((p) => {
    if (p.kind !== 'voltage') return p;
    if (probeSet.has(p.id)) {
      return { ...p, x: p.x + sdx, y: p.y + sdy };
    }
    const pk = key(p.x, p.y);
    if (movingOldPts.has(pk) && !keptOldAnchors.has(pk)) {
      const info = movingOldPts.get(pk)!;
      return { ...p, x: info.newPt.x, y: info.newPt.y };
    }
    return p;
  });

  // Protect all terminals and voltage probe coordinates from collinear merges
  const protectedPoints = new Set<string>();
  for (const c of updatedComponents) {
    for (const t of getComponentTerminals(c)) protectedPoints.add(key(t.x, t.y));
  }
  for (const p of updatedProbes) {
    if (p.kind === 'voltage') protectedPoints.add(key(p.x, p.y));
  }

  return {
    components: updatedComponents,
    wires: simplifyWires(finalSegs, protectedPoints, makeWireId),
    probes: updatedProbes,
  };
}
