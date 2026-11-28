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

  /** Runs every decoder on the capture again, from the start. */
  async run(capture: CaptureState): Promise<void> {
    this.stop();
    const info = capture.info;
    if (!info || this.uses.length === 0) {
      this.found = [];
      this.version++;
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
    }, (SECONDS + 5) * 1000);
    worker.onmessage = (event: MessageEvent<{ results: UseResult[] }>) => {
      if (this.worker !== worker) return;
      this.found = event.data.results.map((result, index) => sorted(result, missing[index]));
      this.stop();
      this.version++;
    };
    worker.onerror = (event) => {
      if (this.worker !== worker) return;
      this.found = this.uses.map(() => ({ annotations: [], rows: new Map(), problem: event.message }));
      this.stop();
      this.version++;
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

/** The first annotation in a sorted list that ends after `at`. */
export function firstEndingAfter(list: Annotation[], at: number): number {
  // Annotations of a row seldom overlap: find by start, then step back over the ones still going.
  let low = 0;
  let high = list.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (list[middle].start < at) low = middle + 1;
    else high = middle;
  }
  while (low > 0 && list[low - 1].end > at) low--;
  return low;
}
