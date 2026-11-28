// The open tabs, which one is in front, and saving them to workspace.toml.

import { invoke } from "@tauri-apps/api/core";
import { CAPTURE_NAME, FILE_NAME, type TabKind } from "./new-tab";
import { settings } from "./settings.svelte";

/** One tab, as it is saved: the same fields as `TabSetup` in workspace.rs. */
export type TabSetup = {
  name: string;
  kind: TabKind;
  device?: string;
  path?: string;
  sample_rate?: number;
  samples?: number;
  channels?: number[];
};

/** What the UI saves of `Workspace` in workspace.rs; the window's place comes from the window. */
type Workspace = {
  active: number;
  tabs: TabSetup[];
};

let nextId = 1;

export class Tab {
  /** Tells tabs apart while they are open, even with the same name. */
  readonly id = nextId++;
  readonly kind: TabKind;
  name = $state("");
  /** The analyzer, as its driver names it; empty for a file. */
  device = $state("");
  /** The capture file, for a file tab. */
  path = $state("");
  /** Samples a second; 0 for the device's own default. */
  sampleRate = $state(0);
  /** Samples a capture takes; 0 for until stopped. */
  samples = $state(0);
  /** The channels captured, counted from 0; empty for all. */
  channels: number[] = $state([]);

  constructor(setup: TabSetup) {
    this.kind = setup.kind;
    this.name = setup.name;
    this.device = setup.device ?? "";
    this.path = setup.path ?? "";
    this.sampleRate = setup.sample_rate ?? 0;
    this.samples = setup.samples ?? 0;
    this.channels = [...(setup.channels ?? [])];
  }

  /** The tab as it is saved. */
  setup(): TabSetup {
    return {
      name: this.name,
      kind: this.kind,
      device: this.device,
      path: this.path,
      sample_rate: this.sampleRate,
      samples: this.samples,
      channels: [...this.channels],
    };
  }
}

/** The open tabs. */
export const tabs: Tab[] = $state([]);

/** What is on screen: `active` is the tab in front, with the keyboard, unless the Welcome tab is. */
export const view: { active: number; welcome: boolean } = $state({ active: 0, welcome: false });

let loaded = false;
let saveTimer: ReturnType<typeof setTimeout> | undefined;

/** The tab in front, or none while the Welcome tab is. */
export function activeTab(): Tab | undefined {
  return view.welcome ? undefined : tabs[view.active];
}

/** Shows the Welcome tab, which stays first in the bar however many tabs there are. */
export function showWelcome(): void {
  view.welcome = true;
}

/** Opens the tabs saved last time, if the Startup settings say so. The settings must be loaded first. */
export async function loadWorkspace(): Promise<void> {
  const workspace = await invoke<Workspace>("get_workspace");
  loaded = true;
  const saved = settings.startup.restore_tabs ? workspace.tabs : [];
  for (const setup of saved) {
    tabs.push(new Tab(setup));
  }
  view.active = Math.min(workspace.active, Math.max(0, tabs.length - 1));
  // The tabs that do not come back are taken out of the file too.
  changed();
}

/** Opens a new capture or capture file tab, and brings it in front. */
export function newTab(kind: TabKind): Tab {
  const tab = new Tab({ name: freeName(kind === "device" ? CAPTURE_NAME : FILE_NAME), kind });
  tabs.push(tab);
  showTab(tabs.length - 1);
  return tab;
}

/** "Capture", or "Capture 2" when there is one already. */
export function freeName(label: string): string {
  const taken = new Set(tabs.map((tab) => tab.name));
  let name = label;
  for (let number = 2; taken.has(name); number++) {
    name = `${label} ${number}`;
  }
  return name;
}

export function closeTab(tab: Tab): void {
  const index = tabs.indexOf(tab);
  if (index < 0) {
    return;
  }
  tabs.splice(index, 1);
  const after = index < view.active ? view.active - 1 : view.active;
  view.active = Math.min(after, Math.max(0, tabs.length - 1));
  changed();
}

/** Brings a tab in front, going round past the ends. */
export function showTab(index: number): void {
  if (tabs.length === 0) {
    return;
  }
  view.welcome = false;
  view.active = (index + tabs.length) % tabs.length;
  changed();
}

/** Saves the workspace a moment after the last change. */
export function changed(): void {
  if (!loaded) {
    return;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const workspace: Workspace = { active: view.active, tabs: tabs.map((tab) => tab.setup()) };
    invoke("set_workspace", { workspace }).catch((error) => console.error(error));
  }, 300);
}
