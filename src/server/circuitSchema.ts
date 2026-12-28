import type {
  ComponentParams,
  ComponentType,
  LedColor,
  TubeModelId,
  WaveformType,
} from '../types/circuit.ts';
import type { CircuitNetlist, NetlistComponent, NetlistProbe } from './circuitLayout.ts';

const ALLOWED_COMPONENT_TYPES: ReadonlySet<Exclude<ComponentType, 'ground'>> = new Set([
  'dc_source',
  'ac_source',
  'resistor',
  'potentiometer',
  'capacitor',
  'inductor',
  'transformer',
  'diode',
  'led',
  'bulb',
  'speaker',
  'switch',
  'push_button',
  'bjt_npn',
  'bjt_pnp',
  'mosfet_n',
  'mosfet_p',
  'triode',
  'pentode',
  'opamp',
]);

const EXPECTED_PIN_COUNT: Record<Exclude<ComponentType, 'ground'>, number> = {
  dc_source: 2,
  ac_source: 2,
  resistor: 2,
  capacitor: 2,
  inductor: 2,
  diode: 2,
  led: 2,
  bulb: 2,
  speaker: 2,
  switch: 2,
  push_button: 2,
  potentiometer: 3,
  bjt_npn: 3,
  bjt_pnp: 3,
  mosfet_n: 3,
  mosfet_p: 3,
  triode: 3,
  pentode: 4,
  opamp: 3,
  transformer: 4,
};

const ALLOWED_WAVEFORMS: ReadonlySet<WaveformType> = new Set([
  'sine',
  'square',
  'triangle',
  'sawtooth',
  'melody',
  'sweet_child',
  'sweep',
]);

const ALLOWED_LED_COLORS: ReadonlySet<LedColor> = new Set([
  'red',
  'amber',
  'green',
  'blue',
  'white',
]);

const ALLOWED_TUBE_MODELS: ReadonlySet<TubeModelId> = new Set([
  '12AX7',
  '12AY7',
  '6SN7',
  '6L6',
  'EL34',
  'EL84',
  '6V6GT',
  'EF86',
  'custom',
]);

function finiteOrUndefined(v: unknown, min?: number, max?: number): number | undefined {
  if (typeof v !== 'number' || !Number.isFinite(v)) return undefined;
  let out = v;
  if (min !== undefined && out < min) out = min;
  if (max !== undefined && out > max) out = max;
  return out;
}

export const CIRCUIT_NETLIST_JSON_SCHEMA = {
  type: 'object',
  properties: {
    summary: {
      type: 'string',
      description: 'Concise 1-2 sentence explanation of the designed or modified circuit.',
    },
    name: {
      type: 'string',
      description: 'Short descriptive name for the circuit schematic.',
    },
    relayout: {
      type: 'boolean',
      description:
        'Set to true ONLY when the user asks to rearrange, relayout, reorganize, tidy, clean up, straighten, align, space out, redraw, or re-orient the schematic layout.',
    },
    components: {
      type: 'array',
      description:
        'All non-ground components with symbolic net names in connections[]. The layout engine automatically adds the GND symbol and routes every wire cleanly.',
      items: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Unique short ID such as v_in, v_bplus, r1, c1, v1.' },
          type: {
            type: 'string',
            enum: [
              'dc_source',
              'ac_source',
              'resistor',
              'potentiometer',
              'capacitor',
              'inductor',
              'transformer',
              'diode',
              'led',
              'bulb',
              'speaker',
              'switch',
              'push_button',
              'bjt_npn',
              'bjt_pnp',
              'mosfet_n',
              'mosfet_p',
              'triode',
              'pentode',
              'opamp',
            ],
          },
          label: { type: 'string', description: 'Short schematic label like B+, V_in, R_plate, V1.' },
          connections: {
            type: 'array',
            items: { type: 'string' },
            description:
              'Net names connected to each pin in exact terminal order. Use "GND" for the 0V reference rail.',
          },
          params: {
            type: 'object',
            description: 'Relevant SI electrical parameters for this component type.',
            properties: {
              voltage: { type: 'number' },
              frequency: { type: 'number' },
              dcOffset: { type: 'number' },
              phase: { type: 'number' },
              waveform: {
                type: 'string',
                enum: ['sine', 'square', 'triangle', 'sawtooth', 'melody', 'sweet_child', 'sweep'],
              },
              noisePercent: { type: 'number' },
              sweepStartHz: { type: 'number' },
              sweepStopHz: { type: 'number' },
              sweepDuration: { type: 'number' },
              resistance: { type: 'number' },
              wiper: { type: 'number' },
              capacitance: { type: 'number' },
              inductance: { type: 'number' },
              initialVoltage: { type: 'number' },
              turnsRatio: { type: 'number' },
              primaryInductance: { type: 'number' },
              forwardDrop: { type: 'number' },
              saturationCurrent: { type: 'number' },
              ideality: { type: 'number' },
              ledColor: {
                type: 'string',
                enum: ['red', 'amber', 'green', 'blue', 'white'],
              },
              nominalVoltage: { type: 'number' },
              nominalPower: { type: 'number' },
              impedance: { type: 'number' },
              closed: { type: 'boolean' },
              normallyClosed: { type: 'boolean' },
              beta: { type: 'number' },
              earlyVoltage: { type: 'number' },
              vth: { type: 'number' },
              kp: { type: 'number' },
              lambda: { type: 'number' },
              tubeModel: {
                type: 'string',
                enum: ['12AX7', '12AY7', '6SN7', '6L6', 'EL34', 'EL84', '6V6GT', 'EF86', 'custom'],
              },
              mu: { type: 'number' },
              korenKp: { type: 'number' },
              korenKvb: { type: 'number' },
              korenKg1: { type: 'number' },
              korenKg2: { type: 'number' },
              korenEx: { type: 'number' },
              openLoopGain: { type: 'number' },
              railPos: { type: 'number' },
              railNeg: { type: 'number' },
              outputResistance: { type: 'number' },
              inputImpedance: { type: 'number' },
            },
          },
        },
        required: ['id', 'type', 'label', 'connections', 'params'],
      },
    },
    probes: {
      type: 'array',
      description: 'Up to 4 useful oscilloscope probes referencing net names or componentIds.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          kind: { type: 'string', enum: ['voltage', 'current'] },
          net: { type: 'string', description: 'Net name for voltage probes (e.g. IN, OUT, PLATE).' },
          componentId: { type: 'string', description: 'Valid component ID for current probes.' },
          color: { type: 'string' },
        },
        required: ['label', 'kind'],
      },
    },
  },
  required: ['summary', 'name', 'components', 'probes'],
};

export const CIRCUIT_SYSTEM_INSTRUCTION = `You are an expert electrical engineer designing circuit netlists for Voltaic Lab, a real-time SPICE-style simulator.
Return ONLY valid JSON matching the schema. Do NOT compute pixel coordinates, rotations, or wires — the server's deterministic schematic layout engine places every component, adds the GND symbol, and routes every wire with 100% electrical accuracy from your "connections" array!

EXACT PIN ORDER for "connections" (EVERY pin MUST be assigned a net name string, use "GND" for 0V reference):
- dc_source (2):     ["+", "-"]
- ac_source (2):     ["+", "-"]              (waveform: 'sine'|'square'|'triangle'|'sawtooth'|'melody'|'sweet_child'|'sweep'; for sweep include sweepStartHz, sweepStopHz, sweepDuration)
- resistor (2):      ["1", "2"]
- capacitor (2):     ["+", "-"]
- inductor (2):      ["1", "2"]
- diode (2):         ["A", "K"]
- led (2):           ["A", "K"]              (ledColor: 'red'|'amber'|'green'|'blue'|'white')
- bulb (2):          ["1", "2"]
- speaker (2):       ["+", "-"]              (impedance Ohms, inductance H e.g. 0.0005)
- switch (2):        ["1", "2"]              (closed: true|false)
- push_button (2):   ["1", "2"]              (momentary trigger button for flip-flops/pulses; normallyClosed: false=NO default | true=NC, closed defaults to normallyClosed)
- potentiometer (3): ["A", "B", "W"]         (wiper: 0..1)
- bjt_npn/pnp (3):   ["B", "C", "E"]
- mosfet_n/p (3):    ["G", "D", "S"]
- triode (3):        ["G", "P", "K"]         (tubeModel: '12AX7'|'12AY7'|'6SN7'|'6L6'|'EL34')
- pentode (4):       ["G1", "G2", "P", "K"]  (tubeModel: 'EL34'|'6L6'|'EL84'|'6V6GT'|'EF86'; G3 suppressor tied internally to K)
- opamp (3):         ["IN+", "IN-", "OUT"]   (generic idealized op-amp; openLoopGain: 1e5, railPos: 15, railNeg: -15, outputResistance: 50, inputImpedance: 1e7)
- transformer (4):   ["P1", "P2", "S1", "S2"]

ELECTRICAL DESIGN RULES:
1. Always connect the negative return of sources and shunt loads to "GND".
2. Never put two pins of the same component on the same net (short circuit).
3. Use realistic SI values: Ohms, Farads (e.g. 22e-9 for 22nF, 22e-6 for 22uF), Henries, Volts, Hz.
4. For a triode tube stage (e.g. 12AX7):
   - B+ DC source (250V): ["B+", "GND"]
   - AC input (0.5V, 1000Hz): ["IN", "GND"]
   - Coupling cap C_in (22nF): ["IN", "GRID"]
   - Grid leak resistor R_grid (1e6): ["GRID", "GND"]
   - Triode V1 (12AX7, mu=100, korenKp=600, korenKvb=300, korenKg1=1060, korenEx=1.4): ["GRID", "PLATE", "K"]
   - Plate resistor R_plate (100e3): ["B+", "PLATE"]
   - Cathode resistor R_k (1500): ["K", "GND"]
   - Optional bypass cap C_k (22e-6): ["K", "GND"]
   - Output coupling cap C_out (100e-9): ["PLATE", "OUT"]
   - Load resistor R_load (100e3): ["OUT", "GND"]
5. For a bistable flip-flop / SR latch (e.g. two NPN BJTs triggered by momentary buttons):
   - DC source V1 (9V): ["VCC", "GND"]
   - Collector loads RC1: ["VCC", "C1"], RC2: ["VCC", "C2"] (~470-1000 Ohms; if adding LEDs put each LED in series between RC and C)
   - Cross-coupling base resistors RB1: ["C2", "B1"], RB2: ["C1", "B2"] (10k-22k Ohms so the ON transistor fully saturates and holds the other OFF; never omit cross-coupling or use overly high RB)
   - Transistors Q1: ["B1", "C1", "GND"], Q2: ["B2", "C2", "GND"]
   - Power-on symmetry-breaking capacitor C_init (100e-9 F, initialVoltage: 0): ["B1", "GND"] so the deterministic solver immediately latches cleanly on startup instead of stalling at the midpoint
   - Momentary normally-open triggers SW_SET (push_button, normallyClosed: false): ["B1", "GND"] and SW_RST (push_button, normallyClosed: false): ["B2", "GND"]
6. When modifying an existing circuit netlist, preserve existing component IDs, labels, params, and net connections for every part that should stay the same. When replacing a component (for example swapping a triode for a pentode, or a BJT for a MOSFET), keep the same component "id" and "label" and keep the exact same net names on all shared pins (e.g. G->G1, P->P, K->K for triode<->pentode; B->G, C->D, E->S for BJT<->MOSFET). Use clean new IDs for newly added parts (like R_g2 or C_g2). Set "relayout": true whenever the user asks to rearrange, tidy, reorganize, straighten, align, space out, redraw, or re-orient components (the server will run a fresh automatic layout instead of keeping old positions); leave it false/omitted for normal edits so existing wiring stays untouched. In "summary", be accurate: when relayout is true, state that you ran a fresh automatic schematic layout (do not invent manual pixel moves).
7. Attach 2-3 useful voltage/current probes (referencing exact net names like "IN", "OUT", or valid componentIds).
8. Include a concise 1-2 sentence "summary" explaining what you built or changed.`;

function sanitizeParams(
  type: Exclude<ComponentType, 'ground'>,
  raw: unknown,
): ComponentParams {
  if (!raw || typeof raw !== 'object') return {};
  const p = raw as Record<string, unknown>;
  const out: ComponentParams = {};

  switch (type) {
    case 'dc_source':
      out.voltage = finiteOrUndefined(p.voltage, -1000, 1000) ?? 9;
      break;
    case 'ac_source':
      out.voltage = finiteOrUndefined(p.voltage, 0, 1000) ?? 5;
      out.frequency = finiteOrUndefined(p.frequency, 0.1, 1e6) ?? 60;
      out.dcOffset = finiteOrUndefined(p.dcOffset, -500, 500) ?? 0;
      out.phase = finiteOrUndefined(p.phase, -360, 360) ?? 0;
      out.waveform =
        typeof p.waveform === 'string' && ALLOWED_WAVEFORMS.has(p.waveform as WaveformType)
          ? (p.waveform as WaveformType)
          : 'sine';
      if (p.noisePercent !== undefined) {
        out.noisePercent = finiteOrUndefined(p.noisePercent, 0, 50) ?? 1;
      }
      if (out.waveform === 'sweep') {
        out.sweepStartHz = finiteOrUndefined(p.sweepStartHz, 0.1, 1e6) ?? 20;
        out.sweepStopHz = finiteOrUndefined(p.sweepStopHz, 1, 1e7) ?? 20000;
        out.sweepDuration = finiteOrUndefined(p.sweepDuration, 0.01, 10) ?? 0.5;
      }
      break;
    case 'resistor':
      out.resistance = finiteOrUndefined(p.resistance, 0.01, 1e9) ?? 1000;
      break;
    case 'potentiometer':
      out.resistance = finiteOrUndefined(p.resistance, 1, 1e8) ?? 10000;
      out.wiper = finiteOrUndefined(p.wiper, 0, 1) ?? 0.5;
      break;
    case 'capacitor':
      out.capacitance = finiteOrUndefined(p.capacitance, 1e-12, 10) ?? 10e-6;
      if (p.initialVoltage !== undefined) {
        out.initialVoltage = finiteOrUndefined(p.initialVoltage, -1000, 1000) ?? 0;
      }
      break;
    case 'inductor':
      out.inductance = finiteOrUndefined(p.inductance, 1e-9, 1000) ?? 10e-3;
      break;
    case 'transformer':
      out.turnsRatio = finiteOrUndefined(p.turnsRatio, 0.001, 100) ?? 0.5;
      out.primaryInductance = finiteOrUndefined(p.primaryInductance, 1e-6, 1000) ?? 1;
      break;
    case 'diode':
      out.forwardDrop = finiteOrUndefined(p.forwardDrop, 0.05, 10) ?? 0.7;
      if (p.saturationCurrent !== undefined) {
        out.saturationCurrent = finiteOrUndefined(p.saturationCurrent, 1e-18, 1e-3);
      }
      if (p.ideality !== undefined) {
        out.ideality = finiteOrUndefined(p.ideality, 0.5, 5);
      }
      break;
    case 'led':
      out.ledColor =
        typeof p.ledColor === 'string' && ALLOWED_LED_COLORS.has(p.ledColor as LedColor)
          ? (p.ledColor as LedColor)
          : 'red';
      if (p.forwardDrop !== undefined) {
        out.forwardDrop = finiteOrUndefined(p.forwardDrop, 0.5, 10);
      }
      break;
    case 'bulb':
      out.nominalVoltage = finiteOrUndefined(p.nominalVoltage, 0.5, 500) ?? 6;
      out.nominalPower = finiteOrUndefined(p.nominalPower, 0.01, 1000) ?? 3;
      break;
    case 'speaker':
      out.impedance = finiteOrUndefined(p.impedance, 0.5, 1000) ?? 8;
      out.inductance = finiteOrUndefined(p.inductance, 1e-6, 1) ?? 0.5e-3;
      break;
    case 'switch':
      out.closed = typeof p.closed === 'boolean' ? p.closed : true;
      break;
    case 'push_button':
      out.normallyClosed = typeof p.normallyClosed === 'boolean' ? p.normallyClosed : false;
      out.closed = typeof p.closed === 'boolean' ? p.closed : out.normallyClosed;
      break;
    case 'bjt_npn':
    case 'bjt_pnp':
      out.beta = finiteOrUndefined(p.beta, 5, 2000) ?? 150;
      out.earlyVoltage = finiteOrUndefined(p.earlyVoltage, 5, 1000) ?? 100;
      break;
    case 'mosfet_n':
    case 'mosfet_p':
      out.vth = finiteOrUndefined(p.vth, -20, 20) ?? (type === 'mosfet_n' ? 2 : -2);
      out.kp = finiteOrUndefined(p.kp, 1e-5, 100) ?? 0.05;
      out.lambda = finiteOrUndefined(p.lambda, 0, 1) ?? 0.02;
      break;
    case 'triode':
      out.tubeModel =
        typeof p.tubeModel === 'string' && ALLOWED_TUBE_MODELS.has(p.tubeModel as TubeModelId)
          ? (p.tubeModel as TubeModelId)
          : '12AX7';
      out.mu = finiteOrUndefined(p.mu, 1, 500) ?? 100;
      out.korenKp = finiteOrUndefined(p.korenKp, 1, 5000) ?? 600;
      out.korenKvb = finiteOrUndefined(p.korenKvb, 1, 5000) ?? 300;
      out.korenKg1 = finiteOrUndefined(p.korenKg1, 1, 50000) ?? 1060;
      out.korenEx = finiteOrUndefined(p.korenEx, 0.5, 5) ?? 1.4;
      break;
    case 'pentode':
      out.tubeModel =
        typeof p.tubeModel === 'string' && ALLOWED_TUBE_MODELS.has(p.tubeModel as TubeModelId)
          ? (p.tubeModel as TubeModelId)
          : 'EL34';
      out.mu = finiteOrUndefined(p.mu, 1, 500) ?? 11;
      out.korenKp = finiteOrUndefined(p.korenKp, 1, 5000) ?? 60;
      out.korenKvb = finiteOrUndefined(p.korenKvb, 1, 5000) ?? 24;
      out.korenKg1 = finiteOrUndefined(p.korenKg1, 1, 50000) ?? 650;
      out.korenKg2 = finiteOrUndefined(p.korenKg2, 1, 50000) ?? 2700;
      out.korenEx = finiteOrUndefined(p.korenEx, 0.5, 5) ?? 1.35;
      break;
    case 'opamp':
      out.openLoopGain = finiteOrUndefined(p.openLoopGain, 10, 1e7) ?? 1e5;
      out.railPos = finiteOrUndefined(p.railPos, -1000, 1000) ?? 15;
      out.railNeg = finiteOrUndefined(p.railNeg, -1000, 1000) ?? -15;
      out.outputResistance = finiteOrUndefined(p.outputResistance, 1, 1e5) ?? 50;
      out.inputImpedance = finiteOrUndefined(p.inputImpedance, 1e3, 1e11) ?? 1e7;
      break;
  }

  return out;
}

export function sanitizeNetlistPayload(raw: unknown): CircuitNetlist {
  if (!raw || typeof raw !== 'object') {
    throw new Error('Model returned an invalid circuit netlist object.');
  }
  const obj = raw as Record<string, unknown>;
  const rawComps = Array.isArray(obj.components) ? obj.components : [];
  const rawProbes = Array.isArray(obj.probes) ? obj.probes : [];

  const components: NetlistComponent[] = [];
  const usedIds = new Set<string>();

  for (let i = 0; i < rawComps.length && components.length < 80; i++) {
    const item = rawComps[i];
    if (!item || typeof item !== 'object') continue;
    const c = item as Record<string, unknown>;
    if (
      typeof c.type !== 'string' ||
      !ALLOWED_COMPONENT_TYPES.has(c.type as Exclude<ComponentType, 'ground'>)
    ) {
      continue;
    }
    const compType = c.type as Exclude<ComponentType, 'ground'>;
    const expectedPins = EXPECTED_PIN_COUNT[compType];
    if (!Array.isArray(c.connections) || c.connections.length < expectedPins) {
      continue;
    }
    const connections = c.connections
      .slice(0, expectedPins)
      .map((n) => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 24) : 'GND'));

    let id =
      typeof c.id === 'string' && c.id.trim().length > 0
        ? c.id.trim().slice(0, 40).replace(/[^a-zA-Z0-9_-]/g, '_')
        : `c_${i + 1}`;
    if (!id || usedIds.has(id)) {
      let suffix = 1;
      while (usedIds.has(`${id}_${suffix}`)) suffix++;
      id = `${id}_${suffix}`;
    }
    usedIds.add(id);

    const label =
      typeof c.label === 'string' && c.label.trim().length > 0
        ? c.label.trim().slice(0, 32)
        : compType.toUpperCase();

    components.push({
      id,
      type: compType,
      label,
      connections,
      params: sanitizeParams(compType, c.params),
    });
  }

  if (components.length === 0) {
    throw new Error('Generated netlist contained no valid components.');
  }

  const probes: NetlistProbe[] = [];
  for (let i = 0; i < rawProbes.length && probes.length < 6; i++) {
    const item = rawProbes[i];
    if (!item || typeof item !== 'object') continue;
    const pr = item as Record<string, unknown>;
    const kind = pr.kind === 'current' ? 'current' : 'voltage';
    const label =
      typeof pr.label === 'string' && pr.label.trim().length > 0
        ? pr.label.trim().slice(0, 24)
        : kind === 'voltage'
        ? `V${probes.length + 1}`
        : `I${probes.length + 1}`;
    const color =
      typeof pr.color === 'string' && /^#[0-9a-fA-F]{6}$/.test(pr.color)
        ? pr.color
        : undefined;
    if (kind === 'current') {
      if (typeof pr.componentId === 'string' && usedIds.has(pr.componentId)) {
        probes.push({ kind: 'current', label, componentId: pr.componentId, color });
      }
    } else if (typeof pr.net === 'string' && pr.net.trim().length > 0) {
      probes.push({ kind: 'voltage', label, net: pr.net.trim().slice(0, 24), color });
    }
  }

  const name =
    typeof obj.name === 'string' && obj.name.trim().length > 0
      ? obj.name.trim().slice(0, 80)
      : 'AI Designed Circuit';
  const summary =
    typeof obj.summary === 'string' && obj.summary.trim().length > 0
      ? obj.summary.trim().slice(0, 400)
      : 'Updated the schematic based on your request.';

  const relayout = obj.relayout === true ? true : undefined;

  return { name, summary, relayout, components, probes };
}
