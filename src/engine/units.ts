const SI_PREFIXES: Array<{ exp: number; symbol: string; factor: number }> = [
  { exp: 9, symbol: 'G', factor: 1e9 },
  { exp: 6, symbol: 'M', factor: 1e6 },
  { exp: 3, symbol: 'k', factor: 1e3 },
  { exp: 0, symbol: '', factor: 1 },
  { exp: -3, symbol: 'm', factor: 1e-3 },
  { exp: -6, symbol: 'μ', factor: 1e-6 },
  { exp: -9, symbol: 'n', factor: 1e-9 },
  { exp: -12, symbol: 'p', factor: 1e-12 },
];

export function formatEng(value: number, unit: string, decimals = 2): string {
  if (!Number.isFinite(value)) return `— ${unit}`;
  const abs = Math.abs(value);
  if (abs < 1e-15) {
    return `0.00 ${unit}`.trim();
  }
  for (const prefix of SI_PREFIXES) {
    if (abs >= prefix.factor * 0.9999) {
      const scaled = value / prefix.factor;
      const d = Math.abs(scaled) >= 100 ? Math.max(0, decimals - 1) : decimals;
      return `${scaled.toFixed(d)} ${prefix.symbol}${unit}`.trim();
    }
  }
  const scaled = value / 1e-12;
  return `${scaled.toFixed(decimals)} p${unit}`.trim();
}

export function formatVoltage(v: number): string {
  if (!Number.isFinite(v)) return '— V';
  if (Math.abs(v) < 1e-4) return '0.00 mV';
  return formatEng(v, 'V', 2);
}

export function formatCurrent(a: number): string {
  if (!Number.isFinite(a)) return '— A';
  if (Math.abs(a) < 1e-7) return '0.00 μA';
  return formatEng(a, 'A', 2);
}

export function formatPower(w: number): string {
  if (!Number.isFinite(w)) return '— W';
  if (Math.abs(w) < 1e-7) return '0.00 μW';
  return formatEng(w, 'W', 2);
}

export function formatTime(s: number): string {
  if (!Number.isFinite(s)) return '0.00 s';
  if (s === 0) return '0.00 ms';
  return formatEng(s, 's', 2);
}

export function parseEngInput(raw: string): number | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const match = trimmed.match(/^([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)\s*([a-zA-ZμΩ]*)$/);
  if (!match) return null;
  const num = parseFloat(match[1]);
  if (!Number.isFinite(num)) return null;
  const suffix = match[2];
  if (!suffix) return num;
  const lead = suffix[0];
  switch (lead) {
    case 'G':
      return num * 1e9;
    case 'M':
      return num * 1e6;
    case 'k':
    case 'K':
      return num * 1e3;
    case 'm':
      return num * 1e-3;
    case 'u':
    case 'U':
    case 'μ':
      return num * 1e-6;
    case 'n':
      return num * 1e-9;
    case 'p':
      return num * 1e-12;
    default:
      return num;
  }
}

export const PROBE_COLORS = [
  '#06B6D4', // Cyan
  '#F59E0B', // Amber
  '#10B981', // Emerald
  '#F43F5E', // Rose
  '#8B5CF6', // Violet
  '#3B82F6', // Cobalt
];
