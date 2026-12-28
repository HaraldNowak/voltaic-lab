import React from 'react';
import {
  CircuitComponent,
  ComponentTelemetry,
  ComponentType,
  LedColor,
} from '../types/circuit';
import { formatEng } from '../engine/units';

interface SymbolProps {
  component: CircuitComponent;
  telemetry?: ComponentTelemetry;
  selected?: boolean;
  hovered?: boolean;
  showLabels?: boolean;
  onToggleSwitch?: (id: string) => void;
  canTriggerPushButton?: boolean;
}

const LED_HEX: Record<LedColor, string> = {
  red: '#EF4444',
  amber: '#F59E0B',
  green: '#10B981',
  blue: '#3B82F6',
  white: '#F8FAFC',
};

export function getComponentValueText(comp: CircuitComponent): string {
  const p = comp.params;
  switch (comp.type) {
    case 'dc_source':
      return `${(p.voltage ?? 9).toFixed(1)}V`;
    case 'ac_source':
      if (p.waveform === 'sweep') {
        return `${(p.voltage ?? 5).toFixed(1)}V · ${formatEng(p.sweepStartHz ?? 20, 'Hz', 0)}–${formatEng(p.sweepStopHz ?? 20000, 'Hz', 0)}`;
      }
      if (p.waveform === 'sweet_child') {
        return `${(p.voltage ?? 5).toFixed(1)}V · Sweet Child`;
      }
      return `${(p.voltage ?? 5).toFixed(1)}V · ${formatEng(p.frequency ?? 60, 'Hz', 0)}`;
    case 'resistor':
      return formatEng(p.resistance ?? 1000, 'Ω', 1);
    case 'potentiometer':
      return `${formatEng(p.resistance ?? 10000, 'Ω', 0)} (${Math.round((p.wiper ?? 0.5) * 100)}%)`;
    case 'capacitor':
      return formatEng(p.capacitance ?? 10e-6, 'F', 1);
    case 'inductor':
      return formatEng(p.inductance ?? 10e-3, 'H', 1);
    case 'transformer':
      return `1:${(p.turnsRatio ?? 0.5).toFixed(2)}`;
    case 'triode':
      return p.tubeModel && p.tubeModel !== 'custom' ? p.tubeModel : `μ=${p.mu ?? 100}`;
    case 'pentode':
      return p.tubeModel && p.tubeModel !== 'custom' ? p.tubeModel : `PENT μ=${p.mu ?? 11}`;
    case 'bjt_npn':
      return `NPN β=${p.beta ?? 150}`;
    case 'bjt_pnp':
      return `PNP β=${p.beta ?? 150}`;
    case 'mosfet_n':
      return `NMOS`;
    case 'mosfet_p':
      return `PMOS`;
    case 'opamp': {
      const aol = p.openLoopGain ?? 1e5;
      const aolStr = aol >= 1e6 ? `${+(aol / 1e6).toFixed(1)}M` : aol >= 1e3 ? `${+(aol / 1e3).toFixed(0)}k` : `${Math.round(aol)}`;
      const rp = p.railPos ?? 15;
      const rn = p.railNeg ?? -15;
      const railStr = rp === -rn ? `±${rp}V` : `${rn}..+${rp}V`;
      return `A=${aolStr} ${railStr}`;
    }
    case 'led':
      return `${(p.ledColor ?? 'red').toUpperCase()}`;
    case 'bulb':
      return `${p.nominalVoltage ?? 6}V/${p.nominalPower ?? 3}W`;
    case 'speaker':
      return `${p.impedance ?? 8}Ω`;
    case 'switch':
      return p.closed ? 'CLOSED' : 'OPEN';
    case 'push_button': {
      const nc = Boolean(p.normallyClosed);
      const closed = p.closed ?? nc;
      const pressed = closed !== nc;
      if (pressed) return nc ? 'NC · OPEN' : 'NO · ON';
      return nc ? 'NC' : 'NO';
    }
    default:
      return '';
  }
}

export const SchematicSymbolBody: React.FC<{
  type: ComponentType;
  params?: CircuitComponent['params'];
  telemetry?: ComponentTelemetry;
  strokeColor?: string;
}> = ({ type, params = {}, telemetry, strokeColor = 'currentColor' }) => {
  const glow = telemetry?.glowIntensity ?? 0;

  switch (type) {
    case 'ground':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={0} y1={0} x2={0} y2={12} />
          <line x1={-14} y1={12} x2={14} y2={12} />
          <line x1={-9} y1={17} x2={9} y2={17} />
          <line x1={-4} y1={22} x2={4} y2={22} />
        </g>
      );

    case 'dc_source':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-16} y2={0} />
          <line x1={16} y1={0} x2={40} y2={0} />
          <circle cx={0} cy={0} r={16} className="fill-white/5 dark:fill-slate-900/70" />
          {/* + and - inside circle */}
          <line x1={-9} y1={0} x2={-3} y2={0} />
          <line x1={-6} y1={-3} x2={-6} y2={3} />
          <line x1={4} y1={0} x2={10} y2={0} />
        </g>
      );

    case 'ac_source':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-16} y2={0} />
          <line x1={16} y1={0} x2={40} y2={0} />
          <circle cx={0} cy={0} r={16} className="fill-white/5 dark:fill-slate-900/70" />
          <path d="M -9 0 Q -4.5 -8 0 0 T 9 0" strokeWidth={1.6} />
          <circle cx={-12} cy={-12} r={1.5} fill={strokeColor} stroke="none" />
        </g>
      );

    case 'resistor':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-20} y2={0} />
          <polyline points="-20,0 -16,-7 -10,7 -4,-7 2,7 8,-7 14,7 20,0" />
          <line x1={20} y1={0} x2={40} y2={0} />
        </g>
      );

    case 'potentiometer': {
      const wPos = -16 + 32 * Math.max(0.05, Math.min(0.95, params.wiper ?? 0.5));
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinejoin="round" strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-20} y2={0} />
          <polyline points="-20,0 -16,-7 -10,7 -4,-7 2,7 8,-7 14,7 20,0" />
          <line x1={20} y1={0} x2={40} y2={0} />
          {/* Wiper lead from (0, -40) to wiper position */}
          <polyline points={`0,-40 0,-22 ${wPos},-22 ${wPos},-9`} />
          <polygon points={`${wPos},-8 ${wPos - 3.5},-14 ${wPos + 3.5},-14`} fill={strokeColor} stroke="none" />
        </g>
      );
    }

    case 'capacitor':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-4} y2={0} />
          <line x1={-4} y1={-13} x2={-4} y2={13} strokeWidth={2.2} />
          <line x1={4} y1={-13} x2={4} y2={13} strokeWidth={2.2} />
          <line x1={4} y1={0} x2={40} y2={0} />
        </g>
      );

    case 'inductor':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-24} y2={0} />
          <path d="M -24 0 A 6 6 0 0 1 -12 0 A 6 6 0 0 1 0 0 A 6 6 0 0 1 12 0 A 6 6 0 0 1 24 0" />
          <line x1={24} y1={0} x2={40} y2={0} />
        </g>
      );

    case 'transformer':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          {/* Primary leads & coil */}
          <line x1={-40} y1={-20} x2={-16} y2={-20} />
          <line x1={-40} y1={20} x2={-16} y2={20} />
          <path d="M -16 -20 A 5 5 0 0 1 -16 -10 A 5 5 0 0 1 -16 0 A 5 5 0 0 1 -16 10 A 5 5 0 0 1 -16 20" />
          {/* Core bars */}
          <line x1={-3} y1={-22} x2={-3} y2={22} strokeWidth={1.6} />
          <line x1={3} y1={-22} x2={3} y2={22} strokeWidth={1.6} />
          {/* Secondary coil & leads */}
          <path d="M 16 -20 A 5 5 0 0 0 16 -10 A 5 5 0 0 0 16 0 A 5 5 0 0 0 16 10 A 5 5 0 0 0 16 20" />
          <line x1={16} y1={-20} x2={40} y2={-20} />
          <line x1={16} y1={20} x2={40} y2={20} />
          {/* Polarity dots */}
          <circle cx={-23} cy={-14} r={2} fill={strokeColor} stroke="none" />
          <circle cx={23} cy={-14} r={2} fill={strokeColor} stroke="none" />
        </g>
      );

    case 'diode':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <line x1={-40} y1={0} x2={-9} y2={0} />
          <polygon points="-9,-10 -9,10 9,0" fill="none" />
          <line x1={9} y1={-11} x2={9} y2={11} strokeWidth={2.2} />
          <line x1={9} y1={0} x2={40} y2={0} />
        </g>
      );

    case 'led': {
      const hex = LED_HEX[params.ledColor ?? 'red'];
      const alpha = Math.min(0.95, glow * 0.85);
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          {glow > 0.03 && (
            <circle
              cx={0}
              cy={0}
              r={18 + Math.min(10, glow * 8)}
              fill={hex}
              opacity={alpha * 0.45}
              stroke="none"
            />
          )}
          <line x1={-40} y1={0} x2={-9} y2={0} />
          <polygon
            points="-9,-10 -9,10 9,0"
            fill={glow > 0.05 ? hex : 'none'}
            fillOpacity={Math.min(0.9, 0.15 + glow * 0.8)}
          />
          <line x1={9} y1={-11} x2={9} y2={11} strokeWidth={2.2} />
          <line x1={9} y1={0} x2={40} y2={0} />
          {/* Optical emission rays */}
          <line x1={-2} y1={-13} x2={5} y2={-20} stroke={glow > 0.1 ? hex : strokeColor} strokeWidth={1.4} />
          <polygon points="6,-21 1,-19 4,-16" fill={glow > 0.1 ? hex : strokeColor} stroke="none" />
          <line x1={5} y1={-10} x2={12} y2={-17} stroke={glow > 0.1 ? hex : strokeColor} strokeWidth={1.4} />
          <polygon points="13,-18 8,-16 11,-13" fill={glow > 0.1 ? hex : strokeColor} stroke="none" />
        </g>
      );
    }

    case 'bulb': {
      const lit = Math.min(1.2, glow);
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          {lit > 0.03 && (
            <circle
              cx={0}
              cy={0}
              r={20 + lit * 8}
              fill="#FBBF24"
              opacity={Math.min(0.5, lit * 0.4)}
              stroke="none"
            />
          )}
          <line x1={-40} y1={0} x2={-16} y2={0} />
          <line x1={16} y1={0} x2={40} y2={0} />
          <circle
            cx={0}
            cy={0}
            r={16}
            fill={lit > 0.05 ? '#FDE68A' : 'none'}
            fillOpacity={Math.min(0.75, lit * 0.65)}
          />
          {/* Filament arc */}
          <path
            d="M -14 0 L -7 0 Q -4 -9 0 0 Q 4 -9 7 0 L 14 0"
            stroke={lit > 0.15 ? '#F59E0B' : strokeColor}
            strokeWidth={lit > 0.15 ? 2.2 : 1.5}
          />
        </g>
      );
    }

    case 'speaker': {
      const exc = (telemetry?.coneExcursion ?? 0) * 3.5;
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <line x1={-40} y1={0} x2={-14} y2={0} />
          <line x1={40} y1={0} x2={14} y2={0} />
          {/* Voice coil / magnet frame */}
          <rect x={-14} y={-8} width={10} height={16} rx={1} />
          {/* Cone */}
          <polygon points={`-4,-8 10,-19 10,19 -4,8`} className="fill-slate-400/10" />
          {/* Sound wave pulses when driven */}
          {Math.abs(exc) > 0.08 && (
            <g stroke="#06B6D4" strokeWidth={1.4} opacity={Math.min(0.95, Math.abs(exc) * 0.4 + 0.3)}>
              <path d={`M ${15 + exc * 0.5} -8 Q ${19 + exc} 0 ${15 + exc * 0.5} 8`} />
              <path d={`M ${20 + exc * 0.8} -13 Q ${26 + exc * 1.4} 0 ${20 + exc * 0.8} 13`} />
            </g>
          )}
        </g>
      );
    }

    case 'switch': {
      const closed = params.closed ?? true;
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-15} y2={0} />
          <line x1={15} y1={0} x2={40} y2={0} />
          <circle cx={-15} cy={0} r={2.5} fill={strokeColor} />
          <circle cx={15} cy={0} r={2.5} fill={strokeColor} />
          <line
            x1={-13}
            y1={0}
            x2={closed ? 14 : 11}
            y2={closed ? 0 : -14}
            strokeWidth={2.2}
          />
        </g>
      );
    }

    case 'push_button': {
      const nc = Boolean(params.normallyClosed);
      const closed = params.closed ?? nc;
      const pressed = closed !== nc;
      // Bridge sits above contacts (NO) or just under contacts (NC) and drops down when pressed
      const bridgeY = nc ? (pressed ? 9 : 2.5) : pressed ? -2 : -9;
      const capY = pressed ? -12 : -18;
      const accent = pressed ? '#06b6d4' : strokeColor;
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" fill="none">
          <line x1={-40} y1={0} x2={-15} y2={0} />
          <line x1={15} y1={0} x2={40} y2={0} />
          <circle cx={-15} cy={0} r={2.5} fill={pressed ? '#06b6d4' : strokeColor} stroke={accent} />
          <circle cx={15} cy={0} r={2.5} fill={pressed ? '#06b6d4' : strokeColor} stroke={accent} />
          {pressed && (
            <circle cx={0} cy={-4} r={14} fill="rgba(6, 182, 212, 0.14)" stroke="none" />
          )}
          {/* Movable contact bridge */}
          <line x1={-16} y1={bridgeY} x2={16} y2={bridgeY} stroke={accent} strokeWidth={2.3} />
          {/* Vertical plunger stem */}
          <line x1={0} y1={bridgeY} x2={0} y2={capY} stroke={accent} strokeWidth={1.7} />
          {/* Pushbutton top cap */}
          <line x1={-9} y1={capY} x2={9} y2={capY} stroke={accent} strokeWidth={2.6} />
        </g>
      );
    }

    case 'bjt_npn':
    case 'bjt_pnp': {
      const isNpn = type === 'bjt_npn';
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <circle cx={4} cy={0} r={20} strokeWidth={1.3} opacity={0.55} />
          {/* Base lead & bar */}
          <line x1={-40} y1={0} x2={-4} y2={0} />
          <line x1={-4} y1={-12} x2={-4} y2={12} strokeWidth={2.5} />
          {/* Collector lead */}
          <polyline points="-4,-5 20,-20 20,-40" />
          {/* Emitter lead */}
          <polyline points="-4,5 20,20 20,40" />
          {/* Emitter arrow */}
          {isNpn ? (
            <polygon points="15,17 10,9 5,15" fill={strokeColor} stroke="none" />
          ) : (
            <polygon points="-1,7 4,15 9,9" fill={strokeColor} stroke="none" />
          )}
        </g>
      );
    }

    case 'mosfet_n':
    case 'mosfet_p': {
      const isN = type === 'mosfet_n';
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          <circle cx={4} cy={0} r={20} strokeWidth={1.3} opacity={0.55} />
          {/* Gate */}
          <line x1={-40} y1={0} x2={-8} y2={0} />
          <line x1={-8} y1={-13} x2={-8} y2={13} strokeWidth={2} />
          {/* Broken enhancement channel segments */}
          <line x1={-2} y1={-13} x2={-2} y2={-6} strokeWidth={2.2} />
          <line x1={-2} y1={-3.5} x2={-2} y2={3.5} strokeWidth={2.2} />
          <line x1={-2} y1={6} x2={-2} y2={13} strokeWidth={2.2} />
          {/* Drain */}
          <polyline points="-2,-10 20,-10 20,-40" />
          {/* Source + substrate tie */}
          <polyline points="-2,10 20,10 20,40" />
          <polyline points="-2,0 10,0 10,10" strokeWidth={1.4} />
          {/* Substrate arrow */}
          {isN ? (
            <polygon points="-1,0 5,-3.5 5,3.5" fill={strokeColor} stroke="none" />
          ) : (
            <polygon points="7,0 1,-3.5 1,3.5" fill={strokeColor} stroke="none" />
          )}
        </g>
      );
    }

    case 'triode': {
      const heaterGlow = glow > 0.05 ? Math.min(1, glow) : 0.2;
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          {/* Warm vacuum filament aura */}
          <circle
            cx={0}
            cy={0}
            r={22}
            fill="#F97316"
            opacity={heaterGlow * 0.22}
            stroke="none"
          />
          {/* Glass tube envelope */}
          <circle cx={0} cy={0} r={22} strokeWidth={1.6} />
          {/* Plate (Anode) */}
          <line x1={0} y1={-40} x2={0} y2={-11} />
          <line x1={-11} y1={-11} x2={11} y2={-11} strokeWidth={2.4} />
          {/* Control Grid (dashed) */}
          <line x1={-40} y1={0} x2={-13} y2={0} />
          <line x1={-11} y1={0} x2={-5} y2={0} strokeWidth={2} />
          <line x1={-2} y1={0} x2={4} y2={0} strokeWidth={2} />
          <line x1={7} y1={0} x2={13} y2={0} strokeWidth={2} />
          {/* Cathode + heater glow */}
          <polyline points="-9,12 -6,9 6,9 9,12" strokeWidth={2} />
          <line x1={0} y1={9} x2={0} y2={40} />
          {/* Subtle orange heater filament dot */}
          <path
            d="M -5 16 Q 0 11 5 16"
            stroke="#FB923C"
            strokeWidth={1.6}
            opacity={0.45 + heaterGlow * 0.55}
          />
        </g>
      );
    }
    case 'pentode': {
      const heaterGlow = glow > 0.05 ? Math.min(1, glow) : 0.2;
      return (
        <g stroke={strokeColor} strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round" fill="none">
          {/* Warm vacuum filament aura */}
          <circle
            cx={0}
            cy={0}
            r={22}
            fill="#F97316"
            opacity={heaterGlow * 0.24}
            stroke="none"
          />
          {/* Glass tube envelope */}
          <circle cx={0} cy={0} r={22} strokeWidth={1.6} />
          {/* Plate (Anode) */}
          <line x1={0} y1={-40} x2={0} y2={-13} />
          <line x1={-10} y1={-13} x2={10} y2={-13} strokeWidth={2.4} />
          {/* Suppressor Grid G3 (dashed, tied internally to Cathode) */}
          <line x1={-10} y1={-7} x2={-5} y2={-7} strokeWidth={1.5} />
          <line x1={-2.5} y1={-7} x2={2.5} y2={-7} strokeWidth={1.5} />
          <line x1={5} y1={-7} x2={10} y2={-7} strokeWidth={1.5} />
          <polyline points="10,-7 14,-7 14,11 9,11" strokeWidth={1.2} />
          {/* Screen Grid G2 (dashed, right terminal) */}
          <line x1={40} y1={0} x2={11} y2={0} />
          <line x1={11} y1={0} x2={11} y2={-1} />
          <line x1={-10} y1={-1} x2={-5} y2={-1} strokeWidth={1.6} />
          <line x1={-2.5} y1={-1} x2={2.5} y2={-1} strokeWidth={1.6} />
          <line x1={5} y1={-1} x2={11} y2={-1} strokeWidth={1.6} />
          {/* Control Grid G1 (dashed, left terminal) */}
          <line x1={-40} y1={0} x2={-12} y2={0} />
          <line x1={-12} y1={0} x2={-12} y2={5} />
          <line x1={-12} y1={5} x2={-5} y2={5} strokeWidth={1.9} />
          <line x1={-2.5} y1={5} x2={2.5} y2={5} strokeWidth={1.9} />
          <line x1={5} y1={5} x2={10} y2={5} strokeWidth={1.9} />
          {/* Cathode + heater filament */}
          <polyline points="-9,13 -6,10 6,10 9,13" strokeWidth={2} />
          <line x1={0} y1={10} x2={0} y2={40} />
          <path
            d="M -5 17 Q 0 12 5 17"
            stroke="#FB923C"
            strokeWidth={1.6}
            opacity={0.45 + heaterGlow * 0.55}
          />
        </g>
      );
    }
    case 'opamp':
      return (
        <g stroke={strokeColor} strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" fill="none">
          {/* Input leads: IN+ top (-40,-20), IN- bottom (-40,20) */}
          <line x1={-40} y1={-20} x2={-20} y2={-20} />
          <line x1={-40} y1={20} x2={-20} y2={20} />
          {/* Output lead: OUT right (40,0) */}
          <line x1={24} y1={0} x2={40} y2={0} />
          {/* Triangle body */}
          <polygon
            points="-20,-30 -20,30 24,0"
            className="fill-white/5 dark:fill-slate-900/70"
          />
          {/* Non-inverting (+) mark */}
          <line x1={-15} y1={-14} x2={-8} y2={-14} strokeWidth={1.5} />
          <line x1={-11.5} y1={-17.5} x2={-11.5} y2={-10.5} strokeWidth={1.5} />
          {/* Inverting (-) mark */}
          <line x1={-15} y1={14} x2={-8} y2={14} strokeWidth={1.5} />
        </g>
      );
  }
};

export const SchematicSymbol: React.FC<SymbolProps> = ({
  component,
  telemetry,
  selected,
  hovered,
  showLabels = true,
  onToggleSwitch,
  canTriggerPushButton,
}) => {
  const { x, y, rotation, flipX, type, label, params } = component;
  const transform = `translate(${x}, ${y}) rotate(${rotation}) ${flipX ? 'scale(-1, 1)' : ''}`;
  const valueText = getComponentValueText(component);

  // Position label nicely above/beside component without rotating text upside down
  const isVertical = rotation === 90 || rotation === 270;
  const labelX = isVertical ? 26 : 0;
  const labelY = isVertical ? -4 : -26;
  const anchor = isVertical ? 'start' : 'middle';

  return (
    <g
      className="select-none"
      onClick={
        type === 'switch' && onToggleSwitch
          ? (e) => {
              if (e.detail === 1 && !e.shiftKey) {
                // Only toggle if user clicks switch body when interacting
              }
            }
          : undefined
      }
    >
      {/* Selection / Hover halo */}
      {(selected || hovered) && (
        <g transform={`translate(${x}, ${y})`}>
          <rect
            x={-44}
            y={-44}
            width={88}
            height={88}
            rx={8}
            className={
              selected
                ? 'fill-cyan-500/10 stroke-cyan-400'
                : 'fill-slate-400/5 stroke-slate-400/40'
            }
            strokeWidth={selected ? 1.5 : 1}
            strokeDasharray={selected ? undefined : '4 3'}
          />
        </g>
      )}

      {/* Main rotated symbol */}
      <g
        transform={transform}
        className={
          selected
            ? 'text-cyan-400'
            : telemetry?.overloaded
            ? 'text-rose-500'
            : 'text-slate-800 dark:text-slate-100'
        }
      >
        {/* Invisible wider hit target for easy dragging/clicking */}
        <rect x={-36} y={-24} width={72} height={48} fill="transparent" />
        <SchematicSymbolBody type={type} params={params} telemetry={telemetry} />
        {type === 'switch' && onToggleSwitch && (
          <circle
            cx={0}
            cy={-4}
            r={16}
            fill="transparent"
            className="cursor-pointer"
            onDoubleClick={(e) => {
              e.stopPropagation();
              onToggleSwitch(component.id);
            }}
          />
        )}
        {type === 'push_button' && canTriggerPushButton && (
          <circle cx={0} cy={-6} r={16} fill="transparent" className="cursor-pointer" />
        )}
      </g>

      {/* Crisp upright component label & value */}
      {showLabels && type !== 'ground' && (
        <g transform={`translate(${x + labelX}, ${y + labelY})`} pointerEvents="none">
          <text
            textAnchor={anchor}
            className="fill-slate-800 dark:fill-slate-200 text-[11px] font-semibold"
            y={0}
          >
            {label}
          </text>
          {valueText && (
            <text
              textAnchor={anchor}
              className="fill-slate-500 dark:fill-slate-400 font-mono text-[10px]"
              y={12}
            >
              {valueText}
            </text>
          )}
          {telemetry?.overloaded && (
            <text
              textAnchor={anchor}
              className="fill-rose-500 font-mono text-[9px] font-semibold"
              y={23}
            >
              ▲ OVERLOAD
            </text>
          )}
        </g>
      )}
    </g>
  );
};
