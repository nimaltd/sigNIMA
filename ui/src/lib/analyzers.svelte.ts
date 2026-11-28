// Logic analyzers: the ones plugged in, and a capture tab's run on one. The
// capture itself runs in Rust, which says how it goes with "capture-progress".

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CaptureInfo } from "./capture.svelte";

/** The same fields as `Found` in signima-core's fx2.rs. */
export type Found = { id: string; name: string; wide: boolean };

/** The same fields as `Progress` in signima-core's fx2.rs. */
export type Progress = { samples: number; edges: number; seconds: number; lost: number; state: string };

/** What Rust says of a tab's capture: the same fields as `Report` in src-tauri's analyzers.rs. */
export type Report = { tab: number; progress: Progress; info?: CaptureInfo; problem?: string; done: boolean };

/** The analyzers plugged in, the last time they were looked for. */
export const analyzers: { found: Found[]; rates: number[]; scanning: boolean; problem: string; scanned: boolean } = $state({
  found: [],
  rates: [],
  scanning: false,
  problem: "",
  scanned: false,
});

/** Looks for analyzers plugged in. */
export async function scanAnalyzers(): Promise<void> {
  analyzers.scanning = true;
  try {
    if (analyzers.rates.length === 0) analyzers.rates = await invoke<number[]>("analyzers_rates");
    analyzers.found = await invoke<Found[]>("analyzers_scan");
    analyzers.problem = "";
  } catch (error) {
    analyzers.problem = String(error);
  } finally {
    analyzers.scanning = false;
    analyzers.scanned = true;
  }
}

/** The lengths a capture can have, in seconds; 0 runs until stopped. */
export const LENGTHS = [0.001, 0.01, 0.1, 1, 10, 60, 0];

/** A tab's capture from an analyzer: whether it runs, and how it goes. */
export class AnalyzerRun {
  running = $state(false);
  progress: Progress | null = $state(null);
  problem = $state("");
}

const listeners = new Map<number, (report: Report) => void>();
let listening = false;

/** Hands each report to the tab it is for. */
export function onReport(tab: number, handle: (report: Report) => void): void {
  listeners.set(tab, handle);
  if (!listening) {
    listening = true;
    void listen<Report>("capture-progress", (event) => listeners.get(event.payload.tab)?.(event.payload));
  }
}

export function forgetReports(tab: number): void {
  listeners.delete(tab);
}
