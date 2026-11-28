// How a tab's state is shown: a colored dot and a few words.

import { NEW_TABS } from "./new-tab";
import { isBuilt, phaseName } from "./roadmap";
import type { Tab } from "./tabs.svelte";
import { formatCount, formatFrequency, formatTime } from "./waveform";

export type Look = "connected" | "waiting" | "problem" | "stopped";

export function look(tab: Tab): Look {
  if (tab.capture) {
    if (tab.capture.problem) return "problem";
    return tab.capture.loading ? "waiting" : "connected";
  }
  return "stopped";
}

export function stateText(tab: Tab): string {
  const phase = NEW_TABS.find((entry) => entry.kind === tab.kind)?.phase ?? 0;
  if (!isBuilt(phase)) return `Comes in Phase ${phase}: ${phaseName(phase)}`;
  const capture = tab.capture;
  if (capture) {
    if (capture.problem) return capture.problem;
    if (capture.loading || !capture.info) return `Opening ${capture.path}`;
    const { sample_rate, samples, channels, edges } = capture.info;
    return `${tab.path}: ${channels.length} channels at ${formatFrequency(sample_rate)}, ${formatCount(samples)} samples (${formatTime(samples / sample_rate)}), ${formatCount(edges)} edges`;
  }
  return tab.kind === "file" ? tab.path : tab.device;
}
