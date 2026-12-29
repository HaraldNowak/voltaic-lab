import { CircuitComponent, CircuitWire, SimulationSnapshot } from '../types/circuit';
import { getComponentTerminals, GRID_SIZE } from './components';

export function wireCoordKey(x: number, y: number): string {
  return `${Math.round(x)},${Math.round(y)}`;
}

export interface NearestWirePoint {
  wire: CircuitWire;
  x: number;
  y: number;
  dist: number;
}

/**
 * Projects (px, py) onto the closest point along wire segments within maxDist.
 * For axis-aligned wires, prefers the nearest grid-aligned point that stays on
 * the segment so probes snap cleanly with wire geometry.
 */
export function findNearestWirePoint(
  px: number,
  py: number,
  wires: CircuitWire[],
  maxDist = 12,
  preferGrid = true
): NearestWirePoint | null {
  let best: NearestWirePoint | null = null;
  for (const w of wires) {
    const dx = w.x2 - w.x1;
    const dy = w.y2 - w.y1;
    const l2 = dx * dx + dy * dy;
    let cx = w.x1;
    let cy = w.y1;
    if (l2 > 0) {
      const t = Math.max(0, Math.min(1, ((px - w.x1) * dx + (py - w.y1) * dy) / l2));
      cx = w.x1 + t * dx;
      cy = w.y1 + t * dy;
    }
    const dist = Math.hypot(px - cx, py - cy);
    if (dist <= maxDist && (!best || dist < best.dist)) {
      let rx = cx;
      let ry = cy;
      if (preferGrid) {
        if (Math.abs(dy) < 0.5 && Math.abs(dx) > 0) {
          const minX = Math.min(w.x1, w.x2);
          const maxX = Math.max(w.x1, w.x2);
          rx = Math.max(minX, Math.min(maxX, Math.round(cx / GRID_SIZE) * GRID_SIZE));
          ry = w.y1;
        } else if (Math.abs(dx) < 0.5 && Math.abs(dy) > 0) {
          const minY = Math.min(w.y1, w.y2);
          const maxY = Math.max(w.y1, w.y2);
          rx = w.x1;
          ry = Math.max(minY, Math.min(maxY, Math.round(cy / GRID_SIZE) * GRID_SIZE));
        }
      }
      best = { wire: w, x: rx, y: ry, dist };
    }
  }
  return best;
}

/**
 * Returns +1 if a wire's stored direction (x1,y1)->(x2,y2) follows the canonical
 * schematic positive direction (top->bottom for vertical/steep wires, left->right
 * for horizontal/shallow wires), else -1. Ensures identical physical currents on
 * adjacent wires always share the same sign regardless of draw order.
 */
export function wireCurrentCanonicalSign(w: CircuitWire): 1 | -1 {
  const dx = w.x2 - w.x1;
  const dy = w.y2 - w.y1;
  if (Math.abs(dy) > Math.abs(dx)) {
    return dy >= 0 ? 1 : -1;
  }
  if (dx !== 0) {
    return dx > 0 ? 1 : -1;
  }
  return dy >= 0 ? 1 : -1;
}

/**
 * Computes physically consistent wire segment currents via a lightweight KCL
 * Laplacian solve per connected wire net.
 */
export function computeWireCurrents(
  components: CircuitComponent[],
  wires: CircuitWire[],
  snapshot: Pick<SimulationSnapshot, 'componentData'> | null
): Map<string, number> {
  const result = new Map<string, number>();
  if (!snapshot || wires.length === 0) return result;

  // Map coordKey -> injected current into wire network (negative of terminalCurrent entering component)
  const injected = new Map<string, number>();
  for (const c of components) {
    const tel = snapshot.componentData[c.id];
    if (!tel) continue;
    const terms = getComponentTerminals(c);
    terms.forEach((t, idx) => {
      const k = wireCoordKey(t.x, t.y);
      const ic = tel.terminalCurrents[idx] ?? 0;
      injected.set(k, (injected.get(k) ?? 0) - ic);
    });
  }

  // Build adjacency for wire vertices
  const adj = new Map<string, Array<{ to: string; wire: CircuitWire; dir: 1 | -1; len: number }>>();
  const addEdge = (from: string, to: string, wire: CircuitWire, dir: 1 | -1, len: number) => {
    if (!adj.has(from)) adj.set(from, []);
    adj.get(from)!.push({ to, wire, dir, len });
  };

  for (const w of wires) {
    const k1 = wireCoordKey(w.x1, w.y1);
    const k2 = wireCoordKey(w.x2, w.y2);
    if (k1 === k2) continue;
    const len = Math.max(1, Math.hypot(w.x2 - w.x1, w.y2 - w.y1) / GRID_SIZE);
    addEdge(k1, k2, w, 1, len);
    addEdge(k2, k1, w, -1, len);
  }

  const visited = new Set<string>();
  for (const startKey of adj.keys()) {
    if (visited.has(startKey)) continue;
    const nodes: string[] = [];
    const queue = [startKey];
    visited.add(startKey);
    while (queue.length > 0) {
      const cur = queue.shift()!;
      nodes.push(cur);
      for (const e of adj.get(cur) ?? []) {
        if (!visited.has(e.to)) {
          visited.add(e.to);
          queue.push(e.to);
        }
      }
    }

    const phi = new Map<string, number>();
    nodes.forEach((n) => phi.set(n, 0));
    const ref = nodes[0];

    for (let sweep = 0; sweep < 20; sweep++) {
      for (const n of nodes) {
        if (n === ref) continue;
        const edges = adj.get(n) ?? [];
        let sumGPhi = injected.get(n) ?? 0;
        let sumG = 0;
        for (const e of edges) {
          const g = 1 / e.len;
          sumG += g;
          sumGPhi += g * (phi.get(e.to) ?? 0);
        }
        if (sumG > 0) {
          phi.set(n, sumGPhi / sumG);
        }
      }
    }

    for (const n of nodes) {
      for (const e of adj.get(n) ?? []) {
        if (e.dir === 1) {
          const i = ((phi.get(n) ?? 0) - (phi.get(e.to) ?? 0)) / e.len;
          result.set(e.wire.id, i);
        }
      }
    }
  }

  return result;
}
