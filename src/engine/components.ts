import type {
  CircuitComponent,
  ComponentParams,
  ComponentType,
  LedColor,
  TerminalDef,
  TubeModelId,
} from '../types/circuit.ts';

export const GRID_SIZE = 20;

export function snapToGrid(val: number): number {
  return Math.round(val / GRID_SIZE) * GRID_SIZE;
}

export type ComponentCategory =
  | 'Sources & Ground'
  | 'Passive Elements'
  | 'Semiconductors & Tubes'
  | 'Loads & Controls';

export interface ComponentCatalogItem {
  type: ComponentType;
  name: string;
  shortName: string;
  category: ComponentCategory;
  prefix: string;
  description: string;
  terminals: TerminalDef[];
  defaultParams: ComponentParams;
}

export type TriodeModelId = '12AX7' | '12AY7' | '6SN7' | '6L6' | 'EL34';
export type PentodeModelId = 'EL34' | '6L6' | 'EL84' | '6V6GT' | 'EF86';

export const TUBE_PRESETS: Record<
  Exclude<TubeModelId, 'custom'>,
  { name: string; mu: number; korenKp: number; korenKvb: number; korenKg1: number; korenEx: number; korenKg2?: number }
> = {
  '12AX7': {
    name: '12AX7 High-Gain Preamp Triode',
    mu: 100,
    korenKp: 600,
    korenKvb: 300,
    korenKg1: 1060,
    korenEx: 1.4,
  },
  '12AY7': {
    name: '12AY7 Vintage Input Preamp Triode',
    mu: 44,
    korenKp: 400,
    korenKvb: 300,
    korenKg1: 1100,
    korenEx: 1.4,
  },
  '6SN7': {
    name: '6SN7 Dual Medium-Mu Triode',
    mu: 20,
    korenKp: 240,
    korenKvb: 300,
    korenKg1: 680,
    korenEx: 1.35,
  },
  '6L6': {
    name: '6L6GC Power Valve (Triode)',
    mu: 8.5,
    korenKp: 75,
    korenKvb: 300,
    korenKg1: 750,
    korenEx: 1.35,
  },
  EL34: {
    name: 'EL34 Triode-Strapped Power Tube',
    mu: 11,
    korenKp: 95,
    korenKvb: 250,
    korenKg1: 220,
    korenEx: 1.35,
  },
  EL84: {
    name: 'EL84 (6BQ5) Power Pentode',
    mu: 19,
    korenKp: 95,
    korenKvb: 18,
    korenKg1: 460,
    korenKg2: 2400,
    korenEx: 1.35,
  },
  '6V6GT': {
    name: '6V6GT Beam Power Pentode',
    mu: 10.2,
    korenKp: 55,
    korenKvb: 22,
    korenKg1: 960,
    korenKg2: 6100,
    korenEx: 1.35,
  },
  EF86: {
    name: 'EF86 Small-Signal Audio Pentode',
    mu: 38,
    korenKp: 300,
    korenKvb: 25,
    korenKg1: 1400,
    korenKg2: 3500,
    korenEx: 1.4,
  },
};

export const PENTODE_PRESETS: Record<
  PentodeModelId,
  { name: string; mu: number; korenKp: number; korenKvb: number; korenKg1: number; korenKg2: number; korenEx: number }
> = {
  EL34: {
    name: 'EL34 Power Pentode',
    mu: 11,
    korenKp: 60,
    korenKvb: 24,
    korenKg1: 650,
    korenKg2: 2700,
    korenEx: 1.35,
  },
  '6L6': {
    name: '6L6GC Beam Power Pentode',
    mu: 8.5,
    korenKp: 48,
    korenKvb: 18,
    korenKg1: 890,
    korenKg2: 8100,
    korenEx: 1.35,
  },
  EL84: {
    name: 'EL84 (6BQ5) Power Pentode',
    mu: 19,
    korenKp: 95,
    korenKvb: 18,
    korenKg1: 460,
    korenKg2: 2400,
    korenEx: 1.35,
  },
  '6V6GT': {
    name: '6V6GT Beam Power Pentode',
    mu: 10.2,
    korenKp: 55,
    korenKvb: 22,
    korenKg1: 960,
    korenKg2: 6100,
    korenEx: 1.35,
  },
  EF86: {
    name: 'EF86 Small-Signal Audio Pentode',
    mu: 38,
    korenKp: 300,
    korenKvb: 25,
    korenKg1: 1400,
    korenKg2: 3500,
    korenEx: 1.4,
  },
};

export const LED_VF_MAP: Record<LedColor, number> = {
  red: 1.9,
  amber: 2.1,
  green: 2.8,
  blue: 3.1,
  white: 3.2,
};

export const COMPONENT_CATALOG: Record<ComponentType, ComponentCatalogItem> = {
  ground: {
    type: 'ground',
    name: 'Ground Reference',
    shortName: 'GND',
    category: 'Sources & Ground',
    prefix: 'GND',
    description: '0V reference potential node',
    terminals: [{ name: '0V', lx: 0, ly: 0 }],
    defaultParams: {},
  },
  dc_source: {
    type: 'dc_source',
    name: 'DC Voltage Source',
    shortName: 'DC',
    category: 'Sources & Ground',
    prefix: 'V',
    description: 'Constant DC voltage battery / bench rail',
    terminals: [
      { name: '+', lx: -40, ly: 0 },
      { name: '-', lx: 40, ly: 0 },
    ],
    defaultParams: { voltage: 9 },
  },
  ac_source: {
    type: 'ac_source',
    name: 'AC / Function Gen',
    shortName: 'AC',
    category: 'Sources & Ground',
    prefix: 'V',
    description: "Sine, square, triangle, sawtooth, melody (Canon / Sweet Child), or sweep generator",
    terminals: [
      { name: '+', lx: -40, ly: 0 },
      { name: '-', lx: 40, ly: 0 },
    ],
    defaultParams: {
      voltage: 5,
      frequency: 60,
      dcOffset: 0,
      phase: 0,
      waveform: 'sine',
      noisePercent: 1,
      sweepStartHz: 20,
      sweepStopHz: 20000,
      sweepDuration: 0.5,
    },
  },
  resistor: {
    type: 'resistor',
    name: 'Resistor',
    shortName: 'R',
    category: 'Passive Elements',
    prefix: 'R',
    description: 'Linear ohmic resistance',
    terminals: [
      { name: '1', lx: -40, ly: 0 },
      { name: '2', lx: 40, ly: 0 },
    ],
    defaultParams: { resistance: 1000 },
  },
  potentiometer: {
    type: 'potentiometer',
    name: 'Potentiometer',
    shortName: 'POT',
    category: 'Passive Elements',
    prefix: 'RV',
    description: '3-terminal adjustable voltage divider',
    terminals: [
      { name: 'A', lx: -40, ly: 0 },
      { name: 'B', lx: 40, ly: 0 },
      { name: 'W', lx: 0, ly: -40 },
    ],
    defaultParams: { resistance: 10000, wiper: 0.5 },
  },
  capacitor: {
    type: 'capacitor',
    name: 'Capacitor',
    shortName: 'C',
    category: 'Passive Elements',
    prefix: 'C',
    description: 'Energy storage in electric field (C dV/dt)',
    terminals: [
      { name: '+', lx: -40, ly: 0 },
      { name: '-', lx: 40, ly: 0 },
    ],
    defaultParams: { capacitance: 10e-6, initialVoltage: 0 },
  },
  inductor: {
    type: 'inductor',
    name: 'Inductor',
    shortName: 'L',
    category: 'Passive Elements',
    prefix: 'L',
    description: 'Magnetic flux coil (L dI/dt)',
    terminals: [
      { name: '1', lx: -40, ly: 0 },
      { name: '2', lx: 40, ly: 0 },
    ],
    defaultParams: { inductance: 10e-3 },
  },
  transformer: {
    type: 'transformer',
    name: 'Transformer',
    shortName: 'XFMR',
    category: 'Passive Elements',
    prefix: 'T',
    description: 'Magnetically coupled primary & secondary windings',
    terminals: [
      { name: 'P1', lx: -40, ly: -20 },
      { name: 'P2', lx: -40, ly: 20 },
      { name: 'S1', lx: 40, ly: -20 },
      { name: 'S2', lx: 40, ly: 20 },
    ],
    defaultParams: { turnsRatio: 0.5, primaryInductance: 1 },
  },
  diode: {
    type: 'diode',
    name: 'Diode',
    shortName: 'D',
    category: 'Semiconductors & Tubes',
    prefix: 'D',
    description: 'PN junction rectifier diode',
    terminals: [
      { name: 'A', lx: -40, ly: 0 },
      { name: 'K', lx: 40, ly: 0 },
    ],
    defaultParams: { forwardDrop: 0.7, saturationCurrent: 1e-12, ideality: 1.5 },
  },
  bjt_npn: {
    type: 'bjt_npn',
    name: 'NPN Transistor',
    shortName: 'NPN',
    category: 'Semiconductors & Tubes',
    prefix: 'Q',
    description: 'NPN bipolar junction transistor (Ebers-Moll)',
    terminals: [
      { name: 'B', lx: -40, ly: 0 },
      { name: 'C', lx: 20, ly: -40 },
      { name: 'E', lx: 20, ly: 40 },
    ],
    defaultParams: { beta: 150, earlyVoltage: 100 },
  },
  bjt_pnp: {
    type: 'bjt_pnp',
    name: 'PNP Transistor',
    shortName: 'PNP',
    category: 'Semiconductors & Tubes',
    prefix: 'Q',
    description: 'PNP bipolar junction transistor (Ebers-Moll)',
    terminals: [
      { name: 'B', lx: -40, ly: 0 },
      { name: 'C', lx: 20, ly: -40 },
      { name: 'E', lx: 20, ly: 40 },
    ],
    defaultParams: { beta: 150, earlyVoltage: 100 },
  },
  mosfet_n: {
    type: 'mosfet_n',
    name: 'N-Channel MOSFET',
    shortName: 'NMOS',
    category: 'Semiconductors & Tubes',
    prefix: 'M',
    description: 'Enhancement N-MOSFET (Shichman-Hodges)',
    terminals: [
      { name: 'G', lx: -40, ly: 0 },
      { name: 'D', lx: 20, ly: -40 },
      { name: 'S', lx: 20, ly: 40 },
    ],
    defaultParams: { vth: 2.0, kp: 0.05, lambda: 0.02 },
  },
  mosfet_p: {
    type: 'mosfet_p',
    name: 'P-Channel MOSFET',
    shortName: 'PMOS',
    category: 'Semiconductors & Tubes',
    prefix: 'M',
    description: 'Enhancement P-MOSFET (Shichman-Hodges)',
    terminals: [
      { name: 'G', lx: -40, ly: 0 },
      { name: 'D', lx: 20, ly: -40 },
      { name: 'S', lx: 20, ly: 40 },
    ],
    defaultParams: { vth: -2.0, kp: 0.05, lambda: 0.02 },
  },
  triode: {
    type: 'triode',
    name: 'Vacuum Triode Tube',
    shortName: 'TUBE',
    category: 'Semiconductors & Tubes',
    prefix: 'V',
    description: 'Thermionic triode valve (Koren model, e.g. 12AX7)',
    terminals: [
      { name: 'G', lx: -40, ly: 0 },
      { name: 'P', lx: 0, ly: -40 },
      { name: 'K', lx: 0, ly: 40 },
    ],
    defaultParams: {
      tubeModel: '12AX7',
      mu: 100,
      korenKp: 600,
      korenKvb: 300,
      korenKg1: 1060,
      korenEx: 1.4,
    },
  },
  pentode: {
    type: 'pentode',
    name: 'Vacuum Pentode Tube',
    shortName: 'PENT',
    category: 'Semiconductors & Tubes',
    prefix: 'V',
    description: 'Thermionic pentode / beam power tube (Koren model, e.g. EL34, 6L6, EL84)',
    terminals: [
      { name: 'G1', lx: -40, ly: 0 },
      { name: 'G2', lx: 40, ly: 0 },
      { name: 'P', lx: 0, ly: -40 },
      { name: 'K', lx: 0, ly: 40 },
    ],
    defaultParams: {
      tubeModel: 'EL34',
      mu: 11,
      korenKp: 60,
      korenKvb: 24,
      korenKg1: 650,
      korenKg2: 2700,
      korenEx: 1.35,
    },
  },
  opamp: {
    type: 'opamp',
    name: 'Generic Op-Amp',
    shortName: 'OPAMP',
    category: 'Semiconductors & Tubes',
    prefix: 'U',
    description: 'Idealized operational amplifier with configurable gain and supply rails',
    terminals: [
      { name: 'IN+', lx: -40, ly: -20 },
      { name: 'IN-', lx: -40, ly: 20 },
      { name: 'OUT', lx: 40, ly: 0 },
    ],
    defaultParams: {
      openLoopGain: 1e5,
      railPos: 15,
      railNeg: -15,
      outputResistance: 50,
      inputImpedance: 1e7,
    },
  },
  led: {
    type: 'led',
    name: 'LED',
    shortName: 'LED',
    category: 'Loads & Controls',
    prefix: 'D',
    description: 'Light-emitting diode with live optical brightness',
    terminals: [
      { name: 'A', lx: -40, ly: 0 },
      { name: 'K', lx: 40, ly: 0 },
    ],
    defaultParams: { ledColor: 'red', forwardDrop: 1.9 },
  },
  bulb: {
    type: 'bulb',
    name: 'Incandescent Bulb',
    shortName: 'LAMP',
    category: 'Loads & Controls',
    prefix: 'LMP',
    description: 'Thermal filament lamp with warm glow',
    terminals: [
      { name: '1', lx: -40, ly: 0 },
      { name: '2', lx: 40, ly: 0 },
    ],
    defaultParams: { nominalVoltage: 6, nominalPower: 3 },
  },
  speaker: {
    type: 'speaker',
    name: 'Speaker',
    shortName: 'SPKR',
    category: 'Loads & Controls',
    prefix: 'LS',
    description: 'Electro-acoustic driver with live diaphragm & audio output',
    terminals: [
      { name: '+', lx: -40, ly: 0 },
      { name: '-', lx: 40, ly: 0 },
    ],
    defaultParams: { impedance: 8, inductance: 0.5e-3 },
  },
  switch: {
    type: 'switch',
    name: 'SPST Switch',
    shortName: 'SW',
    category: 'Loads & Controls',
    prefix: 'S',
    description: 'Click on canvas to toggle open or closed',
    terminals: [
      { name: '1', lx: -40, ly: 0 },
      { name: '2', lx: 40, ly: 0 },
    ],
    defaultParams: { closed: true },
  },
  push_button: {
    type: 'push_button',
    name: 'Momentary Button',
    shortName: 'BTN',
    category: 'Loads & Controls',
    prefix: 'SW',
    description: 'Hold on canvas to momentarily trigger flip-flops or pulses (NO or NC)',
    terminals: [
      { name: '1', lx: -40, ly: 0 },
      { name: '2', lx: 40, ly: 0 },
    ],
    defaultParams: { closed: false, normallyClosed: false },
  },
};

export const COMPONENT_CATEGORIES: ComponentCategory[] = [
  'Sources & Ground',
  'Passive Elements',
  'Semiconductors & Tubes',
  'Loads & Controls',
];

export function getComponentTerminals(comp: CircuitComponent): Array<{ name: string; x: number; y: number }> {
  const def = COMPONENT_CATALOG[comp.type];
  return def.terminals.map((t) => {
    let lx = comp.flipX ? -t.lx : t.lx;
    let ly = t.ly;
    let rx = lx;
    let ry = ly;
    switch (comp.rotation) {
      case 90:
        rx = -ly;
        ry = lx;
        break;
      case 180:
        rx = -lx;
        ry = -ly;
        break;
      case 270:
        rx = ly;
        ry = -lx;
        break;
      default:
        break;
    }
    return {
      name: t.name,
      x: comp.x + rx,
      y: comp.y + ry,
    };
  });
}

export function nextComponentLabel(type: ComponentType, existing: CircuitComponent[]): string {
  const prefix = COMPONENT_CATALOG[type].prefix;
  let maxNum = 0;
  const re = new RegExp(`^${prefix}(\\d+)$`);
  for (const c of existing) {
    const m = c.label.match(re);
    if (m) {
      maxNum = Math.max(maxNum, parseInt(m[1], 10));
    }
  }
  return `${prefix}${maxNum + 1}`;
}
