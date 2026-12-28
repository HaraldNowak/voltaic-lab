import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CircuitComponent,
  CircuitDocument,
  CircuitProbe,
  CircuitWire,
  ComponentParams,
  ComponentType,
  EditorTool,
  MultiSelection,
  ScopeSample,
  SimulationSnapshot,
} from './types/circuit';
import { PRESET_CIRCUITS } from './data/presets';
import {
  COMPONENT_CATALOG,
  nextComponentLabel,
  snapToGrid,
} from './engine/components';
import {
  CANON_IN_D_MIN_FREQ,
  CANON_IN_D_NOTES,
  createSolverState,
  getMelodyNoteDuration,
  SolverState,
  stepSimulation,
  SWEET_CHILD_MIN_FREQ,
  SWEET_CHILD_NOTES,
} from './engine/solver';
import { computeBodeSweep } from './engine/bode';
import { exportToLtspiceAsc, exportToLtspiceCir } from './engine/ltspiceExport';
import {
  moveSelectionWithWires,
  moveWireSegmentWithConnections,
  transformComponentWithWires,
  replaceComponentWithWires,
} from './engine/wireFollow';
import { formatTime, PROBE_COLORS } from './engine/units';
import { AudioEngineStatus, SpeakerAudioEngine } from './engine/audio';
import { PaletteSidebar, TOOL_BUTTONS } from './components/PaletteSidebar';
import { CircuitCanvas } from './components/CircuitCanvas';
import { InspectorPanel } from './components/InspectorPanel';
import { Oscilloscope } from './components/Oscilloscope';
import { AiAssistantBar } from './components/AiAssistantBar';
import {
  ChevronDown,
  Download,
  Moon,
  PanelLeft,
  PanelRight,
  Pause,
  Play,
  Redo2,
  RotateCcw,
  Sparkles,
  StepForward,
  Sun,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';

const STORAGE_KEY = 'voltaic_lab_active_circuit_v1';

const SIM_SPEED_OPTIONS: Array<{ value: number; label: string }> = [
  { value: 0.002, label: '0.002× Ultra-Slow' },
  { value: 0.005, label: '0.005×' },
  { value: 0.01, label: '0.01×' },
  { value: 0.02, label: '0.02× Slow' },
  { value: 0.05, label: '0.05×' },
  { value: 0.1, label: '0.1× AC' },
  { value: 0.25, label: '0.25×' },
  { value: 1, label: '1× Real-Time' },
  { value: 2, label: '2× Fast' },
];

interface CircuitState {
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
}

const EMPTY_SELECTION: MultiSelection = { componentIds: [], wireIds: [], probeIds: [] };

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

function getDefaultSimSettingsForPreset(presetId: string): { speed: number; scopeWindow: number } {
  switch (presetId) {
    case 'mosfet_driver':
    case 'bjt_multivibrator':
    case 'bjt_bistable':
    case 'pot_dimmer':
      return { speed: 1.0, scopeWindow: 3.0 };
    case 'bassman_5f6a':
    case 'se_tube_amp':
      return { speed: 0.02, scopeWindow: 0.025 };
    case 'rlc_speaker':
      return { speed: 0.1, scopeWindow: 0.025 };
    default:
      return { speed: 0.1, scopeWindow: 0.05 };
  }
}

const SAVED_CIRCUITS_KEY = 'voltaic_lab_saved_circuits_v1';

function loadSavedCircuits(): CircuitDocument[] {
  try {
    const raw = localStorage.getItem(SAVED_CIRCUITS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (d): d is CircuitDocument =>
        !!d &&
        typeof d.id === 'string' &&
        typeof d.name === 'string' &&
        Array.isArray(d.components) &&
        Array.isArray(d.wires)
    );
  } catch {
    return [];
  }
}

function getInitialCircuitSetup(): {
  presetId: string;
  circuit: CircuitState;
  speed: number;
  scopeWindow: number;
} {
  try {
    if (typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('reset') === '1') {
      localStorage.removeItem(STORAGE_KEY);
    }
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as CircuitDocument;
      const validComponents =
        parsed && Array.isArray(parsed.components)
          ? parsed.components.filter(
              (c) =>
                !!c &&
                typeof c.id === 'string' &&
                typeof c.type === 'string' &&
                c.type in COMPONENT_CATALOG &&
                Number.isFinite(c.x) &&
                Number.isFinite(c.y)
            )
          : [];
      const validWires =
        parsed && Array.isArray(parsed.wires)
          ? parsed.wires.filter(
              (w) =>
                !!w &&
                typeof w.id === 'string' &&
                Number.isFinite(w.x1) &&
                Number.isFinite(w.y1) &&
                Number.isFinite(w.x2) &&
                Number.isFinite(w.y2)
            )
          : [];
      if (parsed && validComponents.length > 0 && validComponents.length === parsed.components.length && validWires.length <= 2000) {
        // Recover preset ID accurately for push-pull Bassman vs Single Ended Tube Amp
        const isPushPullBassman = validComponents.some((c) => c.id === 'v4') && validComponents.some((c) => c.id === 'v3a');
        const hasUpdatedBassman =
          isPushPullBassman &&
          validComponents.some((c) => c.id === 'pot_mid') &&
          validComponents.some((c) => c.id === 'v2a') &&
          validComponents.some((c) => c.id === 'v_bias');
        if (isPushPullBassman && !hasUpdatedBassman) {
          // Stale auto-saved Bassman layout; fall through to load the updated default preset
        } else {
          const isSingleEndedAmp = validComponents.some((c) => c.id === 'pot_vol') && !isPushPullBassman;
          const savedList = loadSavedCircuits();
          const matchedId = isPushPullBassman
            ? 'bassman_5f6a'
            : isSingleEndedAmp
            ? 'se_tube_amp'
            : PRESET_CIRCUITS.some((p) => p.id === parsed.id) ||
              savedList.some((p) => p.id === parsed.id)
            ? parsed.id
            : PRESET_CIRCUITS[0].id;
          const defaults = getDefaultSimSettingsForPreset(matchedId);
          return {
            presetId: matchedId,
            circuit: {
              components: validComponents,
              wires: validWires,
              probes: Array.isArray(parsed.probes) ? parsed.probes : [],
            },
            speed: defaults.speed,
            scopeWindow: defaults.scopeWindow,
          };
        }
      }
    }
  } catch {
    // ignore storage errors
  }
  const p = PRESET_CIRCUITS[0];
  const defaults = getDefaultSimSettingsForPreset(p.id);
  return {
    presetId: p.id,
    circuit: {
      components: structuredClone(p.components),
      wires: structuredClone(p.wires),
      probes: structuredClone(p.probes),
    },
    speed: defaults.speed,
    scopeWindow: defaults.scopeWindow,
  };
}

export default function App() {
  const [initialSetup] = useState(getInitialCircuitSetup);
  const [darkMode, setDarkMode] = useState(true);
  const [savedCircuits, setSavedCircuits] = useState<CircuitDocument[]>(loadSavedCircuits);
  const [activePresetId, setActivePresetId] = useState<string>(initialSetup.presetId);
  const [pendingExportFormat, setPendingExportFormat] = useState<'json' | 'asc' | 'cir' | null>(null);
  const [exportNameInput, setExportNameInput] = useState('');

  // Circuit document state
  const [circuit, setCircuit] = useState<CircuitState>(initialSetup.circuit);

  // Undo/Redo stacks
  const [undoStack, setUndoStack] = useState<CircuitState[]>([]);
  const [redoStack, setRedoStack] = useState<CircuitState[]>([]);

  // Editor state (start in Pan / Zoom mode so dragging never moves components unintentionally)
  const [tool, setTool] = useState<EditorTool>('pan');
  const [multiSelection, setMultiSelection] = useState<MultiSelection>(EMPTY_SELECTION);
  const [showPalette, setShowPalette] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [showAiAssistant, setShowAiAssistant] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('voltaic_ai_assistant_open');
      if (saved === 'true') return true;
      if (saved === 'false') return false;
    } catch {
      // Ignore storage errors
    }
    return typeof window !== 'undefined' ? window.innerWidth >= 768 : true;
  });

  useEffect(() => {
    try {
      localStorage.setItem('voltaic_ai_assistant_open', String(showAiAssistant));
    } catch {
      // Ignore storage errors
    }
  }, [showAiAssistant]);

  // Simulation state (never auto-start; user presses Run)
  const [isRunning, setIsRunning] = useState(false);
  const [simSpeed, setSimSpeed] = useState(initialSetup.speed);
  const [scopeWindowSec, setScopeWindowSec] = useState(initialSetup.scopeWindow);
  const [snapshot, setSnapshot] = useState<SimulationSnapshot | null>(null);
  const [scopeSamples, setScopeSamples] = useState<ScopeSample[]>([]);
  const [audioStatus, setAudioStatus] = useState<AudioEngineStatus>({
    enabled: false,
    phase: 'idle',
    bufferedSec: 0,
    targetSec: 0.09,
    progress: 0,
  });

  const solverRef = useRef<SolverState>(createSolverState());
  const circuitRef = useRef(circuit);
  circuitRef.current = circuit;
  const dragOriginRef = useRef<{ compId: string; base: CircuitState } | null>(null);
  const multiDragOriginRef = useRef<{ base: CircuitState; sel: MultiSelection; changed: boolean } | null>(null);
  const wireDragOriginRef = useRef<{ wireId: string; base: CircuitState; changed: boolean } | null>(null);
  const lastSuggestedNameRef = useRef<string>('');
  const exportNameInputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<SpeakerAudioEngine | null>(null);
  if (!audioRef.current) {
    audioRef.current = new SpeakerAudioEngine((status) => setAudioStatus(status));
  }
  const fileInputRef = useRef<HTMLInputElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!showExportMenu) return;
    const onPointerDown = (e: PointerEvent) => {
      if (exportMenuRef.current && !exportMenuRef.current.contains(e.target as Node)) {
        setShowExportMenu(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowExportMenu(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [showExportMenu]);

  // Sync dark mode class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  // Persist saved custom circuits list
  useEffect(() => {
    try {
      localStorage.setItem(SAVED_CIRCUITS_KEY, JSON.stringify(savedCircuits));
    } catch {
      // ignore quota errors
    }
  }, [savedCircuits]);

  // Focus export name modal input when opened
  useEffect(() => {
    if (pendingExportFormat) {
      window.setTimeout(() => exportNameInputRef.current?.focus(), 0);
    }
  }, [pendingExportFormat]);

  // Persist to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          id: activePresetId,
          name:
            PRESET_CIRCUITS.find((p) => p.id === activePresetId)?.name ??
            savedCircuits.find((p) => p.id === activePresetId)?.name ??
            'Saved Circuit',
          description: '',
          ...circuit,
        })
      );
    } catch {
      // ignore quota errors
    }
  }, [circuit, activePresetId, savedCircuits]);

  const commitCircuit = useCallback(
    (updater: (prev: CircuitState) => CircuitState, recordHistory = true) => {
      setCircuit((prev) => {
        const next = updater(prev);
        if (recordHistory) {
          setUndoStack((u) => [...u.slice(-39), prev]);
          setRedoStack([]);
        }
        return next;
      });
    },
    []
  );

  const handleUndo = useCallback(() => {
    setUndoStack((u) => {
      if (u.length === 0) return u;
      const prev = u[u.length - 1];
      setRedoStack((r) => [...r, circuitRef.current]);
      setCircuit(prev);
      return u.slice(0, -1);
    });
  }, []);

  const handleRedo = useCallback(() => {
    setRedoStack((r) => {
      if (r.length === 0) return r;
      const next = r[r.length - 1];
      setUndoStack((u) => [...u, circuitRef.current]);
      setCircuit(next);
      return r.slice(0, -1);
    });
  }, []);

  const resetSimulation = useCallback(() => {
    solverRef.current = createSolverState();
    setScopeSamples([]);
    audioRef.current?.clearBuffer();
    const snap = stepSimulation(
      circuitRef.current.components,
      circuitRef.current.wires,
      circuitRef.current.probes,
      solverRef.current,
      1e-4
    );
    setSnapshot(snap);
  }, []);

  // Run one single physics step manually
  const handleSingleStep = useCallback(() => {
    setIsRunning(false);
    const dt = simSpeed >= 0.5 ? 1e-3 : simSpeed >= 0.05 ? 1e-4 : Math.max(1e-6, simSpeed * 4e-3);
    const snap = stepSimulation(
      circuitRef.current.components,
      circuitRef.current.wires,
      circuitRef.current.probes,
      solverRef.current,
      dt,
      simSpeed
    );
    setSnapshot(snap);
    setScopeSamples((prev) => [
      ...prev.slice(-1800),
      { time: snap.time, values: { ...snap.probeValues } },
    ]);
  }, [simSpeed]);

  // Continuous animation frame simulation loop
  useEffect(() => {
    if (!isRunning) return;
    let raf = 0;
    let lastTime = performance.now();

    const loop = (now: number) => {
      const elapsedSec = Math.min(0.033, Math.max(0.004, (now - lastTime) / 1000));
      lastTime = now;

      const simDelta = elapsedSec * simSpeed;
      // Sub-step into fine physics intervals scaled to simSpeed for smooth curves & stability
      const targetDt =
        simSpeed >= 0.5
          ? 8e-4
          : simSpeed >= 0.15
          ? 2e-4
          : simSpeed >= 0.05
          ? 8e-5
          : Math.max(1e-6, simSpeed * 4e-3);
      const steps = Math.max(1, Math.min(30, Math.round(simDelta / targetDt)));
      const dt = simDelta / steps;

      const speakers = circuitRef.current.components.filter((c) => c.type === 'speaker');
      const melodySource = circuitRef.current.components.find(
        (c) =>
          c.type === 'ac_source' &&
          (c.params.waveform === 'melody' || c.params.waveform === 'sweet_child')
      );
      const melodyNoteDur = melodySource ? getMelodyNoteDuration(simSpeed) : 0;

      const newSamples: ScopeSample[] = [];
      let latestSnap: SimulationSnapshot | null = null;

      for (let i = 0; i < steps; i++) {
        latestSnap = stepSimulation(
          circuitRef.current.components,
          circuitRef.current.wires,
          circuitRef.current.probes,
          solverRef.current,
          dt,
          simSpeed
        );
        // Downsample very dense steps for oscilloscope buffer
        if (i % Math.max(1, Math.floor(steps / 6)) === 0 || i === steps - 1) {
          newSamples.push({ time: latestSnap.time, values: { ...latestSnap.probeValues } });
        }
        // Always buffer timestamped speaker waveform so Audio can play generated sound at real pitch
        if (speakers.length > 0 && audioRef.current) {
          let sumI = 0;
          for (const sp of speakers) {
            sumI += latestSnap.componentData[sp.id]?.branchCurrent ?? 0;
          }
          if (melodySource) {
            const isSweetChild = melodySource.params.waveform === 'sweet_child';
            const notes = isSweetChild ? SWEET_CHILD_NOTES : CANON_IN_D_NOTES;
            const rawIdx = isSweetChild
              ? solverRef.current.sweetChildNoteIdx
              : solverRef.current.melodyNoteIdx;
            const noteElapsed = isSweetChild
              ? solverRef.current.sweetChildNoteElapsed
              : solverRef.current.melodyNoteElapsed;
            const noteIdx = ((rawIdx % notes.length) + notes.length) % notes.length;
            audioRef.current.pushSample(latestSnap.time, sumI, {
              noteIdx,
              noteElapsed,
              noteDur: melodyNoteDur,
              freq: notes[noteIdx].freq,
            });
          } else {
            audioRef.current.pushSample(latestSnap.time, sumI);
          }
        }
      }

      if (latestSnap) {
        setSnapshot(latestSnap);
        if (newSamples.length > 0) {
          setScopeSamples((prev) => {
            const combined = [...prev, ...newSamples];
            return combined.length > 2200 ? combined.slice(combined.length - 2200) : combined;
          });
        }
      }

      raf = requestAnimationFrame(loop);
    };

    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [isRunning, simSpeed]);

  // Keep audio engine capture window matched to ~10 cycles of the circuit's fundamental AC frequency
  const fundamentalFreq = useMemo(() => {
    const freqs = circuit.components
      .filter((c) => c.type === 'ac_source')
      .map((c) =>
        c.params.waveform === 'melody'
          ? CANON_IN_D_MIN_FREQ
          : c.params.waveform === 'sweet_child'
          ? SWEET_CHILD_MIN_FREQ
          : c.params.waveform === 'sweep'
          ? c.params.sweepStartHz ?? 20
          : c.params.frequency ?? 0
      )
      .filter((f) => f > 0);
    return freqs.length > 0 ? Math.min(...freqs) : null;
  }, [circuit.components]);

  const bodeResult = useMemo(
    () => computeBodeSweep(circuit.components, circuit.wires, circuit.probes),
    [circuit.components, circuit.wires, circuit.probes]
  );

  const hasMelodySource = useMemo(
    () =>
      circuit.components.some(
        (c) =>
          c.type === 'ac_source' &&
          (c.params.waveform === 'melody' || c.params.waveform === 'sweet_child')
      ),
    [circuit.components]
  );

  const melodyNoteDuration = hasMelodySource ? getMelodyNoteDuration(simSpeed) : null;

  useEffect(() => {
    audioRef.current?.setFundamentalFrequency(fundamentalFreq);
  }, [fundamentalFreq]);

  useEffect(() => {
    audioRef.current?.setMelodyNoteDuration(melodyNoteDuration);
  }, [melodyNoteDuration]);

  // Speaker Audio Toggle (buffers ~10 cycles, then loops continuously & crossfades updates)
  const toggleAudio = () => {
    if (!audioRef.current) {
      audioRef.current = new SpeakerAudioEngine((status) => setAudioStatus(status));
      audioRef.current.setFundamentalFrequency(fundamentalFreq);
      audioRef.current.setMelodyNoteDuration(melodyNoteDuration);
    }
    audioRef.current.setEnabled(!audioStatus.enabled);
  };

  useEffect(() => {
    return () => {
      audioRef.current?.stop();
    };
  }, []);

  // Load preset or user-saved circuit
  const loadPreset = (presetId: string) => {
    const preset =
      PRESET_CIRCUITS.find((p) => p.id === presetId) ??
      savedCircuits.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(presetId);
    lastSuggestedNameRef.current = presetId === 'blank' ? '' : preset.name;
    const nextState: CircuitState = {
      components: structuredClone(preset.components),
      wires: structuredClone(preset.wires),
      probes: structuredClone(preset.probes),
    };
    setUndoStack([]);
    setRedoStack([]);
    setCircuit(nextState);
    setMultiSelection(EMPTY_SELECTION);
    const { speed, scopeWindow } = getDefaultSimSettingsForPreset(presetId);
    setSimSpeed(speed);
    setScopeWindowSec(scopeWindow);
    solverRef.current = createSolverState();
    audioRef.current?.stop();
    audioRef.current?.clearBuffer();
    setScopeSamples([]);
    setIsRunning(false);
  };

  // Circuit editing handlers
  const handleAddComponent = useCallback(
    (type: ComponentType, x: number, y: number, rotation: 0 | 90 | 180 | 270 = 0) => {
      const sx = snapToGrid(x);
      const sy = snapToGrid(y);
      const existing = circuitRef.current.components.find(
        (c) => Math.round(c.x) === sx && Math.round(c.y) === sy
      );

      if (existing) {
        if (existing.type !== type) {
          const s = solverRef.current;
          s.capVoltages.delete(existing.id);
          s.indCurrents.delete(existing.id);
          s.bulbTemp.delete(existing.id);
          commitCircuit((prev) =>
            replaceComponentWithWires(prev, existing.id, type, () => uid('wire'))
          );
        }
        setMultiSelection({ componentIds: [existing.id], wireIds: [], probeIds: [] });
        setTool('select');
        return;
      }

      const def = COMPONENT_CATALOG[type];
      const newComp: CircuitComponent = {
        id: uid('comp'),
        type,
        label: nextComponentLabel(type, circuitRef.current.components),
        x: sx,
        y: sy,
        rotation,
        params: { ...def.defaultParams },
      };
      commitCircuit((prev) => ({
        ...prev,
        components: [...prev.components, newComp],
      }));
      setMultiSelection({ componentIds: [newComp.id], wireIds: [], probeIds: [] });
      setTool('select');
    },
    [commitCircuit]
  );

  const handleMoveComponentStart = useCallback((id: string) => {
    dragOriginRef.current = { compId: id, base: circuitRef.current };
  }, []);

  const handleMoveComponent = useCallback((id: string, x: number, y: number) => {
    const origin = dragOriginRef.current;
    if (origin && origin.compId === id) {
      setCircuit(
        transformComponentWithWires(
          origin.base,
          id,
          (c) => ({ ...c, x, y }),
          () => uid('wire')
        )
      );
      return;
    }
    setCircuit((prev) =>
      transformComponentWithWires(
        prev,
        id,
        (c) => ({ ...c, x, y }),
        () => uid('wire')
      )
    );
  }, []);

  const handleMoveComponentEnd = useCallback((id: string, moved: boolean) => {
    const origin = dragOriginRef.current;
    if (origin && origin.compId === id && moved) {
      setUndoStack((u) => [...u.slice(-39), origin.base]);
      setRedoStack([]);
    }
    dragOriginRef.current = null;
  }, []);

  const handleMoveSelectionStart = useCallback((sel: MultiSelection) => {
    multiDragOriginRef.current = { base: circuitRef.current, sel, changed: false };
  }, []);

  const handleMoveSelection = useCallback((dx: number, dy: number) => {
    const origin = multiDragOriginRef.current;
    if (!origin) return;
    const next = moveSelectionWithWires(
      origin.base,
      origin.sel,
      dx,
      dy,
      () => uid('wire')
    );
    if (next !== origin.base) {
      origin.changed = true;
    }
    setCircuit(next);
  }, []);

  const handleMoveSelectionEnd = useCallback((moved: boolean) => {
    const origin = multiDragOriginRef.current;
    if (origin && moved && origin.changed) {
      setUndoStack((u) => [...u.slice(-39), origin.base]);
      setRedoStack([]);
    }
    multiDragOriginRef.current = null;
  }, []);

  const handleMoveWireStart = useCallback((id: string) => {
    wireDragOriginRef.current = { wireId: id, base: circuitRef.current, changed: false };
  }, []);

  const handleMoveWire = useCallback((id: string, targetCoord: number) => {
    const origin = wireDragOriginRef.current;
    const base = origin && origin.wireId === id ? origin.base : circuitRef.current;
    const next = moveWireSegmentWithConnections(base, id, targetCoord, () => uid('wire'));
    if (!next) return; // Hold last safe position if move would short a foreign net
    if (origin && origin.wireId === id && next !== base) {
      origin.changed = true;
    }
    setCircuit(next);
  }, []);

  const handleMoveWireEnd = useCallback((id: string, moved: boolean) => {
    const origin = wireDragOriginRef.current;
    if (origin && origin.wireId === id && moved && origin.changed) {
      setUndoStack((u) => [...u.slice(-39), origin.base]);
      setRedoStack([]);
    }
    wireDragOriginRef.current = null;
  }, []);

  const handleSwitchToBlankForAi = useCallback(() => {
    const cur = circuitRef.current;
    const hasContent =
      cur.components.length > 0 || cur.wires.length > 0 || cur.probes.length > 0;
    if (hasContent) {
      commitCircuit(() => ({ components: [], wires: [], probes: [] }));
    }
    setActivePresetId('blank');
    lastSuggestedNameRef.current = '';
    setMultiSelection(EMPTY_SELECTION);
    solverRef.current = createSolverState();
    audioRef.current?.stop();
    audioRef.current?.clearBuffer();
    setScopeSamples([]);
    setIsRunning(false);
  }, [commitCircuit]);

  const handleAddWires = useCallback(
    (segments: Array<{ x1: number; y1: number; x2: number; y2: number }>) => {
      const newWires: CircuitWire[] = segments.map((s) => ({
        id: uid('wire'),
        x1: snapToGrid(s.x1),
        y1: snapToGrid(s.y1),
        x2: snapToGrid(s.x2),
        y2: snapToGrid(s.y2),
      }));
      commitCircuit((prev) => ({
        ...prev,
        wires: [...prev.wires, ...newWires],
      }));
    },
    [commitCircuit]
  );

  const setSingleSelection = useCallback(
    (kind: 'component' | 'wire' | 'probe' | null, id: string | null) => {
      if (!kind || !id) {
        setMultiSelection(EMPTY_SELECTION);
        return;
      }
      setMultiSelection({
        componentIds: kind === 'component' ? [id] : [],
        wireIds: kind === 'wire' ? [id] : [],
        probeIds: kind === 'probe' ? [id] : [],
      });
    },
    []
  );

  const handleToggleSelectItem = useCallback(
    (kind: 'component' | 'wire' | 'probe', id: string) => {
      setMultiSelection((prev) => {
        const key =
          kind === 'component' ? 'componentIds' : kind === 'wire' ? 'wireIds' : 'probeIds';
        const exists = prev[key].includes(id);
        return {
          ...prev,
          [key]: exists ? prev[key].filter((item) => item !== id) : [...prev[key], id],
        };
      });
    },
    []
  );

  // Filter selection to IDs that currently exist so Undo/Redo never leaves ghost selections
  const validSelection = useMemo<MultiSelection>(() => {
    const compSet = new Set(circuit.components.map((c) => c.id));
    const wireSet = new Set(circuit.wires.map((w) => w.id));
    const probeSet = new Set(circuit.probes.map((p) => p.id));
    return {
      componentIds: multiSelection.componentIds.filter((id) => compSet.has(id)),
      wireIds: multiSelection.wireIds.filter((id) => wireSet.has(id)),
      probeIds: multiSelection.probeIds.filter((id) => probeSet.has(id)),
    };
  }, [multiSelection, circuit.components, circuit.wires, circuit.probes]);

  const { selectedKind, selectedId } = useMemo<{
    selectedKind: 'component' | 'wire' | 'probe' | null;
    selectedId: string | null;
  }>(() => {
    const total =
      validSelection.componentIds.length +
      validSelection.wireIds.length +
      validSelection.probeIds.length;
    if (total !== 1) return { selectedKind: null, selectedId: null };
    if (validSelection.componentIds.length === 1) {
      return { selectedKind: 'component', selectedId: validSelection.componentIds[0] };
    }
    if (validSelection.wireIds.length === 1) {
      return { selectedKind: 'wire', selectedId: validSelection.wireIds[0] };
    }
    return { selectedKind: 'probe', selectedId: validSelection.probeIds[0] };
  }, [validSelection]);

  const handleDeleteMany = useCallback(
    (sel: MultiSelection) => {
      const compSet = new Set(sel.componentIds);
      const wireSet = new Set(sel.wireIds);
      const probeSet = new Set(sel.probeIds);
      if (compSet.size === 0 && wireSet.size === 0 && probeSet.size === 0) return;
      commitCircuit((prev) => ({
        components: prev.components.filter((c) => !compSet.has(c.id)),
        wires: prev.wires.filter((w) => !wireSet.has(w.id)),
        probes: prev.probes.filter(
          (p) => !probeSet.has(p.id) && !(p.componentId && compSet.has(p.componentId))
        ),
      }));
      setMultiSelection((prev) => ({
        componentIds: prev.componentIds.filter((id) => !compSet.has(id)),
        wireIds: prev.wireIds.filter((id) => !wireSet.has(id)),
        probeIds: prev.probeIds.filter((id) => !probeSet.has(id)),
      }));
    },
    [commitCircuit]
  );

  const handleDeleteItem = useCallback(
    (kind: 'component' | 'wire' | 'probe', id: string) => {
      handleDeleteMany({
        componentIds: kind === 'component' ? [id] : [],
        wireIds: kind === 'wire' ? [id] : [],
        probeIds: kind === 'probe' ? [id] : [],
      });
    },
    [handleDeleteMany]
  );

  const handleRotateComponent = useCallback(
    (id: string, delta: 90 | -90 = 90) => {
      commitCircuit((prev) =>
        transformComponentWithWires(
          prev,
          id,
          (c) => ({ ...c, rotation: (((c.rotation + delta) % 360) + 360) % 360 as 0 | 90 | 180 | 270 }),
          () => uid('wire')
        )
      );
    },
    [commitCircuit]
  );

  const handleFlipComponent = useCallback(
    (id: string) => {
      commitCircuit((prev) =>
        transformComponentWithWires(
          prev,
          id,
          (c) => ({ ...c, flipX: !c.flipX }),
          () => uid('wire')
        )
      );
    },
    [commitCircuit]
  );

  const handleToggleSwitch = useCallback(
    (id: string) => {
      commitCircuit((prev) => ({
        ...prev,
        components: prev.components.map((c) =>
          c.id === id ? { ...c, params: { ...c.params, closed: !(c.params.closed ?? true) } } : c
        ),
      }));
    },
    [commitCircuit]
  );

  // Instantaneous momentary button state change without polluting undo history
  const handleSetMomentaryState = useCallback((id: string, closed: boolean) => {
    const cur = circuitRef.current;
    const target = cur.components.find((c) => c.id === id);
    if (!target || target.params.closed === closed) return;
    const next: CircuitState = {
      ...cur,
      components: cur.components.map((c) =>
        c.id === id ? { ...c, params: { ...c.params, closed } } : c
      ),
    };
    circuitRef.current = next;
    setCircuit(next);
  }, []);

  const handleAddVoltageProbe = useCallback(
    (x: number, y: number) => {
      const sx = snapToGrid(x);
      const sy = snapToGrid(y);
      commitCircuit((prev) => {
        const existing = prev.probes.find((p) => p.kind === 'voltage' && p.x === sx && p.y === sy);
        if (existing) {
          return {
            ...prev,
            probes: prev.probes.filter((p) => p.id !== existing.id),
          };
        }
        const idx = prev.probes.length;
        const newProbe: CircuitProbe = {
          id: uid('probe'),
          kind: 'voltage',
          label: `CH${idx + 1} V`,
          color: PROBE_COLORS[idx % PROBE_COLORS.length],
          x: sx,
          y: sy,
          visible: true,
        };
        return { ...prev, probes: [...prev.probes, newProbe] };
      });
    },
    [commitCircuit]
  );

  const handleAddCurrentProbe = useCallback(
    (componentId: string) => {
      const comp = circuitRef.current.components.find((c) => c.id === componentId);
      if (!comp || comp.type === 'ground') return;
      commitCircuit((prev) => {
        const existing = prev.probes.find(
          (p) => p.kind === 'current' && p.componentId === componentId
        );
        if (existing) {
          return {
            ...prev,
            probes: prev.probes.filter((p) => p.id !== existing.id),
          };
        }
        const idx = prev.probes.length;
        const newProbe: CircuitProbe = {
          id: uid('probe'),
          kind: 'current',
          label: `I(${comp.label})`,
          color: PROBE_COLORS[idx % PROBE_COLORS.length],
          x: comp.x,
          y: comp.y,
          componentId,
          visible: true,
        };
        return { ...prev, probes: [...prev.probes, newProbe] };
      });
    },
    [commitCircuit]
  );

  // Global keyboard shortcuts
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        e.target instanceof HTMLInputElement ||
        e.target instanceof HTMLSelectElement ||
        e.target instanceof HTMLTextAreaElement
      ) {
        return;
      }

      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) handleRedo();
        else handleUndo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        const cur = circuitRef.current;
        setMultiSelection({
          componentIds: cur.components.map((c) => c.id),
          wireIds: cur.wires.map((w) => w.id),
          probeIds: cur.probes.map((p) => p.id),
        });
        return;
      }

      switch (e.key.toLowerCase()) {
        case 'h':
          setTool('pan');
          break;
        case 'v':
          setTool((prev) => (prev === 'select' ? 'pan' : 'select'));
          break;
        case 'w':
          setTool('wire');
          break;
        case 'p':
          setTool('probe_v');
          break;
        case 'i':
          setTool('probe_i');
          break;
        case 'x':
          setTool('delete');
          break;
        case ' ':
          e.preventDefault();
          setIsRunning((r) => !r);
          break;
        case 'r':
          if (selectedKind === 'component' && selectedId && (tool === 'select' || tool === 'pan')) {
            handleRotateComponent(selectedId);
          }
          break;
        case 'f':
          if (selectedKind === 'component' && selectedId && (tool === 'select' || tool === 'pan')) {
            handleFlipComponent(selectedId);
          }
          break;
        case 'delete':
        case 'backspace':
          if (
            validSelection.componentIds.length +
              validSelection.wireIds.length +
              validSelection.probeIds.length >
            0
          ) {
            handleDeleteMany(validSelection);
          }
          break;
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    handleUndo,
    handleRedo,
    selectedKind,
    selectedId,
    validSelection,
    tool,
    handleRotateComponent,
    handleFlipComponent,
    handleDeleteMany,
  ]);

  // Export (JSON, LTspice .asc Schematic, LTspice .cir Netlist) & Import
  const getActiveCircuitName = (): string =>
    PRESET_CIRCUITS.find((p) => p.id === activePresetId)?.name ??
    savedCircuits.find((p) => p.id === activePresetId)?.name ??
    'Custom Circuit';

  const buildCurrentDoc = (overrideId?: string, overrideName?: string): CircuitDocument => ({
    id: overrideId ?? activePresetId,
    name: overrideName ?? getActiveCircuitName(),
    description: 'Exported from Voltaic Lab',
    ...circuit,
  });

  const triggerDownload = (content: string, filename: string, mimeType: string) => {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
    setShowExportMenu(false);
  };

  const executeExport = (format: 'json' | 'asc' | 'cir', doc: CircuitDocument) => {
    const slug = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'circuit';
    if (format === 'json') {
      triggerDownload(JSON.stringify(doc, null, 2), `${slug}.json`, 'application/json');
    } else if (format === 'asc') {
      triggerDownload(exportToLtspiceAsc(doc), `${slug}.asc`, 'text/plain;charset=utf-8');
    } else {
      triggerDownload(exportToLtspiceCir(doc), `${slug}.cir`, 'text/plain;charset=utf-8');
    }
  };

  const requestExport = (format: 'json' | 'asc' | 'cir') => {
    setShowExportMenu(false);
    if (activePresetId === 'blank') {
      setExportNameInput(lastSuggestedNameRef.current);
      setPendingExportFormat(format);
      return;
    }
    if (savedCircuits.some((p) => p.id === activePresetId)) {
      setSavedCircuits((prev) =>
        prev.map((item) =>
          item.id === activePresetId
            ? {
                ...item,
                components: structuredClone(circuit.components),
                wires: structuredClone(circuit.wires),
                probes: structuredClone(circuit.probes),
              }
            : item
        )
      );
    }
    executeExport(format, buildCurrentDoc());
  };

  const handleConfirmNamedExport = (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingExportFormat) return;
    const cleanName = exportNameInput.trim();
    if (!cleanName) return;

    const newId = `custom_${Date.now()}`;
    const doc = buildCurrentDoc(newId, cleanName);
    const format = pendingExportFormat;
    setPendingExportFormat(null);
    setExportNameInput('');

    // 1. Download file with chosen name
    executeExport(format, doc);

    // 2. Add to saved circuits list with that name and select it
    setSavedCircuits((prev) => [
      ...prev,
      {
        id: newId,
        name: cleanName,
        description: 'Saved custom circuit',
        components: structuredClone(circuit.components),
        wires: structuredClone(circuit.wires),
        probes: structuredClone(circuit.probes),
      },
    ]);
    setActivePresetId(newId);
    lastSuggestedNameRef.current = cleanName;
  };

  const handleExportJson = () => requestExport('json');
  const handleExportLtspiceAsc = () => requestExport('asc');
  const handleExportLtspiceCir = () => requestExport('cir');

  const handleImportJson = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result)) as CircuitDocument;
        if (parsed && Array.isArray(parsed.components) && Array.isArray(parsed.wires)) {
          commitCircuit(() => ({
            components: parsed.components,
            wires: parsed.wires,
            probes: parsed.probes ?? [],
          }));
          setMultiSelection(EMPTY_SELECTION);
          solverRef.current = createSolverState();
          audioRef.current?.stop();
          audioRef.current?.clearBuffer();
          setScopeSamples([]);
          setIsRunning(false);
        }
      } catch {
        // ignore invalid json
      }
    };
    reader.readAsText(file);
    e.target.value = '';
  };

  const selectedComponent = useMemo(
    () =>
      selectedKind === 'component' && selectedId
        ? circuit.components.find((c) => c.id === selectedId) ?? null
        : null,
    [selectedKind, selectedId, circuit.components]
  );

  const selectedProbe = useMemo(
    () =>
      selectedKind === 'probe' && selectedId
        ? circuit.probes.find((p) => p.id === selectedId) ?? null
        : null,
    [selectedKind, selectedId, circuit.probes]
  );

  const hasSpeaker = circuit.components.some((c) => c.type === 'speaker');

  return (
    <div className="h-[100dvh] w-screen flex flex-col overflow-hidden bg-slate-50 dark:bg-[#0B0E14] text-slate-900 dark:text-slate-100">
      {/* Top Bar — 3 Clean Zones */}
      <header className="h-12 px-2 sm:px-4 shrink-0 flex items-center justify-between gap-1.5 sm:gap-6 bg-white dark:bg-[#111622] border-b border-slate-200 dark:border-slate-800 select-none">
        {/* Zone 1: Mobile Parts Toggle + Wordmark */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => {
              setShowPalette((s) => !s);
              setShowInspector(false);
            }}
            className={`lg:hidden p-1.5 rounded border transition-colors ${
              showPalette
                ? 'border-cyan-500 bg-cyan-500/15 text-cyan-500'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
            title="Tools & Components"
            aria-label="Open Tools and Components"
          >
            <PanelLeft className="w-4 h-4" />
          </button>
          <div className="hidden sm:block text-base font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
            Voltaic Lab
          </div>
        </div>

        {/* Zone 2: Preset Circuit Selector & Edit Actions */}
        <div className="flex items-center gap-1 sm:gap-2 min-w-0 flex-1 sm:flex-initial justify-center">
          <select
            value={activePresetId}
            onChange={(e) => loadPreset(e.target.value)}
            className="w-full min-w-0 max-w-[140px] sm:max-w-xs px-2 sm:px-2.5 py-1.5 text-xs font-medium bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-800 dark:text-slate-100 focus:outline-none focus:border-cyan-500 truncate"
            aria-label="Load Preset Circuit"
          >
            <optgroup label="Presets">
              {PRESET_CIRCUITS.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </optgroup>
            {savedCircuits.length > 0 && (
              <optgroup label="Saved Circuits">
                {savedCircuits.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          <div className="hidden md:block w-px h-5 bg-slate-200 dark:bg-slate-800 mx-1" />

          <button
            onClick={handleUndo}
            disabled={undoStack.length === 0}
            className="p-1.5 rounded border border-slate-200 dark:border-slate-800 md:border-transparent text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30 shrink-0"
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <Undo2 className="w-4 h-4" />
          </button>

          <div className="hidden md:flex items-center gap-1">
            <button
              onClick={handleRedo}
              disabled={redoStack.length === 0}
              className="p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 disabled:opacity-30"
              title="Redo (Ctrl+Y)"
            >
              <Redo2 className="w-4 h-4" />
            </button>

            <button
              onClick={() => fileInputRef.current?.click()}
              className="p-1.5 rounded text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              title="Import Circuit JSON"
            >
              <Upload className="w-4 h-4" />
            </button>
          </div>

          <div ref={exportMenuRef} className="relative shrink-0">
            <button
              onClick={() => setShowExportMenu((s) => !s)}
              className={`p-1.5 sm:px-2 sm:py-1.5 rounded border md:border-transparent flex items-center gap-1 text-xs font-medium transition-colors ${
                showExportMenu
                  ? 'border-cyan-500 bg-cyan-500/15 text-cyan-600 dark:text-cyan-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title="Export Circuit (LTspice / JSON)"
              aria-label="Export Circuit"
              aria-expanded={showExportMenu}
            >
              <Download className="w-4 h-4" />
              <span className="hidden xl:inline">Export</span>
              <ChevronDown className="hidden sm:block w-3 h-3 opacity-70" />
            </button>

            {showExportMenu && (
              <div className="absolute right-0 sm:left-0 sm:right-auto top-full mt-1.5 w-60 rounded-lg bg-white dark:bg-[#111622] border border-slate-200 dark:border-slate-800 shadow-xl py-1 z-50">
                <button
                  onClick={handleExportLtspiceAsc}
                  className="w-full px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    LTspice Schematic (.asc)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Graphical schematic with symbols & models
                  </div>
                </button>
                <button
                  onClick={handleExportLtspiceCir}
                  className="w-full px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    LTspice Netlist (.cir)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    SPICE netlist ready to simulate
                  </div>
                </button>
                <div className="my-1 border-t border-slate-200 dark:border-slate-800" />
                <button
                  onClick={handleExportJson}
                  className="w-full px-3 py-2 text-left hover:bg-slate-100 dark:hover:bg-slate-800/70 transition-colors"
                >
                  <div className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                    Voltaic Circuit (.json)
                  </div>
                  <div className="text-[11px] text-slate-500 dark:text-slate-400">
                    Save & re-import in Voltaic Lab
                  </div>
                </button>
              </div>
            )}
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            className="hidden"
            onChange={handleImportJson}
          />
        </div>

        {/* Zone 3: Simulation Controls & Mobile Inspector Toggle */}
        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0">
          <span className="hidden xl:inline-block font-mono text-[11px] text-slate-500 dark:text-slate-400 mr-1">
            t = {formatTime(snapshot?.time ?? 0)}
          </span>

          <select
            value={simSpeed}
            onChange={(e) => setSimSpeed(parseFloat(e.target.value))}
            className="hidden md:block px-2 py-1 text-xs font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-200 focus:outline-none"
            title="Simulation Time Scale"
            aria-label="Simulation Speed"
          >
            {SIM_SPEED_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>

          <button
            onClick={handleSingleStep}
            className="hidden sm:flex p-1.5 rounded border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Single Step"
          >
            <StepForward className="w-4 h-4" />
          </button>

          <button
            onClick={resetSimulation}
            className="hidden sm:flex p-1.5 rounded border border-slate-200 dark:border-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Reset Simulation Time"
          >
            <RotateCcw className="w-4 h-4" />
          </button>

          {hasSpeaker && (
            <button
              onClick={toggleAudio}
              className={`p-1.5 sm:px-2.5 sm:py-1.5 rounded text-xs font-medium flex items-center gap-1.5 border transition-colors whitespace-nowrap ${
                audioStatus.phase === 'playing'
                  ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-600 dark:text-emerald-400'
                  : audioStatus.phase === 'buffering'
                  ? 'bg-amber-500/15 border-amber-500/40 text-amber-600 dark:text-amber-400'
                  : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
              }`}
              title={
                audioStatus.phase === 'buffering'
                  ? `Buffering ~10 cycles (${Math.round(audioStatus.bufferedSec * 1000)}ms / ${Math.round(audioStatus.targetSec * 1000)}ms) — loops continuously when ready`
                  : audioStatus.phase === 'playing'
                  ? `Continuously looping ~${Math.round(audioStatus.targetSec * 1000)}ms waveform capture and updating seamlessly (click to stop)`
                  : `Capture ~${Math.round(audioStatus.targetSec * 1000)}ms (~10 cycles) and loop continuously with seamless updates`
              }
            >
              {audioStatus.enabled ? (
                <Volume2 className="w-3.5 h-3.5 shrink-0" />
              ) : (
                <VolumeX className="w-3.5 h-3.5 shrink-0" />
              )}
              {audioStatus.phase === 'buffering' ? (
                <span className="font-mono text-[11px]">
                  {Math.round(audioStatus.progress * 100)}%
                </span>
              ) : audioStatus.phase === 'playing' ? (
                <span className="hidden sm:inline">Playing</span>
              ) : (
                <span className="hidden sm:inline">Audio</span>
              )}
            </button>
          )}

          <button
            onClick={() => setShowAiAssistant((o) => !o)}
            className={`hidden md:flex px-2 py-1.5 rounded text-xs font-medium items-center gap-1 border transition-colors whitespace-nowrap ${
              showAiAssistant
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-600 dark:text-cyan-400'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
            title={showAiAssistant ? 'Fold AI Circuit Assistant' : 'Open AI Circuit Assistant'}
            aria-label={showAiAssistant ? 'Fold AI Circuit Assistant' : 'Open AI Circuit Assistant'}
            aria-expanded={showAiAssistant}
          >
            <Sparkles className="w-3.5 h-3.5 shrink-0" />
            <span>AI</span>
          </button>

          <button
            onClick={() => setDarkMode((d) => !d)}
            className="hidden sm:flex p-1.5 rounded border border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
            title="Toggle Light / Dark Theme"
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>

          <button
            onClick={() => setIsRunning((r) => !r)}
            className={`px-2.5 sm:px-3.5 py-1.5 rounded text-xs font-semibold flex items-center gap-1.5 transition-colors whitespace-nowrap ${
              isRunning
                ? 'bg-amber-500 hover:bg-amber-400 text-slate-950'
                : 'bg-cyan-500 hover:bg-cyan-400 text-slate-950'
            }`}
          >
            {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
            <span>{isRunning ? 'Pause' : 'Run'}</span>
          </button>

          <button
            onClick={() => {
              setShowInspector((s) => !s);
              setShowPalette(false);
            }}
            className={`lg:hidden p-1.5 rounded border transition-colors ${
              showInspector
                ? 'border-cyan-500 bg-cyan-500/15 text-cyan-500'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300'
            }`}
            title="Inspector & Probes"
            aria-label="Open Inspector and Probes"
          >
            <PanelRight className="w-4 h-4" />
          </button>
        </div>
      </header>

      {/* Mobile Simulation Speed Bar */}
      <div className="md:hidden h-9 px-2 shrink-0 flex items-center justify-between gap-2 bg-white/95 dark:bg-[#111622]/95 border-b border-slate-200 dark:border-slate-800 select-none">
        <label className="flex items-center gap-2 text-[11px] font-medium text-slate-500 dark:text-slate-400">
          <span>Speed</span>
          <select
            value={simSpeed}
            onChange={(e) => setSimSpeed(parseFloat(e.target.value))}
            className="px-2 py-1 text-xs font-mono bg-slate-50 dark:bg-[#0B0E14] border border-slate-200 dark:border-slate-800 rounded text-slate-700 dark:text-slate-200 focus:outline-none focus:border-cyan-500"
            aria-label="Simulation Speed"
          >
            {SIM_SPEED_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
        <div className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
            t = {formatTime(snapshot?.time ?? 0)}
          </span>
          <button
            onClick={() => setShowAiAssistant((o) => !o)}
            className={`px-2 py-1 rounded text-[11px] font-medium flex items-center gap-1 border transition-colors shrink-0 ${
              showAiAssistant
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-600 dark:text-cyan-400'
                : 'border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
            title={showAiAssistant ? 'Fold AI Circuit Assistant' : 'Open AI Circuit Assistant'}
            aria-label={showAiAssistant ? 'Fold AI Circuit Assistant' : 'Open AI Circuit Assistant'}
            aria-expanded={showAiAssistant}
          >
            <Sparkles className="w-3 h-3 shrink-0" />
            <span>AI</span>
          </button>
        </div>
      </div>

      {/* AI Circuit Assistant Prompt Bar (foldable) */}
      <AiAssistantBar
        isOpen={showAiAssistant}
        onClose={() => setShowAiAssistant(false)}
        onSwitchToBlank={handleSwitchToBlankForAi}
        currentCircuit={circuit}
        onApplyCircuit={(result) => {
          commitCircuit(() => ({
            components: result.components,
            wires: result.wires,
            probes: result.probes,
          }));
          if (result.name) {
            lastSuggestedNameRef.current = result.name;
          }
          setMultiSelection(EMPTY_SELECTION);
          solverRef.current = createSolverState();
          audioRef.current?.stop();
          audioRef.current?.clearBuffer();
          setScopeSamples([]);
          setIsRunning(false);
        }}
      />

      {/* Main Workbench + Bottom Oscilloscope */}
      <div className="flex-1 flex flex-col min-h-0 relative">
        <div className="flex-1 flex flex-col min-h-0 relative">
          <div className="flex-1 flex min-h-0">
          {/* Left Palette: docked on desktop (lg:), slide-over drawer on mobile/tablet */}
          <div
            className={`${
              showPalette ? 'fixed inset-y-0 left-0 z-40 shadow-2xl' : 'hidden'
            } lg:static lg:block lg:z-auto`}
          >
            <PaletteSidebar
              tool={tool}
              onSelectTool={(t) => {
                setTool((prev) => (prev === t && t !== 'pan' ? 'pan' : t));
                setShowPalette(false);
              }}
              onClose={() => setShowPalette(false)}
            />
          </div>

          <CircuitCanvas
            components={circuit.components}
            wires={circuit.wires}
            probes={circuit.probes}
            snapshot={snapshot}
            tool={tool}
            selectedId={selectedId}
            selectedKind={selectedKind}
            multiSelection={validSelection}
            isRunning={isRunning}
            fitKey={activePresetId}
            onSelect={setSingleSelection}
            onSetSelection={setMultiSelection}
            onToggleSelectItem={handleToggleSelectItem}
            onMoveComponentStart={handleMoveComponentStart}
            onMoveComponent={handleMoveComponent}
            onMoveComponentEnd={handleMoveComponentEnd}
            onMoveSelectionStart={handleMoveSelectionStart}
            onMoveSelection={handleMoveSelection}
            onMoveSelectionEnd={handleMoveSelectionEnd}
            onMoveWireStart={handleMoveWireStart}
            onMoveWire={handleMoveWire}
            onMoveWireEnd={handleMoveWireEnd}
            onRotateComponent={handleRotateComponent}
            onFlipComponent={handleFlipComponent}
            onAddComponent={handleAddComponent}
            onAddWires={handleAddWires}
            onDeleteItem={handleDeleteItem}
            onDeleteMany={handleDeleteMany}
            onToggleSwitch={handleToggleSwitch}
            onSetMomentaryState={handleSetMomentaryState}
            onAddVoltageProbe={handleAddVoltageProbe}
            onAddCurrentProbe={handleAddCurrentProbe}
            onCancelTool={() => setTool('pan')}
            onToggleSelectTool={() => setTool((prev) => (prev === 'select' ? 'pan' : 'select'))}
            onOpenInspector={() => {
              setShowInspector(true);
              setShowPalette(false);
            }}
            inspectorOpen={showInspector}
          />

          {/* Right Inspector: docked on desktop (lg:), slide-over above oscilloscope on mobile/tablet */}
          <div
            className={`${
              showInspector ? 'absolute inset-y-0 right-0 z-40 shadow-2xl' : 'hidden'
            } lg:static lg:block lg:z-auto`}
          >
            <InspectorPanel
              selectedKind={selectedKind}
              selectedComponent={selectedComponent}
              selectedProbe={selectedProbe}
              selectedWireId={selectedKind === 'wire' ? selectedId : null}
              multiSelection={validSelection}
              probes={circuit.probes}
              snapshot={snapshot}
              scopeSamples={scopeSamples}
              componentCount={circuit.components.length}
              wireCount={circuit.wires.length}
              simSpeed={simSpeed}
              onUpdateComponent={(id, patch) =>
                commitCircuit((prev) => ({
                  ...prev,
                  components: prev.components.map((c) => (c.id === id ? { ...c, ...patch } : c)),
                }))
              }
              onUpdateParams={(id, params) =>
                commitCircuit((prev) => ({
                  ...prev,
                  components: prev.components.map((c) =>
                    c.id === id ? { ...c, params: { ...c.params, ...params } } : c
                  ),
                }))
              }
              onSetMomentaryState={handleSetMomentaryState}
              onRotateComponent={handleRotateComponent}
              onFlipComponent={handleFlipComponent}
              onDeleteItem={handleDeleteItem}
              onDeleteMany={handleDeleteMany}
              onClearSelection={() => setMultiSelection(EMPTY_SELECTION)}
              onAddCurrentProbe={handleAddCurrentProbe}
              onUpdateProbe={(id, patch) =>
                commitCircuit((prev) => ({
                  ...prev,
                  probes: prev.probes.map((p) => (p.id === id ? { ...p, ...patch } : p)),
                }))
              }
              onSelectProbe={(id) => setSingleSelection('probe', id)}
              onClose={() => setShowInspector(false)}
            />
          </div>
        </div>

        {/* Portable / Mobile Always-Visible Horizontal Mode Bar (above Oscilloscope) */}
        <nav
          aria-label="Editor Modes"
          className="lg:hidden shrink-0 bg-white dark:bg-[#111622] border-t border-slate-200 dark:border-slate-800 px-1 py-0.5 select-none"
        >
          {tool in COMPONENT_CATALOG && (
            <div className="mb-0.5 flex items-center justify-between gap-2 px-1.5 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/40 text-cyan-700 dark:text-cyan-300 text-[9.5px] leading-none">
              <span className="font-medium truncate">
                Placing: <span className="font-semibold">{COMPONENT_CATALOG[tool as ComponentType].name}</span>
              </span>
              <button
                type="button"
                onClick={() => setTool('pan')}
                className="flex items-center gap-0.5 px-1 py-0.5 rounded bg-cyan-500/20 hover:bg-cyan-500/35 text-[9px] font-semibold shrink-0"
                aria-label="Exit placement mode"
              >
                <X className="w-2.5 h-2.5" />
                <span>Done</span>
              </button>
            </div>
          )}
          <div className="flex items-center gap-0.5 sm:gap-1 overflow-x-auto">
            {TOOL_BUTTONS.map((btn) => {
              const Icon = btn.icon;
              const active = tool === btn.id;
              const isDelete = btn.id === 'delete';
              return (
                <button
                  key={btn.id}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setTool((prev) => (prev === btn.id && btn.id !== 'pan' ? 'pan' : btn.id))}
                  className={`flex-1 min-w-fit flex flex-row items-center justify-center gap-1 py-0.5 px-1.5 rounded text-[10px] font-medium leading-none transition-colors whitespace-nowrap ${
                    active
                      ? isDelete
                        ? 'bg-rose-500/15 text-rose-600 dark:text-rose-400 ring-1 ring-rose-500/40'
                        : 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400 ring-1 ring-cyan-500/40'
                      : 'text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800/70'
                  }`}
                  title={`${btn.label} (${btn.shortcut})`}
                >
                  <Icon className="w-3 h-3 shrink-0" />
                  <span>{btn.shortLabel}</span>
                </button>
              );
            })}
          </div>
        </nav>
        </div>

        <Oscilloscope
          probes={circuit.probes}
          samples={scopeSamples}
          timeWindowSec={scopeWindowSec}
          onChangeTimeWindow={setScopeWindowSec}
          onClearSamples={() => setScopeSamples([])}
          bodeResult={bodeResult}
        />
      </div>

      {/* Name Circuit Modal when downloading from Blank Canvas */}
      {pendingExportFormat && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-xs p-4"
          onClick={() => setPendingExportFormat(null)}
        >
          <form
            onSubmit={handleConfirmNamedExport}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-sm rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-[#111622] p-4 shadow-2xl"
          >
            <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
              Name your circuit
            </h2>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Your .{pendingExportFormat} file will download and this circuit will be added to your circuit list.
            </p>
            <input
              ref={exportNameInputRef}
              type="text"
              value={exportNameInput}
              onChange={(e) => setExportNameInput(e.target.value)}
              maxLength={60}
              placeholder="e.g. My Tube Preamp"
              className="mt-3 w-full px-2.5 py-2 text-xs rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-[#0B0E14] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:border-cyan-500"
              aria-label="Circuit Name"
            />
            <div className="mt-3 flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setPendingExportFormat(null)}
                className="px-3 py-1.5 rounded text-xs font-medium text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={exportNameInput.trim().length === 0}
                className="px-3 py-1.5 rounded text-xs font-semibold bg-cyan-500 hover:bg-cyan-400 disabled:bg-slate-200 dark:disabled:bg-slate-800 disabled:text-slate-500 text-slate-950 transition-colors"
              >
                Download & Save
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
