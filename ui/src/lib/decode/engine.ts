// Runs one decoder over a capture's channels, or over another decoder's
// output, and gathers what it shows. It has no imports, so it runs the same in
// a Worker and in Node's tests.
//
// A decoder waits as sigrok's do: `yield { clk: "rise", cs: "low" }` waits for
// a sample where every condition holds, and `yield [a, b]` for one where
// either does. Here the wait is a binary search in the channel's edges, so a
// quiet stretch of a billion samples costs nothing.

/** A channel as the engine gets it: its level at sample 0 and the samples where it changes. */
export type Signal = { initial: boolean; edges: ArrayLike<number> };

export type Pin = { id: string; name: string };

export type OptionMeta = {
  name: string;
  default: number | string | boolean;
  /** The values it can take, when it is a choice. */
  values?: (number | string)[];
};

/** What a decoder module's default export is. */
export type Decoder = {
  id: string;
  name: string;
  description?: string;
  /** Channels it needs, for a decoder of signals. */
  channels?: Pin[];
  /** Channels it can do without. */
  optional?: Pin[];
  options?: Record<string, OptionMeta>;
  /** Its rows under the waveforms: id to name. */
  rows: Record<string, string>;
  /** For a decoder on top of another: the id of the one it takes values from. */
  on?: string;
  /** Where Add decoder lists it: "device" for a chip or a device, such as a sensor or an ADC; a protocol otherwise. */
  group?: "device";
  decode(s: Session): Iterator<Wait, void, Match> | void;
};

/** One condition on a pin: an edge, or a level. sigrok's letters are taken too. */
export type Condition = "rise" | "fall" | "edge" | "high" | "low" | "r" | "f" | "e" | "h" | "l";

/** What a decoder of signals yields: conditions that must all hold, several of those of which one must, or a number of samples to go on. */
export type Wait = Record<string, Condition> | Record<string, Condition>[] | { skip: number };

/** What a wait gives back: where it stopped, every pin's level there, and which of several conditions held. */
export type Match = { at: number; pins: Record<string, 0 | 1>; matched: boolean[] };

/** Something to show under the waveforms. */
export type Annotation = { start: number; end: number; row: string; text: string };

/** A value handed to a decoder on top. */
export type Output = { start: number; end: number; value: unknown };

/** What a decoder gets to work with. */
export type Session = {
  samplerate: number;
  samples: number;
  options: Record<string, unknown>;
  /** The values of the decoder underneath, for a decoder on top. */
  input: Output[];
  /** Whether an optional pin is connected. */
  has(pin: string): boolean;
  /** A pin's level at any sample, 0 or 1. */
  level(pin: string, at: number): 0 | 1;
  /** Moves on to a later sample: the next wait looks after it. */
  seek(at: number): void;
  /** Shows text under the waveforms, from one sample to another, in a row of the decoder's. */
  put(start: number, end: number, row: string, text: string): void;
  /** Hands a value to the decoders on top of this one. */
  out(start: number, end: number, value: unknown): void;
};

export type Result = {
  annotations: Annotation[];
  outputs: Output[];
  /** Why it stopped before the end, if it did. */
  problem?: string;
};

/** The first index whose value is above `at`, in a sorted list. */
function after(edges: ArrayLike<number>, at: number): number {
  let low = 0;
  let high = edges.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (edges[middle] <= at) low = middle + 1;
    else high = middle;
  }
  return low;
}

function levelOf(signal: Signal, at: number): 0 | 1 {
  return (signal.initial ? 1 : 0) ^ (after(signal.edges, at) % 2) ? 1 : 0;
}

/** The first edge after `at` that leaves the pin at `want`, or any edge when `want` is null. */
function nextEdge(signal: Signal, at: number, want: 0 | 1 | null): number {
  let index = after(signal.edges, at);
  if (index >= signal.edges.length) return Infinity;
  if (want !== null) {
    // The level after edge `index` is the start level, turned index + 1 times.
    const level = ((signal.initial ? 1 : 0) ^ ((index + 1) % 2)) as 0 | 1;
    if (level !== want) index++;
  }
  return index < signal.edges.length ? signal.edges[index] : Infinity;
}

const KINDS: Record<string, "rise" | "fall" | "edge" | "high" | "low"> = {
  rise: "rise",
  r: "rise",
  fall: "fall",
  f: "fall",
  edge: "edge",
  e: "edge",
  either: "edge",
  high: "high",
  h: "high",
  low: "low",
  l: "low",
};

/** The first sample after `at` where every condition holds, or Infinity. */
function firstMatch(signals: Record<string, Signal>, conditions: Record<string, Condition>, at: number): number {
  const terms = Object.entries(conditions).map(([pin, condition]) => {
    const signal = signals[pin];
    const kind = KINDS[String(condition).toLowerCase()];
    if (!signal) throw new Error(`waits for pin "${pin}", which is not connected`);
    if (!kind) throw new Error(`waits for "${condition}" on ${pin}: use rise, fall, edge, high or low`);
    return { signal, kind };
  });
  const edges = terms.filter((term) => term.kind === "rise" || term.kind === "fall" || term.kind === "edge");
  const levels = terms.filter((term) => term.kind === "high" || term.kind === "low");
  const holds = (term: (typeof terms)[number], sample: number) =>
    levelOf(term.signal, sample) === (term.kind === "high" ? 1 : 0);

  if (edges.length > 0) {
    // Every edge of the first pin that could do, until the rest hold there too.
    const [first, ...others] = edges;
    const want = first.kind === "rise" ? 1 : first.kind === "fall" ? 0 : null;
    let from = at;
    for (;;) {
      const sample = nextEdge(first.signal, from, want);
      if (sample === Infinity) return Infinity;
      const edgeHere = others.every((term) => {
        const index = after(term.signal.edges, sample - 1);
        if (term.signal.edges[index] !== sample) return false;
        const level = levelOf(term.signal, sample);
        return term.kind === "edge" || level === (term.kind === "rise" ? 1 : 0);
      });
      if (edgeHere && levels.every((term) => holds(term, sample))) return sample;
      from = sample;
    }
  }

  // Levels only: the next sample, or the first one a pin that is wrong can change at.
  let sample = at + 1;
  for (;;) {
    const wrong = levels.filter((term) => !holds(term, sample));
    if (wrong.length === 0) return sample;
    const next = Math.max(...wrong.map((term) => nextEdge(term.signal, sample, term.kind === "high" ? 1 : 0)));
    if (next === Infinity) return Infinity;
    sample = next;
  }
}

/** The default of every option, overridden by what was chosen. */
export function optionsOf(decoder: Decoder, chosen: Record<string, unknown> = {}): Record<string, unknown> {
  const options: Record<string, unknown> = {};
  for (const [id, meta] of Object.entries(decoder.options ?? {})) {
    const value = chosen[id];
    options[id] = value === undefined || value === "" ? meta.default : coerce(value, meta.default);
  }
  return options;
}

/** A value as the default's type: a number typed in a box is still a number. */
function coerce(value: unknown, like: unknown): unknown {
  if (typeof like === "number") {
    const number = Number(value);
    return Number.isFinite(number) ? number : like;
  }
  if (typeof like === "boolean") return value === true || value === "true";
  return String(value);
}

/** What is wrong with a module's default export as a decoder, or null when nothing is. */
export function problemOf(decoder: unknown): string | null {
  if (!decoder || typeof decoder !== "object") return "it has no `export default { ... }` decoder";
  const d = decoder as Partial<Decoder>;
  if (typeof d.id !== "string" || !/^[a-z0-9][a-z0-9_-]*$/i.test(d.id)) return "its id must be a word, such as my-sensor";
  if (typeof d.name !== "string" || d.name.trim() === "") return "it has no name";
  if (!d.rows || typeof d.rows !== "object" || Object.keys(d.rows).length === 0) return "it has no rows to show its results in";
  if (typeof d.decode !== "function") return "it has no decode function";
  if (d.on === undefined && (!Array.isArray(d.channels) || d.channels.length === 0)) {
    return "it reads no channels: give it `channels`, or `on` for a decoder on top of another";
  }
  for (const pin of [...(d.channels ?? []), ...(d.optional ?? [])]) {
    if (!pin || typeof pin.id !== "string" || typeof pin.name !== "string") return "each channel needs an id and a name";
  }
  return null;
}

/** How often a decoder is asked whether its time is up, in waits. */
const CHECK_EVERY = 4096;

/**
 * Runs a decoder to the end of its signals, or of its input, or until `deadline`
 * (a time from `now()`) passes. `signals` has the decoder's pins by id.
 */
export function run(
  decoder: Decoder,
  setup: {
    signals: Record<string, Signal>;
    samplerate: number;
    samples: number;
    options?: Record<string, unknown>;
    input?: Output[];
    deadline?: number;
    now?: () => number;
  },
): Result {
  const annotations: Annotation[] = [];
  const outputs: Output[] = [];
  const { signals } = setup;
  const rows = decoder.rows;
  let at = -1;
  const session: Session = {
    samplerate: setup.samplerate,
    samples: setup.samples,
    options: optionsOf(decoder, setup.options),
    input: setup.input ?? [],
    has: (pin) => pin in signals,
    level: (pin, sample) => {
      const signal = signals[pin];
      if (!signal) throw new Error(`reads pin "${pin}", which is not connected`);
      return levelOf(signal, sample);
    },
    seek: (sample) => {
      at = Math.max(at, Math.floor(sample));
    },
    put: (start, end, row, text) => {
      if (!(row in rows)) throw new Error(`shows something in row "${row}", which its rows do not name`);
      annotations.push({ start, end: Math.max(start, end), row, text: String(text) });
    },
    out: (start, end, value) => {
      outputs.push({ start, end: Math.max(start, end), value });
    },
  };

  const now = setup.now ?? (() => Date.now());
  try {
    const steps = decoder.decode(session);
    if (!steps || typeof (steps as Iterator<Wait>).next !== "function") {
      return { annotations, outputs };
    }
    const iterator = steps as Iterator<Wait, void, Match>;
    let step = iterator.next(undefined as unknown as Match);
    let count = 0;
    while (!step.done) {
      if (++count % CHECK_EVERY === 0 && setup.deadline !== undefined && now() > setup.deadline) {
        return { annotations, outputs, problem: "it took too long, and was stopped" };
      }
      const wait = step.value;
      let sample: number;
      let matched: boolean[] = [true];
      if (wait && typeof wait === "object" && "skip" in wait && typeof wait.skip === "number") {
        sample = Math.max(0, at) + Math.max(1, Math.round(wait.skip));
      } else if (Array.isArray(wait)) {
        const found = wait.map((conditions) => firstMatch(signals, conditions, at));
        sample = Math.min(...found);
        matched = found.map((value) => value === sample);
      } else {
        sample = firstMatch(signals, wait as Record<string, Condition>, at);
      }
      if (sample === Infinity || sample >= setup.samples) break;
      at = sample;
      const pins: Record<string, 0 | 1> = {};
      for (const [pin, signal] of Object.entries(signals)) pins[pin] = levelOf(signal, sample);
      step = iterator.next({ at: sample, pins, matched });
    }
  } catch (error) {
    return { annotations, outputs, problem: error instanceof Error ? error.message : String(error) };
  }
  return { annotations, outputs };
}
