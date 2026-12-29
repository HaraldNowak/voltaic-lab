export type ComponentType =
  | 'ground'
  | 'dc_source'
  | 'ac_source'
  | 'resistor'
  | 'potentiometer'
  | 'capacitor'
  | 'inductor'
  | 'transformer'
  | 'diode'
  | 'led'
  | 'bulb'
  | 'speaker'
  | 'switch'
  | 'push_button'
  | 'bjt_npn'
  | 'bjt_pnp'
  | 'mosfet_n'
  | 'mosfet_p'
  | 'triode'
  | 'pentode'
  | 'opamp';

export type WaveformType = 'sine' | 'square' | 'triangle' | 'sawtooth' | 'melody' | 'sweet_child' | 'sweep';
export type LedColor = 'red' | 'amber' | 'green' | 'blue' | 'white';
export type TubeModelId =
  | '12AX7'
  | '12AY7'
  | '6SN7'
  | '6L6'
  | 'EL34'
  | 'EL84'
  | '6V6GT'
  | 'EF86'
  | 'custom';

export interface ComponentParams {
  // Sources
  voltage?: number;        // DC voltage (V) or AC peak amplitude (V)
  frequency?: number;      // AC frequency (Hz)
  dcOffset?: number;       // AC DC offset (V)
  phase?: number;          // AC phase (deg)
  waveform?: WaveformType; // AC waveform
  noisePercent?: number;   // AC Gaussian-like noise (% of peak amplitude)
  sweepStartHz?: number;   // AC frequency sweep start (Hz)
  sweepStopHz?: number;    // AC frequency sweep stop (Hz)
  sweepDuration?: number;  // AC frequency sweep period (s)

  // Passives
  resistance?: number;     // Ohms
  wiper?: number;          // Potentiometer 0..1
  capacitance?: number;    // Farads
  inductance?: number;     // Henries
  initialVoltage?: number; // Capacitor initial V

  // Transformer
  turnsRatio?: number;     // N2 / N1 (secondary / primary)
  primaryInductance?: number; // Henries

  // Diode / LED
  forwardDrop?: number;    // Nominal Vf (V)
  saturationCurrent?: number; // Is (A)
  ideality?: number;       // n
  ledColor?: LedColor;

  // Bulb
  nominalVoltage?: number; // Rated V
  nominalPower?: number;   // Rated W

  // Speaker
  impedance?: number;      // Nominal Ohms (e.g. 8)

  // Switch / Momentary Pushbutton
  closed?: boolean;
  normallyClosed?: boolean;

  // BJT
  beta?: number;           // Forward current gain hFE
  earlyVoltage?: number;   // VA (V)

  // MOSFET
  vth?: number;            // Threshold voltage (V)
  kp?: number;             // Transconductance A/V^2
  lambda?: number;         // Channel-length modulation (1/V)

  // Triode / Pentode vacuum tube
  tubeModel?: TubeModelId;
  mu?: number;             // Amplification factor (or screen mu for pentode)
  korenKp?: number;        // Koren Kp
  korenKvb?: number;       // Koren Kvb
  korenKg1?: number;       // Koren Kg1 (plate)
  korenKg2?: number;       // Koren Kg2 (screen grid, pentode)
  korenEx?: number;        // Koren Ex

  // Op-Amp
  openLoopGain?: number;     // Open-loop DC gain Aol (V/V)
  railPos?: number;          // Positive output saturation rail (V)
  railNeg?: number;          // Negative output saturation rail (V)
  outputResistance?: number; // Output impedance Rout (Ohms)
  inputImpedance?: number;   // Differential input impedance Rin (Ohms)
}

export interface CircuitComponent {
  id: string;
  type: ComponentType;
  label: string;           // e.g. "R1", "C1", "Q1", "V1"
  x: number;               // Grid-snapped px
  y: number;               // Grid-snapped px
  rotation: 0 | 90 | 180 | 270;
  flipX?: boolean;
  params: ComponentParams;
}

export interface CircuitWire {
  id: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export type ProbeKind = 'voltage' | 'current';

export interface CircuitProbe {
  id: string;
  kind: ProbeKind;
  label: string;           // e.g. "CH1 V", "CH2 I"
  color: string;           // Hex color for oscilloscope trace
  // For voltage probe: coordinate on schematic (attached to nearest node)
  x: number;
  y: number;
  // For current probe: component ID + optional terminal index, or wire ID
  componentId?: string;
  terminalIndex?: number;
  wireId?: string;
  visible: boolean;
}

export interface CircuitDocument {
  id: string;
  name: string;
  description: string;
  components: CircuitComponent[];
  wires: CircuitWire[];
  probes: CircuitProbe[];
}

export interface TerminalDef {
  name: string;
  lx: number;
  ly: number;
}

export interface ComponentTelemetry {
  terminalVoltages: number[];  // Voltage at each terminal (V)
  terminalCurrents: number[];  // Current entering each terminal (A)
  branchCurrent: number;       // Primary branch current (A)
  voltageDrop: number;         // V(term0) - V(term1) or primary V
  power: number;               // Instantaneous power (W)
  glowIntensity?: number;      // 0..1+ for LED, Bulb, Tube heater
  overloaded?: boolean;        // True if component exceeds safe limit
  coneExcursion?: number;      // -1..1 for Speaker
}

export interface SimulationSnapshot {
  time: number;                                 // Simulation time (s)
  nodeVoltages: Record<string, number>;         // Key "x,y" -> V
  componentData: Record<string, ComponentTelemetry>;
  probeValues: Record<string, number>;          // Probe ID -> instantaneous value
  converged: boolean;
  iterationCount: number;
  errorMessage?: string;
}

export interface ScopeSample {
  time: number;
  values: Record<string, number>; // probeId -> value
}

export type EditorTool =
  | 'pan'
  | 'select'
  | 'wire'
  | 'probe_v'
  | 'probe_i'
  | 'delete'
  | ComponentType;

export interface MultiSelection {
  componentIds: string[];
  wireIds: string[];
  probeIds: string[];
}
