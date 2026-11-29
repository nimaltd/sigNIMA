// The decoders on one tab: which, on which channels, with which options, and
// what they found. They run together in a Worker of their own, which is
// stopped when it takes too long, or when they are run again.

import type { CaptureState } from "../capture.svelte";
import { type DecoderMeta, catalog } from "./catalog.svelte";
import type { Annotation } from "./engine";
import type { RunRequest, UseResult } from "./messages";

/** A decoder on a tab, as it is saved: the same fields as `DecoderSetup` in workspace.rs. */
export type DecoderUse = {
  id: string;
  channels: Record<string, number>;
  options: Record<string, unknown>;
  /** For a decoder on top of another: that one's place in the list. */
  on?: number;
};

/** What one decoder found, sorted by where it starts, and by row. */
export type Found = {
  annotations: Annotation[];
  rows: Map<string, Annotation[]>;
  problem?: string;
};

/** How long a tab's decoders may take together. */
export const SECONDS = 30;

export class Decoding {
  uses: DecoderUse[] = $state([]);
  /** One for each use, once they have run; raw, as these lists can be long. */
  found: Found[] = $state.raw([]);
  running = $state(false);
  /** Goes up each time the results change, for the views that draw them. */
  version = $state(0);
  private worker: Worker | null = null;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The capture `found` is of, once its decoders were done with it. */
  private decodedFor: CaptureState | null = null;
  /** Those waiting for a capture's results. */
  private waiters: { capture: CaptureState; done: (decoded: boolean) => void }[] = [];

  constructor(uses: DecoderUse[] = []) {
    this.uses = uses.map((use) => ({ ...use, channels: { ...use.channels }, options: { ...use.options } }));
  }

  /** The decoder a use names, if it is still there. */
  meta(use: DecoderUse): DecoderMeta | undefined {
    return catalog.find(use.id);
  }

  add(use: DecoderUse): void {
    this.uses = [...this.uses, use];
  }

  replace(index: number, use: DecoderUse): void {
    this.uses = this.uses.map((old, at) => (at === index ? use : old));
  }

  /** Takes a decoder away, and those on top of it. */
  remove(index: number): void {
    const gone = new Set([index]);
    this.uses.forEach((use, at) => {
      if (use.on !== undefined && gone.has(use.on)) gone.add(at);
    });
    const kept = this.uses.map((use, at) => ({ use, at })).filter(({ at }) => !gone.has(at));
    const place = new Map(kept.map(({ at }, next) => [at, next]));
    this.uses = kept.map(({ use }) => ({ ...use, on: use.on === undefined ? undefined : place.get(use.on) }));
  }

  stop(): void {
    clearTimeout(this.timer);
    this.worker?.terminate();
    this.worker = null;
    this.running = false;
  }

  /** The decoders are done with a capture: what waits for its results gets them. */
  private settled(capture: CaptureState): void {
    this.decodedFor = capture;
    const ready = this.waiters.filter((waiter) => waiter.capture === capture);
    this.waiters = this.waiters.filter((waiter) => waiter.capture !== capture);
    for (const waiter of ready) waiter.done(true);
  }

  /** Waits until the decoders are done with a capture; false when they are not within `seconds`. */
  until(capture: CaptureState, seconds = SECONDS + 10): Promise<boolean> {
    if (this.decodedFor === capture && !this.running) return Promise.resolve(true);
    return new Promise((resolve) => {
      const waiter = { capture, done: resolve };
      this.waiters.push(waiter);
      setTimeout(() => {
        if (!this.waiters.includes(waiter)) return;
        this.waiters = this.waiters.filter((other) => other !== waiter);
        resolve(false);
      }, seconds * 1000);
    });
  }

  /** The first of what the decoders found whose text has `text` in it, any case; null when none has. */
  findText(text: string): Annotation | null {
    const wanted = text.trim().toLowerCase();
    if (!wanted) return null;
    let first: Annotation | null = null;
    for (const found of this.found) {
      const hit = found.annotations.find((annotation) => annotation.text.toLowerCase().includes(wanted));
      if (hit && (!first || hit.start < first.start)) first = hit;
    }
    return first;
  }

  /** Runs every decoder on the capture again, from the start. */
  async run(capture: CaptureState): Promise<void> {
    this.stop();
    const info = capture.info;
    if (!info || this.uses.length === 0) {
      this.found = [];
      this.version++;
      this.settled(capture);
      return;
    }
    const missing: (string | undefined)[] = this.uses.map((use) =>
      this.meta(use) ? undefined : `there is no decoder called ${use.id}: was its file taken out of the folder?`,
    );
    const channels = new Set<number>();
    for (const use of this.uses) for (const channel of Object.values(use.channels)) channels.add(channel);
    this.running = true;
    const signals: Record<number, Float64Array> = {};
    try {
      for (const channel of channels) signals[channel] = await capture.edges(channel);
    } catch (error) {
      this.running = false;
      this.found = this.uses.map(() => ({ annotations: [], rows: new Map(), problem: String(error) }));
      this.version++;
      this.settled(capture);
      return;
    }
    const request: RunRequest = {
      kind: "run",
      samplerate: info.sample_rate,
      samples: info.samples,
      signals,
      uses: this.uses.map((use) => ({
        code: this.meta(use)?.code ?? "export default null;",
        file: this.meta(use)?.file ?? "missing.js",
        // Plain copies: a Worker cannot take the window's reactive objects.
        pins: $state.snapshot(use.channels),
        options: $state.snapshot(use.options),
        on: use.on,
      })),
      seconds: SECONDS,
    };
    const worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" });
    this.worker = worker;
    this.timer = setTimeout(() => {
      this.stop();
      this.found = this.uses.map(() => ({
        annotations: [],
        rows: new Map(),
        problem: `stopped after ${SECONDS} s: the decoders took too long`,
      }));
      this.version++;
      this.settled(capture);
    }, (SECONDS + 5) * 1000);
    worker.onmessage = (event: MessageEvent<{ results: UseResult[] }>) => {
      if (this.worker !== worker) return;
      this.found = event.data.results.map((result, index) => sorted(result, missing[index]));
      this.stop();
      this.version++;
      this.settled(capture);
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      this.found = this.uses.map(() => ({ annotations: [], rows: new Map(), problem: event.message }));
      this.stop();
      this.version++;
      this.settled(capture);
    };
    worker.postMessage(request);
  }
}

/** What a decoder found, sorted by start, and split into its rows. */
function sorted(result: UseResult, missing?: string): Found {
  const annotations = [...result.annotations].sort((a, b) => a.start - b.start || a.end - b.end);
  const rows = new Map<string, Annotation[]>();
  for (const annotation of annotations) {
    const row = rows.get(annotation.row);
    if (row) row.push(annotation);
    else rows.set(annotation.row, [annotation]);
  }
  return { annotations, rows, problem: missing ?? result.problem };
}
