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

/** A channel's number at the start of its name, "D3" in "D3", "3", "ch3" or "D3 clock", and what follows it. */
const NUMBERED = /^\s*(D|CH|A)?(\d+)(?=$|[\s_:.-])[\s_:.-]*/i;

/** A channel's number as it is shown: from its name where the name starts with one, else `D` and its place, counted from 0. */
export function channelNumber(name: string, index: number): string {
  const found = NUMBERED.exec(name);
  if (!found) return `D${index}`;
  return `${found[1] ? found[1].toUpperCase() : "D"}${found[2]}`;
}

/**
 * A channel as it is shown: its number, then the name it was given, or else the
 * one it came with: "D1 UART TX", or "D1" alone for a channel with no name of its own.
 */
export function channelLabel(name: string, index: number, given = ""): string {
  const number = channelNumber(name, index);
  const found = NUMBERED.exec(name);
  const own = given.trim() || (found ? name.slice(found[0].length) : name).trim();
  return own ? `${number} ${own}` : number;
}

/**
 * An analog value in its unit, with the prefix that reads best: "3.3 V", "-12.5 mV", "250 µV". A value with no
 * unit has no prefix: "1234.5".
 */
export function formatValue(value: number, unit: string): string {
  if (!Number.isFinite(value)) return "-";
  // Less than a nano is what is left of adding floats up, such as the mean of a sine: zero.
  if (Math.abs(value) < 1e-9) value = 0;
  if (!unit) return String(Number(value.toPrecision(5)));
  const size = Math.abs(value);
  const [scale, prefix] = size === 0 || size >= 1 ? [1, ""] : size >= 1e-3 ? [1e3, "m"] : size >= 1e-6 ? [1e6, "µ"] : [1e9, "n"];
  return `${short(value * scale)} ${prefix}${unit}`;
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

/** Something found between two samples, as a decoder's lane draws it. */
export type Span = { start: number; end: number };

/** The first of a list sorted by start that ends after sample `at`. */
export function firstEndingAfter(list: readonly Span[], at: number): number {
  // A row's spans seldom overlap: find by start, then step back over the ones still going.
  let low = firstStartingFrom(list, at);
  while (low > 0 && list[low - 1].end > at) low--;
  return low;
}

/** The first of a list sorted by start that starts at sample `at` or after it. */
export function firstStartingFrom(list: readonly Span[], at: number): number {
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (list[middle].start < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** A box a lane draws: from `x0` to `x1` pixels, for the span at `index` in its list. */
export type Box = { x0: number; x1: number; index: number };

/**
 * The boxes a lane draws from sample `from` to `to`, `pixels` wide, for spans sorted by start.
 * Many in one pixel draw as one box: the rest that start in that pixel are leapt over with a
 * binary search, so a million spans in view cost about as much as the pixels do.
 */
export function laneBoxes(list: readonly Span[], from: number, to: number, pixels: number): Box[] {
  const boxes: Box[] = [];
  const scale = pixels / Math.max(to - from, 1e-9);
  let lastPixel = -Infinity;
  let at = firstEndingAfter(list, from);
  while (at < list.length) {
    const span = list[at];
    if (span.start > to) break;
    const x0 = Math.max(-2, (span.start - from) * scale);
    const x1 = Math.min(pixels + 2, (span.end - from) * scale);
    const pixel = Math.floor(x0);
    const narrow = x1 - x0 < 1.5;
    if (!narrow || pixel !== lastPixel) {
      boxes.push({ x0, x1, index: at });
      lastPixel = pixel;
    }
    if (narrow) {
      // Go on from the next pixel, less one: the one before it starts here too, but may reach past it.
      const next = firstStartingFrom(list, from + (pixel + 1) / scale);
      at = Math.max(at + 1, next - 1);
    } else {
      at++;
    }
  }
  return boxes;
}
