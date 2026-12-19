import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  CircuitComponent,
  CircuitDocument,
  CircuitProbe,
  CircuitWire,
  ComponentParams,
  ComponentType,
  EditorTool,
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
} from './engine/solver';
import { exportToLtspiceAsc, exportToLtspiceCir } from './engine/ltspiceExport';
import { formatTime, PROBE_COLORS } from './engine/units';
import { AudioEngineStatus, SpeakerAudioEngine } from './engine/audio';
import { PaletteSidebar } from './components/PaletteSidebar';
import { CircuitCanvas } from './components/CircuitCanvas';
import { InspectorPanel } from './components/InspectorPanel';
import { Oscilloscope } from './components/Oscilloscope';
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
  StepForward,
  Sun,
  Undo2,
  Upload,
  Volume2,
  VolumeX,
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

function uid(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`;
}

function getDefaultSimSettingsForPreset(presetId: string): { speed: number; scopeWindow: number } {
  switch (presetId) {
    case 'mosfet_driver':
    case 'bjt_multivibrator':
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

function getInitialCircuitSetup(): {
  presetId: string;
  circuit: CircuitState;
  speed: number;
  scopeWindow: number;
} {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) {
      const parsed = JSON.parse(saved) as CircuitDocument;
      if (parsed && Array.isArray(parsed.components) && Array.isArray(parsed.wires)) {
        // Recover preset ID accurately for push-pull Bassman vs Single Ended Tube Amp
        const isPushPullBassman = parsed.components.some((c) => c.id === 'v4') && parsed.components.some((c) => c.id === 'v3a');
        const hasUpdatedBassman =
          isPushPullBassman &&
          parsed.components.some((c) => c.id === 'pot_mid') &&
          parsed.components.some((c) => c.id === 'v2a') &&
          parsed.components.some((c) => c.id === 'v_bias');
        if (isPushPullBassman && !hasUpdatedBassman) {
          // Stale auto-saved Bassman layout; fall through to load the updated default preset
        } else {
          const isSingleEndedAmp = parsed.components.some((c) => c.id === 'pot_vol') && !isPushPullBassman;
          const matchedId = isPushPullBassman
            ? 'bassman_5f6a'
            : isSingleEndedAmp
            ? 'se_tube_amp'
            : PRESET_CIRCUITS.some((p) => p.id === parsed.id)
            ? parsed.id
            : PRESET_CIRCUITS[0].id;
          const defaults = getDefaultSimSettingsForPreset(matchedId);
          return {
            presetId: matchedId,
            circuit: {
              components: parsed.components,
              wires: parsed.wires,
              probes: parsed.probes ?? [],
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
  const [activePresetId, setActivePresetId] = useState<string>(initialSetup.presetId);

  // Circuit document state
  const [circuit, setCircuit] = useState<CircuitState>(initialSetup.circuit);

  // Undo/Redo stacks
  const [undoStack, setUndoStack] = useState<CircuitState[]>([]);
  const [redoStack, setRedoStack] = useState<CircuitState[]>([]);

  // Editor state (start in Pan / Zoom mode so dragging never moves components unintentionally)
  const [tool, setTool] = useState<EditorTool>('pan');
  const [selectedKind, setSelectedKind] = useState<'component' | 'wire' | 'probe' | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [showPalette, setShowPalette] = useState(false);
  const [showInspector, setShowInspector] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);

  // Simulation state
  const [isRunning, setIsRunning] = useState(true);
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

  // Persist to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({
          id: activePresetId,
          name: 'Saved Circuit',
          description: '',
          ...circuit,
        })
      );
    } catch {
      // ignore quota errors
    }
  }, [circuit, activePresetId]);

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
      const hasMelody = circuitRef.current.components.some(
        (c) => c.type === 'ac_source' && c.params.waveform === 'melody'
      );
      const melodyNoteDur = hasMelody ? getMelodyNoteDuration(simSpeed) : 0;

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
          if (hasMelody) {
            const noteIdx =
              ((solverRef.current.melodyNoteIdx % CANON_IN_D_NOTES.length) +
                CANON_IN_D_NOTES.length) %
              CANON_IN_D_NOTES.length;
            audioRef.current.pushSample(latestSnap.time, sumI, {
              noteIdx,
              noteElapsed: solverRef.current.melodyNoteElapsed,
              noteDur: melodyNoteDur,
              freq: CANON_IN_D_NOTES[noteIdx].freq,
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
        c.params.waveform === 'melody' ? CANON_IN_D_MIN_FREQ : c.params.frequency ?? 0
      )
      .filter((f) => f > 0);
    return freqs.length > 0 ? Math.min(...freqs) : null;
  }, [circuit.components]);

  const hasMelodySource = useMemo(
    () =>
      circuit.components.some(
        (c) => c.type === 'ac_source' && c.params.waveform === 'melody'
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

  // Load preset circuit
  const loadPreset = (presetId: string) => {
    const preset = PRESET_CIRCUITS.find((p) => p.id === presetId);
    if (!preset) return;
    setActivePresetId(presetId);
    const nextState: CircuitState = {
      components: structuredClone(preset.components),
      wires: structuredClone(preset.wires),
      probes: structuredClone(preset.probes),
    };
    setUndoStack([]);
    setRedoStack([]);
    setCircuit(nextState);
    setSelectedId(null);
    setSelectedKind(null);
    const { speed, scopeWindow } = getDefaultSimSettingsForPreset(presetId);
    setSimSpeed(speed);
    setScopeWindowSec(scopeWindow);
    solverRef.current = createSolverState();
    audioRef.current?.clearBuffer();
    setScopeSamples([]);
    setIsRunning(true);
  };

  // Circuit editing handlers
  const handleAddComponent = useCallback(
    (type: ComponentType, x: number, y: number, rotation: 0 | 90 | 180 | 270 = 0) => {
      const def = COMPONENT_CATALOG[type];
      const newComp: CircuitComponent = {
        id: uid('comp'),
        type,
        label: nextComponentLabel(type, circuitRef.current.components),
        x: snapToGrid(x),
        y: snapToGrid(y),
        rotation,
        params: { ...def.defaultParams },
      };
      commitCircuit((prev) => ({
        ...prev,
        components: [...prev.components, newComp],
      }));
      setSelectedKind('component');
      setSelectedId(newComp.id);
      setTool('select');
    },
    [commitCircuit]
  );

  const handleMoveComponent = useCallback((id: string, x: number, y: number) => {
    setCircuit((prev) => ({
      ...prev,
      components: prev.components.map((c) => (c.id === id ? { ...c, x, y } : c)),
    }));
  }, []);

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

  const handleDeleteItem = useCallback(
    (kind: 'component' | 'wire' | 'probe', id: string) => {
      commitCircuit((prev) => {
        if (kind === 'component') {
          return {
            ...prev,
            components: prev.components.filter((c) => c.id !== id),
            probes: prev.probes.filter((p) => p.componentId !== id),
          };
        }
        if (kind === 'wire') {
          return {
            ...prev,
            wires: prev.wires.filter((w) => w.id !== id),
          };
        }
        return {
          ...prev,
          probes: prev.probes.filter((p) => p.id !== id),
        };
      });
      if (selectedId === id) {
        setSelectedId(null);
        setSelectedKind(null);
      }
    },
    [commitCircuit, selectedId]
  );

  const handleRotateComponent = useCallback(
    (id: string) => {
      commitCircuit((prev) => ({
        ...prev,
        components: prev.components.map((c) =>
          c.id === id ? { ...c, rotation: ((c.rotation + 90) % 360) as 0 | 90 | 180 | 270 } : c
        ),
      }));
    },
    [commitCircuit]
  );

  const handleFlipComponent = useCallback(
    (id: string) => {
      commitCircuit((prev) => ({
        ...prev,
        components: prev.components.map((c) =>
          c.id === id ? { ...c, flipX: !c.flipX } : c
        ),
      }));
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
          if (selectedKind === 'component' && selectedId && tool === 'select') {
            handleRotateComponent(selectedId);
          }
          break;
        case 'f':
          if (selectedKind === 'component' && selectedId && tool === 'select') {
            handleFlipComponent(selectedId);
          }
          break;
        case 'delete':
        case 'backspace':
          if (selectedKind && selectedId) {
            handleDeleteItem(selectedKind, selectedId);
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
    tool,
    handleRotateComponent,
    handleFlipComponent,
    handleDeleteItem,
  ]);

  // Export (JSON, LTspice .asc Schematic, LTspice .cir Netlist) & Import
  const buildCurrentDoc = (): CircuitDocument => ({
    id: activePresetId,
    name: PRESET_CIRCUITS.find((p) => p.id === activePresetId)?.name ?? 'Custom Circuit',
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

  const handleExportJson = () => {
    const doc = buildCurrentDoc();
    const slug = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'circuit';
    triggerDownload(JSON.stringify(doc, null, 2), `${slug}.json`, 'application/json');
  };

  const handleExportLtspiceAsc = () => {
    const doc = buildCurrentDoc();
    const slug = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'circuit';
    triggerDownload(exportToLtspiceAsc(doc), `${slug}.asc`, 'text/plain;charset=utf-8');
  };

  const handleExportLtspiceCir = () => {
    const doc = buildCurrentDoc();
    const slug = doc.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'circuit';
    triggerDownload(exportToLtspiceCir(doc), `${slug}.cir`, 'text/plain;charset=utf-8');
  };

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
          solverRef.current = createSolverState();
          setScopeSamples([]);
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
            {PRESET_CIRCUITS.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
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
        <span className="font-mono text-[11px] text-slate-500 dark:text-slate-400 truncate">
          t = {formatTime(snapshot?.time ?? 0)}
        </span>
      </div>

      {/* Main Workbench + Bottom Oscilloscope */}
      <div className="flex-1 flex flex-col min-h-0 relative">
        <div className="flex-1 flex min-h-0 relative">
          {/* Mobile Backdrop when either drawer is open */}
          {(showPalette || showInspector) && (
            <div
              onClick={() => {
                setShowPalette(false);
                setShowInspector(false);
              }}
              className="fixed inset-0 z-30 lg:hidden bg-black/15"
            />
          )}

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
            isRunning={isRunning}
            fitKey={activePresetId}
            onSelect={(kind, id) => {
              setSelectedKind(kind);
              setSelectedId(id);
            }}
            onMoveComponent={handleMoveComponent}
            onAddComponent={handleAddComponent}
            onAddWires={handleAddWires}
            onDeleteItem={handleDeleteItem}
            onToggleSwitch={handleToggleSwitch}
            onAddVoltageProbe={handleAddVoltageProbe}
            onAddCurrentProbe={handleAddCurrentProbe}
            onCancelTool={() => setTool('pan')}
            onToggleSelectTool={() => setTool((prev) => (prev === 'select' ? 'pan' : 'select'))}
            onOpenInspector={() => {
              setShowInspector(true);
              setShowPalette(false);
            }}
          />

          {/* Right Inspector: docked on desktop (lg:), slide-over drawer on mobile/tablet */}
          <div
            className={`${
              showInspector ? 'fixed inset-y-0 right-0 z-40 shadow-2xl' : 'hidden'
            } lg:static lg:block lg:z-auto`}
          >
            <InspectorPanel
              selectedKind={selectedKind}
              selectedComponent={selectedComponent}
              selectedProbe={selectedProbe}
              selectedWireId={selectedKind === 'wire' ? selectedId : null}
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
              onRotateComponent={handleRotateComponent}
              onFlipComponent={handleFlipComponent}
              onDeleteItem={handleDeleteItem}
              onAddCurrentProbe={handleAddCurrentProbe}
              onUpdateProbe={(id, patch) =>
                commitCircuit((prev) => ({
                  ...prev,
                  probes: prev.probes.map((p) => (p.id === id ? { ...p, ...patch } : p)),
                }))
              }
              onSelectProbe={(id) => {
                setSelectedKind('probe');
                setSelectedId(id);
              }}
              onClose={() => setShowInspector(false)}
            />
          </div>
        </div>

        <Oscilloscope
          probes={circuit.probes}
          samples={scopeSamples}
          timeWindowSec={scopeWindowSec}
          onChangeTimeWindow={setScopeWindowSec}
          onClearSamples={() => setScopeSamples([])}
        />
      </div>
    </div>
  );
}
