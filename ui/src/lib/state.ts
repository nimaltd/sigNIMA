// How a tab's state is shown: a colored dot and a few words.

import { NEW_TABS } from "./new-tab";
import { isBuilt, phaseName } from "./roadmap";
import type { Tab } from "./tabs.svelte";

export type Look = "connected" | "waiting" | "problem" | "stopped";

export function look(_tab: Tab): Look {
  return "stopped";
}

export function stateText(tab: Tab): string {
  const phase = NEW_TABS.find((entry) => entry.kind === tab.kind)?.phase ?? 0;
  if (!isBuilt(phase)) return `Comes in Phase ${phase}: ${phaseName(phase)}`;
  return tab.kind === "file" ? tab.path : tab.device;
}
