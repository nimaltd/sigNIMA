<script lang="ts">
  import { onMount } from "svelte";
  import { invoke } from "@tauri-apps/api/core";
  import { getCurrentWebview } from "@tauri-apps/api/webview";
  import { getCurrentWindow } from "@tauri-apps/api/window";
  import { open, save } from "@tauri-apps/plugin-dialog";
  import About from "./lib/About.svelte";
  import CommandPalette from "./lib/CommandPalette.svelte";
  import MenuBar from "./lib/MenuBar.svelte";
  import DeviceView from "./lib/DeviceView.svelte";
  import SettingsDialog from "./lib/SettingsDialog.svelte";
  import StatusBar from "./lib/StatusBar.svelte";
  import TabBar from "./lib/TabBar.svelte";
  import UpdateDialog from "./lib/UpdateDialog.svelte";
  import ProtocolsDialog from "./lib/ProtocolsDialog.svelte";
  import { addons } from "./lib/addons.svelte";
  import WaveformView from "./lib/WaveformView.svelte";
  import DecoderDialog from "./lib/decode/DecoderDialog.svelte";
  import { catalog } from "./lib/decode/catalog.svelte";
  import type { DecoderUse } from "./lib/decode/decoding.svelte";
  import Welcome from "./lib/Welcome.svelte";
  import { buildMenus, isEnabled, itemForKey, menuCommands, menuForAltKey } from "./lib/menus";
  import type { Command } from "./lib/palette";
  import { loadSettings, settings, unzoomed, updateSettings } from "./lib/settings.svelte";
  import { type Tab, activeTab, changed, fileName, loadWorkspace, newTab, openCaptureFile, showTab, tabs, view } from "./lib/tabs.svelte";
  import type { TabKind } from "./lib/new-tab";
  import { appScheme } from "./lib/theme.svelte";
  import { checkForUpdate, type UpdateCheck } from "./lib/update";

  type AppInfo = { version: string; os: string; arch: string };

  let info = $state<AppInfo>();
  let ready = $state(false);
  let aboutOpen = $state(false);
  let settingsOpen = $state(false);
  let protocolsOpen = $state(false);
  /** The command palette's commands while it is open. */
  let palette: Command[] | null = $state(null);
  /** What looking for a newer version found, while it is shown. */
  let updateCheck: UpdateCheck | null = $state(null);
  /** The decoder dialog while it is open: for which tab, and which decoder of it, or null to add one. */
  let decoderDialog: { tab: Tab; index: number | null } | null = $state(null);

  /** Whether one of the app's own dialogs is open, which has the keyboard. */
  const dialogOpen = $derived(
    aboutOpen || settingsOpen || protocolsOpen || decoderDialog !== null || palette !== null || updateCheck !== null,
  );
  let menuBar: MenuBar;

  const menus = buildMenus({
    about: () => (aboutOpen = true),
    exit: () => void getCurrentWindow().close(),
    newTab,
    openFile: () => void openFile(),
    saveFile: () => void saveFile(),
    addDecoder: () => {
      const tab = activeTab();
      if (tab?.capture?.info) decoderDialog = { tab, index: null };
    },
    protocols: () => (protocolsOpen = true),
    settings: () => (settingsOpen = true),
    commandPalette: openPalette,
    checkUpdates: () => void lookForUpdate(true),
  });

  function saveDecoder(use: DecoderUse) {
    if (!decoderDialog) return;
    const { tab, index } = decoderDialog;
    if (index === null) tab.decoding.add(use);
    else tab.decoding.replace(index, use);
    changed();
    decoderDialog = null;
  }

  /** The files sigNIMA opens and saves. */
  const CAPTURE_FILES = [
    { name: "Capture files", extensions: ["sr", "vcd", "csv"] },
    { name: "sigrok session", extensions: ["sr"] },
    { name: "Value Change Dump", extensions: ["vcd"] },
    { name: "CSV", extensions: ["csv"] },
  ];

  /** Asks for a capture file, and opens it in a tab. */
  async function openFile() {
    const path = await open({ title: "Open capture file", multiple: false, directory: false, filters: CAPTURE_FILES });
    if (typeof path === "string") openCaptureFile(path);
  }

  /** Asks where to save the capture in front, as .sr, .vcd or .csv, and saves it there. */
  async function saveFile() {
    const tab = activeTab();
    const capture = tab?.capture;
    if (!tab || !capture?.info) return;
    const stem = fileName(capture.path).replace(/\.[^.]*$/, "");
    const path = await save({ title: "Save capture as", defaultPath: `${stem}.sr`, filters: CAPTURE_FILES.slice(1) });
    if (path) await capture.save(path, tab.savedNames());
  }

  /** What the + button and File > New tab open. */
  function onnew(kind: TabKind) {
    if (kind === "file") void openFile();
    else newTab(kind);
  }

  /**
   * Looks on GitHub for a newer sigNIMA. Asked from the Help menu, it says
   * what it found; when sigNIMA starts, it speaks only of a newer version
   * that was not skipped, and says nothing when GitHub cannot be reached.
   */
  async function lookForUpdate(asked: boolean) {
    if (!info) {
      return;
    }
    const check = await checkForUpdate(info.version);
    if (asked || (check.kind === "newer" && check.release.version !== settings.updates.skipped)) {
      updateCheck = check;
    }
  }

  /** Opens the command palette with what can be done now: the menus and the tabs. */
  function openPalette() {
    const commands = menuCommands(menus);
    tabs.forEach((tab, index) =>
      commands.push({
        label: `Go to ${tab.name}`,
        group: "Tab",
        checked: index === view.active,
        run: () => showTab(index),
      }),
    );
    palette = commands;
  }

  onMount(() => {
    catalog.start();
    // A capture file dropped on the window opens in a tab.
    const dropped = getCurrentWebview().onDragDropEvent((event) => {
      if (event.payload.type !== "drop") return;
      for (const path of event.payload.paths) {
        if (/\.(sr|vcd|csv)$/i.test(path)) openCaptureFile(path);
      }
    });
    const appInfo = invoke<AppInfo>("app_info").then((result) => (info = result));
    // The workspace waits for the settings, which say how much of it comes back.
    loadSettings()
      .catch((error) => console.error(error))
      .then(() => loadWorkspace())
      .catch((error) => console.error(error))
      .finally(() => (ready = true))
      // Once the tabs are back, if the settings let it.
      .then(() => appInfo)
      .then(() => (settings.updates.check ? lookForUpdate(false) : undefined))
      .catch((error) => console.error(error))
      // The protocols too: the status bar says when some can be updated.
      .then(() => addons.load())
      .then(() => (settings.updates.check ? addons.check() : undefined))
      .catch((error) => console.error(error));
    return () => void dropped.then((stop) => stop());
  });

  // The page and the window frame follow the theme.
  $effect(() => {
    document.documentElement.dataset.theme = appScheme();
  });
  $effect(() => {
    const theme = settings.theme;
    void getCurrentWindow().setTheme(theme === "system" ? null : theme);
  });

  function onkeydown(event: KeyboardEvent) {
    if (dialogOpen) {
      return;
    }
    const item = itemForKey(menus, event);
    if (item) {
      event.preventDefault();
      if (isEnabled(item)) {
        item.run?.();
      }
      return;
    }
    const menu = menuForAltKey(menus, event);
    if (menu !== null) {
      event.preventDefault();
      void menuBar.openMenu(menu);
    }
  }

  /** The web view's own menu, with its emoji and writing direction, only where text is typed. */
  function oncontextmenu(event: MouseEvent) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target?.closest("input, textarea, [contenteditable]")) {
      event.preventDefault();
    }
  }
</script>

<svelte:window {onkeydown} {oncontextmenu} />

<div class="app">
  <MenuBar bind:this={menuBar} {menus} onclose={() => {}} />
  <TabBar {onnew} />

  <main class="pane" style:--view-size={`${unzoomed(settings.font_size)}px`}>
    {#if ready}
      {#if tabs.length === 0 || view.welcome}
        <Welcome version={info?.version ?? ""} oncapture={() => newTab("device")} onopen={() => void openFile()} />
      {/if}
      <!-- Every tab stays, hidden behind the one in front, so it keeps what it showed. -->
      {#each tabs as tab, i (tab.id)}
        <div class="slot" class:hidden={i !== view.active || view.welcome}>
          {#if tab.kind === "device"}
            <DeviceView {tab} active={i === view.active && !view.welcome} ondecoder={(index) => (decoderDialog = { tab, index })} />
          {:else if tab.capture}
            <WaveformView {tab} active={i === view.active && !view.welcome} ondecoder={(index) => (decoderDialog = { tab, index })} />
          {/if}
        </div>
      {/each}
    {/if}
  </main>

  <StatusBar tab={activeTab()} {info} onprotocols={() => (protocolsOpen = true)} />
</div>

{#if settingsOpen}
  <SettingsDialog onclose={() => (settingsOpen = false)} />
{/if}

{#if protocolsOpen}
  <ProtocolsDialog onclose={() => (protocolsOpen = false)} />
{/if}

{#if palette}
  <CommandPalette commands={palette} onclose={() => (palette = null)} />
{/if}

{#if updateCheck && info}
  <UpdateDialog
    check={updateCheck}
    current={info.version}
    onskip={(version) => {
      updateSettings({ updates: { ...settings.updates, skipped: version } });
      updateCheck = null;
    }}
    onclose={() => (updateCheck = null)}
  />
{/if}

{#if decoderDialog && decoderDialog.tab.capture?.info}
  <DecoderDialog
    channels={decoderDialog.tab.labels}
    uses={decoderDialog.tab.decoding.uses}
    editing={decoderDialog.index === null ? null : { index: decoderDialog.index, use: decoderDialog.tab.decoding.uses[decoderDialog.index] }}
    onsave={saveDecoder}
    onclose={() => (decoderDialog = null)}
  />
{/if}

{#if aboutOpen && info}
  <About version={info.version} onclose={() => (aboutOpen = false)} />
{/if}

<style>
  .app {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .pane {
    position: relative;
    flex: 1;
    min-height: 0;
    background: var(--bg);
  }

  .slot {
    position: absolute;
    inset: 0;
  }

  .slot.hidden {
    display: none;
  }
</style>
