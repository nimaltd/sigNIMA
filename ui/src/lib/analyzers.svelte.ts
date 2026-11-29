// Logic analyzers: the ones plugged in, and a capture tab's run on one. The
// capture itself runs in Rust, which says how it goes with "capture-progress".

import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import type { CaptureInfo } from "./capture.svelte";

/**
 * The same fields as `Analyzer` in src-tauri's analyzers.rs: an FX2 board, a serial port a SUMP analyzer may be on,
 * a Pico with LogicAnalyzer's firmware, or a device sigrok-cli found, with its logic channels and its rates.
 */
export type Found = {
  id: string;
  name: string;
  kind: "fx2" | "sump" | "pico" | "sigrok";
  wide: boolean;
  channels?: string[];
  /** A sigrok-cli device's analog channels, by name. */
  analog?: string[];
  rates?: number[];
};

/** The same fields as `SigrokCli` in src-tauri's analyzers.rs. */
export type SigrokCli = { path: string; version: string };

/** Where sigrok-cli is to be had, for the analyzers sigNIMA has no driver of its own for. */
export const SIGROK_DOWNLOADS = "https://sigrok.org/wiki/Downloads";

/** The same fields as `Progress` in signima-core's fx2.rs. */
export type Progress = { samples: number; edges: number; seconds: number; lost: number; state: string };

/** What Rust says of a tab's capture: the same fields as `Report` in src-tauri's analyzers.rs. */
export type Report = {
  tab: number;
  progress: Progress;
  /** Once it is done: the capture, kept. */
  info?: CaptureInfo;
  /** While it runs: the capture as it grows, drawn as it comes. */
  live?: CaptureInfo;
  problem?: string;
  done: boolean;
};

/** The analyzers plugged in, the last time they were looked for. */
export const analyzers: {
  found: Found[];
  /** The rates FX2 boards, SUMP analyzers and Picos can take; a sigrok-cli device says its own. */
  rates: Record<"fx2" | "sump" | "pico", number[]>;
  /** sigrok-cli, once looked for: null when it is not installed. */
  sigrok: SigrokCli | null;
  scanning: boolean;
  problem: string;
  scanned: boolean;
} = $state({
  found: [],
  rates: { fx2: [], sump: [], pico: [] },
  sigrok: null,
  scanning: false,
  problem: "",
  scanned: false,
});

/** Looks for analyzers plugged in. */
export async function scanAnalyzers(): Promise<void> {
  analyzers.scanning = true;
  try {
    if (analyzers.rates.fx2.length === 0) {
      analyzers.rates = {
        fx2: await invoke<number[]>("analyzers_rates", { kind: "fx2" }),
        sump: await invoke<number[]>("analyzers_rates", { kind: "sump" }),
        pico: await invoke<number[]>("analyzers_rates", { kind: "pico" }),
      };
    }
    analyzers.sigrok = await invoke<SigrokCli | null>("sigrok_cli");
    analyzers.found = await invoke<Found[]>("analyzers_scan");
    analyzers.problem = "";
  } catch (error) {
    analyzers.problem = String(error);
  } finally {
    analyzers.scanning = false;
    analyzers.scanned = true;
  }
}

/** The rates an analyzer can take: its own, for a device sigrok-cli found. */
export function ratesOf(kind: Found["kind"], found: Found | undefined): number[] {
  return kind === "sigrok" ? (found?.rates ?? []) : analyzers.rates[kind];
}

/** The lengths an FX2 or sigrok-cli capture can have, in seconds; 0 runs until stopped. */
export const LENGTHS = [0.001, 0.01, 0.1, 1, 10, 60, 0];

/** The lengths a SUMP capture can have, in samples: what fits the analyzer's memory, at most. */
export const SUMP_LENGTHS = [256, 1024, 4096, 16384, 65536, 262144];

/**
 * The lengths a Pico capture can have, in samples: what its memory holds, at most, which is 128 KB on a Pico and
 * 384 KB on a Pico 2, a byte a sample for 8 channels, two for 16 and four for 24.
 */
export const PICO_LENGTHS = [1024, 4096, 16384, 32768, 65536, 131072, 262144, 393216];

/** The channels a Pico takes: the first 8, 16 or 24. */
export const PICO_CHANNELS = [8, 16, 24];

/** The baud rates a SUMP analyzer is offered at; most take 115200, and a USB one any. */
export const BAUDS = [9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600];


/** A tab's capture from an analyzer: whether it runs, and how it goes. */
export class AnalyzerRun {
  running = $state(false);
  progress: Progress | null = $state(null);
  problem = $state("");
  /** What running again found, and where: the decoded text it stops on. */
  note = $state("");
  /** Running again, between two runs: the decoders read the last before the next starts. */
  between = $state(false);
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
