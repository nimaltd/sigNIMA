// How a tab's state is shown: a colored dot and a few words.

import type { Tab } from "./tabs.svelte";
import { formatCount, formatFrequency, formatTime } from "./waveform";

export type Look = "connected" | "waiting" | "problem" | "stopped";

export function look(tab: Tab): Look {
  if (tab.run.running) return "waiting";
  if (tab.run.problem || (tab.run.progress?.lost ?? 0) > 0) return "problem";
  if (tab.capture) {
    if (tab.capture.problem) return "problem";
    return tab.capture.loading ? "waiting" : "connected";
  }
  return "stopped";
}

export function stateText(tab: Tab): string {
  const progress = tab.run.progress;
  if (tab.run.running) {
    return progress ? `${progress.state}: ${formatCount(progress.samples)} samples in ${formatTime(progress.seconds)}` : "Starting";
  }
  if (tab.run.problem) return tab.run.problem;
  const capture = tab.capture;
  if (capture) {
    if (capture.problem) return capture.problem;
    if (capture.loading || !capture.info) return `Opening ${capture.path}`;
    const { sample_rate, samples, channels, edges } = capture.info;
    const lost = progress && progress.lost > 0 ? `, ${formatCount(progress.lost)} samples lost` : "";
    const where = tab.kind === "file" ? `${tab.path}: ` : "";
    return `${where}${channels.length} channels at ${formatFrequency(sample_rate)}, ${formatCount(samples)} samples (${formatTime(samples / sample_rate)}), ${formatCount(edges)} edges${lost}`;
  }
  return tab.kind === "file" ? tab.path : "Not run yet";
}
