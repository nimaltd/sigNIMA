// The open tabs, which one is in front, and saving them to workspace.toml.

import { invoke } from "@tauri-apps/api/core";
import { AnalyzerRun, type Found, forgetReports, onReport } from "./analyzers.svelte";
import { CaptureState } from "./capture.svelte";
import { type DecoderUse, Decoding } from "./decode/decoding.svelte";
import { CAPTURE_NAME, type TabKind } from "./new-tab";
import { settings } from "./settings.svelte";
import { triggerOf } from "./trigger";
import { channelLabel } from "./waveform";

/** The runs a capture tab keeps: the oldest goes as the next comes. */
export const MOST_RUNS = 20;

/** One tab, as it is saved: the same fields as `TabSetup` in workspace.rs. */
export type TabSetup = {
  name: string;
  kind: TabKind;
  device?: string;
  path?: string;
  sample_rate?: number;
  samples?: number;
  channels?: number[];
  baud?: number;
  trigger?: string;
  again?: boolean;
  stop_on?: string;
  tall?: number[];
  hidden?: string[];
  names?: Record<string, string>;
  follow?: number;
  analog?: boolean;
  thresholds?: Record<string, Threshold>;
  decoders?: DecoderUse[];
};

/** Where an analog channel is made digital: the same fields as `Threshold` in workspace.rs. */
export type Threshold = { level: number; hysteresis: number };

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
  /** A SUMP analyzer's baud rate; 0 for 115200. */
  baud = $state(0);
  /** The trigger, "D0 rise, D3 high": each channel's edge or level, all at once; empty for none. */
  trigger = $state("");
  /** Whether the trigger's channels are shown, to set them. */
  showTrigger = $state(false);
  /** Whether a run is followed by another, until stopped. */
  again = $state(false);
  /** While running again: decoded text that stops the runs where it is found; empty for none. */
  stopOn = $state("");
  /** The capture a file tab opened, or the run of a capture tab shown. */
  capture: CaptureState | null = $state(null);
  /** A capture tab's runs, oldest first, as many as MOST_RUNS. */
  runs: CaptureState[] = $state([]);
  /** Runs taken since the tab was opened, to number them. */
  private taken = 0;
  /** Stop was asked for: no run follows the one going. */
  private stopping = false;
  /** The analyzer as it was found for the last run, for the runs after it. */
  private found: Found | undefined;
  /** A capture tab's run on its analyzer. */
  readonly run = new AnalyzerRun();
  /** The decoders on the tab, and what they found. */
  readonly decoding: Decoding;
  /** Whether the decoded list shows under the waveforms. */
  showList = $state(false);
  /** The channels shown double height, counted from 0. */
  tall: number[] = $state([]);
  /** The channels left out of the view, by the name each came with; decoders still read them. */
  hidden: string[] = $state([]);
  /** The names given to channels, by the name each came with: "D1" = "UART TX". */
  names: Record<string, string> = $state({});
  /** While a capture runs, the seconds of the newest samples the view shows; 0 for the whole capture. */
  follow = $state(0);
  /** Analog channels made digital, by name. */
  thresholds: Record<string, Threshold> = $state({});
  /** Whether a sigrok-cli device's analog channels are taken too. */
  analog = $state(false);
  /** Each channel of the capture in front as it is shown: "D1 UART TX". */
  readonly labels: string[] = $derived(
    (this.capture?.info?.channels ?? []).map((name, index) => channelLabel(name, index, this.names[name])),
  );

  constructor(setup: TabSetup) {
    this.kind = setup.kind;
    this.name = setup.name;
    this.device = setup.device ?? "";
    this.path = setup.path ?? "";
    this.sampleRate = setup.sample_rate ?? 0;
    this.samples = setup.samples ?? 0;
    this.channels = [...(setup.channels ?? [])];
    this.baud = setup.baud ?? 0;
    this.trigger = setup.trigger ?? "";
    this.again = setup.again ?? false;
    this.stopOn = setup.stop_on ?? "";
    this.tall = [...(setup.tall ?? [])];
    this.hidden = [...(setup.hidden ?? [])];
    this.names = { ...(setup.names ?? {}) };
    this.follow = setup.follow ?? 0;
    this.thresholds = { ...(setup.thresholds ?? {}) };
    this.analog = setup.analog ?? false;
    this.decoding = new Decoding(setup.decoders ?? []);
    if (setup.kind === "file" && this.path) {
      this.capture = new CaptureState(this.path);
      const capture = this.capture;
      void capture.load().then(() => this.applyThresholds(capture));
    }
    if (setup.kind === "device") {
      onReport(this.id, (report) => {
        this.run.progress = report.progress;
        // Drawn as it comes: the run's capture is shown from its first report, and kept with the runs.
        const run = this.runs.at(-1);
        if (report.live) {
          if (run?.info?.id !== report.live.id) {
            const capture = CaptureState.fromInfo(report.live, this.name);
            capture.live = true;
            this.keep(capture);
          }
          this.runs.at(-1)?.grow(report.progress.samples, this.follow);
        }
        if (!report.done) return;
        this.run.running = false;
        this.run.problem = report.problem ?? "";
        if (report.info) {
          const last = this.runs.at(-1);
          if (last?.info?.id === report.info.id) last.finish(report.info);
          else this.keep(CaptureState.fromInfo(report.info, this.name));
          // The decoders, and running again, read the digital channels made of analog ones.
          const done = this.runs.at(-1);
          void (done ? this.applyThresholds(done) : Promise.resolve()).then(() => this.afterRun());
        } else {
          // The run failed, and its live capture went with it.
          const last = this.runs.at(-1);
          if (last?.live) {
            this.runs.pop();
            if (this.capture === last) this.capture = this.runs.at(-1) ?? null;
          }
        }
      });
    }
  }

  /** Shows a channel double height, or back as it was. */
  toggleTall(channel: number): void {
    this.tall = this.tall.includes(channel) ? this.tall.filter((other) => other !== channel) : [...this.tall, channel].sort((a, b) => a - b);
    changed();
  }

  /** Leaves the channel that came named `name` out of the view, or shows it again. */
  toggleHidden(name: string): void {
    this.hidden = this.hidden.includes(name) ? this.hidden.filter((other) => other !== name) : [...this.hidden, name];
    changed();
  }

  /** Leaves these channels out of the view, and shows every other. */
  setHidden(names: string[]): void {
    this.hidden = [...names];
    changed();
  }

  /** Gives the channel that came named `original` a name of its own, or takes it away when `name` is empty. */
  rename(original: string, name: string): void {
    const { [original]: _, ...rest } = this.names;
    this.names = name.trim() && name.trim() !== original ? { ...rest, [original]: name.trim() } : rest;
    changed();
  }

  /** The names a file is saved with: a channel given a name has its number and that name, the others none, to keep their own. */
  savedNames(): string[] {
    return (this.capture?.info?.channels ?? []).map((name, index) =>
      this.names[name] ? channelLabel(name, index, this.names[name]) : "",
    );
  }

  /** Shows every one of `count` channels double height, or none. */
  setTallAll(count: number, on: boolean): void {
    this.tall = on ? Array.from({ length: count }, (_, index) => index) : [];
    changed();
  }

  /** Keeps a run, and shows it: the oldest goes when there are more than MOST_RUNS. */
  private keep(capture: CaptureState): void {
    capture.run = ++this.taken;
    this.runs.push(capture);
    while (this.runs.length > MOST_RUNS) this.runs.shift()?.close();
    this.capture = capture;
  }

  /** Makes, in a capture that just came, the digital channels this tab makes of its analog ones. */
  async applyThresholds(capture: CaptureState): Promise<void> {
    for (const [name, { level, hysteresis }] of Object.entries(this.thresholds)) {
      const index = capture.info?.analog.findIndex((analog) => analog.name === name) ?? -1;
      if (index >= 0) await capture.threshold(index, level, hysteresis);
    }
  }

  /** Makes an analog channel digital at a level, in the capture in front and those to come; null stops making it. */
  async setThreshold(name: string, threshold: Threshold | null): Promise<void> {
    const { [name]: _, ...rest } = this.thresholds;
    this.thresholds = threshold ? { ...rest, [name]: threshold } : rest;
    changed();
    const index = this.capture?.info?.analog.findIndex((analog) => analog.name === name) ?? -1;
    if (threshold && this.capture && index >= 0) await this.capture.threshold(index, threshold.level, threshold.hysteresis);
  }

  /** Shows one of the runs kept. */
  showRun(index: number): void {
    const capture = this.runs[index];
    if (capture) this.capture = capture;
  }

  /**
   * After a run, running again: the next one starts, unless stop was asked for, or the decoders found the text
   * to stop on in it, which is then shown.
   */
  private async afterRun(): Promise<void> {
    const capture = this.capture;
    if (!this.again || this.stopping || !capture) return;
    this.run.between = true;
    try {
      if (this.stopOn.trim()) {
        this.run.note = `Decoding run ${capture.run}...`;
        if (await this.decoding.until(capture)) {
          const hit = this.decoding.findText(this.stopOn);
          if (hit) {
            capture.showSpan(hit.start, hit.end, true);
            this.run.note = `Found "${hit.text}" in run ${capture.run}`;
            return;
          }
        }
        this.run.note = "";
      }
    } finally {
      this.run.between = false;
    }
    if (!this.again || this.stopping) return;
    await this.startCapture(this.found);
  }

  /** Starts a capture on the tab's analyzer, as it was found, with its rate and length. */
  async startCapture(found: Found | undefined): Promise<void> {
    if (this.kind !== "device" || this.run.running || !this.device) return;
    this.found = found;
    this.stopping = false;
    this.run.running = true;
    this.run.problem = "";
    this.run.note = "";
    this.run.progress = null;
    // A sigrok-cli device's analog channels, when they are taken too: the trigger's analog level is for them.
    const analog = this.analog && found?.analog?.length ? found.analog : null;
    try {
      await invoke("capture_start", {
        tab: this.id,
        device: this.device,
        rate: this.sampleRate,
        samples: this.samples,
        channels: found?.kind === "pico" ? this.channels.length || 24 : found?.wide ? 16 : 8,
        baud: this.baud || 115200,
        trigger: triggerOf(this.trigger, analog !== null),
        names: found?.channels ?? null,
        analog,
      });
    } catch (error) {
      this.run.running = false;
      this.run.problem = String(error);
    }
  }

  /** Stops the capture, and running again: what came so far is kept. */
  stopCapture(): void {
    this.stopping = true;
    this.run.between = false;
    if (this.run.running) void invoke("capture_stop", { tab: this.id });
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
      baud: this.baud,
      trigger: this.trigger,
      again: this.again,
      stop_on: this.stopOn,
      tall: [...this.tall],
      hidden: [...this.hidden],
      names: { ...this.names },
      follow: this.follow,
      thresholds: { ...this.thresholds },
      analog: this.analog,
      decoders: $state.snapshot(this.decoding.uses).map((use) => ({
        id: use.id,
        channels: use.channels,
        // TOML has no null: what is not chosen is left out.
        options: Object.fromEntries(Object.entries(use.options).filter(([, value]) => value !== null && value !== undefined)),
        ...(use.on === undefined ? {} : { on: use.on }),
      })),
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

/** Opens a new capture tab, and brings it in front. A capture file opens with `openCaptureFile`. */
export function newTab(kind: TabKind): Tab {
  const tab = new Tab({ name: freeName(CAPTURE_NAME), kind });
  tabs.push(tab);
  showTab(tabs.length - 1);
  return tab;
}

/** The last part of a path, with / or \ between its parts: "i2c.sr" for "E:\captures\i2c.sr". */
export function fileName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

/** Opens a capture file in a tab of its own, or brings in front the tab that has it open already. */
export function openCaptureFile(path: string): Tab {
  const open = tabs.findIndex((tab) => tab.kind === "file" && tab.path === path);
  if (open >= 0) {
    showTab(open);
    return tabs[open];
  }
  const tab = new Tab({ name: freeName(fileName(path)), kind: "file", path });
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
  tab.decoding.stop();
  tab.stopCapture();
  forgetReports(tab.id);
  for (const run of tab.runs) run.close();
  if (tab.capture && !tab.runs.includes(tab.capture)) tab.capture.close();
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
