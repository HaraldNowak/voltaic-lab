import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CircuitComponent,
  CircuitProbe,
  CircuitWire,
  ComponentType,
  EditorTool,
  SimulationSnapshot,
} from '../types/circuit';
import { COMPONENT_CATALOG, getComponentTerminals, GRID_SIZE, snapToGrid } from '../engine/components';
import { formatCurrent, formatPower, formatVoltage } from '../engine/units';
import { SchematicSymbol, SchematicSymbolBody } from './SchematicSymbol';
import { Maximize2, ZoomIn, ZoomOut, Activity, Eye, SlidersHorizontal, MousePointer } from 'lucide-react';

interface CircuitCanvasProps {
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
  snapshot: SimulationSnapshot | null;
  tool: EditorTool;
  selectedId: string | null;
  selectedKind: 'component' | 'wire' | 'probe' | null;
  isRunning: boolean;
  fitKey?: string;
  onSelect: (kind: 'component' | 'wire' | 'probe' | null, id: string | null) => void;
  onMoveComponent: (id: string, x: number, y: number) => void;
  onAddComponent: (type: ComponentType, x: number, y: number, rotation?: 0 | 90 | 180 | 270) => void;
  onAddWires: (segments: Array<{ x1: number; y1: number; x2: number; y2: number }>) => void;
  onDeleteItem: (kind: 'component' | 'wire' | 'probe', id: string) => void;
  onToggleSwitch: (id: string) => void;
  onAddVoltageProbe: (x: number, y: number) => void;
  onAddCurrentProbe: (componentId: string) => void;
  onCancelTool: () => void;
  onToggleSelectTool?: () => void;
  onOpenInspector?: () => void;
}

function coordKey(x: number, y: number) {
  return `${Math.round(x)},${Math.round(y)}`;
}

// Compute physically accurate wire segment currents via tiny KCL Laplacian solve per net
function computeWireCurrents(
  components: CircuitComponent[],
  wires: CircuitWire[],
  snapshot: SimulationSnapshot | null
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
      const k = coordKey(t.x, t.y);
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
    const k1 = coordKey(w.x1, w.y1);
    const k2 = coordKey(w.x2, w.y2);
    if (k1 === k2) continue;
    const len = Math.max(1, Math.hypot(w.x2 - w.x1, w.y2 - w.y1) / GRID_SIZE);
    addEdge(k1, k2, w, 1, len);
    addEdge(k2, k1, w, -1, len);
  }

  const visited = new Set<string>();
  for (const startKey of adj.keys()) {
    if (visited.has(startKey)) continue;
    // BFS connected component of wires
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

    // Fast iterative Gauss-Seidel relaxation on tiny wire tree/mesh (15 sweeps is plenty)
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

function getVoltageStroke(v: number | undefined, isDark: boolean): string {
  if (v === undefined || !Number.isFinite(v)) {
    return isDark ? '#475569' : '#64748B';
  }
  if (Math.abs(v) < 0.08) {
    return isDark ? '#64748B' : '#475569';
  }
  if (v > 0) {
    // Cyan to vivid emerald scale
    return v > 15 ? '#06B6D4' : '#10B981';
  }
  // Negative voltage: Amber to Rose
  return v < -15 ? '#F43F5E' : '#F59E0B';
}

export const CircuitCanvas: React.FC<CircuitCanvasProps> = ({
  components,
  wires,
  probes,
  snapshot,
  tool,
  selectedId,
  selectedKind,
  isRunning,
  fitKey,
  onSelect,
  onMoveComponent,
  onAddComponent,
  onAddWires,
  onDeleteItem,
  onToggleSwitch,
  onAddVoltageProbe,
  onAddCurrentProbe,
  onCancelTool,
  onToggleSelectTool,
  onOpenInspector,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [pan, setPan] = useState({ x: 80, y: 40 });
  const [zoom, setZoom] = useState(1.1);
  const [showFlow, setShowFlow] = useState(true);
  const [showVoltageColors, setShowVoltageColors] = useState(true);
  const [flowPhase, setFlowPhase] = useState(0);

  // Interaction states
  const [cursorWorld, setCursorWorld] = useState<{ x: number; y: number; snappedX: number; snappedY: number } | null>(null);
  const [wireStart, setWireStart] = useState<{ x: number; y: number } | null>(null);
  const [wireFlipAxis, setWireFlipAxis] = useState(false);
  const [previewRotation, setPreviewRotation] = useState<0 | 90 | 180 | 270>(0);

  const [hoveredCompId, setHoveredCompId] = useState<string | null>(null);
  const [hoveredWireId, setHoveredWireId] = useState<string | null>(null);
  const [hoveredNodeKey, setHoveredNodeKey] = useState<string | null>(null);

  const dragState = useRef<{
    mode: 'none' | 'pan' | 'comp';
    startScreenX: number;
    startScreenY: number;
    origX: number;
    origY: number;
    compId?: string;
    moved: boolean;
  }>({ mode: 'none', startScreenX: 0, startScreenY: 0, origX: 0, origY: 0, moved: false });

  const activePointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const pinchState = useRef<{
    startDist: number;
    startMidX: number;
    startMidY: number;
    startZoom: number;
    startPanX: number;
    startPanY: number;
  } | null>(null);

  // Animate current particles smoothly
  useEffect(() => {
    if (!isRunning || !showFlow) return;
    let raf = 0;
    let last = performance.now();
    const tick = (now: number) => {
      const dt = Math.min(0.05, (now - last) / 1000);
      last = now;
      setFlowPhase((p) => (p + dt * 60) % 1000);
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [isRunning, showFlow]);

  // Reset wireStart if tool changes
  useEffect(() => {
    setWireStart(null);
  }, [tool]);

  // Keyboard shortcuts specific to canvas (R to rotate preview, Tab to flip wire elbow, Esc to cancel)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement) {
        return;
      }
      if (e.key === 'Tab' && wireStart) {
        e.preventDefault();
        setWireFlipAxis((f) => !f);
      } else if (e.key === 'Escape') {
        if (wireStart) {
          setWireStart(null);
        } else {
          onCancelTool();
        }
      } else if (
        (e.key === 'r' || e.key === 'R') &&
        tool !== 'pan' &&
        tool !== 'select' &&
        tool !== 'wire' &&
        tool !== 'probe_v' &&
        tool !== 'probe_i' &&
        tool !== 'delete'
      ) {
        setPreviewRotation((r) => ((r + 90) % 360) as 0 | 90 | 180 | 270);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [wireStart, tool, onCancelTool]);

  const screenToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const rect = containerRef.current?.getBoundingClientRect();
      if (!rect) return { x: 0, y: 0 };
      const sx = clientX - rect.left;
      const sy = clientY - rect.top;
      return {
        x: (sx - pan.x) / zoom,
        y: (sy - pan.y) / zoom,
      };
    },
    [pan, zoom]
  );

  // Precompute all terminal coordinates & junction dots
  const { allTerminals, junctionPoints } = useMemo(() => {
    const counts = new Map<string, { x: number; y: number; count: number }>();
    const bump = (x: number, y: number) => {
      const k = coordKey(x, y);
      const cur = counts.get(k);
      if (cur) cur.count++;
      else counts.set(k, { x, y, count: 1 });
    };

    const terms: Array<{ compId: string; idx: number; name: string; x: number; y: number }> = [];
    for (const c of components) {
      const ct = getComponentTerminals(c);
      ct.forEach((t, idx) => {
        bump(t.x, t.y);
        terms.push({ compId: c.id, idx, name: t.name, x: t.x, y: t.y });
      });
    }
    for (const w of wires) {
      bump(w.x1, w.y1);
      bump(w.x2, w.y2);
    }

    const junctions: Array<{ x: number; y: number; key: string }> = [];
    for (const [key, entry] of counts.entries()) {
      if (entry.count >= 3) {
        junctions.push({ x: entry.x, y: entry.y, key });
      }
    }
    return { allTerminals: terms, junctionPoints: junctions };
  }, [components, wires]);

  const wireCurrents = useMemo(
    () => computeWireCurrents(components, wires, snapshot),
    [components, wires, snapshot]
  );

  const isDark =
    typeof document !== 'undefined' && document.documentElement.classList.contains('dark');

  const fitToView = useCallback(() => {
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect || components.length === 0) {
      setPan({ x: 80, y: 40 });
      setZoom(1.1);
      return;
    }
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const c of components) {
      minX = Math.min(minX, c.x - 60);
      minY = Math.min(minY, c.y - 60);
      maxX = Math.max(maxX, c.x + 60);
      maxY = Math.max(maxY, c.y + 60);
    }
    for (const w of wires) {
      minX = Math.min(minX, w.x1, w.x2);
      minY = Math.min(minY, w.y1, w.y2);
      maxX = Math.max(maxX, w.x1, w.x2);
      maxY = Math.max(maxY, w.y1, w.y2);
    }
    const bw = Math.max(200, maxX - minX);
    const bh = Math.max(200, maxY - minY);
    const pad = 64;
    const z = Math.max(0.45, Math.min(1.6, Math.min((rect.width - pad * 2) / bw, (rect.height - pad * 2) / bh)));
    const cx = (minX + maxX) / 2;
    const cy = (minY + maxY) / 2;
    setZoom(z);
    setPan({
      x: rect.width / 2 - cx * z,
      y: rect.height / 2 - cy * z,
    });
  }, [components, wires]);

  // Fit on initial mount or preset load
  const prevFitKeyRef = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (prevFitKeyRef.current !== fitKey && components.length > 0) {
      prevFitKeyRef.current = fitKey;
      fitToView();
    }
  }, [fitKey, components.length, fitToView]);

  const handleWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const rect = containerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const sx = e.clientX - rect.left;
    const sy = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.1 : 0.9;
    const nextZoom = Math.max(0.4, Math.min(2.5, zoom * factor));
    const wx = (sx - pan.x) / zoom;
    const wy = (sy - pan.y) / zoom;
    setZoom(nextZoom);
    setPan({
      x: sx - wx * nextZoom,
      y: sy - wy * nextZoom,
    });
  };

  // Compute L-shaped wire segments between wireStart and snapped cursor
  const getWirePreviewSegments = (sx: number, sy: number, ex: number, ey: number) => {
    const segs: Array<{ x1: number; y1: number; x2: number; y2: number }> = [];
    if (sx === ex && sy === ey) return segs;
    if (sx === ex || sy === ey) {
      segs.push({ x1: sx, y1: sy, x2: ex, y2: ey });
      return segs;
    }
    if (!wireFlipAxis) {
      // Horizontal first, then vertical
      segs.push({ x1: sx, y1: sy, x2: ex, y2: sy });
      segs.push({ x1: ex, y1: sy, x2: ex, y2: ey });
    } else {
      // Vertical first, then horizontal
      segs.push({ x1: sx, y1: sy, x2: sx, y2: ey });
      segs.push({ x1: sx, y1: ey, x2: ex, y2: ey });
    }
    return segs;
  };

  const handlePointerDown = (e: React.PointerEvent) => {
    activePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });

    // Two-finger touch pinch-to-zoom & pan
    if (activePointers.current.size === 2) {
      const pts = Array.from(activePointers.current.values());
      const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const rect = containerRef.current?.getBoundingClientRect();
      const midX = (pts[0].x + pts[1].x) / 2 - (rect?.left ?? 0);
      const midY = (pts[0].y + pts[1].y) / 2 - (rect?.top ?? 0);
      dragState.current.mode = 'none';
      pinchState.current = {
        startDist: dist,
        startMidX: midX,
        startMidY: midY,
        startZoom: zoom,
        startPanX: pan.x,
        startPanY: pan.y,
      };
      return;
    }

    const world = screenToWorld(e.clientX, e.clientY);
    const sx = snapToGrid(world.x);
    const sy = snapToGrid(world.y);

    // Middle mouse or Alt+Left always pans
    if (e.button === 1 || (e.button === 0 && e.altKey)) {
      dragState.current = {
        mode: 'pan',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
      };
      return;
    }

    if (e.button === 2) {
      if (wireStart) {
        setWireStart(null);
      } else {
        onCancelTool();
      }
      return;
    }

    if (e.button !== 0) return;

    // Pan mode: never select or move components/wires/probes
    if (tool === 'pan') {
      dragState.current = {
        mode: 'pan',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
      };
      return;
    }

    // Placement mode for a component type
    if (
      tool !== 'select' &&
      tool !== 'wire' &&
      tool !== 'probe_v' &&
      tool !== 'probe_i' &&
      tool !== 'delete'
    ) {
      onAddComponent(tool, sx, sy, previewRotation);
      return;
    }

    // Wire mode
    if (tool === 'wire') {
      if (!wireStart) {
        setWireStart({ x: sx, y: sy });
      } else {
        const segs = getWirePreviewSegments(wireStart.x, wireStart.y, sx, sy);
        if (segs.length > 0) {
          onAddWires(segs);
        }
        setWireStart(null);
      }
      return;
    }

    // Voltage Probe mode
    if (tool === 'probe_v') {
      onAddVoltageProbe(sx, sy);
      return;
    }

    const hitTest = (wx: number, wy: number) => {
      let hitComp: string | null = null;
      let bestCompDist = 30;
      for (const c of components) {
        const d = Math.hypot(wx - c.x, wy - c.y);
        if (d < bestCompDist) {
          bestCompDist = d;
          hitComp = c.id;
        }
      }
      let hitWire: string | null = null;
      if (!hitComp) {
        let bestWireDist = 10;
        for (const w of wires) {
          const dx = w.x2 - w.x1;
          const dy = w.y2 - w.y1;
          const l2 = dx * dx + dy * dy;
          let dist = Infinity;
          if (l2 === 0) {
            dist = Math.hypot(wx - w.x1, wy - w.y1);
          } else {
            const t = Math.max(0, Math.min(1, ((wx - w.x1) * dx + (wy - w.y1) * dy) / l2));
            dist = Math.hypot(wx - (w.x1 + t * dx), wy - (w.y1 + t * dy));
          }
          if (dist < bestWireDist) {
            bestWireDist = dist;
            hitWire = w.id;
          }
        }
      }
      return { hitComp, hitWire };
    };

    const { hitComp, hitWire } = hitTest(world.x, world.y);

    // Current Probe mode
    if (tool === 'probe_i') {
      if (hitComp) {
        onAddCurrentProbe(hitComp);
      }
      return;
    }

    // Delete mode
    if (tool === 'delete') {
      if (hitComp) {
        onDeleteItem('component', hitComp);
      } else if (hitWire) {
        onDeleteItem('wire', hitWire);
      }
      return;
    }

    // Select mode: check if clicking on a component, wire, or background
    if (hitComp) {
      const comp = components.find((c) => c.id === hitComp);
      if (comp) {
        onSelect('component', comp.id);
        dragState.current = {
          mode: 'comp',
          compId: comp.id,
          startScreenX: e.clientX,
          startScreenY: e.clientY,
          origX: comp.x,
          origY: comp.y,
          moved: false,
        };
        return;
      }
    }

    if (hitWire) {
      onSelect('wire', hitWire);
      return;
    }

    // Otherwise pan background & clear selection
    onSelect(null, null);
    dragState.current = {
      mode: 'pan',
      startScreenX: e.clientX,
      startScreenY: e.clientY,
      origX: pan.x,
      origY: pan.y,
      moved: false,
    };
  };

  const handlePointerMove = (e: React.PointerEvent) => {
    if (activePointers.current.has(e.pointerId)) {
      activePointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }

    if (activePointers.current.size === 2 && pinchState.current) {
      const pts = Array.from(activePointers.current.values());
      const dist = Math.max(1, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
      const rect = containerRef.current?.getBoundingClientRect();
      const midX = (pts[0].x + pts[1].x) / 2 - (rect?.left ?? 0);
      const midY = (pts[0].y + pts[1].y) / 2 - (rect?.top ?? 0);
      const p = pinchState.current;
      const nextZoom = Math.max(0.4, Math.min(2.5, p.startZoom * (dist / p.startDist)));
      const worldMidX = (p.startMidX - p.startPanX) / p.startZoom;
      const worldMidY = (p.startMidY - p.startPanY) / p.startZoom;
      setZoom(nextZoom);
      setPan({
        x: midX - worldMidX * nextZoom,
        y: midY - worldMidY * nextZoom,
      });
      return;
    }

    const world = screenToWorld(e.clientX, e.clientY);
    const sx = snapToGrid(world.x);
    const sy = snapToGrid(world.y);
    setCursorWorld({ x: world.x, y: world.y, snappedX: sx, snappedY: sy });

    if (dragState.current.mode === 'pan') {
      const dx = e.clientX - dragState.current.startScreenX;
      const dy = e.clientY - dragState.current.startScreenY;
      if (Math.hypot(dx, dy) > 3) dragState.current.moved = true;
      setPan({ x: dragState.current.origX + dx, y: dragState.current.origY + dy });
      return;
    }

    if (dragState.current.mode === 'comp' && dragState.current.compId) {
      const dx = (e.clientX - dragState.current.startScreenX) / zoom;
      const dy = (e.clientY - dragState.current.startScreenY) / zoom;
      if (Math.hypot(dx, dy) > 3) dragState.current.moved = true;
      const nx = snapToGrid(dragState.current.origX + dx);
      const ny = snapToGrid(dragState.current.origY + dy);
      onMoveComponent(dragState.current.compId, nx, ny);
      return;
    }

    // Hit-test nearest component, wire, and node for hover HUD
    let hitComp: string | null = null;
    let bestCompDist = 30;
    for (const c of components) {
      const d = Math.hypot(world.x - c.x, world.y - c.y);
      if (d < bestCompDist) {
        bestCompDist = d;
        hitComp = c.id;
      }
    }
    setHoveredCompId(hitComp);

    let hitWire: string | null = null;
    if (!hitComp) {
      let bestWireDist = 10;
      for (const w of wires) {
        const dx = w.x2 - w.x1;
        const dy = w.y2 - w.y1;
        const l2 = dx * dx + dy * dy;
        let dist = Infinity;
        if (l2 === 0) {
          dist = Math.hypot(world.x - w.x1, world.y - w.y1);
        } else {
          const t = Math.max(0, Math.min(1, ((world.x - w.x1) * dx + (world.y - w.y1) * dy) / l2));
          dist = Math.hypot(world.x - (w.x1 + t * dx), world.y - (w.y1 + t * dy));
        }
        if (dist < bestWireDist) {
          bestWireDist = dist;
          hitWire = w.id;
        }
      }
    }
    setHoveredWireId(hitWire);

    // Check hovered node coordinate for voltage HUD
    const k = coordKey(sx, sy);
    if (snapshot && snapshot.nodeVoltages[k] !== undefined && (Math.hypot(world.x - sx, world.y - sy) < 12 || hitWire)) {
      setHoveredNodeKey(k);
    } else if (hitWire && snapshot) {
      const w = wires.find((item) => item.id === hitWire);
      if (w) {
        const wk = coordKey(w.x1, w.y1);
        setHoveredNodeKey(snapshot.nodeVoltages[wk] !== undefined ? wk : null);
      } else {
        setHoveredNodeKey(null);
      }
    } else {
      setHoveredNodeKey(null);
    }
  };

  const handlePointerUp = (e: React.PointerEvent) => {
    activePointers.current.delete(e.pointerId);
    if (activePointers.current.size < 2) {
      pinchState.current = null;
    }
    if (dragState.current.mode === 'comp' && !dragState.current.moved && dragState.current.compId) {
      const c = components.find((item) => item.id === dragState.current.compId);
      if (c?.type === 'switch' && tool === 'select') {
        onToggleSwitch(c.id);
      }
    }
    dragState.current.mode = 'none';
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    const compType = e.dataTransfer.getData('application/voltaic-component') as ComponentType;
    if (!compType || !COMPONENT_CATALOG[compType]) return;
    const world = screenToWorld(e.clientX, e.clientY);
    onAddComponent(compType, snapToGrid(world.x), snapToGrid(world.y), 0);
  };

  const isPlacingComponent =
    tool !== 'pan' &&
    tool !== 'select' &&
    tool !== 'wire' &&
    tool !== 'probe_v' &&
    tool !== 'probe_i' &&
    tool !== 'delete';

  const hoveredComp = hoveredCompId ? components.find((c) => c.id === hoveredCompId) : null;
  const hoveredCompTel = hoveredComp && snapshot ? snapshot.componentData[hoveredComp.id] : null;
  const hoveredNodeVoltage =
    hoveredNodeKey && snapshot ? snapshot.nodeVoltages[hoveredNodeKey] : undefined;

  return (
    <div
      ref={containerRef}
      className={`relative flex-1 overflow-hidden select-none touch-none bg-slate-50 dark:bg-[#0B0E14] ${
        tool === 'pan'
          ? 'cursor-grab active:cursor-grabbing'
          : tool === 'wire' || tool === 'probe_v' || tool === 'probe_i' || isPlacingComponent
          ? 'cursor-crosshair'
          : tool === 'delete'
          ? 'cursor-not-allowed'
          : 'cursor-default'
      }`}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onContextMenu={(e) => e.preventDefault()}
      onDragOver={(e) => e.preventDefault()}
      onDrop={handleDrop}
    >
      <svg className="w-full h-full block">
        <defs>
          <pattern
            id="voltaic-grid"
            width={GRID_SIZE * zoom}
            height={GRID_SIZE * zoom}
            patternUnits="userSpaceOnUse"
            x={pan.x % (GRID_SIZE * zoom)}
            y={pan.y % (GRID_SIZE * zoom)}
          >
            <circle
              cx={0.75}
              cy={0.75}
              r={0.9}
              className="fill-slate-300 dark:fill-slate-800"
            />
          </pattern>
        </defs>

        {/* Engineering dot grid background */}
        <rect width="100%" height="100%" fill="url(#voltaic-grid)" />

        <g transform={`translate(${pan.x}, ${pan.y}) scale(${zoom})`}>
          {/* Wires */}
          {wires.map((w) => {
            const k1 = coordKey(w.x1, w.y1);
            const v = snapshot?.nodeVoltages[k1];
            const isSel = selectedKind === 'wire' && selectedId === w.id;
            const isHov = hoveredWireId === w.id;
            const baseColor = isSel
              ? '#06B6D4'
              : showVoltageColors && snapshot
              ? getVoltageStroke(v, isDark)
              : isDark
              ? '#64748B'
              : '#475569';

            const wCurrent = wireCurrents.get(w.id) ?? 0;
            const absI = Math.abs(wCurrent);
            const len = Math.hypot(w.x2 - w.x1, w.y2 - w.y1);

            return (
              <g key={w.id}>
                {/* Hit highlight */}
                {(isSel || isHov) && (
                  <line
                    x1={w.x1}
                    y1={w.y1}
                    x2={w.x2}
                    y2={w.y2}
                    stroke={isSel ? '#06B6D4' : '#94A3B8'}
                    strokeWidth={6}
                    strokeOpacity={0.28}
                    strokeLinecap="round"
                  />
                )}
                <line
                  x1={w.x1}
                  y1={w.y1}
                  x2={w.x2}
                  y2={w.y2}
                  stroke={baseColor}
                  strokeWidth={2}
                  strokeLinecap="round"
                />
                {/* Moving current flow particles */}
                {showFlow && snapshot && absI > 1e-6 && len > 4 && (
                  <g>
                    {(() => {
                      const speed = Math.min(4.5, Math.max(0.35, Math.log10(absI * 1e6 + 1) * 0.65));
                      const dir = wCurrent >= 0 ? 1 : -1;
                      const spacing = 18;
                      const count = Math.max(1, Math.floor(len / spacing));
                      const offset = ((flowPhase * speed * dir) % spacing + spacing) % spacing;
                      const dots = [];
                      for (let i = 0; i <= count; i++) {
                        const dist = i * spacing + offset;
                        if (dist > len) continue;
                        const t = dist / len;
                        dots.push(
                          <circle
                            key={i}
                            cx={w.x1 + (w.x2 - w.x1) * t}
                            cy={w.y1 + (w.y2 - w.y1) * t}
                            r={2.1}
                            className="fill-amber-400 dark:fill-cyan-300"
                            opacity={0.9}
                          />
                        );
                      }
                      return dots;
                    })()}
                  </g>
                )}
              </g>
            );
          })}

          {/* Junction dots where 3+ connections meet */}
          {junctionPoints.map((j) => {
            const v = snapshot?.nodeVoltages[j.key];
            const color =
              showVoltageColors && snapshot
                ? getVoltageStroke(v, isDark)
                : isDark
                ? '#94A3B8'
                : '#475569';
            return <circle key={j.key} cx={j.x} cy={j.y} r={3.4} fill={color} />;
          })}

          {/* Components */}
          {components.map((comp) => (
            <SchematicSymbol
              key={comp.id}
              component={comp}
              telemetry={snapshot?.componentData[comp.id]}
              selected={selectedKind === 'component' && selectedId === comp.id}
              hovered={hoveredCompId === comp.id}
              onToggleSwitch={tool === 'select' ? onToggleSwitch : undefined}
            />
          ))}

          {/* Terminal connection pins (visible on hover or when wiring) */}
          {(tool === 'wire' || tool === 'probe_v' || hoveredCompId) &&
            allTerminals.map((t) => {
              const isNear =
                cursorWorld &&
                Math.hypot(cursorWorld.snappedX - t.x, cursorWorld.snappedY - t.y) < 5;
              const showPin = tool === 'wire' || tool === 'probe_v' || t.compId === hoveredCompId;
              if (!showPin) return null;
              return (
                <circle
                  key={`${t.compId}-${t.idx}`}
                  cx={t.x}
                  cy={t.y}
                  r={isNear ? 4.5 : 2.8}
                  className={
                    isNear
                      ? 'fill-cyan-400 stroke-slate-950'
                      : 'fill-cyan-500/50 stroke-cyan-400/70'
                  }
                  strokeWidth={1}
                  pointerEvents="none"
                />
              );
            })}

          {/* Active Wire Preview */}
          {tool === 'wire' && wireStart && cursorWorld && (
            <g pointerEvents="none">
              {getWirePreviewSegments(
                wireStart.x,
                wireStart.y,
                cursorWorld.snappedX,
                cursorWorld.snappedY
              ).map((seg, i) => (
                <line
                  key={i}
                  x1={seg.x1}
                  y1={seg.y1}
                  x2={seg.x2}
                  y2={seg.y2}
                  stroke="#06B6D4"
                  strokeWidth={2}
                  strokeDasharray="5 4"
                />
              ))}
              <circle cx={wireStart.x} cy={wireStart.y} r={4} fill="#06B6D4" />
            </g>
          )}

          {/* Component Placement Ghost Preview */}
          {isPlacingComponent && cursorWorld && (
            <g
              transform={`translate(${cursorWorld.snappedX}, ${cursorWorld.snappedY}) rotate(${previewRotation})`}
              opacity={0.55}
              className="text-cyan-400"
              pointerEvents="none"
            >
              <SchematicSymbolBody type={tool as ComponentType} />
            </g>
          )}

          {/* Attached Probes on Schematic */}
          {probes.map((p) => {
            let px = p.x;
            let py = p.y;
            if (p.kind === 'current' && p.componentId) {
              const comp = components.find((c) => c.id === p.componentId);
              if (comp) {
                px = comp.x;
                py = comp.y + 22;
              }
            }
            const val = snapshot?.probeValues[p.id];
            const valStr =
              val === undefined
                ? '—'
                : p.kind === 'voltage'
                ? formatVoltage(val)
                : formatCurrent(val);
            const isSel = selectedKind === 'probe' && selectedId === p.id;

            return (
              <g
                key={p.id}
                transform={`translate(${px}, ${py})`}
                pointerEvents={tool === 'select' || tool === 'delete' ? 'auto' : 'none'}
                className={tool === 'select' || tool === 'delete' ? 'cursor-pointer' : undefined}
                onPointerDown={(e) => {
                  if (tool !== 'select' && tool !== 'delete') return;
                  e.stopPropagation();
                  if (tool === 'delete') {
                    onDeleteItem('probe', p.id);
                  } else {
                    onSelect('probe', p.id);
                  }
                }}
              >
                <line x1={0} y1={0} x2={12} y2={-14} stroke={p.color} strokeWidth={1.5} />
                <circle cx={0} cy={0} r={3.5} fill={p.color} />
                <rect
                  x={12}
                  y={-28}
                  width={Math.max(58, valStr.length * 6.5 + 16)}
                  height={20}
                  rx={4}
                  fill={isDark ? '#111622' : '#FFFFFF'}
                  stroke={isSel ? '#FFFFFF' : p.color}
                  strokeWidth={isSel ? 1.8 : 1.2}
                />
                <text
                  x={18}
                  y={-15}
                  fill={p.color}
                  className="font-mono text-[10px] font-semibold"
                >
                  {p.kind === 'voltage' ? 'V' : 'I'}: {valStr}
                </text>
              </g>
            );
          })}
        </g>
      </svg>

      {/* Top-Right Canvas HUD Controls */}
      <div
        className="absolute top-2.5 right-2.5 sm:top-3 sm:right-3 flex items-center gap-1 sm:gap-1.5 bg-white/90 dark:bg-[#111622]/90 border border-slate-200 dark:border-slate-800 rounded-md p-1 backdrop-blur-sm"
        onPointerDown={(e) => e.stopPropagation()}
        onPointerUp={(e) => e.stopPropagation()}
      >
        {onToggleSelectTool && (
          <>
            <button
              onClick={onToggleSelectTool}
              aria-pressed={tool === 'select'}
              className={`p-1.5 sm:px-2 sm:py-1 text-xs font-medium rounded flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                tool === 'select'
                  ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
              }`}
              title={
                tool === 'select'
                  ? 'Deselect Select / Move (switch to Pan & Zoom mode)'
                  : 'Enable Select / Move tool (V)'
              }
            >
              <MousePointer className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Select / Move</span>
            </button>
            <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-0.5" />
          </>
        )}
        <button
          onClick={() => setShowVoltageColors((v) => !v)}
          className={`p-1.5 sm:px-2 sm:py-1 text-xs font-medium rounded flex items-center gap-1.5 transition-colors whitespace-nowrap ${
            showVoltageColors
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
          title="Toggle node voltage color map"
        >
          <Eye className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Voltage Map</span>
        </button>
        <button
          onClick={() => setShowFlow((v) => !v)}
          className={`p-1.5 sm:px-2 sm:py-1 text-xs font-medium rounded flex items-center gap-1.5 transition-colors whitespace-nowrap ${
            showFlow
              ? 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
              : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
          }`}
          title="Toggle current flow animation"
        >
          <Activity className="w-3.5 h-3.5" />
          <span className="hidden sm:inline">Current Flow</span>
        </button>
        <div className="w-px h-4 bg-slate-200 dark:bg-slate-800 mx-0.5" />
        <button
          onClick={() => setZoom((z) => Math.max(0.4, z * 0.85))}
          className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded"
          title="Zoom Out"
        >
          <ZoomOut className="w-3.5 h-3.5" />
        </button>
        <span className="hidden sm:inline-block font-mono text-[11px] text-slate-600 dark:text-slate-400 w-10 text-center">
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(2.5, z * 1.15))}
          className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded"
          title="Zoom In"
        >
          <ZoomIn className="w-3.5 h-3.5" />
        </button>
        <button
          onClick={fitToView}
          className="p-1.5 text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white rounded"
          title="Fit Schematic to View"
        >
          <Maximize2 className="w-3.5 h-3.5" />
        </button>
      </div>

      {/* Bottom-Left Live Probe HUD, Mobile Quick Edit, & Mode Hint */}
      <div className="absolute bottom-2.5 left-2.5 right-2.5 sm:right-auto sm:bottom-3 sm:left-3 flex flex-col items-start gap-1.5 pointer-events-none">
        {selectedKind === 'component' && selectedId && onOpenInspector && (
          <button
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onOpenInspector();
            }}
            className="lg:hidden pointer-events-auto px-3 py-1.5 rounded-md bg-cyan-500 text-slate-950 text-xs font-semibold flex items-center gap-1.5 shadow-sm"
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>
              Edit {components.find((c) => c.id === selectedId)?.label ?? 'Part'}
            </span>
          </button>
        )}

        {(hoveredComp || hoveredNodeVoltage !== undefined) && (
          <div className="bg-white/95 dark:bg-[#111622]/95 border border-slate-200 dark:border-slate-700 rounded-md px-3 py-2 text-xs shadow-sm backdrop-blur-sm">
            {hoveredComp ? (
              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 font-mono">
                <span className="font-semibold text-slate-900 dark:text-white">
                  {hoveredComp.label}
                </span>
                <span className="text-slate-400">·</span>
                {hoveredCompTel ? (
                  <>
                    <span className="text-cyan-600 dark:text-cyan-400">
                      ΔV: {formatVoltage(hoveredCompTel.voltageDrop)}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-amber-600 dark:text-amber-400">
                      I: {formatCurrent(hoveredCompTel.branchCurrent)}
                    </span>
                    <span className="text-slate-400">·</span>
                    <span className="text-emerald-600 dark:text-emerald-400">
                      P: {formatPower(hoveredCompTel.power)}
                    </span>
                  </>
                ) : (
                  <span className="text-slate-500">
                    {COMPONENT_CATALOG[hoveredComp.type].name}
                  </span>
                )}
              </div>
            ) : (
              <div className="flex items-center gap-2 font-mono">
                <span className="text-slate-500 dark:text-slate-400">Node Voltage:</span>
                <span className="font-semibold text-cyan-600 dark:text-cyan-400">
                  {formatVoltage(hoveredNodeVoltage!)}
                </span>
              </div>
            )}
          </div>
        )}

        <div className="hidden sm:block text-[11px] font-mono text-slate-500 dark:text-slate-500 bg-white/80 dark:bg-[#0B0E14]/80 px-2.5 py-1 rounded border border-slate-200/70 dark:border-slate-800/80">
          {tool === 'pan'
            ? 'Pan & Zoom mode · Drag to pan · Wheel or pinch to zoom · Click Select / Move (V) to edit parts'
            : tool === 'wire'
            ? wireStart
              ? 'Click endpoint to place wire · Tab flips corner · Esc cancels'
              : 'Click start grid point or terminal to draw wire'
            : tool === 'probe_v'
            ? 'Click any wire or terminal node to attach a Voltage Probe'
            : tool === 'probe_i'
            ? 'Click any component to attach a Current Probe'
            : tool === 'delete'
            ? 'Click any component, wire, or probe to delete'
            : isPlacingComponent
            ? `Click grid to place ${COMPONENT_CATALOG[tool as ComponentType].name} · R rotates · Esc exits`
            : 'Drag components to move · Click switch to toggle · R rotates selected · Alt+Drag or Wheel to pan/zoom'}
        </div>
      </div>
    </div>
  );
};
