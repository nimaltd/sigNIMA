// What is in the menu bar. Items for later phases of the roadmap are listed
// already, greyed out with their phase, so the menus show where the app is going.

import { invoke } from "@tauri-apps/api/core";
import { analyzers, scanAnalyzers } from "./analyzers.svelte";
import { openUrl } from "@tauri-apps/plugin-opener";
import { NEW_TABS, type TabKind } from "./new-tab";
import type { Command } from "./palette";
import { GITHUB, HELP, PLAN } from "./roadmap";
import {
  FONT_SIZE_DEFAULT,
  FONT_SIZE_MAX,
  FONT_SIZE_MIN,
  MENU_FONT_SIZE_DEFAULT,
  MENU_FONT_SIZE_MAX,
  MENU_FONT_SIZE_MIN,
  settings,
  updateSettings,
  type ThemeChoice,
} from "./settings.svelte";
import { isMac, keys, matches } from "./shortcuts";
import { activeTab, changed, closeTab, showTab, tabs, view } from "./tabs.svelte";

export type Item = {
  label: string;
  shortcut?: string;
  /** Shown on the right where a shortcut would be. */
  hint?: string;
  /** The roadmap phase that brings this item. Until then it is greyed out. */
  phase?: number;
  enabled?: () => boolean;
  checked?: () => boolean;
  run?: () => void;
};

/** A menu's items, with `null` for a separator line and a string for a heading over the items after it. */
export type Menu = { title: string; items: (Item | string | null)[] };

/** What the menus ask of the app around them. */
export type AppActions = {
  about(): void;
  exit(): void;
  /** Opens a new capture tab. */
  newTab(kind: TabKind): void;
  /** Asks for a capture file, and opens it in a tab. */
  openFile(): void;
  /** Asks where to save the capture in front, and saves it there. */
  saveFile(): void;
  /** Opens the dialog that adds a decoder to the capture in front. */
  addDecoder(): void;
  /** Opens the protocols from sigNIMA-addon, to install and update them. */
  protocols(): void;
  /** Opens the app's settings. */
  settings(): void;
  /** Opens the command palette. */
  commandPalette(): void;
  /** Looks on GitHub for a newer sigNIMA, and says what it found. */
  checkUpdates(): void;
};

export function buildMenus(app: AppActions): Menu[] {
  const theme = (label: string, choice: ThemeChoice): Item => ({
    label,
    checked: () => settings.theme === choice,
    run: () => updateSettings({ theme: choice }),
  });
  const textSize = (size: number) =>
    updateSettings({ font_size: Math.min(FONT_SIZE_MAX, Math.max(FONT_SIZE_MIN, size)) });
  const menuTextSize = (size: number) =>
    updateSettings({ menu_font_size: Math.min(MENU_FONT_SIZE_MAX, Math.max(MENU_FONT_SIZE_MIN, size)) });

  const hasTab = () => activeTab() !== undefined;
  /** The capture in front, once it is open. */
  const capture = () => (activeTab()?.capture?.info ? activeTab()!.capture : null);
  const hasTabs = () => tabs.length > 1;

  return [
    {
      title: "File",
      items: [
        // The same as the + button's menu. A tab says what it will do until its phase is built.
        "New tab",
        ...NEW_TABS.map(({ kind, label, shortcut }) => ({
          label: kind === "file" ? `${label}...` : label,
          shortcut,
          run: () => (kind === "file" ? app.openFile() : app.newTab(kind)),
        })),
        null,
        {
          label: "Save capture as...",
          shortcut: keys("Ctrl+S", "Cmd+S"),
          enabled: () => capture() !== null,
          run: app.saveFile,
        },
        {
          label: "Close tab",
          shortcut: keys("Ctrl+Shift+W", "Cmd+W"),
          enabled: hasTab,
          run: () => {
            const tab = activeTab();
            if (tab) closeTab(tab);
          },
        },
        null,
        { label: "Settings...", shortcut: keys("Ctrl+,", "Cmd+,"), run: app.settings },
        null,
        isMac ? { label: "Quit sigNIMA", shortcut: "Cmd+Q", run: app.exit } : { label: "Exit", run: app.exit },
      ],
    },
    {
      title: "Edit",
      items: [
        { label: "Copy", shortcut: keys("Ctrl+C", "Cmd+C"), run: () => document.execCommand("copy") },
        null,
        {
          label: "Find in decoded...",
          shortcut: keys("Ctrl+Shift+F", "Cmd+F"),
          enabled: () => (activeTab()?.decoding.uses.length ?? 0) > 0,
          run: () => {
            const tab = activeTab();
            if (!tab) return;
            tab.showList = true;
            setTimeout(() => document.querySelector<HTMLInputElement>(".slot:not(.hidden) .list .search")?.focus(), 0);
          },
        },
      ],
    },
    {
      title: "View",
      items: [
        {
          label: "Command palette...",
          shortcut: keys("Ctrl+Shift+P", "Cmd+Shift+P"),
          run: app.commandPalette,
        },
        null,
        "Waveforms",
        { label: "Zoom in", hint: "+", enabled: () => capture() !== null, run: () => capture()?.zoom(0.5) },
        { label: "Zoom out", hint: "-", enabled: () => capture() !== null, run: () => capture()?.zoom(2) },
        { label: "Zoom to fit", hint: "Home", enabled: () => capture() !== null, run: () => capture()?.fit() },
        {
          label: "Take the cursors away",
          hint: "Esc",
          enabled: () => capture()?.cursorA != null || capture()?.cursorB != null,
          run: () => {
            const shown = capture();
            if (shown) {
              shown.cursorA = null;
              shown.cursorB = null;
            }
          },
        },
        {
          label: "Double-height signals",
          enabled: () => capture() !== null,
          checked: () => {
            const count = activeTab()?.capture?.info?.channels.length ?? 0;
            return count > 0 && activeTab()?.tall.length === count;
          },
          run: () => {
            const tab = activeTab();
            const count = tab?.capture?.info?.channels.length ?? 0;
            if (tab && count > 0) tab.setTallAll(count, tab.tall.length !== count);
          },
        },
        {
          label: "Decoded list",
          enabled: () => (activeTab()?.decoding.uses.length ?? 0) > 0,
          checked: () => activeTab()?.showList === true,
          run: () => {
            const tab = activeTab();
            if (tab) tab.showList = !tab.showList;
          },
        },
        null,
        {
          label: "Next tab",
          shortcut: "Ctrl+Tab",
          enabled: hasTabs,
          run: () => showTab(view.active + 1),
        },
        {
          label: "Previous tab",
          shortcut: "Ctrl+Shift+Tab",
          enabled: hasTabs,
          run: () => showTab(view.active - 1),
        },
        null,
        {
          label: "Bigger text",
          shortcut: keys("Ctrl+=", "Cmd+="),
          run: () => textSize(settings.font_size + 1),
        },
        {
          label: "Smaller text",
          shortcut: keys("Ctrl+-", "Cmd+-"),
          run: () => textSize(settings.font_size - 1),
        },
        {
          label: "Normal text size",
          shortcut: keys("Ctrl+0", "Cmd+0"),
          run: () => textSize(FONT_SIZE_DEFAULT),
        },
        null,
        { label: "Bigger menu text", run: () => menuTextSize(settings.menu_font_size + 1) },
        { label: "Smaller menu text", run: () => menuTextSize(settings.menu_font_size - 1) },
        { label: "Normal menu text size", run: () => menuTextSize(MENU_FONT_SIZE_DEFAULT) },
        null,
        theme("System theme", "system"),
        theme("Dark theme", "dark"),
        theme("Light theme", "light"),
      ],
    },
    {
      title: "Capture",
      items: [
        {
          label: "Run",
          shortcut: "F5",
          enabled: () => activeTab()?.kind === "device" && !activeTab()!.run.running && activeTab()!.device !== "",
          run: () => {
            const tab = activeTab();
            if (tab) void tab.startCapture(analyzers.found.find((found) => found.id === tab.device));
          },
        },
        {
          label: "Run again and again",
          enabled: () => activeTab()?.kind === "device",
          checked: () => activeTab()?.again === true,
          run: () => {
            const tab = activeTab();
            if (tab) {
              tab.again = !tab.again;
              changed();
            }
          },
        },
        {
          label: "Stop",
          shortcut: "Shift+F5",
          enabled: () => activeTab()?.run.running === true || activeTab()?.run.between === true,
          run: () => activeTab()?.stopCapture(),
        },
        null,
        { label: "Look for analyzers again", run: () => void scanAnalyzers() },
        {
          label: "Trigger...",
          enabled: () => activeTab()?.kind === "device",
          checked: () => activeTab()?.showTrigger === true,
          run: () => {
            const tab = activeTab();
            if (tab) tab.showTrigger = !tab.showTrigger;
          },
        },
      ],
    },
    {
      title: "Decode",
      items: [
        { label: "Add decoder...", enabled: () => capture() !== null, run: app.addDecoder },
        { label: "Protocols...", run: app.protocols },
        null,
        { label: "Open decoders folder", run: () => void invoke("decoders_open_folder") },
        { label: "New decoder...", run: () => void invoke("decoders_new") },
        { label: "New packet description...", run: () => void invoke("decoders_new", { packet: true }) },
      ],
    },
    {
      title: "Help",
      items: [
        { label: "sigNIMA help", run: () => void openUrl(HELP) },
        { label: "The plan", run: () => void openUrl(PLAN) },
        { label: "sigNIMA on GitHub", run: () => void openUrl(GITHUB) },
        { label: "Report a bug...", run: () => void openUrl(`${GITHUB}/issues/new`) },
        { label: "Check for updates...", run: app.checkUpdates },
        null,
        { label: "About sigNIMA", run: app.about },
      ],
    },
  ];
}

/**
 * Every menu item that can be used now, as commands for the palette: the
 * palette's own item and the items of later phases left out.
 */
export function menuCommands(menus: Menu[]): Command[] {
  const commands: Command[] = [];
  for (const menu of menus) {
    // Items under a heading are named with it: "New tab: Capture".
    let heading = "";
    for (const item of menu.items) {
      if (typeof item === "string" || item === null) {
        heading = item ?? "";
      } else if (isEnabled(item) && item.run && !item.label.startsWith("Command palette")) {
        commands.push({
          label: `${heading ? `${heading}: ` : ""}${item.label.replace(/\.\.\.$/, "")}`,
          group: menu.title,
          shortcut: item.shortcut,
          checked: item.checked?.() ?? false,
          run: item.run,
        });
      }
    }
  }
  return commands;
}

/** Whether an item can be used right now. */
export function isEnabled(item: Item): boolean {
  return item.phase === undefined && item.run !== undefined && (item.enabled?.() ?? true);
}

/** The item whose shortcut this key press is, if any. */
export function itemForKey(menus: Menu[], event: KeyboardEvent): Item | null {
  for (const menu of menus) {
    for (const item of menu.items) {
      if (item && typeof item !== "string" && item.shortcut && matches(item.shortcut, event)) {
        return item;
      }
    }
  }
  return null;
}

/** Alt+F opens File, Alt+E opens Edit and so on; not on macOS, where Option types characters. */
export function menuForAltKey(menus: Menu[], event: KeyboardEvent): number | null {
  if (isMac || !event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) {
    return null;
  }
  const index = menus.findIndex((menu) => event.code === `Key${menu.title[0]}`);
  return index >= 0 ? index : null;
}
