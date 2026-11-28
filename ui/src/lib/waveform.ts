// Numbers for the waveform view: times, frequencies, counts and the ruler's
// ticks, and the channels' colors. It has no imports, so its tests run in Node.

/** The wires' colors, in the resistor code's order, as PulseView and the probe leads have them: black is grey here, to show on dark. */
export const CHANNEL_COLORS = [
  "#94a3b8", // black
  "#b4693c", // brown
  "#ef4444", // red
  "#f97316", // orange
  "#eab308", // yellow
  "#22c55e", // green
  "#3b82f6", // blue
  "#a855f7", // violet
  "#9ca3af", // grey
  "#e5e7eb", // white
];

/** The same wires on a light background, where grey, yellow and white need to be darker to show. */
export const CHANNEL_COLORS_LIGHT = [
  "#475569", // black
  "#9a5730", // brown
  "#dc2626", // red
  "#ea580c", // orange
  "#ca8a04", // yellow
  "#16a34a", // green
  "#2563eb", // blue
  "#9333ea", // violet
  "#6b7280", // grey
  "#a8a29e", // white
];

/** A number with at most four significant digits and no trailing zeros. */
function short(value: number): string {
  return String(Number(value.toPrecision(4)));
}

const TIME_UNITS: [number, string][] = [
  [1, "s"],
  [1e-3, "ms"],
  [1e-6, "µs"],
  [1e-9, "ns"],
  [1e-12, "ps"],
];

/** A time in the unit that reads best: "12.5 µs", "1 ms", "0 s". */
export function formatTime(seconds: number): string {
  if (seconds === 0 || !Number.isFinite(seconds)) return "0 s";
  const size = Math.abs(seconds);
  for (const [unit, name] of TIME_UNITS) {
    if (size >= unit * 0.99995) return `${short(seconds / unit)} ${name}`;
  }
  return `${short(seconds / 1e-12)} ps`;
}

/**
 * A point in time with as many digits as `step` needs to tell it from the next
 * one: "2.0832 s" for ticks 200 µs apart, where formatTime would say "2.083 s".
 */
export function formatTick(seconds: number, step: number): string {
  if (seconds === 0 || !Number.isFinite(seconds)) return "0 s";
  const size = Math.abs(seconds);
  const [unit, name] = TIME_UNITS.find(([unit]) => size >= unit * 0.99995) ?? [1e-12, "ps"];
  const decimals = Math.min(9, Math.max(0, Math.ceil(-Math.log10(step / unit) - 1e-9)));
  return `${(seconds / unit).toFixed(decimals)} ${name}`;
}

const FREQUENCY_UNITS: [number, string][] = [
  [1e9, "GHz"],
  [1e6, "MHz"],
  [1e3, "kHz"],
  [1, "Hz"],
];

/** A frequency or a sample rate: "24 MHz", "1.5 kHz", "0.5 Hz". */
export function formatFrequency(hz: number): string {
  if (!Number.isFinite(hz) || hz <= 0) return "0 Hz";
  for (const [unit, name] of FREQUENCY_UNITS) {
    if (hz >= unit * 0.99995) return `${short(hz / unit)} ${name}`;
  }
  return `${short(hz)} Hz`;
}

/** A count with thousands marked: "100,000,000". */
export function formatCount(count: number): string {
  return Math.round(count).toLocaleString("en-US");
}

/** The ruler's step: 1, 2 or 5 times a power of ten, so ticks are at least `minPixels` apart. */
export function tickStep(secondsPerPixel: number, minPixels = 90): number {
  const least = secondsPerPixel * minPixels;
  if (!(least > 0) || !Number.isFinite(least)) return 1;
  const power = 10 ** Math.floor(Math.log10(least));
  for (const factor of [1, 2, 5, 10]) {
    if (power * factor >= least) return power * factor;
  }
  return power * 10;
}

/** The ticks of `step` from `from` to `to` seconds, both ends kept. */
export function ticks(from: number, to: number, step: number): number[] {
  const out: number[] = [];
  const first = Math.ceil(from / step - 1e-9);
  for (let index = first; index * step <= to + step * 1e-9 && out.length < 1000; index++) {
    // Rounded, so 0.30000000000000004 is 0.3.
    out.push(Number((index * step).toPrecision(12)));
  }
  return out;
}
