import { getComponentTerminals } from '../engine/components.ts';
import type {
  CircuitComponent,
  CircuitProbe,
  CircuitWire,
  ComponentParams,
  ComponentType,
} from '../types/circuit.ts';

const GRID_SIZE = 20;
const PROBE_COLORS = ['#06b6d4', '#f59e0b', '#10b981', '#ec4899', '#8b5cf6', '#f43f5e'];

export interface NetlistComponent {
  id: string;
  type: Exclude<ComponentType, 'ground'>;
  label: string;
  params: ComponentParams;
  /** Pin net names in exact terminal order from COMPONENT_CATALOG */
  connections: string[];
}

export interface NetlistProbe {
  label: string;
  kind: 'voltage' | 'current';
  net?: string;
  componentId?: string;
  color?: string;
}

export interface CircuitNetlist {
  name: string;
  summary: string;
  relayout?: boolean;
  components: NetlistComponent[];
  probes: NetlistProbe[];
}

function snap(v: number): number {
  return Math.round(v / GRID_SIZE) * GRID_SIZE;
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
  y2: number,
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

interface KeepOutRect {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

/**
 * Axis-aligned keep-out box covering a component's rendered symbol body while
 * leaving every terminal coordinate strictly outside so wires attach cleanly
 * at component ends and never run through or into the side of the symbol.
 */
function getComponentKeepOutRect(c: CircuitComponent): KeepOutRect {
  const cx = c.x;
  const cy = c.y;
  if (c.type === 'ground') {
    return { minX: cx - 18, maxX: cx + 18, minY: cy + 4, maxY: cy + 28 };
  }
  const vertical = c.rotation === 90 || c.rotation === 270;
  if (c.type === 'opamp' || c.type === 'transformer') {
    return vertical
      ? { minX: cx - 28, maxX: cx + 28, minY: cy - 32, maxY: cy + 32 }
      : { minX: cx - 32, maxX: cx + 32, minY: cy - 28, maxY: cy + 28 };
  }
  if (TWO_PIN_TYPES.has(c.type)) {
    return vertical
      ? { minX: cx - 22, maxX: cx + 22, minY: cy - 32, maxY: cy + 32 }
      : { minX: cx - 32, maxX: cx + 32, minY: cy - 22, maxY: cy + 22 };
  }
  // 3-/4-pin active devices (BJT, MOSFET, triode, pentode) & potentiometer
  return { minX: cx - 32, maxX: cx + 32, minY: cy - 32, maxY: cy + 32 };
}

function segmentHitsRect(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  r: KeepOutRect,
): boolean {
  const loX = Math.min(x1, x2);
  const hiX = Math.max(x1, x2);
  const loY = Math.min(y1, y2);
  const hiY = Math.max(y1, y2);
  return hiX >= r.minX && loX <= r.maxX && hiY >= r.minY && loY <= r.maxY;
}

class UnionFind {
  private parent = new Map<string, string>();
  find(k: string): string {
    let cur = k;
    if (!this.parent.has(cur)) {
      this.parent.set(cur, cur);
      return cur;
    }
    while (this.parent.get(cur) !== cur) {
      cur = this.parent.get(cur)!;
    }
    let p = k;
    while (p !== cur) {
      const nxt = this.parent.get(p)!;
      this.parent.set(p, cur);
      p = nxt;
    }
    return cur;
  }
  union(a: string, b: string) {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra !== rb) this.parent.set(rb, ra);
  }
}

export function normalizeNetName(raw: string): string {
  const cleaned = raw.trim().toUpperCase().replace(/[^A-Z0-9_+\-]/g, '_');
  if (!cleaned) return 'N_UNK';
  if (cleaned === '0' || cleaned === '0V' || cleaned === 'GROUND' || cleaned === 'COM') {
    return 'GND';
  }
  return cleaned.slice(0, 24);
}

const ACTIVE_DEVICES = new Set<ComponentType>([
  'triode',
  'pentode',
  'bjt_npn',
  'bjt_pnp',
  'mosfet_n',
  'mosfet_p',
]);

const TWO_PIN_TYPES = new Set<ComponentType>([
  'dc_source',
  'ac_source',
  'resistor',
  'capacitor',
  'inductor',
  'diode',
  'led',
  'bulb',
  'speaker',
  'switch',
  'push_button',
]);

const TRANSISTOR_TYPES = new Set<ComponentType>([
  'bjt_npn',
  'bjt_pnp',
  'mosfet_n',
  'mosfet_p',
]);

function getActiveTopPinIndex(type: ComponentType): number {
  return type === 'pentode' ? 2 : 1;
}

function getActiveBotPinIndex(type: ComponentType): number {
  return type === 'pentode' ? 3 : 2;
}

function isPowerNetName(name: string): boolean {
  return /^(VCC|VDD|V\+|B\+|B_?PLUS|HT|HV|PWR|RAIL|SUP|V_?SUP|V_?BAT|VBAT|V_?DD|V_?CC|V_?POS|V_?P|VP|VEE|VS|VB|\+\d)/.test(
    name,
  );
}

/**
 * Returns pin index pairs [oldIdx, newIdx] whose terminal geometry lines up
 * identically when replacing one component type with another.
 */
function getCompatiblePinMapping(
  oldType: ComponentType,
  newType: ComponentType,
): Array<[number, number]> | null {
  if (oldType === 'ground' || newType === 'ground') return null;
  if (oldType === newType) {
    if (oldType === 'pentode' || oldType === 'transformer') {
      return [
        [0, 0],
        [1, 1],
        [2, 2],
        [3, 3],
      ];
    }
    if (ACTIVE_DEVICES.has(oldType) || oldType === 'potentiometer') {
      return [
        [0, 0],
        [1, 1],
        [2, 2],
      ];
    }
    return [
      [0, 0],
      [1, 1],
    ];
  }
  // triode (G, P, K) <-> pentode (G1, G2, P, K): G/P/K share exact local coordinates!
  if (oldType === 'triode' && newType === 'pentode') {
    return [
      [0, 0],
      [1, 2],
      [2, 3],
    ];
  }
  if (oldType === 'pentode' && newType === 'triode') {
    return [
      [0, 0],
      [2, 1],
      [3, 2],
    ];
  }
  // BJT <-> MOSFET share exact B/G, C/D, E/S terminal offsets
  if (TRANSISTOR_TYPES.has(oldType) && TRANSISTOR_TYPES.has(newType)) {
    return [
      [0, 0],
      [1, 1],
      [2, 2],
    ];
  }
  // Any 2-pin component swapped for another 2-pin component (e.g. diode <-> LED, R <-> L)
  if (TWO_PIN_TYPES.has(oldType) && TWO_PIN_TYPES.has(newType)) {
    return [
      [0, 0],
      [1, 1],
    ];
  }
  return null;
}

function orientPotentiometer(
  nc: NetlistComponent,
  gndNet: string,
  powerNet: string | null,
): { rotation: 0 | 90 | 180 | 270; flipX?: boolean } {
  const [nA, nB] = nc.connections;
  // rotation 90, flipX false -> A top, B bottom, W right
  // rotation 90, flipX true  -> B top, A bottom, W right
  if (nA === gndNet || (powerNet !== null && nB === powerNet)) {
    return { rotation: 90, flipX: true };
  }
  return { rotation: 90, flipX: false };
}

function identifyRails(comps: NetlistComponent[]): {
  gndNet: string;
  powerNet: string | null;
  netCounts: Map<string, number>;
} {
  const netCounts = new Map<string, number>();
  for (const c of comps) {
    for (const n of c.connections) {
      netCounts.set(n, (netCounts.get(n) ?? 0) + 1);
    }
  }

  let gndNet = 'GND';
  if (!netCounts.has('GND')) {
    const firstSrc = comps.find((c) => c.type === 'dc_source' || c.type === 'ac_source');
    gndNet = firstSrc?.connections[1] ?? comps[0]?.connections[0] ?? 'GND';
  }

  let powerNet: string | null = null;
  let maxDcV = -Infinity;
  for (const c of comps) {
    if (c.type === 'dc_source') {
      const [nPos, nNeg] = c.connections;
      const v = c.params.voltage ?? 0;
      if (nNeg === gndNet && nPos !== gndNet && v > 0) {
        const isNamed = isPowerNetName(nPos);
        const curIsNamed = powerNet !== null && isPowerNetName(powerNet);
        if (
          isNamed &&
          (!curIsNamed || v > maxDcV) &&
          (netCounts.get(nPos) ?? 0) >= 2
        ) {
          maxDcV = v;
          powerNet = nPos;
        } else if (
          !curIsNamed &&
          (powerNet === null || v > maxDcV) &&
          (netCounts.get(nPos) ?? 0) >= 2
        ) {
          maxDcV = v;
          powerNet = nPos;
        }
      }
    }
  }
  // If no positive DC source matched yet, accept a named power net connected to >=2 pins
  if (!powerNet) {
    for (const [n, count] of netCounts.entries()) {
      if (n !== gndNet && isPowerNetName(n) && count >= 2) {
        powerNet = n;
        break;
      }
    }
  }
  if (powerNet && (netCounts.get(powerNet) ?? 0) < 2) {
    powerNet = null;
  }

  return { gndNet, powerNet, netCounts };
}

/**
 * BFS hop distances from a starting rail across non-source components.
 * Helps orient vertical branches strictly with B+/higher potential on top and GND below.
 */
function computeNetDistances(
  comps: NetlistComponent[],
  startNet: string | null,
  blockedNets: Set<string>,
): Map<string, number> {
  const dist = new Map<string, number>();
  if (!startNet) return dist;
  dist.set(startNet, 0);
  const adj = new Map<string, Set<string>>();
  const link = (a: string, b: string) => {
    if (a === b) return;
    let sa = adj.get(a);
    if (!sa) {
      sa = new Set();
      adj.set(a, sa);
    }
    sa.add(b);
    let sb = adj.get(b);
    if (!sb) {
      sb = new Set();
      adj.set(b, sb);
    }
    sb.add(a);
  };

  for (const c of comps) {
    if (c.type === 'dc_source' || c.type === 'ac_source') continue;
    if (c.connections.length === 2) {
      link(c.connections[0], c.connections[1]);
    } else if (ACTIVE_DEVICES.has(c.type)) {
      const top = c.connections[getActiveTopPinIndex(c.type)];
      const bot = c.connections[getActiveBotPinIndex(c.type)];
      link(top, bot);
    } else if (c.type === 'potentiometer') {
      link(c.connections[0], c.connections[1]);
    }
  }

  const queue: string[] = [startNet];
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const d = dist.get(cur)!;
    if (blockedNets.has(cur) && cur !== startNet) continue;
    for (const nxt of adj.get(cur) ?? []) {
      if (!dist.has(nxt)) {
        dist.set(nxt, d + 1);
        queue.push(nxt);
      }
    }
  }
  return dist;
}

/**
 * Verifies exact electrical equivalence between a routed schematic and a target netlist.
 * Guarantees zero missing connections and zero accidental shorts between distinct nets.
 */
function verifySchematicConnectivity(
  components: CircuitComponent[],
  wires: CircuitWire[],
  targetComps: NetlistComponent[],
  gndNet: string,
): boolean {
  const uf = new UnionFind();
  const points: Array<{ key: string; x: number; y: number }> = [];
  const seen = new Set<string>();
  const reg = (x: number, y: number): string => {
    const k = coordKey(x, y);
    uf.find(k);
    if (!seen.has(k)) {
      seen.add(k);
      points.push({ key: k, x, y });
    }
    return k;
  };

  for (const w of wires) {
    uf.union(reg(w.x1, w.y1), reg(w.x2, w.y2));
  }
  for (const c of components) {
    for (const t of getComponentTerminals(c)) {
      reg(t.x, t.y);
    }
  }
  // T-junction merging (matches solver.ts semantics)
  for (const w of wires) {
    const k1 = coordKey(w.x1, w.y1);
    for (const pt of points) {
      if (pointOnSegment(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2)) {
        uf.union(k1, pt.key);
      }
    }
  }

  const compById = new Map(components.map((c) => [c.id, c]));
  const netToRoot = new Map<string, string>();
  const rootToNet = new Map<string, string>();

  for (const nc of targetComps) {
    const c = compById.get(nc.id);
    if (!c) return false;
    const terms = getComponentTerminals(c);
    if (terms.length !== nc.connections.length) return false;
    for (let i = 0; i < terms.length; i++) {
      const net = nc.connections[i];
      const root = uf.find(coordKey(terms[i].x, terms[i].y));
      const existingRoot = netToRoot.get(net);
      if (existingRoot && existingRoot !== root) return false;
      const existingNet = rootToNet.get(root);
      if (existingNet && existingNet !== net) return false;
      netToRoot.set(net, root);
      rootToNet.set(root, net);
    }
  }

  const gndComps = components.filter((c) => c.type === 'ground');
  if (gndComps.length > 0 && netToRoot.has(gndNet)) {
    const expectedGndRoot = netToRoot.get(gndNet)!;
    for (const g of gndComps) {
      for (const t of getComponentTerminals(g)) {
        if (uf.find(coordKey(t.x, t.y)) !== expectedGndRoot) return false;
      }
    }
  }

  return true;
}

/**
 * Convert an existing schematic (components, wires, probes) into a compact symbolic netlist
 * so the model can inspect and modify the electrical topology without touching raw coordinates.
 */
export function extractCircuitNetlist(
  components: CircuitComponent[],
  wires: CircuitWire[],
  probes: CircuitProbe[],
): CircuitNetlist {
  const uf = new UnionFind();
  const points: Array<{ key: string; x: number; y: number }> = [];
  const seen = new Set<string>();
  const reg = (x: number, y: number): string => {
    const k = coordKey(x, y);
    uf.find(k);
    if (!seen.has(k)) {
      seen.add(k);
      points.push({ key: k, x, y });
    }
    return k;
  };

  for (const w of wires) {
    uf.union(reg(w.x1, w.y1), reg(w.x2, w.y2));
  }
  for (const c of components) {
    for (const t of getComponentTerminals(c)) reg(t.x, t.y);
  }
  // T-junction merging (matches solver.ts semantics)
  for (const w of wires) {
    const k1 = coordKey(w.x1, w.y1);
    for (const pt of points) {
      if (pointOnSegment(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2)) {
        uf.union(k1, pt.key);
      }
    }
  }

  const groundRoots = new Set<string>();
  for (const c of components) {
    if (c.type === 'ground') {
      for (const t of getComponentTerminals(c)) {
        groundRoots.add(uf.find(coordKey(t.x, t.y)));
      }
    }
  }

  const rootToName = new Map<string, string>();
  let nextNet = 1;
  const getNetName = (x: number, y: number): string => {
    const root = uf.find(coordKey(x, y));
    if (groundRoots.has(root)) return 'GND';
    let name = rootToName.get(root);
    if (!name) {
      name = `N${nextNet++}`;
      rootToName.set(root, name);
    }
    return name;
  };

  const netComponents: NetlistComponent[] = [];
  for (const c of components) {
    if (c.type === 'ground') continue;
    const terms = getComponentTerminals(c);
    netComponents.push({
      id: c.id,
      type: c.type,
      label: c.label,
      params: c.params,
      connections: terms.map((t) => getNetName(t.x, t.y)),
    });
  }

  const netProbes: NetlistProbe[] = probes.map((p) =>
    p.kind === 'current'
      ? { label: p.label, kind: 'current', componentId: p.componentId, color: p.color }
      : { label: p.label, kind: 'voltage', net: getNetName(p.x, p.y), color: p.color },
  );

  return {
    name: 'Current Circuit',
    summary: '',
    components: netComponents,
    probes: netProbes,
  };
}

function buildPointNetLookup(
  components: CircuitComponent[],
  wires: CircuitWire[],
): {
  uf: UnionFind;
  groundRoots: Set<string>;
  getOldNetName: (x: number, y: number) => string;
  wireOldNet: Map<string, string>;
} {
  const uf = new UnionFind();
  const points: Array<{ key: string; x: number; y: number }> = [];
  const seen = new Set<string>();
  const reg = (x: number, y: number): string => {
    const k = coordKey(x, y);
    uf.find(k);
    if (!seen.has(k)) {
      seen.add(k);
      points.push({ key: k, x, y });
    }
    return k;
  };
  for (const w of wires) uf.union(reg(w.x1, w.y1), reg(w.x2, w.y2));
  for (const c of components) {
    for (const t of getComponentTerminals(c)) reg(t.x, t.y);
  }
  for (const w of wires) {
    const k1 = coordKey(w.x1, w.y1);
    for (const pt of points) {
      if (pointOnSegment(pt.x, pt.y, w.x1, w.y1, w.x2, w.y2)) {
        uf.union(k1, pt.key);
      }
    }
  }
  const groundRoots = new Set<string>();
  for (const c of components) {
    if (c.type === 'ground') {
      for (const t of getComponentTerminals(c)) {
        groundRoots.add(uf.find(coordKey(t.x, t.y)));
      }
    }
  }
  const rootToName = new Map<string, string>();
  let nextNet = 1;
  const getOldNetName = (x: number, y: number): string => {
    const root = uf.find(coordKey(x, y));
    if (groundRoots.has(root)) return 'GND';
    let name = rootToName.get(root);
    if (!name) {
      name = `N${nextNet++}`;
      rootToName.set(root, name);
    }
    return name;
  };
  const wireOldNet = new Map<string, string>();
  for (const w of wires) {
    wireOldNet.set(w.id, getOldNetName(w.x1, w.y1));
  }
  return { uf, groundRoots, getOldNetName, wireOldNet };
}

/**
 * Preserves existing component positions, orientations, and untouched wiring as much as possible.
 *
 * Tier 1: Exact topology match (only labels/params changed) -> pixel-for-pixel preservation.
 * Tier 2: Incremental patch (pin-compatible swaps like triode<->pentode or BJT<->MOSFET,
 *         plus added/removed/rewired parts) -> keeps all matched components and untouched wires,
 *         places only new parts cleanly nearby with vertical B+-above/GND-below orientation,
 *         routes only changed/new connections, and verifies full electrical equivalence.
 */
export function tryPatchCircuitInPlace(
  existing: { components: CircuitComponent[]; wires: CircuitWire[]; probes: CircuitProbe[] },
  nextNetlist: CircuitNetlist,
): { components: CircuitComponent[]; wires: CircuitWire[]; probes: CircuitProbe[] } | null {
  const existingNonGnd = existing.components.filter((c) => c.type !== 'ground');
  if (existingNonGnd.length === 0) return null;

  const normComps: NetlistComponent[] = nextNetlist.components.map((c) => ({
    ...c,
    connections: c.connections.map(normalizeNetName),
  }));

  // --- Tier 1: exact topology match ---
  if (existingNonGnd.length === normComps.length) {
    const existingNetlist = extractCircuitNetlist(
      existing.components,
      existing.wires,
      existing.probes,
    );
    const oldById = new Map(existingNetlist.components.map((c) => [c.id, c]));
    const oldToNew = new Map<string, string>();
    const newToOld = new Map<string, string>();
    let exactMatch = true;

    for (const nc of normComps) {
      const oc = oldById.get(nc.id);
      if (!oc || oc.type !== nc.type || oc.connections.length !== nc.connections.length) {
        exactMatch = false;
        break;
      }
      for (let i = 0; i < oc.connections.length; i++) {
        const on = oc.connections[i];
        const nn = nc.connections[i];
        if ((on === 'GND') !== (nn === 'GND')) {
          exactMatch = false;
          break;
        }
        const mn = oldToNew.get(on);
        if (mn && mn !== nn) {
          exactMatch = false;
          break;
        }
        const mo = newToOld.get(nn);
        if (mo && mo !== on) {
          exactMatch = false;
          break;
        }
        oldToNew.set(on, nn);
        newToOld.set(nn, on);
      }
      if (!exactMatch) break;
    }

    if (exactMatch) {
      const nextById = new Map(normComps.map((c) => [c.id, c]));
      const patchedComponents = existing.components.map((c) => {
        if (c.type === 'ground') return c;
        const nc = nextById.get(c.id)!;
        return {
          ...c,
          label: nc.label,
          params: { ...nc.params },
        };
      });
      return {
        components: patchedComponents,
        wires: existing.wires,
        probes: existing.probes,
      };
    }
  }

  // --- Tier 2: incremental in-place patch ---
  const { getOldNetName, wireOldNet } = buildPointNetLookup(
    existing.components,
    existing.wires,
  );
  const { gndNet, powerNet } = identifyRails(normComps);

  // Match existing components to new netlist components
  const matchedOldToNew = new Map<string, NetlistComponent>();
  const matchedNewIds = new Set<string>();
  const oldById = new Map(existingNonGnd.map((c) => [c.id, c]));

  // Pass 1: exact id + pin-compatible type
  for (const nc of normComps) {
    const oc = oldById.get(nc.id);
    if (!oc) continue;
    if (getCompatiblePinMapping(oc.type, nc.type)) {
      matchedOldToNew.set(oc.id, nc);
      matchedNewIds.add(nc.id);
    }
  }

  // Pass 2: case-insensitive label match + pin-compatible type (e.g. model renamed v1 -> v1_el34)
  for (const nc of normComps) {
    if (matchedNewIds.has(nc.id)) continue;
    const normLabel = nc.label.trim().toLowerCase();
    if (!normLabel) continue;
    const candidate = existingNonGnd.find(
      (oc) =>
        !matchedOldToNew.has(oc.id) &&
        oc.label.trim().toLowerCase() === normLabel &&
        getCompatiblePinMapping(oc.type, nc.type) !== null,
    );
    if (candidate) {
      matchedOldToNew.set(candidate.id, nc);
      matchedNewIds.add(nc.id);
    }
  }

  // Require at least half of existing non-ground components to match to preserve layout
  if (matchedOldToNew.size === 0 || matchedOldToNew.size * 2 < existingNonGnd.length) {
    return null;
  }

  // Vote on oldNet <-> newNet bijective mapping from matched shared pins
  const voteCounts = new Map<string, Map<string, number>>();
  const addVote = (oldNet: string, newNet: string) => {
    let m = voteCounts.get(oldNet);
    if (!m) {
      m = new Map();
      voteCounts.set(oldNet, m);
    }
    m.set(newNet, (m.get(newNet) ?? 0) + 1);
  };

  for (const oc of existingNonGnd) {
    const nc = matchedOldToNew.get(oc.id);
    if (!nc) continue;
    const pinMap = getCompatiblePinMapping(oc.type, nc.type);
    if (!pinMap) continue;
    const oldTerms = getComponentTerminals(oc);
    for (const [oldIdx, newIdx] of pinMap) {
      const t = oldTerms[oldIdx];
      if (!t) continue;
      const oldNet = getOldNetName(t.x, t.y);
      const newNet = nc.connections[newIdx];
      addVote(oldNet, newNet);
    }
  }

  const oldToNewNet = new Map<string, string>();
  const newToOldNet = new Map<string, string>();

  // Anchor GND <-> gndNet first
  if (gndNet === 'GND') {
    oldToNewNet.set('GND', 'GND');
    newToOldNet.set('GND', 'GND');
  }

  const sortedVotes: Array<{ oldNet: string; newNet: string; count: number }> = [];
  for (const [oldNet, m] of voteCounts.entries()) {
    for (const [newNet, count] of m.entries()) {
      sortedVotes.push({ oldNet, newNet, count });
    }
  }
  sortedVotes.sort((a, b) => b.count - a.count);

  for (const v of sortedVotes) {
    if (v.oldNet === 'GND' && v.newNet !== gndNet) continue;
    if (v.oldNet !== 'GND' && v.newNet === gndNet) continue;
    if (oldToNewNet.has(v.oldNet) || newToOldNet.has(v.newNet)) continue;
    oldToNewNet.set(v.oldNet, v.newNet);
    newToOldNet.set(v.newNet, v.oldNet);
  }

  // Build preserved components (keep exact x, y, rotation, flipX)
  const patchedComponents: CircuitComponent[] = [];
  const removedOldPinKeys = new Set<string>();
  const keptPinKeysByNewNet = new Map<string, Set<string>>();
  const markKeptPin = (x: number, y: number, net: string) => {
    let s = keptPinKeysByNewNet.get(net);
    if (!s) {
      s = new Set();
      keptPinKeysByNewNet.set(net, s);
    }
    s.add(coordKey(x, y));
  };

  for (const g of existing.components) {
    if (g.type !== 'ground') continue;
    patchedComponents.push({ ...g });
    for (const t of getComponentTerminals(g)) {
      markKeptPin(t.x, t.y, gndNet);
    }
  }

  // Track matched component terminal info
  for (const oc of existingNonGnd) {
    const nc = matchedOldToNew.get(oc.id);
    const oldTerms = getComponentTerminals(oc);

    if (!nc) {
      // Removed component — remember its terminal coords to clean up dead wire stubs
      for (const t of oldTerms) {
        removedOldPinKeys.add(coordKey(t.x, t.y));
      }
      continue;
    }

    const pinMap = getCompatiblePinMapping(oc.type, nc.type)!;
    const mappedOldIdx = new Set(pinMap.map(([oi]) => oi));
    const patched: CircuitComponent = {
      id: nc.id,
      type: nc.type,
      label: nc.label,
      x: oc.x,
      y: oc.y,
      rotation: oc.rotation,
      ...(oc.flipX ? { flipX: true } : {}),
      params: { ...nc.params },
    };
    patchedComponents.push(patched);
    const newTerms = getComponentTerminals(patched);

    // Dropped old pins (e.g. pentode G2 -> triode)
    for (let oi = 0; oi < oldTerms.length; oi++) {
      if (!mappedOldIdx.has(oi)) {
        removedOldPinKeys.add(coordKey(oldTerms[oi].x, oldTerms[oi].y));
      }
    }

    // Shared pins whose net changed
    for (const [oi, ni] of pinMap) {
      const ot = oldTerms[oi];
      const nt = newTerms[ni];
      const oldNet = getOldNetName(ot.x, ot.y);
      const expectedNewNet = oldToNewNet.get(oldNet);
      const actualNewNet = nc.connections[ni];
      if (expectedNewNet === actualNewNet) {
        markKeptPin(nt.x, nt.y, actualNewNet);
      } else {
        removedOldPinKeys.add(coordKey(ot.x, ot.y));
      }
    }
  }

  // Collect terminal positions of all kept/matched components so kept wires never short a changed pin
  const matchedPinOwner = new Map<string, string>();
  const matchedCompById = new Map(patchedComponents.map((c) => [c.id, c]));
  for (const nc of normComps) {
    const c = matchedCompById.get(nc.id);
    if (!c) continue;
    const terms = getComponentTerminals(c);
    for (let i = 0; i < terms.length; i++) {
      matchedPinOwner.set(coordKey(terms[i].x, terms[i].y), nc.connections[i]);
    }
  }

  // Keep every existing wire whose oldNet maps cleanly AND doesn't touch a conflicting new pin
  interface OwnedWire {
    wire: CircuitWire;
    net: string;
    isKept: boolean;
  }

  const keptWires: OwnedWire[] = [];
  for (const w of existing.wires) {
    const oldNet = wireOldNet.get(w.id);
    if (!oldNet) continue;
    const mappedNet = oldToNewNet.get(oldNet);
    if (!mappedNet) continue;

    // Never keep a wire that passes over a matched component pin of a different net
    let hitsConflict = false;
    for (const [pk, pNet] of matchedPinOwner.entries()) {
      if (pNet === mappedNet) continue;
      const [px, py] = pk.split(',').map(Number);
      if (pointOnSegment(px, py, w.x1, w.y1, w.x2, w.y2)) {
        hitsConflict = true;
        break;
      }
    }
    if (hitsConflict) continue;

    // Drop wire directly terminating at a removed/re-pinned terminal if it doesn't land on another kept pin
    const k1 = coordKey(w.x1, w.y1);
    const k2 = coordKey(w.x2, w.y2);
    const keptSet = keptPinKeysByNewNet.get(mappedNet);
    const badEnd1 = removedOldPinKeys.has(k1) && !keptSet?.has(k1);
    const badEnd2 = removedOldPinKeys.has(k2) && !keptSet?.has(k2);
    if (badEnd1 || badEnd2) continue;

    keptWires.push({ wire: { ...w }, net: mappedNet, isKept: true });
  }

  // Iteratively prune dangling degree-1 wire stubs left behind by removed pins
  // (Only remove a stub if its dangling endpoint is NOT on any kept pin and NOT on any other segment)
  let pruned = true;
  while (pruned) {
    pruned = false;
    const deg = new Map<string, number>();
    for (const ow of keptWires) {
      const k1 = coordKey(ow.wire.x1, ow.wire.y1);
      const k2 = coordKey(ow.wire.x2, ow.wire.y2);
      deg.set(k1, (deg.get(k1) ?? 0) + 1);
      deg.set(k2, (deg.get(k2) ?? 0) + 1);
    }

    const isAnchor = (x: number, y: number, net: string, selfId: string): boolean => {
      const k = coordKey(x, y);
      if (keptPinKeysByNewNet.get(net)?.has(k)) return true;
      for (const other of keptWires) {
        if (other.wire.id === selfId || other.net !== net) continue;
        if (pointOnSegment(x, y, other.wire.x1, other.wire.y1, other.wire.x2, other.wire.y2)) {
          return true;
        }
      }
      return false;
    };

    for (let i = keptWires.length - 1; i >= 0; i--) {
      const ow = keptWires[i];
      const k1 = coordKey(ow.wire.x1, ow.wire.y1);
      const k2 = coordKey(ow.wire.x2, ow.wire.y2);
      const dangle1 =
        (deg.get(k1) ?? 0) === 1 && !isAnchor(ow.wire.x1, ow.wire.y1, ow.net, ow.wire.id);
      const dangle2 =
        (deg.get(k2) ?? 0) === 1 && !isAnchor(ow.wire.x2, ow.wire.y2, ow.net, ow.wire.id);
      if (dangle1 && removedOldPinKeys.has(k1)) {
        keptWires.splice(i, 1);
        pruned = true;
      } else if (dangle2 && removedOldPinKeys.has(k2)) {
        keptWires.splice(i, 1);
        pruned = true;
      } else if (dangle1 && dangle2) {
        keptWires.splice(i, 1);
        pruned = true;
      }
    }
  }

  // Place brand-new components near the existing pins they connect to, oriented vertically B+ top / GND bottom
  const newComps = normComps.filter((nc) => !matchedNewIds.has(nc.id));
  const blockedForDist = new Set<string>([gndNet]);
  if (powerNet) blockedForDist.add(powerNet);
  const distFromPower = computeNetDistances(normComps, powerNet, blockedForDist);
  const distFromGnd = computeNetDistances(normComps, gndNet, blockedForDist);

  // Compute bounding box and pin positions of existing circuit
  const existingNetPoints = new Map<string, Array<{ x: number; y: number }>>();
  const addNetPoint = (net: string, x: number, y: number) => {
    let list = existingNetPoints.get(net);
    if (!list) {
      list = [];
      existingNetPoints.set(net, list);
    }
    list.push({ x, y });
  };
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const c of patchedComponents) {
    minX = Math.min(minX, c.x);
    maxX = Math.max(maxX, c.x);
    minY = Math.min(minY, c.y);
    maxY = Math.max(maxY, c.y);
    const terms = getComponentTerminals(c);
    if (c.type === 'ground') {
      for (const t of terms) addNetPoint(gndNet, t.x, t.y);
    } else {
      const nc = normComps.find((n) => n.id === c.id);
      if (nc) {
        for (let i = 0; i < terms.length; i++) {
          addNetPoint(nc.connections[i], terms[i].x, terms[i].y);
        }
      }
    }
  }
  for (const ow of keptWires) {
    addNetPoint(ow.net, ow.wire.x1, ow.wire.y1);
    addNetPoint(ow.net, ow.wire.x2, ow.wire.y2);
    minX = Math.min(minX, ow.wire.x1, ow.wire.x2);
    maxX = Math.max(maxX, ow.wire.x1, ow.wire.x2);
    minY = Math.min(minY, ow.wire.y1, ow.wire.y2);
    maxY = Math.max(maxY, ow.wire.y1, ow.wire.y2);
  }
  if (!Number.isFinite(minX)) {
    minX = 100;
    maxX = 500;
    minY = 60;
    maxY = 440;
  }

  const powerPts = powerNet ? existingNetPoints.get(powerNet) ?? [] : [];
  const gndPts = existingNetPoints.get(gndNet) ?? [];
  const typicalPowerY =
    powerPts.length > 0 ? snap(Math.min(...powerPts.map((p) => p.y))) : snap(minY);
  const typicalGndY =
    gndPts.length > 0 ? snap(Math.max(...gndPts.map((p) => p.y))) : snap(maxY);

  // Sort new components so those connected to existing signal nets (like screen R_g2 on G2) place first
  const remainingNew = [...newComps].sort((a, b) => {
    const aSig = a.connections.filter(
      (n) => n !== gndNet && n !== powerNet && existingNetPoints.has(n),
    ).length;
    const bSig = b.connections.filter(
      (n) => n !== gndNet && n !== powerNet && existingNetPoints.has(n),
    ).length;
    return bSig - aSig;
  });

  const isSlotFree = (
    cx: number,
    cy: number,
    type: ComponentType,
    rotation: 0 | 90 | 180 | 270,
    flipX: boolean | undefined,
    compNets: string[],
  ): boolean => {
    const probeComp: CircuitComponent = {
      id: '__probe__',
      type,
      label: '',
      x: cx,
      y: cy,
      rotation,
      ...(flipX ? { flipX: true } : {}),
      params: {},
    };
    const terms = getComponentTerminals(probeComp);
    const isVert2 = (rotation === 90 || rotation === 270) && TWO_PIN_TYPES.has(type);

    for (const c of patchedComponents) {
      if (c.type === 'ground') {
        if (Math.abs(cx - c.x) < 40 && Math.abs(cy - c.y) < 40) return false;
        continue;
      }
      const otherIsVert2 =
        (c.rotation === 90 || c.rotation === 270) && TWO_PIN_TYPES.has(c.type);
      const minDx = isVert2 && otherIsVert2 ? 55 : 75;
      const minDy = isVert2 && otherIsVert2 ? 85 : 75;
      if (Math.abs(cx - c.x) < minDx && Math.abs(cy - c.y) < minDy) return false;
      for (const ot of getComponentTerminals(c)) {
        if (Math.abs(ot.x - cx) < 20 && Math.abs(ot.y - cy) < 20) return false;
      }
    }

    // Don't land a new terminal directly on top of a foreign terminal or foreign wire segment
    for (let i = 0; i < terms.length; i++) {
      const t = terms[i];
      const net = compNets[i];
      for (const c of patchedComponents) {
        const cTerms = getComponentTerminals(c);
        const cNets =
          c.type === 'ground'
            ? [gndNet]
            : normComps.find((n) => n.id === c.id)?.connections ?? [];
        for (let j = 0; j < cTerms.length; j++) {
          if (cTerms[j].x === t.x && cTerms[j].y === t.y && cNets[j] !== net) {
            return false;
          }
        }
      }
      for (const ow of keptWires) {
        if (ow.net === net) continue;
        if (pointOnSegment(t.x, t.y, ow.wire.x1, ow.wire.y1, ow.wire.x2, ow.wire.y2)) {
          return false;
        }
      }
    }
    return true;
  };

  const findFreeSlot = (
    prefX: number,
    prefY: number,
    type: ComponentType,
    rotation: 0 | 90 | 180 | 270,
    flipX: boolean | undefined,
    compNets: string[],
  ): { x: number; y: number } => {
    const sx = snap(prefX);
    const sy = snap(prefY);
    if (isSlotFree(sx, sy, type, rotation, flipX, compNets)) return { x: sx, y: sy };
    for (let radius = 1; radius <= 18; radius++) {
      // Search right slightly before left, staying close to preferred Y
      const offsets: Array<[number, number]> = [];
      for (let dx = -radius; dx <= radius; dx++) {
        for (let dy = -radius; dy <= radius; dy++) {
          if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
          offsets.push([dx * 20, dy * 20]);
        }
      }
      offsets.sort((a, b) => {
        // Prefer same Y, slightly rightwards
        const scoreA = Math.abs(a[1]) * 1.4 + Math.abs(a[0]) + (a[0] < 0 ? 15 : 0);
        const scoreB = Math.abs(b[1]) * 1.4 + Math.abs(b[0]) + (b[0] < 0 ? 15 : 0);
        return scoreA - scoreB;
      });
      for (const [dx, dy] of offsets) {
        if (isSlotFree(sx + dx, sy + dy, type, rotation, flipX, compNets)) {
          return { x: sx + dx, y: sy + dy };
        }
      }
    }
    return { x: snap(maxX + 100), y: snap((minY + maxY) / 2) };
  };

  for (const nc of remainingNew) {
    let rotation: 0 | 90 | 180 | 270 = 0;
    let flipX: boolean | undefined;

    if (nc.type === 'potentiometer') {
      const o = orientPotentiometer(nc, gndNet, powerNet);
      rotation = o.rotation;
      flipX = o.flipX;
    } else if (nc.type === 'dc_source') {
      rotation = nc.connections[0] === gndNet ? 270 : 90;
    } else if (nc.type === 'ac_source') {
      rotation = nc.connections[0] === gndNet ? 270 : 90;
    } else if (nc.type === 'transformer' || ACTIVE_DEVICES.has(nc.type)) {
      rotation = 0;
    } else if (nc.connections.length === 2) {
      const [n0, n1] = nc.connections;
      if (powerNet && (n0 === powerNet || n1 === powerNet)) {
        rotation = n0 === powerNet ? 90 : 270;
      } else if (n0 === gndNet || n1 === gndNet) {
        rotation = n0 === gndNet ? 270 : 90;
      } else {
        const dp0 = distFromPower.get(n0);
        const dp1 = distFromPower.get(n1);
        const dg0 = distFromGnd.get(n0);
        const dg1 = distFromGnd.get(n1);
        if (dp0 !== undefined && dp1 !== undefined && dp0 !== dp1) {
          rotation = dp0 < dp1 ? 90 : 270;
        } else if (dg0 !== undefined && dg1 !== undefined && dg0 !== dg1) {
          rotation = dg0 > dg1 ? 90 : 270;
        } else {
          rotation = 0;
        }
      }
    }

    // Choose preferred anchor near connected existing signal pins
    let prefX = snap(maxX + 100);
    let prefY = snap((minY + maxY) / 2);

    const sigAnchors: Array<{ net: string; x: number; y: number }> = [];
    for (const n of nc.connections) {
      if (n === gndNet || n === powerNet) continue;
      const pts = existingNetPoints.get(n);
      if (pts && pts.length > 0) {
        // Average or first anchor
        sigAnchors.push({ net: n, x: pts[0].x, y: pts[0].y });
      }
    }

    const hasPower = powerNet !== null && nc.connections.includes(powerNet);
    const hasGnd = nc.connections.includes(gndNet);

    if (sigAnchors.length === 1) {
      const a = sigAnchors[0];
      if (hasPower) {
        // Place vertically directly above (shifted slightly right if anchor is a tube's right G2 pin)
        prefX = snap(a.x + 20);
        prefY = snap(Math.min(a.y - 100, (typicalPowerY + a.y) / 2));
      } else if (hasGnd) {
        prefX = snap(a.x + 20);
        prefY = snap(Math.max(a.y + 100, (typicalGndY + a.y) / 2));
      } else {
        prefX = snap(a.x + 100);
        prefY = snap(a.y);
      }
    } else if (sigAnchors.length >= 2) {
      const avgX = sigAnchors.reduce((acc, p) => acc + p.x, 0) / sigAnchors.length;
      const avgY = sigAnchors.reduce((acc, p) => acc + p.y, 0) / sigAnchors.length;
      prefX = snap(avgX);
      prefY = snap(avgY);
    } else if (hasPower && hasGnd) {
      prefX = snap(maxX + 100);
      prefY = snap((typicalPowerY + typicalGndY) / 2);
    }

    const pos = findFreeSlot(prefX, prefY, nc.type, rotation, flipX, nc.connections);
    const placed: CircuitComponent = {
      id: nc.id,
      type: nc.type,
      label: nc.label,
      x: pos.x,
      y: pos.y,
      rotation,
      ...(flipX ? { flipX: true } : {}),
      params: { ...nc.params },
    };
    patchedComponents.push(placed);
    maxX = Math.max(maxX, pos.x);
    minX = Math.min(minX, pos.x);
    minY = Math.min(minY, pos.y);
    maxY = Math.max(maxY, pos.y);
    const terms = getComponentTerminals(placed);
    for (let i = 0; i < terms.length; i++) {
      addNetPoint(nc.connections[i], terms[i].x, terms[i].y);
    }
  }

  // Incremental orthogonal router: only adds new wire segments to join disconnected components of each net
  let maxWireId = 0;
  for (const w of existing.wires) {
    const m = w.id.match(/(\d+)$/);
    if (m) maxWireId = Math.max(maxWireId, parseInt(m[1], 10));
  }
  let nextWireSeq = maxWireId + 1;

  const allTermEntries: Array<{ x: number; y: number; net: string }> = [];
  const netTermEntries = new Map<string, Array<{ x: number; y: number }>>();
  for (const c of patchedComponents) {
    const terms = getComponentTerminals(c);
    const cNets =
      c.type === 'ground'
        ? terms.map(() => gndNet)
        : normComps.find((n) => n.id === c.id)?.connections ?? [];
    for (let i = 0; i < terms.length; i++) {
      const net = cNets[i];
      if (!net) continue;
      allTermEntries.push({ x: terms[i].x, y: terms[i].y, net });
      let list = netTermEntries.get(net);
      if (!list) {
        list = [];
        netTermEntries.set(net, list);
      }
      list.push({ x: terms[i].x, y: terms[i].y });
    }
  }

  const isSegClear = (x1: number, y1: number, x2: number, y2: number, net: string): boolean => {
    if (x1 === x2 && y1 === y2) return true;
    const horiz = y1 === y2;
    if (!horiz && x1 !== x2) return false;
    const loX = Math.min(x1, x2);
    const hiX = Math.max(x1, x2);
    const loY = Math.min(y1, y2);
    const hiY = Math.max(y1, y2);

    // 1. No foreign terminal on segment
    for (const t of allTermEntries) {
      if (t.net === net) continue;
      if (pointOnSegment(t.x, t.y, x1, y1, x2, y2)) return false;
    }

    // 2. No foreign wire endpoint on segment & no collinear overlap with foreign wire
    for (const ow of keptWires) {
      if (ow.net === net) continue;
      if (
        pointOnSegment(ow.wire.x1, ow.wire.y1, x1, y1, x2, y2) ||
        pointOnSegment(ow.wire.x2, ow.wire.y2, x1, y1, x2, y2)
      ) {
        return false;
      }
      if (
        pointOnSegment(x1, y1, ow.wire.x1, ow.wire.y1, ow.wire.x2, ow.wire.y2) ||
        pointOnSegment(x2, y2, ow.wire.x1, ow.wire.y1, ow.wire.x2, ow.wire.y2)
      ) {
        return false;
      }
      if (horiz && ow.wire.y1 === ow.wire.y2 && ow.wire.y1 === y1) {
        const b1 = Math.min(ow.wire.x1, ow.wire.x2);
        const b2 = Math.max(ow.wire.x1, ow.wire.x2);
        if (Math.max(loX, b1) <= Math.min(hiX, b2)) return false;
      }
      if (!horiz && ow.wire.x1 === ow.wire.x2 && ow.wire.x1 === x1) {
        const b1 = Math.min(ow.wire.y1, ow.wire.y2);
        const b2 = Math.max(ow.wire.y1, ow.wire.y2);
        if (Math.max(loY, b1) <= Math.min(hiY, b2)) return false;
      }
    }

    // 3. Do not cut through component bodies or enter sides
    for (const c of patchedComponents) {
      if (segmentHitsRect(x1, y1, x2, y2, getComponentKeepOutRect(c))) return false;
    }

    return true;
  };

  const findPath = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    net: string,
  ): Array<[number, number, number, number]> | null => {
    const pushIfValid = (
      segs: Array<[number, number, number, number]>,
    ): Array<[number, number, number, number]> | null => {
      const nonEmpty = segs.filter(([a, b, c, d]) => a !== c || b !== d);
      if (nonEmpty.every(([a, b, c, d]) => isSegClear(a, b, c, d, net))) {
        return nonEmpty;
      }
      return null;
    };

    // 1. Straight line
    if (x1 === x2 || y1 === y2) {
      const p = pushIfValid([[x1, y1, x2, y2]]);
      if (p) return p;
    }

    // 2. L-shapes
    const l1 = pushIfValid([
      [x1, y1, x1, y2],
      [x1, y2, x2, y2],
    ]);
    if (l1) return l1;
    const l2 = pushIfValid([
      [x1, y1, x2, y1],
      [x2, y1, x2, y2],
    ]);
    if (l2) return l2;

    // 3. Z/U-shapes via horizontal channels
    const midY = snap((y1 + y2) / 2);
    const yCandidates: number[] = [midY];
    for (let d = 1; d <= 18; d++) {
      yCandidates.push(midY - d * GRID_SIZE, midY + d * GRID_SIZE);
    }
    for (const cy of yCandidates) {
      const p = pushIfValid([
        [x1, y1, x1, cy],
        [x1, cy, x2, cy],
        [x2, cy, x2, y2],
      ]);
      if (p) return p;
    }

    // 4. Z/U-shapes via vertical channels
    const midX = snap((x1 + x2) / 2);
    const xCandidates: number[] = [midX];
    for (let d = 1; d <= 18; d++) {
      xCandidates.push(midX - d * GRID_SIZE, midX + d * GRID_SIZE);
    }
    for (const cx of xCandidates) {
      const p = pushIfValid([
        [x1, y1, cx, y1],
        [cx, y1, cx, y2],
        [cx, y2, x2, y2],
      ]);
      if (p) return p;
    }

    return null;
  };

  // For each net, ensure all terminals belong to a single connected UF component
  const buildNetUF = (net: string): { uf: UnionFind; pts: Array<{ x: number; y: number }> } => {
    const uf = new UnionFind();
    const pts: Array<{ x: number; y: number }> = [];
    const seen = new Set<string>();
    const reg = (x: number, y: number) => {
      const k = coordKey(x, y);
      uf.find(k);
      if (!seen.has(k)) {
        seen.add(k);
        pts.push({ x, y });
      }
      return k;
    };
    const netWires = keptWires.filter((ow) => ow.net === net);
    for (const ow of netWires) {
      uf.union(reg(ow.wire.x1, ow.wire.y1), reg(ow.wire.x2, ow.wire.y2));
    }
    for (const t of netTermEntries.get(net) ?? []) {
      reg(t.x, t.y);
    }
    // Include T-junction connections inside the same net
    for (const ow of netWires) {
      const k1 = coordKey(ow.wire.x1, ow.wire.y1);
      for (const p of pts) {
        if (pointOnSegment(p.x, p.y, ow.wire.x1, ow.wire.y1, ow.wire.x2, ow.wire.y2)) {
          uf.union(k1, coordKey(p.x, p.y));
        }
      }
    }
    return { uf, pts };
  };

  const netsToCheck = Array.from(netTermEntries.keys());
  for (const net of netsToCheck) {
    const terms = netTermEntries.get(net) ?? [];
    if (terms.length < 2) continue;

    let guard = 0;
    while (guard++ < 40) {
      const { uf, pts } = buildNetUF(net);
      const roots = new Set(terms.map((t) => uf.find(coordKey(t.x, t.y))));
      if (roots.size <= 1) break;

      // Pick the first terminal not in the largest root component and connect it cleanly
      const rootCounts = new Map<string, number>();
      for (const p of pts) {
        const r = uf.find(coordKey(p.x, p.y));
        rootCounts.set(r, (rootCounts.get(r) ?? 0) + 1);
      }
      let mainRoot = uf.find(coordKey(terms[0].x, terms[0].y));
      let bestCount = -1;
      for (const r of roots) {
        const cnt = rootCounts.get(r) ?? 0;
        if (cnt > bestCount) {
          bestCount = cnt;
          mainRoot = r;
        }
      }

      const srcCandidates = terms.filter((t) => uf.find(coordKey(t.x, t.y)) !== mainRoot);
      const dstCandidates: Array<{ x: number; y: number }> = pts.filter(
        (p) => uf.find(coordKey(p.x, p.y)) === mainRoot,
      );
      // Also add orthogonal T-junction projections onto existing wires of mainRoot
      for (const ow of keptWires) {
        if (ow.net !== net) continue;
        if (uf.find(coordKey(ow.wire.x1, ow.wire.y1)) !== mainRoot) continue;
        for (const s of srcCandidates) {
          if (ow.wire.y1 === ow.wire.y2) {
            const minWx = Math.min(ow.wire.x1, ow.wire.x2);
            const maxWx = Math.max(ow.wire.x1, ow.wire.x2);
            if (s.x >= minWx && s.x <= maxWx) {
              dstCandidates.push({ x: s.x, y: ow.wire.y1 });
            }
          } else if (ow.wire.x1 === ow.wire.x2) {
            const minWy = Math.min(ow.wire.y1, ow.wire.y2);
            const maxWy = Math.max(ow.wire.y1, ow.wire.y2);
            if (s.y >= minWy && s.y <= maxWy) {
              dstCandidates.push({ x: ow.wire.x1, y: s.y });
            }
          }
        }
      }

      const pairs: Array<{
        sx: number;
        sy: number;
        dx: number;
        dy: number;
        dist: number;
      }> = [];
      for (const s of srcCandidates) {
        for (const d of dstCandidates) {
          pairs.push({
            sx: s.x,
            sy: s.y,
            dx: d.x,
            dy: d.y,
            dist: Math.abs(s.x - d.x) + Math.abs(s.y - d.y),
          });
        }
      }
      pairs.sort((a, b) => a.dist - b.dist);

      let routed = false;
      for (let i = 0; i < Math.min(pairs.length, 30); i++) {
        const pair = pairs[i];
        const segs = findPath(pair.sx, pair.sy, pair.dx, pair.dy, net);
        if (segs) {
          for (const [x1, y1, x2, y2] of segs) {
            keptWires.push({
              wire: { id: `w${nextWireSeq++}`, x1, y1, x2, y2 },
              net,
              isKept: false,
            });
          }
          routed = true;
          break;
        }
      }
      if (!routed) {
        return null; // Fall back safely to full layout
      }
    }
  }

  const finalWires = keptWires.map((ow) => ow.wire);

  // Strict safety verification: if ANY pin is missing or shorted, fall back to full layout
  if (!verifySchematicConnectivity(patchedComponents, finalWires, normComps, gndNet)) {
    return null;
  }

  // Preserve existing probes that still point to valid components / nets
  const finalCompById = new Map(patchedComponents.map((c) => [c.id, c]));
  const finalProbes: CircuitProbe[] = [];
  const usedProbeIds = new Set<string>();
  const usedProbeNets = new Set<string>();
  const usedProbeComps = new Set<string>();

  for (const p of existing.probes) {
    if (p.kind === 'current') {
      const c = p.componentId ? finalCompById.get(p.componentId) : undefined;
      if (c && c.type !== 'ground') {
        finalProbes.push({ ...p, x: c.x, y: c.y });
        usedProbeIds.add(p.id);
        usedProbeComps.add(c.id);
      }
    } else {
      const oldNet = getOldNetName(p.x, p.y);
      const mappedNet = oldToNewNet.get(oldNet);
      if (mappedNet && netTermEntries.has(mappedNet)) {
        finalProbes.push({ ...p });
        usedProbeIds.add(p.id);
        usedProbeNets.add(mappedNet);
      }
    }
  }

  // Add any newly requested probes that don't duplicate an existing probe
  let probeSeq = finalProbes.length + 1;
  for (const pr of nextNetlist.probes) {
    if (finalProbes.length >= 6) break;
    const color =
      typeof pr.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(pr.color)
        ? pr.color
        : PROBE_COLORS[finalProbes.length % PROBE_COLORS.length];

    if (pr.kind === 'current' && pr.componentId && finalCompById.has(pr.componentId)) {
      if (usedProbeComps.has(pr.componentId)) continue;
      const c = finalCompById.get(pr.componentId)!;
      let id = `p_${probeSeq++}`;
      while (usedProbeIds.has(id)) id = `p_${probeSeq++}`;
      usedProbeIds.add(id);
      usedProbeComps.add(c.id);
      finalProbes.push({
        id,
        kind: 'current',
        label: pr.label.slice(0, 24) || `I_${c.label}`,
        color,
        x: c.x,
        y: c.y,
        componentId: c.id,
        visible: true,
      });
    } else if (pr.net) {
      const nName = normalizeNetName(pr.net);
      if (usedProbeNets.has(nName)) continue;
      const ts = netTermEntries.get(nName);
      if (ts && ts.length > 0) {
        let id = `p_${probeSeq++}`;
        while (usedProbeIds.has(id)) id = `p_${probeSeq++}`;
        usedProbeIds.add(id);
        usedProbeNets.add(nName);
        finalProbes.push({
          id,
          kind: 'voltage',
          label: pr.label.slice(0, 24) || nName,
          color,
          x: ts[0].x,
          y: ts[0].y,
          visible: true,
        });
      }
    }
  }

  return {
    components: patchedComponents,
    wires: finalWires,
    probes: finalProbes,
  };
}

/**
 * Deterministic schematic placer + collision-free Manhattan bus auto-router.
 * Orients components vertically with B+/power above and GND below whenever possible,
 * matching standard transistor/tube schematic conventions.
 * Guarantees:
 *   1. Exact terminal coordinates match getComponentTerminals().
 *   2. Zero overlapping component bodies.
 *   3. Zero disconnected pins — every pin assigned to net N is electrically wired into net N.
 *   4. Zero accidental shorts between distinct nets.
 */
export function layoutCircuitNetlist(netlist: CircuitNetlist): {
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
} {
  // Normalize all net names
  const comps: NetlistComponent[] = netlist.components.map((c) => ({
    ...c,
    connections: c.connections.map(normalizeNetName),
  }));

  const { gndNet, powerNet } = identifyRails(comps);
  const blockedForDist = new Set<string>([gndNet]);
  if (powerNet) blockedForDist.add(powerNet);
  const distFromPower = computeNetDistances(comps, powerNet, blockedForDist);
  const distFromGnd = computeNetDistances(comps, gndNet, blockedForDist);

  // Classify components for clean left-to-right signal-flow placement
  const placed = new Set<string>();
  const placedComps: CircuitComponent[] = [];
  const compNetMap = new Map<string, string[]>(); // compId -> net per terminal

  const place = (
    nc: NetlistComponent,
    x: number,
    y: number,
    rotation: 0 | 90 | 180 | 270,
    flipX?: boolean,
  ) => {
    placed.add(nc.id);
    placedComps.push({
      id: nc.id,
      type: nc.type,
      label: nc.label,
      x: snap(x),
      y: snap(y),
      rotation,
      ...(flipX ? { flipX: true } : {}),
      params: nc.params,
    });
    compNetMap.set(nc.id, nc.connections);
  };

  // Layout bands (generous vertical spacing so terminals & labels never collide):
  //   y = 60  -> top power rail (B+ / VCC)
  //   y = 120 -> upper pull-up components (rot 90/270, pins at 80 & 160)
  //   y = 240 -> main signal row (active devices top=200, mid=240, bot=280)
  //   y = 340 -> lower pull-down / bypass / shunt components (rot 90/270, pins at 300 & 380)
  //   y = 440 -> bottom ground rail (GND)
  let colX = 120;
  const Y_PULL_UP = 120;
  const Y_SIGNAL = 240;
  const Y_PULL_DOWN = 340;
  const Y_OUT_COUPLE = 200;

  // Helper to place a 2-pin component vertically with topNet on top and bottom pin below
  const placeVertical = (nc: NetlistComponent, x: number, y: number, topNet: string) => {
    const rot: 0 | 90 | 180 | 270 = nc.connections[0] === topNet ? 90 : 270;
    place(nc, x, y, rot);
  };

  // Helper to orient an arbitrary 2-pin component vertically whenever it sits along a vertical potential gradient
  const choose2PinOrientation = (
    nc: NetlistComponent,
    preferHorizontal = false,
  ): 0 | 90 | 180 | 270 => {
    const [n0, n1] = nc.connections;
    if (powerNet && (n0 === powerNet || n1 === powerNet)) {
      return n0 === powerNet ? 90 : 270;
    }
    if (n0 === gndNet || n1 === gndNet) {
      return n0 === gndNet ? 270 : 90;
    }
    if (!preferHorizontal) {
      const dp0 = distFromPower.get(n0);
      const dp1 = distFromPower.get(n1);
      if (dp0 !== undefined && dp1 !== undefined && dp0 !== dp1) {
        return dp0 < dp1 ? 90 : 270;
      }
      const dg0 = distFromGnd.get(n0);
      const dg1 = distFromGnd.get(n1);
      if (dg0 !== undefined && dg1 !== undefined && dg0 !== dg1) {
        return dg0 > dg1 ? 90 : 270;
      }
    }
    return 0;
  };

  // Helper: place a component cleanly with smart vertical defaults
  const placeSmart = (nc: NetlistComponent, x: number, y: number) => {
    if (nc.type === 'potentiometer') {
      const o = orientPotentiometer(nc, gndNet, powerNet);
      place(nc, x, y, o.rotation, o.flipX);
    } else if (nc.type === 'transformer' || ACTIVE_DEVICES.has(nc.type)) {
      place(nc, x, y, 0);
    } else if (nc.connections.length === 2) {
      const [n0, n1] = nc.connections;
      const rot = choose2PinOrientation(nc, false);
      const targetY =
        powerNet && (n0 === powerNet || n1 === powerNet)
          ? Y_PULL_UP
          : n0 === gndNet || n1 === gndNet
          ? Y_PULL_DOWN
          : y;
      place(nc, x, targetY, rot);
    } else {
      place(nc, x, y, 0);
    }
  };

  // 1. Place DC power sources on the far left (positive rail: + up, - down; negative rail: + up to GND, - down)
  for (const nc of comps) {
    if (nc.type === 'dc_source' && nc.connections[1] === gndNet) {
      const y = nc.connections[0] === powerNet ? 180 : Y_SIGNAL;
      place(nc, colX, y, 90);
      colX += 100;
    } else if (nc.type === 'dc_source' && nc.connections[0] === gndNet) {
      place(nc, colX, Y_PULL_DOWN, 270);
      colX += 100;
    }
  }

  // 2. Place AC / signal sources next (oriented + up, - down toward GND)
  for (const nc of comps) {
    if (placed.has(nc.id)) continue;
    if (nc.type === 'ac_source') {
      const rot: 0 | 90 | 180 | 270 = nc.connections[0] === gndNet ? 270 : 90;
      place(nc, colX, Y_SIGNAL + 40, rot);
      colX += 100;
    }
  }

  // Build ordered signal-flow walk starting from non-power source '+' terminals
  const startNets: string[] = [];
  for (const nc of comps) {
    if (nc.type === 'ac_source' && nc.connections[0] !== gndNet && nc.connections[0] !== powerNet) {
      if (!startNets.includes(nc.connections[0])) startNets.push(nc.connections[0]);
    }
  }
  if (startNets.length === 0) {
    for (const nc of comps) {
      if (nc.type === 'dc_source' && nc.connections[0] !== gndNet && nc.connections[0] !== powerNet) {
        if (!startNets.includes(nc.connections[0])) startNets.push(nc.connections[0]);
      }
    }
  }

  const visitedNets = new Set<string>([gndNet]);
  if (powerNet) visitedNets.add(powerNet);
  const netQueue: string[] = [...startNets];

  // Check if a net directly drives an active device's input (G/B/G1)
  const isActiveInputNet = (net: string): boolean =>
    comps.some(
      (c) => ACTIVE_DEVICES.has(c.type) && c.connections[0] === net,
    );

  // Stack vertical B+ -> ... -> GND passive/diode/LED chains in a single column!
  const tryPlaceVerticalStackFromPower = (startComp: NetlistComponent): boolean => {
    if (!powerNet || startComp.connections.length !== 2 || !startComp.connections.includes(powerNet)) {
      return false;
    }
    const chain: Array<{ comp: NetlistComponent; topNet: string; botNet: string }> = [];
    const seenIds = new Set<string>();
    let topNet = powerNet;
    let cur: NetlistComponent | undefined = startComp;

    while (cur && !seenIds.has(cur.id)) {
      const botNet: string =
        cur.connections[0] === topNet ? cur.connections[1] : cur.connections[0];
      chain.push({ comp: cur, topNet, botNet });
      seenIds.add(cur.id);
      if (botNet === gndNet) break;
      // Don't swallow an active stage's plate/screen node into a plain vertical stack
      if (
        comps.some(
          (c) =>
            !placed.has(c.id) &&
            (ACTIVE_DEVICES.has(c.type) || c.type === 'transformer') &&
            c.connections.includes(botNet),
        )
      ) {
        break;
      }
      // Look for the single next unplaced 2-pin component hanging downward from botNet
      const nextCandidates: NetlistComponent[] = comps.filter(
        (c) =>
          !placed.has(c.id) &&
          !seenIds.has(c.id) &&
          TWO_PIN_TYPES.has(c.type) &&
          c.type !== 'dc_source' &&
          c.type !== 'ac_source' &&
          c.connections.includes(botNet) &&
          !c.connections.includes(powerNet),
      );
      // Prefer a candidate that goes straight to GND, else continue down a simple 1-part chain
      const toGnd = nextCandidates.filter((c) => c.connections.includes(gndNet));
      if (toGnd.length >= 1) {
        // Place the chain now, putting the first to-GND part right below and any parallel shunts right beside
        const baseStackX = colX;
        const startY = chain.length === 1 ? Y_PULL_UP : Y_PULL_UP;
        for (let i = 0; i < chain.length; i++) {
          placeVertical(chain[i].comp, baseStackX, startY + i * 120, chain[i].topNet);
        }
        const gndY = startY + chain.length * 120;
        for (let j = 0; j < toGnd.length; j++) {
          placeVertical(toGnd[j], baseStackX + j * 100, gndY, botNet);
        }
        colX = baseStackX + Math.max(0, toGnd.length - 1) * 100 + 120;
        if (!visitedNets.has(botNet)) netQueue.push(botNet);
        return true;
      }
      if (nextCandidates.length === 1) {
        topNet = botNet;
        cur = nextCandidates[0];
      } else {
        break;
      }
    }
    return false;
  };

  // Pre-place simple vertical power-to-ground stacks (e.g. B+ -> R1 -> LED -> GND or voltage dividers)
  if (powerNet) {
    for (const nc of comps) {
      if (placed.has(nc.id)) continue;
      if (nc.type === 'dc_source' || nc.type === 'ac_source') continue;
      if (nc.connections.length !== 2 || !nc.connections.includes(powerNet)) continue;
      const otherNet = nc.connections[0] === powerNet ? nc.connections[1] : nc.connections[0];
      // Skip plate/collector/screen pull-ups belonging to an active device — those stack right over their tube/transistor!
      const feedsActive = comps.some(
        (c) => ACTIVE_DEVICES.has(c.type) && c.connections.includes(otherNet),
      );
      if (feedsActive) continue;
      if (otherNet === gndNet) continue;
      tryPlaceVerticalStackFromPower(nc);
    }
  }

  const maxIterations = comps.length * 4 + 20;
  let iterations = 0;
  while (netQueue.length > 0 || placed.size < comps.length) {
    if (++iterations > maxIterations) {
      for (const nc of comps) {
        if (placed.has(nc.id)) continue;
        placeSmart(nc, colX, Y_SIGNAL);
        colX += 120;
      }
      break;
    }

    let curNet = netQueue.shift();
    if (!curNet) {
      const nextUnplaced = comps.find((c) => !placed.has(c.id));
      if (!nextUnplaced) break;
      const unvisitedCandidate = nextUnplaced.connections.find(
        (n) => n !== gndNet && n !== powerNet && !visitedNets.has(n),
      );
      if (unvisitedCandidate && !isActiveInputNet(unvisitedCandidate)) {
        curNet = unvisitedCandidate;
      } else if (unvisitedCandidate) {
        curNet = unvisitedCandidate;
      } else {
        placeSmart(nextUnplaced, colX, Y_SIGNAL);
        colX += 120;
        continue;
      }
    }
    if (visitedNets.has(curNet)) continue;
    visitedNets.add(curNet);

    // 3a. Active devices whose input (G/B/G1 = connections[0]) is curNet
    const actives = comps.filter(
      (c) => !placed.has(c.id) && ACTIVE_DEVICES.has(c.type) && c.connections[0] === curNet,
    );
    // 3b. Series 2-pin parts connecting curNet to another non-rail signal net
    const seriesParts = comps.filter(
      (c) =>
        !placed.has(c.id) &&
        !ACTIVE_DEVICES.has(c.type) &&
        c.connections.length === 2 &&
        c.connections.includes(curNet!) &&
        c.connections[0] !== gndNet &&
        c.connections[1] !== gndNet &&
        (!powerNet || (c.connections[0] !== powerNet && c.connections[1] !== powerNet)),
    );
    // 3c. Shunt 2-pin parts from curNet to GND
    const gndShunts = comps.filter(
      (c) =>
        !placed.has(c.id) &&
        !ACTIVE_DEVICES.has(c.type) &&
        c.connections.length === 2 &&
        c.connections.includes(curNet!) &&
        c.connections.includes(gndNet),
    );
    // 3d. Pull-up 2-pin parts from powerNet to curNet
    const pullUps = powerNet
      ? comps.filter(
          (c) =>
            !placed.has(c.id) &&
            !ACTIVE_DEVICES.has(c.type) &&
            c.connections.length === 2 &&
            c.connections.includes(curNet!) &&
            c.connections.includes(powerNet!),
        )
      : [];

    // Place input bias pull-ups & shunts to GND stacked vertically right before any active device driven by curNet
    if (actives.length > 0 && pullUps.length > 0 && gndShunts.length > 0) {
      const biasCount = Math.max(pullUps.length, gndShunts.length);
      for (let i = 0; i < biasCount; i++) {
        if (pullUps[i]) {
          placeVertical(pullUps[i], colX + i * 100, Y_PULL_UP, powerNet!);
        }
        if (gndShunts[i]) {
          placeVertical(gndShunts[i], colX + i * 100, Y_PULL_DOWN, curNet);
        }
      }
      colX += biasCount * 100;
    } else {
      for (const s of gndShunts) {
        placeVertical(s, colX, Y_PULL_DOWN, curNet);
        colX += 100;
      }
      for (const pu of pullUps) {
        placeVertical(pu, colX, Y_PULL_UP, powerNet!);
        colX += 100;
      }
    }

    // Place active devices with pull-up (or vertical load chain like VDD->R->LED->D) directly above
    // & cathode/emitter/source + bypass directly below
    for (const act of actives) {
      const topNet = act.connections[getActiveTopPinIndex(act.type)]; // P/C/D
      const botNet = act.connections[getActiveBotPinIndex(act.type)]; // K/E/S
      const isCenteredTube = act.type === 'triode' || act.type === 'pentode';
      const actX = colX;
      const topPinX = actX + (isCenteredTube ? 0 : 20);

      // Check for a direct 1-part pull-up OR a 2-part vertical load chain (e.g. VDD -> R1 -> MID -> LED -> D)
      const actPullUps = powerNet
        ? comps.filter(
            (c) =>
              !placed.has(c.id) &&
              c.connections.length === 2 &&
              c.connections.includes(powerNet!) &&
              c.connections.includes(topNet),
          )
        : [];

      let loadChain: Array<{ comp: NetlistComponent; topNet: string; botNet: string }> = [];
      if (powerNet && actPullUps.length === 0 && topNet !== gndNet && topNet !== powerNet) {
        const lowerCandidates = comps.filter(
          (c) =>
            !placed.has(c.id) &&
            TWO_PIN_TYPES.has(c.type) &&
            c.type !== 'dc_source' &&
            c.type !== 'ac_source' &&
            c.type !== 'capacitor' &&
            c.connections.includes(topNet) &&
            !c.connections.includes(gndNet) &&
            !c.connections.includes(powerNet),
        );
        for (const lower of lowerCandidates) {
          const midNet = lower.connections[0] === topNet ? lower.connections[1] : lower.connections[0];
          const upper = comps.find(
            (c) =>
              !placed.has(c.id) &&
              c.id !== lower.id &&
              c.connections.length === 2 &&
              c.connections.includes(powerNet) &&
              c.connections.includes(midNet),
          );
          if (upper) {
            loadChain = [
              { comp: upper, topNet: powerNet, botNet: midNet },
              { comp: lower, topNet: midNet, botNet: topNet },
            ];
            break;
          }
        }
      }

      const actY = loadChain.length === 2 ? Y_SIGNAL + 120 : Y_SIGNAL;
      place(act, actX, actY, 0);

      if (actPullUps.length > 0) {
        for (let i = 0; i < actPullUps.length; i++) {
          placeVertical(actPullUps[i], topPinX + i * 100, Y_PULL_UP, powerNet!);
          if (i > 0) colX += 100;
        }
      } else if (loadChain.length === 2) {
        placeVertical(loadChain[0].comp, topPinX, Y_PULL_UP, loadChain[0].topNet);
        placeVertical(loadChain[1].comp, topPinX, Y_PULL_UP + 120, loadChain[1].topNet);
      }

      // Directly below: cathode/emitter/source resistors & parallel bypass caps to GND
      const botParts = comps
        .filter(
          (c) =>
            !placed.has(c.id) &&
            c.connections.length === 2 &&
            c.connections.includes(botNet) &&
            c.connections.includes(gndNet),
        )
        .sort((a, b) => {
          if (a.type === 'resistor' && b.type !== 'resistor') return -1;
          if (a.type !== 'resistor' && b.type === 'resistor') return 1;
          return 0;
        });

      const baseBotX = topPinX;
      const botY = actY + 100;
      for (let i = 0; i < botParts.length; i++) {
        placeVertical(botParts[i], baseBotX + i * 100, botY, botNet);
      }

      let maxStageX = Math.max(colX, baseBotX + Math.max(0, botParts.length - 1) * 100);

      // Pentode screen grid (G2): place screen dropper vertically above-right & bypass cap vertically below-right
      if (act.type === 'pentode') {
        const g2Net = act.connections[1];
        if (g2Net && g2Net !== gndNet && g2Net !== powerNet && g2Net !== topNet) {
          const g2PullUps = powerNet
            ? comps.filter(
                (c) =>
                  !placed.has(c.id) &&
                  c.connections.length === 2 &&
                  c.connections.includes(powerNet!) &&
                  c.connections.includes(g2Net),
              )
            : [];
          const g2Shunts = comps.filter(
            (c) =>
              !placed.has(c.id) &&
              c.connections.length === 2 &&
              c.connections.includes(g2Net) &&
              c.connections.includes(gndNet),
          );
          if (g2PullUps.length > 0 || g2Shunts.length > 0) {
            const g2X = maxStageX + 100;
            for (let i = 0; i < g2PullUps.length; i++) {
              placeVertical(g2PullUps[i], g2X + i * 80, Y_PULL_UP, powerNet!);
            }
            for (let i = 0; i < g2Shunts.length; i++) {
              placeVertical(g2Shunts[i], g2X + i * 80, Y_PULL_DOWN, g2Net);
            }
            maxStageX = g2X + Math.max(0, Math.max(g2PullUps.length, g2Shunts.length) - 1) * 80;
          }
          if (!visitedNets.has(g2Net)) {
            netQueue.push(g2Net);
          }
        }
      }

      colX = maxStageX + 120;

      if (!visitedNets.has(topNet) && topNet !== gndNet && topNet !== powerNet) {
        netQueue.unshift(topNet);
      }
      if (!visitedNets.has(botNet) && botNet !== gndNet && botNet !== powerNet) {
        netQueue.push(botNet);
      }
    }

    // Place series 2-pin parts (horizontal for coupling/signal path, vertical if moving strictly down a power->GND branch)
    const isFromActiveTop = comps.some(
      (c) =>
        placed.has(c.id) &&
        ACTIVE_DEVICES.has(c.type) &&
        c.connections[getActiveTopPinIndex(c.type)] === curNet,
    );
    const seriesY = isFromActiveTop ? Y_OUT_COUPLE : Y_SIGNAL;
    for (const sp of seriesParts) {
      if (placed.has(sp.id)) continue;
      const otherNet = sp.connections[0] === curNet ? sp.connections[1] : sp.connections[0];
      const leadsToActiveInput = isActiveInputNet(otherNet);
      const isCouplingBetweenSignal =
        isFromActiveTop ||
        leadsToActiveInput ||
        sp.type === 'capacitor' ||
        startNets.includes(curNet);

      if (isCouplingBetweenSignal) {
        const rot: 0 | 90 | 180 | 270 = sp.connections[0] === curNet ? 0 : 180;
        place(sp, colX, seriesY, rot);
      } else {
        const rot = choose2PinOrientation(sp, false);
        place(sp, colX, rot === 90 || rot === 270 ? Y_SIGNAL : seriesY, rot);
      }
      colX += 120;
      if (!visitedNets.has(otherNet)) netQueue.push(otherNet);
    }

    // Place any remaining unplaced parts attached to curNet (potentiometers, transformers, active stages)
    for (const nc of comps) {
      if (placed.has(nc.id)) continue;
      if (!nc.connections.includes(curNet)) continue;
      placeSmart(nc, colX, Y_SIGNAL);
      colX += 120;
      for (const n of nc.connections) {
        if (!visitedNets.has(n)) netQueue.push(n);
      }
    }
  }

  // Compute exact terminal positions & net grouping
  interface TermEntry {
    compId: string;
    termIndex: number;
    x: number;
    y: number;
    net: string;
  }
  const allTerms: TermEntry[] = [];
  const netTerms = new Map<string, TermEntry[]>();

  for (const pc of placedComps) {
    const nets = compNetMap.get(pc.id) ?? [];
    const terms = getComponentTerminals(pc);
    for (let i = 0; i < terms.length; i++) {
      const net = nets[i] ?? gndNet;
      const entry: TermEntry = {
        compId: pc.id,
        termIndex: i,
        x: terms[i].x,
        y: terms[i].y,
        net,
      };
      allTerms.push(entry);
      const list = netTerms.get(net);
      if (list) list.push(entry);
      else netTerms.set(net, [entry]);
    }
  }

  // Determine vertical extents so power & ground rails sit strictly outside all components
  let minTermX = Infinity;
  let maxTermX = -Infinity;
  let minTermY = Infinity;
  let maxTermY = -Infinity;
  for (const t of allTerms) {
    if (t.x < minTermX) minTermX = t.x;
    if (t.x > maxTermX) maxTermX = t.x;
    if (t.y < minTermY) minTermY = t.y;
    if (t.y > maxTermY) maxTermY = t.y;
  }
  if (!Number.isFinite(minTermX)) {
    minTermX = 120;
    maxTermX = 320;
    minTermY = 160;
    maxTermY = 320;
  }

  const gndRailY = Math.max(440, snap(maxTermY + 60));
  const powerRailY = Math.min(60, snap(minTermY - 40));

  // Place a single GND symbol right onto the ground rail
  const gndAnchorX = snap(minTermX);
  const gndComp: CircuitComponent = {
    id: 'gnd1',
    type: 'ground',
    label: 'GND',
    x: gndAnchorX,
    y: gndRailY,
    rotation: 0,
    params: {},
  };
  placedComps.push(gndComp);
  allTerms.push({ compId: gndComp.id, termIndex: 0, x: gndAnchorX, y: gndRailY, net: gndNet });

  const foreignTerminalHit = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    net: string,
  ): boolean => {
    for (const t of allTerms) {
      if (t.net === net) continue;
      if (pointOnSegment(t.x, t.y, x1, y1, x2, y2)) return true;
    }
    return false;
  };

  const keepOutRects = placedComps.map((c) => getComponentKeepOutRect(c));

  const componentBodyHit = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
  ): boolean => {
    for (const r of keepOutRects) {
      if (segmentHitsRect(x1, y1, x2, y2, r)) return true;
    }
    return false;
  };

  const endpointOwner = new Map<string, string>();
  const wireList: CircuitWire[] = [];
  let wireSeq = 1;

  const isForeignEndpointOnSegment = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    net: string,
  ): boolean => {
    for (const [key, owner] of endpointOwner.entries()) {
      if (owner === net) continue;
      const [px, py] = key.split(',').map(Number);
      if (pointOnSegment(px, py, x1, y1, x2, y2)) return true;
    }
    return false;
  };

  const isCollinearOverlapWithForeign = (
    x1: number,
    y1: number,
    x2: number,
    y2: number,
    net: string,
  ): boolean => {
    const horiz = y1 === y2;
    for (const w of wireList) {
      const owner = endpointOwner.get(coordKey(w.x1, w.y1));
      if (!owner || owner === net) continue;
      if (horiz && w.y1 === w.y2 && w.y1 === y1) {
        const a1 = Math.min(x1, x2);
        const a2 = Math.max(x1, x2);
        const b1 = Math.min(w.x1, w.x2);
        const b2 = Math.max(w.x1, w.x2);
        if (Math.max(a1, b1) <= Math.min(a2, b2)) return true;
      }
      if (!horiz && w.x1 === w.x2 && w.x1 === x1) {
        const a1 = Math.min(y1, y2);
        const a2 = Math.max(y1, y2);
        const b1 = Math.min(w.y1, w.y2);
        const b2 = Math.max(w.y1, w.y2);
        if (Math.max(a1, b1) <= Math.min(a2, b2)) return true;
      }
    }
    return false;
  };

  const wireOwnerById = new Map<string, string>();
  const addSeg = (x1: number, y1: number, x2: number, y2: number, net: string) => {
    const sx1 = snap(x1);
    const sy1 = snap(y1);
    const sx2 = snap(x2);
    const sy2 = snap(y2);
    if (sx1 === sx2 && sy1 === sy2) return;
    const id = `w${wireSeq++}`;
    wireList.push({ id, x1: sx1, y1: sy1, x2: sx2, y2: sy2 });
    wireOwnerById.set(id, net);
    endpointOwner.set(coordKey(sx1, sy1), net);
    endpointOwner.set(coordKey(sx2, sy2), net);
  };

  // Grid bounds for A* orthogonal fallback router
  const routeMinX = snap(Math.min(minTermX, gndAnchorX) - 120);
  const routeMaxX = snap(Math.max(maxTermX, gndAnchorX) + 120);
  const routeMinY = snap(powerRailY - 120);
  const routeMaxY = snap(gndRailY + 160);

  /**
   * Orthogonal A* router on the 20px schematic grid.
   * Strictly forbids touching component body keep-out rects, foreign terminals,
   * foreign wire endpoints, or turning on top of a foreign wire. Straight
   * perpendicular crossings in open space are allowed with a penalty.
   */
  const routePointToTargetsAStar = (
    startX: number,
    startY: number,
    targets: Array<{ x: number; y: number }>,
    net: string,
  ): Array<[number, number, number, number]> | null => {
    const sx = snap(startX);
    const sy = snap(startY);
    const targetKeys = new Set<string>();
    const targetList: Array<{ x: number; y: number }> = [];
    for (const t of targets) {
      const tx = snap(t.x);
      const ty = snap(t.y);
      const tk = coordKey(tx, ty);
      if (tk === coordKey(sx, sy)) return [];
      if (!targetKeys.has(tk)) {
        targetKeys.add(tk);
        targetList.push({ x: tx, y: ty });
      }
    }
    if (targetList.length === 0) return null;

    // Precompute foreign terminals and wire occupancy maps for fast O(1) checks
    const foreignTermKeys = new Set<string>();
    for (const t of allTerms) {
      if (t.net !== net) foreignTermKeys.add(coordKey(t.x, t.y));
    }
    const foreignHoriz = new Set<string>();
    const foreignVert = new Set<string>();
    const foreignEndKeys = new Set<string>();
    const sameNetPoints = new Set<string>();
    for (const w of wireList) {
      const owner = wireOwnerById.get(w.id);
      if (!owner) continue;
      if (owner === net) {
        if (w.y1 === w.y2) {
          const lo = Math.min(w.x1, w.x2);
          const hi = Math.max(w.x1, w.x2);
          for (let x = lo; x <= hi; x += GRID_SIZE) sameNetPoints.add(coordKey(x, w.y1));
        } else if (w.x1 === w.x2) {
          const lo = Math.min(w.y1, w.y2);
          const hi = Math.max(w.y1, w.y2);
          for (let y = lo; y <= hi; y += GRID_SIZE) sameNetPoints.add(coordKey(w.x1, y));
        }
        continue;
      }
      foreignEndKeys.add(coordKey(w.x1, w.y1));
      foreignEndKeys.add(coordKey(w.x2, w.y2));
      if (w.y1 === w.y2) {
        const lo = Math.min(w.x1, w.x2);
        const hi = Math.max(w.x1, w.x2);
        for (let x = lo; x <= hi; x += GRID_SIZE) foreignHoriz.add(coordKey(x, w.y1));
      } else if (w.x1 === w.x2) {
        const lo = Math.min(w.y1, w.y2);
        const hi = Math.max(w.y1, w.y2);
        for (let y = lo; y <= hi; y += GRID_SIZE) foreignVert.add(coordKey(w.x1, y));
      }
    }

    const heuristic = (x: number, y: number): number => {
      let best = Infinity;
      for (const t of targetList) {
        const d = Math.abs(x - t.x) + Math.abs(y - t.y);
        if (d < best) best = d;
      }
      return best;
    };

    // Direction: 0=right, 1=left, 2=down, 3=up, 4=start
    const dirs: Array<[number, number]> = [
      [GRID_SIZE, 0],
      [-GRID_SIZE, 0],
      [0, GRID_SIZE],
      [0, -GRID_SIZE],
    ];

    interface Node {
      x: number;
      y: number;
      dir: number;
      g: number;
      f: number;
      parent: Node | null;
    }

    // Simple binary min-heap on f
    const heap: Node[] = [];
    const heapPush = (n: Node) => {
      heap.push(n);
      let i = heap.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (heap[p].f <= heap[i].f) break;
        const tmp = heap[p];
        heap[p] = heap[i];
        heap[i] = tmp;
        i = p;
      }
    };
    const heapPop = (): Node | undefined => {
      if (heap.length === 0) return undefined;
      const top = heap[0];
      const last = heap.pop()!;
      if (heap.length > 0) {
        heap[0] = last;
        let i = 0;
        while (true) {
          let s = i;
          const l = (i << 1) + 1;
          const r = l + 1;
          if (l < heap.length && heap[l].f < heap[s].f) s = l;
          if (r < heap.length && heap[r].f < heap[s].f) s = r;
          if (s === i) break;
          const tmp = heap[i];
          heap[i] = heap[s];
          heap[s] = tmp;
          i = s;
        }
      }
      return top;
    };

    const bestG = new Map<string, number>();
    const startNode: Node = {
      x: sx,
      y: sy,
      dir: 4,
      g: 0,
      f: heuristic(sx, sy),
      parent: null,
    };
    heapPush(startNode);

    let expanded = 0;
    const MAX_EXPAND = 18_000;
    let goalNode: Node | null = null;

    while (heap.length > 0 && expanded++ < MAX_EXPAND) {
      const cur = heapPop()!;
      const sk = `${cur.x},${cur.y},${cur.dir}`;
      const prevBest = bestG.get(sk);
      if (prevBest !== undefined && prevBest <= cur.g) continue;
      bestG.set(sk, cur.g);

      const ck = coordKey(cur.x, cur.y);
      if (targetKeys.has(ck)) {
        goalNode = cur;
        break;
      }

      const curIsForeignHoriz = foreignHoriz.has(ck);
      const curIsForeignVert = foreignVert.has(ck);

      for (let d = 0; d < 4; d++) {
        // Cannot reverse immediately
        if ((cur.dir === 0 && d === 1) || (cur.dir === 1 && d === 0)) continue;
        if ((cur.dir === 2 && d === 3) || (cur.dir === 3 && d === 2)) continue;

        const isHoriz = d === 0 || d === 1;
        // Never turn (place an endpoint) directly on top of a foreign wire
        if (cur.dir !== 4 && cur.dir !== d && (curIsForeignHoriz || curIsForeignVert)) {
          continue;
        }

        const nx = cur.x + dirs[d][0];
        const ny = cur.y + dirs[d][1];
        if (nx < routeMinX || nx > routeMaxX || ny < routeMinY || ny > routeMaxY) continue;

        const nk = coordKey(nx, ny);
        const isTarget = targetKeys.has(nk);

        // Strictly avoid component bodies (including exiting inward from own terminal)
        if (componentBodyHit(cur.x, cur.y, nx, ny)) continue;

        // Never touch a foreign terminal or foreign wire endpoint
        if (foreignTermKeys.has(nk) || foreignEndKeys.has(nk)) continue;

        // Never run collinearly along a foreign wire
        if (isHoriz && foreignHoriz.has(nk) && foreignHoriz.has(ck)) continue;
        if (!isHoriz && foreignVert.has(nk) && foreignVert.has(ck)) continue;

        // Compute step cost (favor straight lines, reuse same-net tracks, avoid crossings)
        let stepCost = GRID_SIZE;
        if (cur.dir !== 4 && cur.dir !== d) stepCost += 25; // bend penalty
        const crossesForeign = isHoriz ? foreignVert.has(nk) : foreignHoriz.has(nk);
        if (crossesForeign && !isTarget) stepCost += 90;
        if (sameNetPoints.has(nk)) stepCost = Math.max(4, stepCost - 12);

        const ng = cur.g + stepCost;
        const nsk = `${nx},${ny},${d}`;
        const prevN = bestG.get(nsk);
        if (prevN !== undefined && prevN <= ng) continue;

        heapPush({
          x: nx,
          y: ny,
          dir: d,
          g: ng,
          f: ng + heuristic(nx, ny),
          parent: cur,
        });
      }
    }

    if (!goalNode) return null;

    // Reconstruct merged straight orthogonal segments
    const pts: Array<{ x: number; y: number }> = [];
    let p: Node | null = goalNode;
    while (p) {
      pts.push({ x: p.x, y: p.y });
      p = p.parent;
    }
    pts.reverse();
    if (pts.length < 2) return [];

    const segs: Array<[number, number, number, number]> = [];
    let segStart = pts[0];
    let prev = pts[1];
    for (let i = 2; i < pts.length; i++) {
      const curr = pts[i];
      const sameLine =
        (segStart.x === prev.x && prev.x === curr.x) ||
        (segStart.y === prev.y && prev.y === curr.y);
      if (!sameLine) {
        segs.push([segStart.x, segStart.y, prev.x, prev.y]);
        segStart = prev;
      }
      prev = curr;
    }
    segs.push([segStart.x, segStart.y, prev.x, prev.y]);
    return segs;
  };

  /**
   * Ensures every terminal assigned to `net` is electrically joined without
   * ever passing through a component body. Uses clean bus routing when all
   * drops are unobstructed, and falls back to collision-free A* per disconnected
   * terminal otherwise.
   */
  const routeNetWithAStar = (net: string, terms: TermEntry[]) => {
    if (terms.length < 2) return;
    const connectedPts: Array<{ x: number; y: number }> = [{ x: terms[0].x, y: terms[0].y }];
    const remaining: TermEntry[] = terms.slice(1);

    const recordSegPts = (x1: number, y1: number, x2: number, y2: number) => {
      if (y1 === y2) {
        const lo = Math.min(x1, x2);
        const hi = Math.max(x1, x2);
        for (let x = lo; x <= hi; x += GRID_SIZE) connectedPts.push({ x, y: y1 });
      } else if (x1 === x2) {
        const lo = Math.min(y1, y2);
        const hi = Math.max(y1, y2);
        for (let y = lo; y <= hi; y += GRID_SIZE) connectedPts.push({ x: x1, y });
      }
    };

    while (remaining.length > 0) {
      // Pick closest remaining terminal to the already-connected net
      let bestIdx = 0;
      let bestDist = Infinity;
      for (let i = 0; i < remaining.length; i++) {
        for (const cp of connectedPts) {
          const d = Math.abs(remaining[i].x - cp.x) + Math.abs(remaining[i].y - cp.y);
          if (d < bestDist) {
            bestDist = d;
            bestIdx = i;
          }
        }
      }
      const nextTerm = remaining.splice(bestIdx, 1)[0];

      // Do not pick a target point that lies on top of a foreign wire (would create a T-junction short)
      const safeTargets = connectedPts.filter((cp) => {
        if (cp.x === nextTerm.x && cp.y === nextTerm.y) return true;
        return !wireList.some((w) => {
          const owner = wireOwnerById.get(w.id);
          return owner !== net && pointOnSegment(cp.x, cp.y, w.x1, w.y1, w.x2, w.y2);
        });
      });

      const segs = routePointToTargetsAStar(
        nextTerm.x,
        nextTerm.y,
        safeTargets.length > 0 ? safeTargets : connectedPts,
        net,
      );
      if (segs && segs.length > 0) {
        for (const [x1, y1, x2, y2] of segs) {
          addSeg(x1, y1, x2, y2, net);
          recordSegPts(x1, y1, x2, y2);
        }
      }
      connectedPts.push({ x: nextTerm.x, y: nextTerm.y });
    }
  };

  const isTrackClear = (
    xMin: number,
    xMax: number,
    y: number,
    net: string,
  ): boolean => {
    if (foreignTerminalHit(xMin, y, xMax, y, net)) return false;
    if (isForeignEndpointOnSegment(xMin, y, xMax, y, net)) return false;
    if (isCollinearOverlapWithForeign(xMin, y, xMax, y, net)) return false;
    if (componentBodyHit(xMin, y, xMax, y)) return false;
    return true;
  };

  const isVerticalDropClear = (
    x: number,
    y1: number,
    y2: number,
    net: string,
  ): boolean => {
    if (foreignTerminalHit(x, y1, x, y2, net)) return false;
    if (isForeignEndpointOnSegment(x, y1, x, y2, net)) return false;
    if (isCollinearOverlapWithForeign(x, y1, x, y2, net)) return false;
    if (componentBodyHit(x, y1, x, y2)) return false;
    return true;
  };

  const usedTrackY = new Set<number>();
  const routeNetOnTrack = (net: string, terms: TermEntry[], preferredY?: number) => {
    if (terms.length < 2) return;
    const xs = terms.map((t) => t.x);
    const xMin = Math.min(...xs);
    const xMax = Math.max(...xs);

    // Fast path 1: all terminals on one vertical line with clear path
    if (xMin === xMax) {
      const ys = terms.map((t) => t.y);
      const yMin = Math.min(...ys);
      const yMax = Math.max(...ys);
      if (isVerticalDropClear(xMin, yMin, yMax, net)) {
        addSeg(xMin, yMin, xMax, yMax, net);
        return;
      }
    }

    // Fast path 2: all terminals on one horizontal line with clear path
    const sameY = terms.every((t) => t.y === terms[0].y);
    if (sameY && preferredY === undefined) {
      const y = terms[0].y;
      if (isTrackClear(xMin, xMax, y, net)) {
        addSeg(xMin, y, xMax, y, net);
        return;
      }
    }

    // Fast path 3: clean preferred rail/channel Y (GND at bottom, Power at top)
    let trackY: number | null = null;
    if (
      preferredY !== undefined &&
      !usedTrackY.has(preferredY) &&
      isTrackClear(xMin, xMax, preferredY, net) &&
      terms.every((t) => isVerticalDropClear(t.x, t.y, preferredY, net))
    ) {
      trackY = preferredY;
    }

    // Fast path 4: clean horizontal channel where every drop avoids ALL component bodies
    if (trackY === null && preferredY === undefined) {
      // For signal nets (not rails), prefer direct A* routing when it avoids long detours
      if (terms.length === 2) {
        routeNetWithAStar(net, terms);
        return;
      }
      const avgY = snap(terms.reduce((acc, t) => acc + t.y, 0) / terms.length);
      const candidates: number[] = [];
      for (let d = 0; d <= 16; d++) {
        if (d === 0) {
          candidates.push(avgY);
        } else {
          candidates.push(avgY - d * GRID_SIZE, avgY + d * GRID_SIZE);
        }
      }
      for (let extra = 1; extra <= 20; extra++) {
        candidates.push(gndRailY + extra * GRID_SIZE, powerRailY - extra * GRID_SIZE);
      }

      for (const cy of candidates) {
        if (usedTrackY.has(cy)) continue;
        if (!isTrackClear(xMin, xMax, cy, net)) continue;
        if (terms.every((t) => isVerticalDropClear(t.x, t.y, cy, net))) {
          trackY = cy;
          break;
        }
      }
    }

    // If a clean bus track was found, draw trunk + clean drops (zero body crossings!)
    if (trackY !== null) {
      usedTrackY.add(trackY);
      for (const t of terms) {
        if (t.y !== trackY) {
          addSeg(t.x, t.y, t.x, trackY, net);
        }
      }
      if (xMin < xMax) {
        addSeg(xMin, trackY, xMax, trackY, net);
      }
      return;
    }

    // Otherwise, use collision-free orthogonal A* routing (never blind detours through bodies!)
    routeNetWithAStar(net, terms);
  };

  // Route GND rail first (includes the ground symbol)
  const gndTerms = netTerms.get(gndNet) ?? [];
  if (gndTerms.length > 0) {
    const withAnchor: TermEntry[] = [
      ...gndTerms,
      { compId: gndComp.id, termIndex: 0, x: gndAnchorX, y: gndRailY, net: gndNet },
    ];
    routeNetOnTrack(gndNet, withAnchor, gndRailY);
  }

  // Route Power rail second
  if (powerNet) {
    routeNetOnTrack(powerNet, netTerms.get(powerNet) ?? [], powerRailY);
  }

  // Route all remaining signal nets (shorter spans first for crisp direct links)
  const otherNets = Array.from(netTerms.entries())
    .filter(([net, ts]) => net !== gndNet && net !== powerNet && ts.length >= 2)
    .sort((a, b) => {
      const spanA = Math.max(...a[1].map((t) => t.x)) - Math.min(...a[1].map((t) => t.x));
      const spanB = Math.max(...b[1].map((t) => t.x)) - Math.min(...b[1].map((t) => t.x));
      return spanA - spanB;
    });

  for (const [net, ts] of otherNets) {
    routeNetOnTrack(net, ts);
  }

  // Map probes onto exact routed node coordinates or valid component IDs
  const compById = new Map(placedComps.map((c) => [c.id, c]));
  const probes: CircuitProbe[] = [];
  for (let i = 0; i < netlist.probes.length && probes.length < 6; i++) {
    const pr = netlist.probes[i];
    const color =
      typeof pr.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(pr.color)
        ? pr.color
        : PROBE_COLORS[probes.length % PROBE_COLORS.length];

    if (pr.kind === 'current' && pr.componentId && compById.has(pr.componentId)) {
      const c = compById.get(pr.componentId)!;
      probes.push({
        id: `p_${probes.length + 1}`,
        kind: 'current',
        label: pr.label.slice(0, 24) || `I_${c.label}`,
        color,
        x: c.x,
        y: c.y,
        componentId: c.id,
        visible: true,
      });
    } else if (pr.net) {
      const nName = normalizeNetName(pr.net);
      const ts = netTerms.get(nName);
      if (ts && ts.length > 0) {
        probes.push({
          id: `p_${probes.length + 1}`,
          kind: 'voltage',
          label: pr.label.slice(0, 24) || nName,
          color,
          x: ts[0].x,
          y: ts[0].y,
          visible: true,
        });
      }
    }
  }

  return {
    components: placedComps,
    wires: wireList,
    probes,
  };
}
