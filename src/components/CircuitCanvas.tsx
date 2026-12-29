import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CircuitComponent,
  CircuitProbe,
  CircuitWire,
  ComponentType,
  EditorTool,
  MultiSelection,
  SimulationSnapshot,
} from '../types/circuit';
import { COMPONENT_CATALOG, getComponentTerminals, GRID_SIZE, snapToGrid } from '../engine/components';
import { computeWireCurrents, findNearestWirePoint, wireCurrentCanonicalSign } from '../engine/wireCurrents';
import { formatCurrent, formatPower, formatVoltage } from '../engine/units';
import { SchematicSymbol, SchematicSymbolBody } from './SchematicSymbol';
import {
  Maximize2,
  ZoomIn,
  ZoomOut,
  Activity,
  Eye,
  EyeOff,
  SlidersHorizontal,
  MousePointer,
  RotateCw,
  RotateCcw,
  FlipHorizontal,
  Copy,
  Scissors,
  ClipboardPaste,
  Check,
  Trash2,
  X,
} from 'lucide-react';

interface CircuitCanvasProps {
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
  snapshot: SimulationSnapshot | null;
  tool: EditorTool;
  selectedId: string | null;
  selectedKind: 'component' | 'wire' | 'probe' | null;
  multiSelection: MultiSelection;
  isRunning: boolean;
  fitKey?: string;
  onSelect: (kind: 'component' | 'wire' | 'probe' | null, id: string | null) => void;
  onSetSelection: (sel: MultiSelection) => void;
  onToggleSelectItem: (kind: 'component' | 'wire' | 'probe', id: string) => void;
  onMoveComponentStart?: (id: string) => void;
  onMoveComponent: (id: string, x: number, y: number) => void;
  onMoveComponentEnd?: (id: string, moved: boolean) => void;
  onMoveSelectionStart?: (sel: MultiSelection) => void;
  onMoveSelection?: (dx: number, dy: number) => void;
  onMoveSelectionEnd?: (moved: boolean) => void;
  onMoveWireStart?: (id: string) => void;
  onMoveWire?: (id: string, targetCoord: number) => void;
  onMoveWireEnd?: (id: string, moved: boolean) => void;
  onRotateComponent?: (id: string, delta?: 90 | -90) => void;
  onFlipComponent?: (id: string) => void;
  onAddComponent: (type: ComponentType, x: number, y: number, rotation?: 0 | 90 | 180 | 270) => void;
  onAddWires: (segments: Array<{ x1: number; y1: number; x2: number; y2: number }>) => void;
  onDeleteItem: (kind: 'component' | 'wire' | 'probe', id: string) => void;
  onDeleteMany: (sel: MultiSelection) => void;
  clipboardCount?: number;
  onCopySelection?: (sel: MultiSelection) => void;
  onCutSelection?: (sel: MultiSelection) => void;
  onPasteClipboard?: () => void;
  onClearClipboard?: () => void;
  onToggleSwitch: (id: string) => void;
  onSetMomentaryState?: (id: string, closed: boolean) => void;
  onAddVoltageProbe: (x: number, y: number) => void;
  onAddCurrentProbe: (componentId: string) => void;
  onAddWireCurrentProbe?: (wireId: string, x: number, y: number) => void;
  onUpdateProbe?: (id: string, patch: Partial<CircuitProbe>) => void;
  onCancelTool: () => void;
  onToggleSelectTool?: () => void;
  onOpenInspector?: () => void;
  inspectorOpen?: boolean;
}

const EMPTY_SELECTION: MultiSelection = { componentIds: [], wireIds: [], probeIds: [] };

type Point = { x: number; y: number };

function pointInPolygon(px: number, py: number, polygon: Point[]): boolean {
  let inside = false;
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    const xi = polygon[i].x;
    const yi = polygon[i].y;
    const xj = polygon[j].x;
    const yj = polygon[j].y;
    const intersects = yi > py !== yj > py && px < ((xj - xi) * (py - yi)) / (yj - yi + 1e-12) + xi;
    if (intersects) inside = !inside;
  }
  return inside;
}

function orientation(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const v = (by - ay) * (cx - bx) - (bx - ax) * (cy - by);
  if (Math.abs(v) < 1e-9) return 0;
  return v > 0 ? 1 : 2;
}

function onSegment(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): boolean {
  return (
    bx <= Math.max(ax, cx) + 1e-9 &&
    bx >= Math.min(ax, cx) - 1e-9 &&
    by <= Math.max(ay, cy) + 1e-9 &&
    by >= Math.min(ay, cy) - 1e-9
  );
}

function segmentsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const o1 = orientation(ax, ay, bx, by, cx, cy);
  const o2 = orientation(ax, ay, bx, by, dx, dy);
  const o3 = orientation(cx, cy, dx, dy, ax, ay);
  const o4 = orientation(cx, cy, dx, dy, bx, by);
  if (o1 !== o2 && o3 !== o4) return true;
  if (o1 === 0 && onSegment(ax, ay, cx, cy, bx, by)) return true;
  if (o2 === 0 && onSegment(ax, ay, dx, dy, bx, by)) return true;
  if (o3 === 0 && onSegment(cx, cy, ax, ay, dx, dy)) return true;
  if (o4 === 0 && onSegment(cx, cy, bx, by, dx, dy)) return true;
  return false;
}

function segmentCrossesPolygonBoundary(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  polygon: Point[]
): boolean {
  for (let i = 0, j = polygon.length - 1; i < polygon.length; j = i++) {
    if (segmentsIntersect(x1, y1, x2, y2, polygon[j].x, polygon[j].y, polygon[i].x, polygon[i].y)) {
      return true;
    }
  }
  return false;
}

function wireIntersectsPolygon(w: CircuitWire, polygon: Point[]): boolean {
  if (pointInPolygon(w.x1, w.y1, polygon) || pointInPolygon(w.x2, w.y2, polygon)) {
    return true;
  }
  return segmentCrossesPolygonBoundary(w.x1, w.y1, w.x2, w.y2, polygon);
}

function wireCompletelyInPolygon(w: CircuitWire, polygon: Point[]): boolean {
  return (
    pointInPolygon(w.x1, w.y1, polygon) &&
    pointInPolygon(w.x2, w.y2, polygon) &&
    !segmentCrossesPolygonBoundary(w.x1, w.y1, w.x2, w.y2, polygon)
  );
}

function componentIntersectsPolygon(c: CircuitComponent, polygon: Point[]): boolean {
  if (pointInPolygon(c.x, c.y, polygon)) return true;

  const terms = getComponentTerminals(c);
  let minX = c.x;
  let maxX = c.x;
  let minY = c.y;
  let maxY = c.y;

  for (const t of terms) {
    if (pointInPolygon(t.x, t.y, polygon)) return true;
    minX = Math.min(minX, t.x);
    maxX = Math.max(maxX, t.x);
    minY = Math.min(minY, t.y);
    maxY = Math.max(maxY, t.y);
  }

  // Expand bounding box to cover the visible symbol body around the center
  if (c.type === 'ground') {
    minX = Math.min(minX, c.x - 14);
    maxX = Math.max(maxX, c.x + 14);
    maxY = Math.max(maxY, c.y + 24);
  } else if (c.type === 'opamp' || c.type === 'transformer') {
    minX = Math.min(minX, c.x - 24);
    maxX = Math.max(maxX, c.x + 24);
    minY = Math.min(minY, c.y - 24);
    maxY = Math.max(maxY, c.y + 24);
  } else if (terms.length === 2) {
    const vertical = c.rotation === 90 || c.rotation === 270;
    const padX = vertical ? 16 : 0;
    const padY = vertical ? 0 : 16;
    minX -= padX;
    maxX += padX;
    minY -= padY;
    maxY += padY;
  } else {
    minX = Math.min(minX, c.x - 20);
    maxX = Math.max(maxX, c.x + 20);
    minY = Math.min(minY, c.y - 20);
    maxY = Math.max(maxY, c.y + 20);
  }

  // Check if any lasso vertex falls inside the component box
  for (const pt of polygon) {
    if (pt.x >= minX && pt.x <= maxX && pt.y >= minY && pt.y <= maxY) return true;
  }

  const corners: Point[] = [
    { x: minX, y: minY },
    { x: maxX, y: minY },
    { x: maxX, y: maxY },
    { x: minX, y: maxY },
  ];
  for (const pt of corners) {
    if (pointInPolygon(pt.x, pt.y, polygon)) return true;
  }
  for (let i = 0; i < 4; i++) {
    const a = corners[i];
    const b = corners[(i + 1) % 4];
    if (segmentCrossesPolygonBoundary(a.x, a.y, b.x, b.y, polygon)) return true;
  }
  return false;
}

function getItemsInLasso(
  polygon: Point[],
  components: CircuitComponent[],
  wires: CircuitWire[],
  probes: CircuitProbe[],
  requireFullContainment = false
): MultiSelection {
  if (polygon.length < 3) return EMPTY_SELECTION;
  const compById = new Map(components.map((c) => [c.id, c]));
  const componentIds = components
    .filter((c) =>
      requireFullContainment
        ? componentIntersectsPolygon(c, polygon)
        : pointInPolygon(c.x, c.y, polygon)
    )
    .map((c) => c.id);
  const wireIds = wires
    .filter((w) =>
      requireFullContainment
        ? wireCompletelyInPolygon(w, polygon)
        : wireIntersectsPolygon(w, polygon)
    )
    .map((w) => w.id);
  const probeIds = probes
    .filter((p) => {
      let px = p.x;
      let py = p.y;
      if (p.kind === 'current' && p.componentId) {
        const comp = compById.get(p.componentId);
        if (comp) {
          px = comp.x;
          py = comp.y + 22;
        }
      }
      return pointInPolygon(px, py, polygon);
    })
    .map((p) => p.id);
  return { componentIds, wireIds, probeIds };
}

function mergeSelections(a: MultiSelection, b: MultiSelection): MultiSelection {
  return {
    componentIds: Array.from(new Set([...a.componentIds, ...b.componentIds])),
    wireIds: Array.from(new Set([...a.wireIds, ...b.wireIds])),
    probeIds: Array.from(new Set([...a.probeIds, ...b.probeIds])),
  };
}

function coordKey(x: number, y: number) {
  return `${Math.round(x)},${Math.round(y)}`;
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
  multiSelection,
  isRunning,
  fitKey,
  onSelect,
  onSetSelection,
  onToggleSelectItem,
  onMoveComponentStart,
  onMoveComponent,
  onMoveComponentEnd,
  onMoveSelectionStart,
  onMoveSelection,
  onMoveSelectionEnd,
  onMoveWireStart,
  onMoveWire,
  onMoveWireEnd,
  onRotateComponent,
  onFlipComponent,
  onAddComponent,
  onAddWires,
  onDeleteItem,
  onDeleteMany,
  clipboardCount = 0,
  onCopySelection,
  onCutSelection,
  onPasteClipboard,
  onClearClipboard,
  onToggleSwitch,
  onSetMomentaryState,
  onAddVoltageProbe,
  onAddCurrentProbe,
  onAddWireCurrentProbe,
  onUpdateProbe,
  onCancelTool,
  onToggleSelectTool,
  onOpenInspector,
  inspectorOpen = false,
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
  const [copiedFlash, setCopiedFlash] = useState(false);
  useEffect(() => {
    if (!copiedFlash) return;
    const t = window.setTimeout(() => setCopiedFlash(false), 1200);
    return () => window.clearTimeout(t);
  }, [copiedFlash]);

  const [lasso, setLasso] = useState<{ kind: 'select' | 'delete'; points: Point[]; additive: boolean } | null>(null);

  const selectedCompIds = useMemo(() => new Set(multiSelection.componentIds), [multiSelection.componentIds]);
  const selectedWireIds = useMemo(() => new Set(multiSelection.wireIds), [multiSelection.wireIds]);
  const selectedProbeIds = useMemo(() => new Set(multiSelection.probeIds), [multiSelection.probeIds]);
  const multiTotal =
    multiSelection.componentIds.length + multiSelection.wireIds.length + multiSelection.probeIds.length;

  const deletePreview = useMemo(() => {
    if (!lasso || lasso.kind !== 'delete' || lasso.points.length < 3) {
      return {
        compIds: new Set<string>(),
        wireIds: new Set<string>(),
        probeIds: new Set<string>(),
      };
    }
    const hit = getItemsInLasso(lasso.points, components, wires, probes);
    return {
      compIds: new Set(hit.componentIds),
      wireIds: new Set(hit.wireIds),
      probeIds: new Set(hit.probeIds),
    };
  }, [lasso, components, wires, probes]);

  const [draggingProbe, setDraggingProbe] = useState<{
    id: string;
    x: number;
    y: number;
    snapKind: 'none' | 'terminal' | 'wire' | 'comp';
    snapWireId?: string;
    snapCompId?: string;
  } | null>(null);
  const [touchGuide, setTouchGuide] = useState<{
    x: number;
    y: number;
    targetX: number;
    targetY: number;
  } | null>(null);

  const TOUCH_PROBE_OFFSET_PX = 56;

  const dragState = useRef<{
    mode: 'none' | 'pan' | 'comp' | 'wire' | 'probe' | 'place_probe' | 'multi' | 'lasso' | 'push_btn';
    startScreenX: number;
    startScreenY: number;
    origX: number;
    origY: number;
    compId?: string;
    probeId?: string;
    probeKind?: 'voltage' | 'current';
    isTouch?: boolean;
    btnRestClosed?: boolean;
    btnDownAt?: number;
    btnPointerId?: number;
    wireId?: string;
    wireIsHoriz?: boolean;
    moved: boolean;
    allowPanClickSelect?: boolean;
    lassoKind?: 'select' | 'delete';
    lassoAdditive?: boolean;
    lassoPoints?: Point[];
    deleteHit?: { kind: 'component' | 'wire' | 'probe'; id: string } | null;
  }>({ mode: 'none', startScreenX: 0, startScreenY: 0, origX: 0, origY: 0, moved: false });
  const btnReleaseTimersRef = useRef<Map<string, number>>(new Map());
  const componentsRef = useRef(components);
  componentsRef.current = components;

  const pressMomentary = useCallback(
    (comp: CircuitComponent, pointerId: number, target: HTMLElement | SVGElement) => {
      if (!onSetMomentaryState) return;
      const prevTimer = btnReleaseTimersRef.current.get(comp.id);
      if (prevTimer !== undefined) {
        window.clearTimeout(prevTimer);
        btnReleaseTimersRef.current.delete(comp.id);
      }
      const restClosed = Boolean(comp.params.normallyClosed);
      onSetMomentaryState(comp.id, !restClosed);
      dragState.current = {
        mode: 'push_btn',
        compId: comp.id,
        btnRestClosed: restClosed,
        btnDownAt: performance.now(),
        btnPointerId: pointerId,
        startScreenX: 0,
        startScreenY: 0,
        origX: comp.x,
        origY: comp.y,
        moved: false,
      };
      try {
        target.setPointerCapture?.(pointerId);
      } catch {
        // ignore pointer capture issues
      }
    },
    [onSetMomentaryState]
  );

  const releaseMomentaryActive = useCallback(
    (target?: EventTarget | null) => {
      if (dragState.current.mode !== 'push_btn' || !dragState.current.compId) return;
      const compId = dragState.current.compId;
      const fallbackRest = dragState.current.btnRestClosed ?? false;
      const downAt = dragState.current.btnDownAt ?? 0;
      const pointerId = dragState.current.btnPointerId;
      dragState.current.mode = 'none';
      dragState.current.compId = undefined;
      dragState.current.btnRestClosed = undefined;
      dragState.current.btnDownAt = undefined;
      dragState.current.btnPointerId = undefined;
      if (pointerId !== undefined && target && 'releasePointerCapture' in target) {
        try {
          (target as HTMLElement).releasePointerCapture?.(pointerId);
        } catch {
          // ignore pointer capture issues
        }
      }
      const releaseNow = () => {
        btnReleaseTimersRef.current.delete(compId);
        const latest = componentsRef.current.find((c) => c.id === compId);
        const restClosed = latest ? Boolean(latest.params.normallyClosed) : fallbackRest;
        onSetMomentaryState?.(compId, restClosed);
      };
      const elapsed = performance.now() - downAt;
      const minPulseMs = 100;
      if (elapsed >= minPulseMs) {
        releaseNow();
      } else {
        const timer = window.setTimeout(releaseNow, minPulseMs - elapsed);
        btnReleaseTimersRef.current.set(compId, timer);
      }
    },
    [onSetMomentaryState]
  );

  const hitTestWorld = useCallback(
    (wx: number, wy: number) => {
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
    },
    [components, wires]
  );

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

  // Reset wireStart & lasso if tool changes
  useEffect(() => {
    setWireStart(null);
    setLasso(null);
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
        if (lasso) {
          setLasso(null);
          dragState.current.mode = 'none';
          dragState.current.lassoPoints = undefined;
        } else if (wireStart) {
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
  }, [wireStart, lasso, tool, onCancelTool]);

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
      dragState.current.isTouch = false;
      setTouchGuide(null);
      setDraggingProbe(null);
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

    // Pan mode: pressing directly on a momentary pushbutton triggers it (hold to activate);
    // otherwise drag always pans and a clean click selects & lets you edit.
    if (tool === 'pan') {
      const { hitComp: panHitComp } = hitTestWorld(world.x, world.y);
      if (panHitComp && onSetMomentaryState) {
        const hitItem = components.find((item) => item.id === panHitComp);
        if (hitItem?.type === 'push_button') {
          onSelect('component', hitItem.id);
          pressMomentary(hitItem, e.pointerId, e.currentTarget as HTMLElement);
          return;
        }
      }
      dragState.current = {
        mode: 'pan',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        origX: pan.x,
        origY: pan.y,
        moved: false,
        allowPanClickSelect: true,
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

    // Wire mode: continue chaining only when clicking empty space; stop when connecting to a component terminal
    if (tool === 'wire') {
      if (!wireStart) {
        setWireStart({ x: sx, y: sy });
      } else if (wireStart.x === sx && wireStart.y === sy) {
        // Clicking the active anchor point again finishes the current wire chain
        setWireStart(null);
      } else {
        const segs = getWirePreviewSegments(wireStart.x, wireStart.y, sx, sy);
        if (segs.length > 0) {
          onAddWires(segs);
        }
        const landedOnComponentTerminal = components.some((c) =>
          getComponentTerminals(c).some((t) => Math.round(t.x) === sx && Math.round(t.y) === sy)
        );
        if (landedOnComponentTerminal) {
          setWireStart(null);
        } else {
          setWireStart({ x: sx, y: sy });
        }
      }
      return;
    }

    // Voltage Probe mode
    if (tool === 'probe_v') {
      if (e.pointerType === 'touch') {
        const target = screenToWorld(e.clientX, e.clientY - TOUCH_PROBE_OFFSET_PX);
        const tx = snapToGrid(target.x);
        const ty = snapToGrid(target.y);
        setCursorWorld({ x: target.x, y: target.y, snappedX: tx, snappedY: ty });
        setTouchGuide({ x: world.x, y: world.y, targetX: tx, targetY: ty });
        dragState.current = {
          mode: 'place_probe',
          probeKind: 'voltage',
          isTouch: true,
          startScreenX: e.clientX,
          startScreenY: e.clientY,
          origX: world.x,
          origY: world.y,
          moved: false,
        };
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // ignore pointer capture issues
        }
        return;
      }
      onAddVoltageProbe(sx, sy);
      return;
    }

    const { hitComp, hitWire } = hitTestWorld(world.x, world.y);

    // Current Probe mode: attach to a component OR any point along a wire
    if (tool === 'probe_i') {
      if (e.pointerType === 'touch') {
        const target = screenToWorld(e.clientX, e.clientY - TOUCH_PROBE_OFFSET_PX);
        const tx = snapToGrid(target.x);
        const ty = snapToGrid(target.y);
        const targetHit = hitTestWorld(target.x, target.y);
        const targetComp = targetHit.hitComp
          ? components.find((c) => c.id === targetHit.hitComp && c.type !== 'ground') ?? null
          : null;
        setHoveredCompId(targetComp ? targetComp.id : null);
        const wireMatch = !targetComp
          ? findNearestWirePoint(target.x, target.y, wires, 14, true)
          : null;
        setCursorWorld({ x: target.x, y: target.y, snappedX: tx, snappedY: ty });
        setTouchGuide({
          x: world.x,
          y: world.y,
          targetX: targetComp ? targetComp.x : wireMatch ? wireMatch.x : target.x,
          targetY: targetComp ? targetComp.y + 22 : wireMatch ? wireMatch.y : target.y,
        });
        dragState.current = {
          mode: 'place_probe',
          probeKind: 'current',
          isTouch: true,
          startScreenX: e.clientX,
          startScreenY: e.clientY,
          origX: world.x,
          origY: world.y,
          moved: false,
        };
        try {
          e.currentTarget.setPointerCapture?.(e.pointerId);
        } catch {
          // ignore pointer capture issues
        }
        return;
      }
      if (hitComp) {
        onAddCurrentProbe(hitComp);
      } else if (onAddWireCurrentProbe) {
        const wireMatch = findNearestWirePoint(world.x, world.y, wires, 14, true);
        if (wireMatch) {
          onAddWireCurrentProbe(wireMatch.wire.id, wireMatch.x, wireMatch.y);
        }
      }
      return;
    }

    // Delete mode: drag draws a delete lasso; clean click deletes the clicked item
    if (tool === 'delete') {
      let hitProbe: string | null = null;
      for (const p of probes) {
        let px = p.x;
        let py = p.y;
        if (p.kind === 'current' && p.componentId) {
          const comp = components.find((c) => c.id === p.componentId);
          if (comp) {
            px = comp.x;
            py = comp.y + 22;
          }
        }
        const nearPin = Math.hypot(world.x - px, world.y - py) < 10;
        const inBadge = world.x >= px + 10 && world.x <= px + 88 && world.y >= py - 30 && world.y <= py - 6;
        if (nearPin || inBadge) {
          hitProbe = p.id;
          break;
        }
      }
      const deleteHit: { kind: 'component' | 'wire' | 'probe'; id: string } | null = hitProbe
        ? { kind: 'probe', id: hitProbe }
        : hitComp
        ? { kind: 'component', id: hitComp }
        : hitWire
        ? { kind: 'wire', id: hitWire }
        : null;
      const startPt: Point = { x: world.x, y: world.y };
      dragState.current = {
        mode: 'lasso',
        startScreenX: e.clientX,
        startScreenY: e.clientY,
        origX: world.x,
        origY: world.y,
        moved: false,
        lassoKind: 'delete',
        lassoAdditive: false,
        lassoPoints: [startPt],
        deleteHit,
      };
      try {
        e.currentTarget.setPointerCapture?.(e.pointerId);
      } catch {
        // ignore pointer capture issues
      }
      return;
    }

    // Select mode: check if clicking on a component, wire, or background
    if (hitComp) {
      const comp = components.find((c) => c.id === hitComp);
      if (comp) {
        if (e.shiftKey) {
          onToggleSelectItem('component', comp.id);
          return;
        }
        if (selectedCompIds.has(comp.id) && multiTotal > 1 && onMoveSelection) {
          onMoveSelectionStart?.(multiSelection);
          dragState.current = {
            mode: 'multi',
            startScreenX: e.clientX,
            startScreenY: e.clientY,
            origX: comp.x,
            origY: comp.y,
            moved: false,
          };
          return;
        }
        onSelect('component', comp.id);
        onMoveComponentStart?.(comp.id);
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
      if (e.shiftKey) {
        onToggleSelectItem('wire', hitWire);
        return;
      }
      if (selectedWireIds.has(hitWire) && multiTotal > 1 && onMoveSelection) {
        onMoveSelectionStart?.(multiSelection);
        dragState.current = {
          mode: 'multi',
          startScreenX: e.clientX,
          startScreenY: e.clientY,
          origX: world.x,
          origY: world.y,
          moved: false,
        };
        return;
      }
      onSelect('wire', hitWire);
      const w = wires.find((item) => item.id === hitWire);
      if (w && onMoveWire) {
        const isHoriz = Math.round(w.y1) === Math.round(w.y2);
        const isVert = Math.round(w.x1) === Math.round(w.x2);
        if (isHoriz || isVert) {
          onMoveWireStart?.(w.id);
          dragState.current = {
            mode: 'wire',
            wireId: w.id,
            wireIsHoriz: isHoriz,
            startScreenX: e.clientX,
            startScreenY: e.clientY,
            origX: w.x1,
            origY: w.y1,
            moved: false,
          };
        }
      }
      return;
    }

    // Empty background in Select mode: drag draws a lasso selection; clean click clears selection
    const startPt: Point = { x: world.x, y: world.y };
    dragState.current = {
      mode: 'lasso',
      startScreenX: e.clientX,
      startScreenY: e.clientY,
      origX: world.x,
      origY: world.y,
      moved: false,
      lassoKind: 'select',
      lassoAdditive: e.shiftKey,
      lassoPoints: [startPt],
      deleteHit: null,
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore pointer capture issues
    }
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
    if (dragState.current.mode === 'place_probe' && dragState.current.probeKind) {
      const target = screenToWorld(e.clientX, e.clientY - TOUCH_PROBE_OFFSET_PX);
      const tx = snapToGrid(target.x);
      const ty = snapToGrid(target.y);
      setCursorWorld({ x: target.x, y: target.y, snappedX: tx, snappedY: ty });
      if (dragState.current.probeKind === 'current') {
        const targetHit = hitTestWorld(target.x, target.y);
        const targetComp = targetHit.hitComp
          ? components.find((c) => c.id === targetHit.hitComp && c.type !== 'ground') ?? null
          : null;
        setHoveredCompId(targetComp ? targetComp.id : null);
        const wireMatch = !targetComp
          ? findNearestWirePoint(target.x, target.y, wires, 14, true)
          : null;
        setTouchGuide({
          x: world.x,
          y: world.y,
          targetX: targetComp ? targetComp.x : wireMatch ? wireMatch.x : target.x,
          targetY: targetComp ? targetComp.y + 22 : wireMatch ? wireMatch.y : target.y,
        });
      } else {
        setHoveredCompId(null);
        setTouchGuide({ x: world.x, y: world.y, targetX: tx, targetY: ty });
      }
      return;
    }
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

    if (dragState.current.mode === 'lasso' && dragState.current.lassoPoints && dragState.current.lassoKind) {
      const distFromStart = Math.hypot(
        e.clientX - dragState.current.startScreenX,
        e.clientY - dragState.current.startScreenY
      );
      if (distFromStart > 5) dragState.current.moved = true;
      const pts = dragState.current.lassoPoints;
      const last = pts[pts.length - 1];
      if (Math.hypot(world.x - last.x, world.y - last.y) >= 4 / Math.max(0.4, zoom)) {
        pts.push({ x: world.x, y: world.y });
        if (dragState.current.moved) {
          setLasso({
            kind: dragState.current.lassoKind,
            points: [...pts],
            additive: !!dragState.current.lassoAdditive,
          });
        }
      }
      return;
    }

    if (dragState.current.mode === 'multi' && onMoveSelection) {
      const dx = (e.clientX - dragState.current.startScreenX) / zoom;
      const dy = (e.clientY - dragState.current.startScreenY) / zoom;
      if (Math.hypot(dx, dy) > 3) dragState.current.moved = true;
      onMoveSelection(dx, dy);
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

    if (dragState.current.mode === 'wire' && dragState.current.wireId && onMoveWire) {
      const dx = (e.clientX - dragState.current.startScreenX) / zoom;
      const dy = (e.clientY - dragState.current.startScreenY) / zoom;
      if (dragState.current.wireIsHoriz) {
        if (Math.abs(dy) > 3) dragState.current.moved = true;
        onMoveWire(dragState.current.wireId, snapToGrid(dragState.current.origY + dy));
      } else {
        if (Math.abs(dx) > 3) dragState.current.moved = true;
        onMoveWire(dragState.current.wireId, snapToGrid(dragState.current.origX + dx));
      }
      return;
    }

    if (dragState.current.mode === 'probe' && dragState.current.probeId && dragState.current.probeKind) {
      const screenDx = e.clientX - dragState.current.startScreenX;
      const screenDy = e.clientY - dragState.current.startScreenY;
      if (Math.hypot(screenDx, screenDy) > 3) dragState.current.moved = true;
      if (dragState.current.isTouch && !dragState.current.moved) return;
      const dx = screenDx / zoom;
      const dy = screenDy / zoom;
      const rawX = dragState.current.isTouch ? world.x : dragState.current.origX + dx;
      const rawY = dragState.current.isTouch
        ? world.y - TOUCH_PROBE_OFFSET_PX / zoom
        : dragState.current.origY + dy;

      let guideTargetX = snapToGrid(rawX);
      let guideTargetY = snapToGrid(rawY);

      if (dragState.current.probeKind === 'voltage') {
        let snapTerm: { x: number; y: number } | null = null;
        let bestDist = 14;
        for (const t of allTerminals) {
          const d = Math.hypot(rawX - t.x, rawY - t.y);
          if (d < bestDist) {
            bestDist = d;
            snapTerm = { x: t.x, y: t.y };
          }
        }
        if (snapTerm) {
          guideTargetX = snapTerm.x;
          guideTargetY = snapTerm.y;
          setDraggingProbe({
            id: dragState.current.probeId,
            x: snapTerm.x,
            y: snapTerm.y,
            snapKind: 'terminal',
          });
        } else {
          const wireMatch = findNearestWirePoint(rawX, rawY, wires, 14, true);
          if (wireMatch) {
            guideTargetX = wireMatch.x;
            guideTargetY = wireMatch.y;
            setDraggingProbe({
              id: dragState.current.probeId,
              x: wireMatch.x,
              y: wireMatch.y,
              snapKind: 'wire',
              snapWireId: wireMatch.wire.id,
            });
          } else {
            setDraggingProbe({
              id: dragState.current.probeId,
              x: guideTargetX,
              y: guideTargetY,
              snapKind: 'none',
            });
          }
        }
      } else {
        // Current probe: snap to non-ground component body if right over it, else any wire point, else detach
        let snapComp: CircuitComponent | null = null;
        let bestCompDist = 22;
        for (const c of components) {
          if (c.type === 'ground') continue;
          const d = Math.hypot(rawX - c.x, rawY - (c.y + 10));
          if (d < bestCompDist) {
            bestCompDist = d;
            snapComp = c;
          }
        }
        if (snapComp) {
          guideTargetX = snapComp.x;
          guideTargetY = snapComp.y + 22;
          setDraggingProbe({
            id: dragState.current.probeId,
            x: guideTargetX,
            y: guideTargetY,
            snapKind: 'comp',
            snapCompId: snapComp.id,
          });
        } else {
          const wireMatch = findNearestWirePoint(rawX, rawY, wires, 14, true);
          if (wireMatch) {
            guideTargetX = wireMatch.x;
            guideTargetY = wireMatch.y;
            setDraggingProbe({
              id: dragState.current.probeId,
              x: wireMatch.x,
              y: wireMatch.y,
              snapKind: 'wire',
              snapWireId: wireMatch.wire.id,
            });
          } else {
            setDraggingProbe({
              id: dragState.current.probeId,
              x: guideTargetX,
              y: guideTargetY,
              snapKind: 'none',
            });
          }
        }
      }
      if (dragState.current.isTouch) {
        setTouchGuide({ x: world.x, y: world.y, targetX: guideTargetX, targetY: guideTargetY });
      }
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
    if (dragState.current.mode === 'push_btn' && dragState.current.compId) {
      releaseMomentaryActive(e.currentTarget);
      return;
    }
    if (dragState.current.mode === 'lasso') {
      const kind = dragState.current.lassoKind;
      const pts = dragState.current.lassoPoints ?? [];
      const moved = dragState.current.moved;
      const additive = !!dragState.current.lassoAdditive;
      const deleteHit = dragState.current.deleteHit;
      setLasso(null);
      if (kind === 'delete') {
        if (moved && pts.length >= 3) {
          const hit = getItemsInLasso(pts, components, wires, probes);
          if (hit.componentIds.length + hit.wireIds.length + hit.probeIds.length > 0) {
            onDeleteMany(hit);
          }
        } else if (deleteHit) {
          onDeleteItem(deleteHit.kind, deleteHit.id);
        }
      } else if (kind === 'select') {
        if (moved && pts.length >= 3) {
          const hit = getItemsInLasso(pts, components, wires, probes, true);
          onSetSelection(additive ? mergeSelections(multiSelection, hit) : hit);
        } else if (!additive) {
          onSetSelection(EMPTY_SELECTION);
        }
      }
      dragState.current.lassoPoints = undefined;
      dragState.current.deleteHit = null;
      dragState.current.mode = 'none';
      return;
    }
    if (dragState.current.mode === 'multi') {
      onMoveSelectionEnd?.(dragState.current.moved);
      dragState.current.mode = 'none';
      return;
    }
    if (
      dragState.current.mode === 'pan' &&
      !dragState.current.moved &&
      dragState.current.allowPanClickSelect
    ) {
      const world = screenToWorld(e.clientX, e.clientY);
      let hitProbe: string | null = null;
      for (const p of probes) {
        let px = p.x;
        let py = p.y;
        if (p.kind === 'current' && p.componentId) {
          const comp = components.find((c) => c.id === p.componentId);
          if (comp) {
            px = comp.x;
            py = comp.y + 22;
          }
        }
        const nearPin = Math.hypot(world.x - px, world.y - py) < 10;
        const inBadge = world.x >= px + 10 && world.x <= px + 88 && world.y >= py - 30 && world.y <= py - 6;
        if (nearPin || inBadge) {
          hitProbe = p.id;
          break;
        }
      }
      const { hitComp, hitWire } = hitTestWorld(world.x, world.y);
      if (hitProbe) {
        if (e.shiftKey) {
          onToggleSelectItem('probe', hitProbe);
        } else {
          onSelect('probe', hitProbe);
        }
      } else if (hitComp) {
        if (e.shiftKey) {
          onToggleSelectItem('component', hitComp);
        } else {
          onSelect('component', hitComp);
          const c = components.find((item) => item.id === hitComp);
          if (c?.type === 'switch') {
            onToggleSwitch(c.id);
          }
        }
      } else if (hitWire) {
        if (e.shiftKey) {
          onToggleSelectItem('wire', hitWire);
        } else {
          onSelect('wire', hitWire);
        }
      } else if (!e.shiftKey) {
        onSelect(null, null);
      }
    }
    if (dragState.current.mode === 'comp' && dragState.current.compId) {
      const compId = dragState.current.compId;
      const moved = dragState.current.moved;
      onMoveComponentEnd?.(compId, moved);
      if (!moved) {
        const c = components.find((item) => item.id === compId);
        if (c?.type === 'switch' && tool === 'select') {
          onToggleSwitch(c.id);
        }
      }
    }
    if (dragState.current.mode === 'wire' && dragState.current.wireId) {
      onMoveWireEnd?.(dragState.current.wireId, dragState.current.moved);
    }
    if (dragState.current.mode === 'place_probe' && dragState.current.probeKind) {
      const probeKind = dragState.current.probeKind;
      const target = screenToWorld(e.clientX, e.clientY - TOUCH_PROBE_OFFSET_PX);
      setTouchGuide(null);
      setCursorWorld(null);
      setHoveredCompId(null);
      if (e.type !== 'pointercancel') {
        if (probeKind === 'voltage') {
          onAddVoltageProbe(snapToGrid(target.x), snapToGrid(target.y));
        } else {
          const { hitComp } = hitTestWorld(target.x, target.y);
          if (hitComp) {
            onAddCurrentProbe(hitComp);
          } else if (onAddWireCurrentProbe) {
            const wireMatch = findNearestWirePoint(target.x, target.y, wires, 14, true);
            if (wireMatch) {
              onAddWireCurrentProbe(wireMatch.wire.id, wireMatch.x, wireMatch.y);
            }
          }
        }
      }
    }
    if (dragState.current.mode === 'probe' && dragState.current.probeId) {
      const probeId = dragState.current.probeId;
      const probeKind = dragState.current.probeKind;
      const moved = dragState.current.moved;
      const dp = draggingProbe;
      setDraggingProbe(null);
      setTouchGuide(null);
      if (e.type !== 'pointercancel' && moved && dp && onUpdateProbe) {
        const origProbe = probes.find((p) => p.id === probeId);
        if (probeKind === 'voltage') {
          onUpdateProbe(probeId, {
            x: Math.round(dp.x),
            y: Math.round(dp.y),
            componentId: undefined,
            wireId: undefined,
            terminalIndex: undefined,
          });
        } else if (dp.snapKind === 'comp' && dp.snapCompId) {
          const comp = components.find((c) => c.id === dp.snapCompId);
          const autoLabel =
            origProbe && /^I\(.*\)$/.test(origProbe.label) && comp
              ? `I(${comp.label})`
              : origProbe?.label;
          onUpdateProbe(probeId, {
            x: comp ? comp.x : Math.round(dp.x),
            y: comp ? comp.y : Math.round(dp.y),
            componentId: dp.snapCompId,
            wireId: undefined,
            terminalIndex: undefined,
            ...(autoLabel ? { label: autoLabel } : {}),
          });
        } else if (dp.snapKind === 'wire' && dp.snapWireId) {
          const isAutoLabel = origProbe && /^I\((?!W\d+\)).*\)$/.test(origProbe.label);
          const nextLabel = isAutoLabel
            ? `I(W${probes.findIndex((p) => p.id === probeId) + 1})`
            : origProbe?.label;
          onUpdateProbe(probeId, {
            x: Math.round(dp.x),
            y: Math.round(dp.y),
            componentId: undefined,
            wireId: dp.snapWireId,
            terminalIndex: undefined,
            ...(nextLabel ? { label: nextLabel } : {}),
          });
        } else {
          // Detached into empty space
          onUpdateProbe(probeId, {
            x: Math.round(dp.x),
            y: Math.round(dp.y),
            componentId: undefined,
            wireId: undefined,
            terminalIndex: undefined,
          });
        }
      }
    }
    dragState.current.mode = 'none';
    dragState.current.probeId = undefined;
    dragState.current.probeKind = undefined;
    dragState.current.isTouch = false;
    dragState.current.allowPanClickSelect = false;
  };

  // Release any held momentary button if window loses focus or pointer ends outside canvas
  useEffect(() => {
    const releaseMomentary = () => {
      releaseMomentaryActive();
    };
    window.addEventListener('blur', releaseMomentary);
    window.addEventListener('pointerup', releaseMomentary);
    window.addEventListener('pointercancel', releaseMomentary);
    const timers = btnReleaseTimersRef.current;
    return () => {
      window.removeEventListener('blur', releaseMomentary);
      window.removeEventListener('pointerup', releaseMomentary);
      window.removeEventListener('pointercancel', releaseMomentary);
      timers.forEach((id) => window.clearTimeout(id));
      timers.clear();
    };
  }, [releaseMomentaryActive]);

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

  const replaceHoverTarget =
    isPlacingComponent && cursorWorld
      ? components.find(
          (c) =>
            Math.round(c.x) === cursorWorld.snappedX &&
            Math.round(c.y) === cursorWorld.snappedY &&
            c.type !== tool
        ) ?? null
      : null;

  const hoveredComp = hoveredCompId ? components.find((c) => c.id === hoveredCompId) : null;
  const hoveredCompTel = hoveredComp && snapshot ? snapshot.componentData[hoveredComp.id] : null;
  const hoveredNodeVoltage =
    hoveredNodeKey && snapshot ? snapshot.nodeVoltages[hoveredNodeKey] : undefined;

  const hoveredWireObj = hoveredWireId ? wires.find((w) => w.id === hoveredWireId) : null;
  const hoveredWireCursor =
    tool === 'select' && hoveredWireObj
      ? Math.round(hoveredWireObj.y1) === Math.round(hoveredWireObj.y2)
        ? 'cursor-ns-resize'
        : Math.round(hoveredWireObj.x1) === Math.round(hoveredWireObj.x2)
        ? 'cursor-ew-resize'
        : 'cursor-default'
      : '';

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
          : hoveredWireCursor || 'cursor-default'
      }`}
      onWheel={handleWheel}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerUp}
      onPointerLeave={() => setCursorWorld(null)}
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
            const isDelPreview = deletePreview.wireIds.has(w.id);
            const isSel = selectedWireIds.has(w.id);
            const isHov = hoveredWireId === w.id;
            const baseColor = isDelPreview
              ? '#F43F5E'
              : isSel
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
                {(isSel || isHov || isDelPreview) && (
                  <line
                    x1={w.x1}
                    y1={w.y1}
                    x2={w.x2}
                    y2={w.y2}
                    stroke={isDelPreview ? '#F43F5E' : isSel ? '#06B6D4' : '#94A3B8'}
                    strokeWidth={6}
                    strokeOpacity={isDelPreview ? 0.35 : 0.28}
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
          {components.map((comp) => {
            const isDelPreview = deletePreview.compIds.has(comp.id);
            return (
              <g key={comp.id}>
                <SchematicSymbol
                  component={comp}
                  telemetry={snapshot?.componentData[comp.id]}
                  selected={selectedCompIds.has(comp.id)}
                  hovered={hoveredCompId === comp.id}
                  onToggleSwitch={tool === 'select' || tool === 'pan' ? onToggleSwitch : undefined}
                  canTriggerPushButton={tool === 'pan' && Boolean(onSetMomentaryState)}
                />
                {isDelPreview && (
                  <circle
                    cx={comp.x}
                    cy={comp.y}
                    r={28}
                    fill="rgba(244, 63, 94, 0.14)"
                    stroke="#F43F5E"
                    strokeWidth={1.75}
                    strokeDasharray="4 3"
                    pointerEvents="none"
                  />
                )}
              </g>
            );
          })}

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

          {/* Active Wire Mode Reticle & Continuous Rubberband Preview */}
          {tool === 'wire' && cursorWorld && (
            <g pointerEvents="none">
              {wireStart && (
                <>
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
                  <circle cx={wireStart.x} cy={wireStart.y} r={4.5} fill="#06B6D4" />
                  <circle
                    cx={wireStart.x}
                    cy={wireStart.y}
                    r={8}
                    fill="none"
                    stroke="#06B6D4"
                    strokeWidth={1.2}
                    opacity={0.55}
                  />
                </>
              )}
              {/* Snapped cursor target crosshair so wire mode is unmistakable */}
              <g transform={`translate(${cursorWorld.snappedX}, ${cursorWorld.snappedY})`} stroke="#06B6D4" strokeWidth={1.2} opacity={0.85}>
                <line x1={-7} y1={0} x2={-2.5} y2={0} />
                <line x1={2.5} y1={0} x2={7} y2={0} />
                <line x1={0} y1={-7} x2={0} y2={-2.5} />
                <line x1={0} y1={2.5} x2={0} y2={7} />
                <circle cx={0} cy={0} r={2} fill="#06B6D4" stroke="none" />
              </g>
            </g>
          )}

          {/* Component Placement Ghost Preview (amber highlight when replacing an existing part in place) */}
          {isPlacingComponent && cursorWorld && (
            <g
              transform={`translate(${cursorWorld.snappedX}, ${cursorWorld.snappedY})`}
              pointerEvents="none"
            >
              {replaceHoverTarget && (
                <>
                  <circle
                    cx={0}
                    cy={0}
                    r={32}
                    fill="rgba(245, 158, 11, 0.14)"
                    stroke="#F59E0B"
                    strokeWidth={1.5}
                    strokeDasharray="4 3"
                  />
                  <text
                    x={0}
                    y={-38}
                    textAnchor="middle"
                    className="fill-amber-600 dark:fill-amber-400 text-[10px] font-mono font-semibold"
                  >
                    Replace {replaceHoverTarget.label}
                  </text>
                </>
              )}
              <g
                transform={`rotate(${replaceHoverTarget ? replaceHoverTarget.rotation : previewRotation})${
                  replaceHoverTarget?.flipX ? ' scale(-1, 1)' : ''
                }`}
                opacity={replaceHoverTarget ? 0.85 : 0.55}
                className={replaceHoverTarget ? 'text-amber-500' : 'text-cyan-400'}
              >
                <SchematicSymbolBody type={tool as ComponentType} />
              </g>
            </g>
          )}

          {/* Subtle touch guide from finger contact point up to offset probe tip */}
          {touchGuide && (
            <g pointerEvents="none" opacity={0.6}>
              <line
                x1={touchGuide.x}
                y1={touchGuide.y}
                x2={touchGuide.targetX}
                y2={touchGuide.targetY}
                stroke={isDark ? '#94A3B8' : '#475569'}
                strokeWidth={1.25}
                strokeDasharray="3 3"
                vectorEffect="non-scaling-stroke"
              />
              <circle
                cx={touchGuide.x}
                cy={touchGuide.y}
                r={5 / zoom}
                fill={isDark ? 'rgba(148, 163, 184, 0.25)' : 'rgba(71, 85, 105, 0.18)'}
                stroke={isDark ? '#94A3B8' : '#475569'}
                strokeWidth={1}
                vectorEffect="non-scaling-stroke"
              />
            </g>
          )}

          {/* Voltage Probe cursor-following symbol */}
          {tool === 'probe_v' &&
            cursorWorld &&
            (() => {
              const nearTerm = allTerminals.some(
                (t) => Math.hypot(cursorWorld.snappedX - t.x, cursorWorld.snappedY - t.y) < 5
              );
              const wireMatch = !nearTerm
                ? findNearestWirePoint(cursorWorld.x, cursorWorld.y, wires, 14, true)
                : null;
              const isSnapped = nearTerm || Boolean(wireMatch);
              const gx = cursorWorld.snappedX;
              const gy = cursorWorld.snappedY;
              const accent = isSnapped ? '#22D3EE' : '#06B6D4';
              return (
                <g transform={`translate(${gx}, ${gy})`} pointerEvents="none">
                  {isSnapped && (
                    <circle
                      cx={0}
                      cy={0}
                      r={8}
                      fill="none"
                      stroke={accent}
                      strokeWidth={1.6}
                      opacity={0.85}
                    />
                  )}
                  <circle cx={0} cy={0} r={3} fill={accent} />
                  {/* Angled multimeter probe body pointing directly at (0,0) */}
                  <polygon
                    points="0,0 7,-4 4,-7"
                    fill={accent}
                  />
                  <line
                    x1={5.5}
                    y1={-5.5}
                    x2={18}
                    y2={-18}
                    stroke={accent}
                    strokeWidth={3.2}
                    strokeLinecap="round"
                  />
                  <line
                    x1={5.5}
                    y1={-5.5}
                    x2={18}
                    y2={-18}
                    stroke={isDark ? '#0B0E14' : '#FFFFFF'}
                    strokeWidth={1.2}
                    strokeLinecap="round"
                    opacity={0.35}
                  />
                  <rect
                    x={19}
                    y={-30}
                    width={18}
                    height={16}
                    rx={3.5}
                    fill={isDark ? 'rgba(17, 22, 34, 0.92)' : 'rgba(255, 255, 255, 0.94)'}
                    stroke={accent}
                    strokeWidth={1.4}
                  />
                  <text
                    x={28}
                    y={-18.5}
                    textAnchor="middle"
                    fill={accent}
                    className="font-mono text-[10px] font-bold"
                  >
                    V
                  </text>
                </g>
              );
            })()}

          {/* Current Probe cursor-following clamp symbol & snap preview */}
          {tool === 'probe_i' &&
            cursorWorld &&
            (() => {
              const targetComp =
                hoveredComp && hoveredComp.type !== 'ground' ? hoveredComp : null;
              const wireMatch = !targetComp
                ? findNearestWirePoint(cursorWorld.x, cursorWorld.y, wires, 14, true)
                : null;
              const isSnapped = Boolean(targetComp) || Boolean(wireMatch);
              const gx = targetComp ? targetComp.x : wireMatch ? wireMatch.x : cursorWorld.x;
              const gy = targetComp ? targetComp.y + 22 : wireMatch ? wireMatch.y : cursorWorld.y;
              const accent = isSnapped ? '#10B981' : '#F59E0B';
              return (
                <g transform={`translate(${gx}, ${gy})`} pointerEvents="none">
                  {isSnapped && (
                    <circle
                      cx={0}
                      cy={0}
                      r={10}
                      fill="none"
                      stroke={accent}
                      strokeWidth={1.5}
                      opacity={0.7}
                    />
                  )}
                  {/* Clamp-jaw current sensor ring centered on attach point */}
                  <circle
                    cx={0}
                    cy={0}
                    r={6}
                    fill="none"
                    stroke={accent}
                    strokeWidth={2}
                    strokeDasharray="13 4"
                    transform="rotate(-45)"
                  />
                  <circle cx={0} cy={0} r={2.4} fill={accent} />
                  <line
                    x1={4.5}
                    y1={-4.5}
                    x2={14}
                    y2={-14}
                    stroke={accent}
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                  <rect
                    x={14}
                    y={-28}
                    width={18}
                    height={16}
                    rx={3.5}
                    fill={isDark ? 'rgba(17, 22, 34, 0.92)' : 'rgba(255, 255, 255, 0.94)'}
                    stroke={accent}
                    strokeWidth={1.4}
                  />
                  <text
                    x={23}
                    y={-16.5}
                    textAnchor="middle"
                    fill={accent}
                    className="font-mono text-[10px] font-bold"
                  >
                    I
                  </text>
                </g>
              );
            })()}

          {/* Attached Probes on Schematic */}
          {probes.map((p) => {
            const isDragging = draggingProbe?.id === p.id;
            let px = p.x;
            let py = p.y;
            if (isDragging && draggingProbe) {
              px = draggingProbe.x;
              py = draggingProbe.y;
            } else if (p.kind === 'current' && p.componentId) {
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
            const isDelPreview = deletePreview.probeIds.has(p.id);
            const isSel = selectedProbeIds.has(p.id);
            const isHidden = !p.visible;
            const showSnapRing = isDragging && draggingProbe.snapKind !== 'none';

            return (
              <g
                key={p.id}
                transform={`translate(${px}, ${py})`}
                opacity={isHidden && !isDelPreview ? 0.55 : 1}
                pointerEvents={tool === 'select' ? 'auto' : 'none'}
                className={
                  tool === 'select'
                    ? isDragging
                      ? 'cursor-grabbing'
                      : 'cursor-grab'
                    : undefined
                }
                onPointerDown={(e) => {
                  if (tool !== 'select') return;
                  e.stopPropagation();
                  if (e.shiftKey) {
                    onToggleSelectItem('probe', p.id);
                    return;
                  }
                  onSelect('probe', p.id);
                  dragState.current = {
                    mode: 'probe',
                    probeId: p.id,
                    probeKind: p.kind,
                    isTouch: e.pointerType === 'touch',
                    startScreenX: e.clientX,
                    startScreenY: e.clientY,
                    origX: px,
                    origY: py,
                    moved: false,
                  };
                  try {
                    containerRef.current?.setPointerCapture?.(e.pointerId);
                  } catch {
                    // ignore pointer capture issues
                  }
                }}
              >
                {showSnapRing && (
                  <circle
                    cx={0}
                    cy={0}
                    r={8}
                    fill="none"
                    stroke="#10B981"
                    strokeWidth={1.6}
                    opacity={0.9}
                    pointerEvents="none"
                  />
                )}
                <line x1={0} y1={0} x2={12} y2={-14} stroke={isDelPreview ? '#F43F5E' : p.color} strokeWidth={1.5} />
                {(() => {
                  if (p.kind !== 'current' || p.componentId) {
                    return <circle cx={0} cy={0} r={3.5} fill={isDelPreview ? '#F43F5E' : p.color} />;
                  }
                  const targetWire =
                    (isDragging && draggingProbe?.snapWireId
                      ? wires.find((w) => w.id === draggingProbe.snapWireId)
                      : undefined) ??
                    (p.wireId ? wires.find((w) => w.id === p.wireId) : undefined) ??
                    findNearestWirePoint(px, py, wires, 2, false)?.wire;
                  if (!targetWire) {
                    return <circle cx={0} cy={0} r={3.5} fill={isDelPreview ? '#F43F5E' : p.color} />;
                  }
                  const sgn = wireCurrentCanonicalSign(targetWire);
                  const angleDeg =
                    (Math.atan2((targetWire.y2 - targetWire.y1) * sgn, (targetWire.x2 - targetWire.x1) * sgn) * 180) /
                    Math.PI;
                  return (
                    <g transform={`rotate(${angleDeg})`}>
                      <polygon
                        points="5.5,0 -3.5,-3.8 -3.5,3.8"
                        fill={isDelPreview ? '#F43F5E' : p.color}
                        stroke={isDark ? '#0B0E14' : '#FFFFFF'}
                        strokeWidth={0.8}
                      />
                    </g>
                  );
                })()}
                <rect
                  x={12}
                  y={-28}
                  width={Math.max(58, valStr.length * 6.5 + 16)}
                  height={20}
                  rx={4}
                  fill={isDelPreview ? (isDark ? 'rgba(136, 19, 55, 0.7)' : 'rgba(255, 228, 230, 0.95)') : isDark ? '#111622' : '#FFFFFF'}
                  stroke={isDelPreview ? '#F43F5E' : isSel ? '#06B6D4' : p.color}
                  strokeWidth={isDelPreview || isSel ? 1.8 : 1.2}
                  strokeDasharray={isHidden && !isDelPreview ? '3 2' : undefined}
                />
                <text
                  x={18}
                  y={-15}
                  fill={isDelPreview ? '#F43F5E' : p.color}
                  className="font-mono text-[10px] font-semibold"
                >
                  {p.kind === 'voltage' ? 'V' : 'I'}: {valStr}
                </text>
              </g>
            );
          })}

          {/* Freeform Lasso Selection Polygon */}
          {lasso && lasso.points.length >= 2 && (
            <polygon
              points={lasso.points.map((pt) => `${pt.x},${pt.y}`).join(' ')}
              fill={lasso.kind === 'delete' ? 'rgba(244, 63, 94, 0.14)' : 'rgba(6, 182, 212, 0.12)'}
              stroke={lasso.kind === 'delete' ? '#F43F5E' : '#06B6D4'}
              strokeWidth={1.75}
              strokeDasharray="6 4"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              pointerEvents="none"
            />
          )}
        </g>
      </svg>

      {/* Top-Left Wire Mode Indicator */}
      {tool === 'wire' && (
        <div
          className="absolute top-2.5 left-2.5 sm:top-3 sm:left-3 flex items-center gap-1.5 bg-cyan-500/15 dark:bg-cyan-950/80 border border-cyan-500/50 text-cyan-700 dark:text-cyan-300 rounded-md px-2 py-1 text-[11px] font-mono backdrop-blur-sm select-none"
          onPointerDown={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
        >
          <span className="w-2 h-2 rounded-full bg-cyan-500 animate-pulse shrink-0" />
          <span className="font-semibold whitespace-nowrap">
            {wireStart ? 'WIRE · Chaining' : 'WIRE MODE'}
          </span>
          {wireStart && (
            <button
              type="button"
              onClick={() => setWireStart(null)}
              className="ml-1 px-1.5 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 text-cyan-800 dark:text-cyan-100 text-[10px] font-semibold transition-colors"
              title="Stop current wire chain (stay in Wire Mode)"
            >
              Finish
            </button>
          )}
          <button
            type="button"
            onClick={() => {
              setWireStart(null);
              onCancelTool();
            }}
            className="px-1.5 py-0.5 rounded bg-slate-900/10 dark:bg-white/10 hover:bg-slate-900/20 dark:hover:bg-white/20 text-cyan-900 dark:text-cyan-100 text-[10px] font-semibold transition-colors"
            title="Exit Wire Mode (Esc)"
          >
            Exit
          </button>
        </div>
      )}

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
        {clipboardCount > 0 && onPasteClipboard && (
          <div
            className="pointer-events-auto flex items-center gap-1 bg-white/95 dark:bg-[#111622]/95 border border-cyan-500/40 rounded-md p-1 shadow-sm backdrop-blur-sm"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onPasteClipboard();
              }}
              className="px-2 py-1 rounded bg-cyan-500/15 hover:bg-cyan-500/25 text-cyan-700 dark:text-cyan-300 text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap"
              title="Paste copied circuit items (Ctrl+V)"
            >
              <ClipboardPaste className="w-3.5 h-3.5" />
              <span>Paste ({clipboardCount})</span>
            </button>
            {onClearClipboard && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onClearClipboard();
                }}
                className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                title="Clear clipboard"
                aria-label="Clear clipboard"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        )}

        {multiTotal >= 2 && (
          <div
            className="pointer-events-auto flex flex-wrap items-center gap-1 bg-white/95 dark:bg-[#111622]/95 border border-cyan-500/40 rounded-md px-2 py-1 text-xs shadow-sm backdrop-blur-sm"
            onPointerDown={(e) => e.stopPropagation()}
            onPointerUp={(e) => e.stopPropagation()}
          >
            <span className="font-mono font-semibold text-cyan-700 dark:text-cyan-300 px-1 whitespace-nowrap">
              {multiTotal} selected
            </span>
            <span className="hidden sm:inline font-mono text-[11px] text-slate-500 dark:text-slate-400">
              ({multiSelection.componentIds.length}P · {multiSelection.wireIds.length}W
              {multiSelection.probeIds.length > 0 ? ` · ${multiSelection.probeIds.length}Pr` : ''})
            </span>
            {onCopySelection && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCopySelection(multiSelection);
                  setCopiedFlash(true);
                }}
                className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap"
                title="Copy selected items (Ctrl+C)"
              >
                {copiedFlash ? (
                  <Check className="w-3 h-3 text-emerald-500" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
                <span>{copiedFlash ? 'Copied' : 'Copy'}</span>
              </button>
            )}
            {onCutSelection && (
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onCutSelection(multiSelection);
                }}
                className="px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap"
                title="Cut selected items (Ctrl+X)"
              >
                <Scissors className="w-3 h-3" />
                <span>Cut</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onDeleteMany(multiSelection)}
              className="px-2 py-1 rounded bg-rose-500/15 hover:bg-rose-500/25 text-rose-600 dark:text-rose-400 text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap"
              title="Delete selected items (Del)"
            >
              <Trash2 className="w-3 h-3" />
              <span>Delete</span>
            </button>
            <button
              type="button"
              onClick={() => onSetSelection(EMPTY_SELECTION)}
              className="p-1 rounded text-slate-500 hover:text-slate-900 dark:hover:text-white hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
              title="Clear selection"
              aria-label="Clear selection"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}

        {selectedKind === 'component' && selectedId && multiTotal < 2 && (() => {
          const showRotateFlip = tool !== 'pan' && Boolean(onRotateComponent || onFlipComponent);
          const showCopyCut = Boolean(onCopySelection || onCutSelection);
          const showEditButton = Boolean(onOpenInspector && !inspectorOpen);
          if (!showRotateFlip && !showCopyCut && !showEditButton) return null;
          return (
            <div
              className="pointer-events-auto flex items-center gap-1 bg-white/95 dark:bg-[#111622]/95 border border-slate-200 dark:border-slate-700 rounded-md p-1 shadow-sm backdrop-blur-sm"
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
            >
              {showRotateFlip && onRotateComponent && (
                <>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRotateComponent(selectedId, -90);
                    }}
                    className="p-1.5 rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                    title="Rotate 90° Counter-Clockwise"
                    aria-label="Rotate 90 degrees counter-clockwise"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onRotateComponent(selectedId, 90);
                    }}
                    className="px-2 py-1.5 rounded text-xs font-medium flex items-center gap-1 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors whitespace-nowrap"
                    title="Rotate 90° Clockwise (R)"
                    aria-label="Rotate 90 degrees clockwise"
                  >
                    <RotateCw className="w-3.5 h-3.5" />
                    <span>Rotate</span>
                  </button>
                </>
              )}
              {showRotateFlip && onFlipComponent && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onFlipComponent(selectedId);
                  }}
                  className="p-1.5 rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  title="Flip Horizontally (F)"
                  aria-label="Flip horizontally"
                >
                  <FlipHorizontal className="w-3.5 h-3.5" />
                </button>
              )}
              {showCopyCut && onCopySelection && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCopySelection(multiSelection);
                    setCopiedFlash(true);
                  }}
                  className="p-1.5 rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  title="Copy (Ctrl+C)"
                  aria-label="Copy component"
                >
                  {copiedFlash ? (
                    <Check className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <Copy className="w-3.5 h-3.5" />
                  )}
                </button>
              )}
              {showCopyCut && onCutSelection && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onCutSelection(multiSelection);
                  }}
                  className="p-1.5 rounded text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
                  title="Cut (Ctrl+X)"
                  aria-label="Cut component"
                >
                  <Scissors className="w-3.5 h-3.5" />
                </button>
              )}
              {showEditButton && onOpenInspector && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenInspector();
                  }}
                  className="lg:hidden px-2.5 py-1.5 rounded bg-cyan-500 text-slate-950 text-xs font-semibold flex items-center gap-1.5"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                  <span>
                    Edit {components.find((c) => c.id === selectedId)?.label ?? 'Part'}
                  </span>
                </button>
              )}
            </div>
          );
        })()}

        {selectedKind === 'probe' && selectedId && multiTotal < 2 && (() => {
          const selProbe = probes.find((p) => p.id === selectedId);
          if (!selProbe) return null;
          return (
            <div
              className="pointer-events-auto flex items-center gap-1 bg-white/95 dark:bg-[#111622]/95 border border-slate-200 dark:border-slate-700 rounded-md p-1 shadow-sm backdrop-blur-sm"
              onPointerDown={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
            >
              <span
                className="font-mono text-[11px] font-semibold px-1.5 whitespace-nowrap"
                style={{ color: selProbe.color }}
              >
                {selProbe.label}
              </span>
              {onUpdateProbe && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onUpdateProbe(selProbe.id, { visible: !selProbe.visible });
                  }}
                  className={`px-2 py-1 rounded text-[11px] font-semibold flex items-center gap-1 transition-colors whitespace-nowrap ${
                    selProbe.visible
                      ? 'bg-cyan-500/15 text-cyan-700 dark:text-cyan-300 hover:bg-cyan-500/25'
                      : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                  }`}
                  title={selProbe.visible ? 'Hide trace on oscilloscope' : 'Show trace on oscilloscope'}
                >
                  {selProbe.visible ? (
                    <>
                      <EyeOff className="w-3.5 h-3.5" />
                      <span>Hide trace</span>
                    </>
                  ) : (
                    <>
                      <Eye className="w-3.5 h-3.5" />
                      <span>Show trace</span>
                    </>
                  )}
                </button>
              )}
              {onOpenInspector && !inspectorOpen && (
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenInspector();
                  }}
                  className="lg:hidden p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
                  title="Edit probe"
                  aria-label="Edit probe"
                >
                  <SlidersHorizontal className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  onDeleteItem('probe', selProbe.id);
                }}
                className="p-1.5 rounded text-rose-600 dark:text-rose-400 hover:bg-rose-500/15 transition-colors"
                title="Remove probe"
                aria-label="Remove probe"
              >
                <Trash2 className="w-3.5 h-3.5" />
              </button>
            </div>
          );
        })()}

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
            ? 'Pan & Zoom mode · Drag to pan · Click parts/wires to select & edit · Wheel or pinch to zoom · V to move'
            : tool === 'wire'
            ? wireStart
              ? 'Click empty space to continue · Terminal finishes wire · Right-click or Esc cancels · Tab flips corner'
              : 'Wire mode active · Click start grid point or terminal to begin'
            : tool === 'probe_v'
            ? 'Click any wire or terminal node to attach a Voltage Probe'
            : tool === 'probe_i'
            ? 'Click any component or wire point to attach a Current Probe'
            : tool === 'delete'
            ? 'Click to delete · Drag to lasso-delete multiple items'
            : isPlacingComponent
            ? replaceHoverTarget
              ? `Click to replace ${replaceHoverTarget.label} in place · Esc exits`
              : `Click grid to place ${COMPONENT_CATALOG[tool as ComponentType].name} · Place over a part to replace · R rotates · Esc exits`
            : 'Drag background to lasso-select · Shift adds/toggles · Ctrl+A selects all · Drag selection to move · R rotates'}
        </div>
      </div>
    </div>
  );
};
