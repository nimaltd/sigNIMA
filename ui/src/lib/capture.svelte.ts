// A capture open in a tab: what it is, which part of it is in view, and the
// cursors. The samples stay in Rust; the view asks for what to draw.

import { invoke } from "@tauri-apps/api/core";

/** The same fields as `CaptureInfo` in src-tauri's captures.rs. */
export type CaptureInfo = {
  id: number;
  sample_rate: number;
  samples: number;
  channels: string[];
  edges: number;
  /** The analog channels, after the digital ones. */
  analog: AnalogInfo[];
};

/** The same fields as `AnalogInfo` in src-tauri's captures.rs. */
export type AnalogInfo = {
  name: string;
  /** Such as "V"; empty when not known. */
  unit: string;
  /** The lowest and highest it goes, for its scale; null with no value at all. */
  low: number | null;
  high: number | null;
};

/** The same fields as `AnalogView` in signima-core's analog.rs. */
export type AnalogView = {
  /** The sample `values` starts at. */
  first: number;
  /** Each sample from `first`, close in; null where there is no value. */
  values?: (number | null)[];
  /** Far out, the lowest and highest each pixel holds, two numbers a pixel. */
  ranges?: (number | null)[];
};

/** The same fields as `Stats` in signima-core's analog.rs; the period in samples. */
export type AnalogStats = {
  min: number;
  max: number;
  mean: number;
  rms: number;
  period: number | null;
};

/** The same fields as `ChannelView` in signima-core's capture.rs. */
export type ChannelView = {
  level: boolean;
  edges?: number[];
  /** One a pixel: 0 low, 1 high, 2 one or more edges. */
  columns?: number[];
};

/** The same fields as `Measure` in signima-core's capture.rs, in samples. */
export type Measure = {
  start: number;
  end: number;
  high: boolean;
  period: number | null;
  high_width: number | null;
  low_width: number | null;
};

/** The narrowest view: this many samples across the waveforms. */
export const MIN_SPAN = 16;

export class CaptureState {
  readonly path: string;
  info: CaptureInfo | null = $state(null);
  loading = $state(true);
  problem = $state("");
  /** A word about the last save, or why it failed. */
  note = $state("");
  /** The samples in view, as fractions, so a zoom stays where the pointer is. */
  from = $state(0);
  to = $state(1);
  cursorA: number | null = $state(null);
  cursorB: number | null = $state(null);
  /** Whether an analyzer is still taking it: it grows, and is decoded once it is done. */
  live = $state(false);
  /** Which run of its tab it is, counted from 1; 0 for a file. */
  run = 0;

  constructor(path: string) {
    this.path = path;
  }

  /** A capture an analyzer made, kept in Rust already; `name` says where it came from. */
  static fromInfo(info: CaptureInfo, name: string): CaptureState {
    const capture = new CaptureState(name);
    capture.info = info;
    capture.loading = false;
    capture.fit();
    return capture;
  }

  async load(): Promise<void> {
    this.loading = true;
    this.problem = "";
    try {
      this.info = await invoke<CaptureInfo>("capture_open", { path: this.path });
      this.fit();
    } catch (error) {
      this.problem = String(error);
    } finally {
      this.loading = false;
    }
  }

  /** Whether the view shows the whole capture: it goes on doing so as the capture grows. */
  private showsAll(): boolean {
    return this.from <= 0 && this.to >= this.total - 1e-6;
  }

  /**
   * A live capture grew to `samples`: the view goes on showing all of it, if it did. With `follow` seconds, it
   * shows the newest that many seconds, while it shows the end: a look further back stays where it is.
   */
  grow(samples: number, follow = 0): void {
    if (!this.info || samples <= this.info.samples) return;
    const all = this.showsAll();
    const atEnd = this.to >= this.total - 1e-6;
    this.info = { ...this.info, samples };
    if (follow > 0 && atEnd) this.showEnd(follow * this.info.sample_rate);
    else if (all) this.fit();
  }

  /** Shows the last `span` samples, or all of them when there are fewer. */
  showEnd(span = this.to - this.from): void {
    this.setRange(this.total - span, this.total);
  }

  /** A live capture is done: it is what `info` says now, kept where the view was. */
  finish(info: CaptureInfo): void {
    const all = this.showsAll();
    this.info = info;
    this.live = false;
    this.edgeCache.clear();
    if (all) this.fit();
    else this.setRange(this.from, this.to);
  }

  /** All the samples there are, or MIN_SPAN for a capture shorter than that. */
  get total(): number {
    return Math.max(this.info?.samples ?? 0, MIN_SPAN);
  }

  /** Seconds from the capture's start to a sample. */
  seconds(sample: number): number {
    return this.info ? sample / this.info.sample_rate : 0;
  }

  fit(): void {
    this.setRange(0, this.total);
  }

  /** Zooms by `factor`, below 1 to come closer, keeping sample `at` where it is on screen. */
  zoom(factor: number, at = (this.from + this.to) / 2): void {
    const span = this.to - this.from;
    const wanted = Math.min(this.total, Math.max(MIN_SPAN, span * factor));
    const from = at - (at - this.from) * (wanted / span);
    this.setRange(from, from + wanted);
  }

  /**
   * Shows the samples from `start` to `end` in the middle, closer when they are too small to see, cursor A at the
   * start. `close` comes close enough to read them, as for what was looked for.
   */
  showSpan(start: number, end: number, close = false): void {
    const span = this.to - this.from;
    const length = Math.max(end - start, 1);
    const wanted = Math.max(close ? Math.min(span, length * 24) : span > length * 400 ? length * 40 : span, MIN_SPAN);
    const middle = (start + end) / 2;
    this.setRange(middle - wanted / 2, middle + wanted / 2);
    this.cursorA = start;
  }

  /** Moves the view by a number of samples. */
  pan(samples: number): void {
    this.setRange(this.from + samples, this.to + samples);
  }

  /** Shows `from` to `to`, kept inside the capture. */
  setRange(from: number, to: number): void {
    const span = Math.min(this.total, Math.max(MIN_SPAN, to - from));
    const start = Math.min(this.total - span, Math.max(0, from));
    this.from = start;
    this.to = start + span;
  }

  view(pixels: number): Promise<ChannelView[]> {
    if (!this.info) return Promise.resolve([]);
    return invoke<ChannelView[]>("capture_view", { id: this.info.id, from: this.from, to: this.to, pixels });
  }

  /** What each analog channel shows in view, `pixels` wide. */
  analogView(pixels: number): Promise<AnalogView[]> {
    if (!this.info || this.info.analog.length === 0) return Promise.resolve([]);
    return invoke<AnalogView[]>("capture_analog_view", { id: this.info.id, from: this.from, to: this.to, pixels });
  }

  /** An analog channel's value at a sample, when it has one. */
  analogValue(channel: number, at: number): Promise<number | null> {
    if (!this.info) return Promise.resolve(null);
    return invoke<number | null>("capture_analog_value", { id: this.info.id, channel, at: Math.max(0, Math.round(at)) });
  }

  /** What an analog channel did from one sample to another. */
  analogStats(channel: number, from: number, to: number): Promise<AnalogStats | null> {
    if (!this.info) return Promise.resolve(null);
    return invoke<AnalogStats | null>("capture_analog_stats", {
      id: this.info.id,
      channel,
      from: Math.max(0, Math.round(Math.min(from, to))),
      to: Math.max(0, Math.round(Math.max(from, to))),
    });
  }

  /**
   * Makes a digital channel of an analog one, at `level` with `hysteresis` to spare, after the digital channels or
   * in place of one made of it before: decoders read it as they read any other.
   */
  async threshold(channel: number, level: number, hysteresis: number): Promise<void> {
    if (!this.info) return;
    this.info = await invoke<CaptureInfo>("capture_threshold", { id: this.info.id, channel, level, hysteresis });
    this.edgeCache.clear();
  }

  measure(channel: number, at: number): Promise<Measure | null> {
    if (!this.info) return Promise.resolve(null);
    return invoke<Measure | null>("capture_measure", { id: this.info.id, channel, at: Math.max(0, Math.round(at)) });
  }

  count(channel: number, from: number, to: number): Promise<number> {
    if (!this.info) return Promise.resolve(0);
    return invoke<number>("capture_count", {
      id: this.info.id,
      channel,
      from: Math.max(0, Math.round(from)),
      to: Math.max(0, Math.round(to)),
    });
  }

  /** Saves the capture to a file, its channels named as `names` says, an empty one keeping its own. */
  async save(path: string, names: string[] = []): Promise<void> {
    if (!this.info) return;
    this.note = `Saving to ${path}...`;
    try {
      await invoke("capture_save", { id: this.info.id, path, names });
      this.note = `Saved to ${path}`;
    } catch (error) {
      this.note = `Not saved: ${error}`;
    }
  }

  /** A channel's level at sample 0 and its edges, for the decoders: asked of Rust once, then kept. */
  edges(channel: number): Promise<Float64Array> {
    if (!this.info) return Promise.reject(new Error("the capture is not open"));
    let found = this.edgeCache.get(channel);
    if (!found) {
      // The bytes come as an ArrayBuffer, or, where the IPC carries them as JSON, as an array of byte values.
      found = invoke<ArrayBuffer | number[]>("capture_edges", { id: this.info.id, channel }).then(
        (bytes) => new Float64Array(bytes instanceof ArrayBuffer ? bytes : new Uint8Array(bytes).buffer),
      );
      this.edgeCache.set(channel, found);
    }
    return found;
  }

  private edgeCache = new Map<number, Promise<Float64Array>>();

  close(): void {
    if (this.info) void invoke("capture_close", { id: this.info.id });
  }
}
