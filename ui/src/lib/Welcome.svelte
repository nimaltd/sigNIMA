<script lang="ts">
  import { onMount } from "svelte";
  import { openUrl } from "@tauri-apps/plugin-opener";
  import { SIGROK_DOWNLOADS, analyzers, scanAnalyzers } from "./analyzers.svelte";
  import Donate from "./Donate.svelte";
  import { logo } from "./logo";
  import { NEW_TABS } from "./new-tab";
  import { CURRENT_PHASE, GITHUB, PHASES, PLAN, phaseName } from "./roadmap";
  import { shortcutLabel } from "./shortcuts";

  // The page each app opens on, as terNIMA's, netNIMA's, bleNIMA's and libNIMA's: the
  // logo, what sigNIMA is, where to read more, and how to start.
  let {
    version,
    oncapture,
    onopen,
  }: {
    version: string;
    /** Opens a new capture tab. */
    oncapture: () => void;
    /** Asks for a capture file, and opens it. */
    onopen: () => void;
  } = $props();

  const capture = NEW_TABS[0];
  const file = NEW_TABS[1];
  const drawn = logo();
  const lastPhase = PHASES[PHASES.length - 1].number;

  onMount(() => {
    if (!analyzers.scanned) void scanAnalyzers();
  });

  /** The analyzers plugged in: a serial port is only a place a SUMP analyzer may be, and sigrok's demo is no analyzer. */
  const boards = $derived(
    analyzers.found.filter((found) => found.kind === "fx2" || (found.kind === "sigrok" && !found.id.startsWith("sigrok:demo"))),
  );
</script>

<div class="welcome">
  <div class="donate">
    <Donate app="sigNIMA" />
  </div>

  <svg
    class="logo"
    width={drawn.width}
    height={drawn.height}
    viewBox="0 0 {drawn.width} {drawn.height}"
    role="img"
    aria-label="sigNIMA"
  >
    <path class="sig-shadow" d={drawn.sigShadow} />
    <path class="sig-face" d={drawn.sigFace} />
    <path class="nima-shadow" d={drawn.nimaShadow} />
    <path class="nima-face" d={drawn.nimaFace} />
  </svg>

  <div class="lines">
    <p><span class="version">v{version}</span>&nbsp; a logic analyzer for embedded developers</p>
    <p><button class="link" onclick={() => void openUrl(GITHUB)}>{GITHUB}</button></p>
    <p><span class="dim">Plan:</span> <button class="link" onclick={() => void openUrl(PLAN)}>{PLAN}</button></p>
  </div>

  <div class="table">
    <span class="label">Phase</span>
    <span>{CURRENT_PHASE} of {lastPhase}: {phaseName(CURRENT_PHASE)}</span>
    <span class="label">Next</span>
    <span>Phase {CURRENT_PHASE + 1}: {phaseName(CURRENT_PHASE + 1)}</span>
    <span class="label">Plugged in</span>
    <span class:dim={boards.length === 0}>
      {boards.length > 0 ? boards.map((found) => found.name).join(", ") : analyzers.scanned ? "no analyzer" : "..."}
    </span>
    <span class="label">sigrok-cli</span>
    {#if analyzers.sigrok}
      <span title={analyzers.sigrok.path}>{analyzers.sigrok.version}: every analyzer sigrok supports, through it</span>
    {:else if analyzers.scanned}
      <span class="dim">
        not found: it brings DSLogic, Kingst, the Pico and 200 more.
        <button class="link" onclick={() => void openUrl(SIGROK_DOWNLOADS)}>Get it</button>
      </span>
    {:else}
      <span class="dim">...</span>
    {/if}
    <span class="label">Analyzers</span>
    <span>FX2 boards with fx2lafw, SUMP analyzers on a serial port, and sigrok-cli's</span>
    <span class="label">Files</span>
    <span>sigrok's .sr, VCD, CSV and Saleae's binary export</span>
    <span class="label">Decoders</span>
    <span>from sigNIMA-addon, updated in Decode &gt; Protocols, and any you write, in YAML or JavaScript, in a folder of your own</span>
  </div>

  <div class="lines">
    <p class="dim">Open a capture file with this button, File &gt; New tab, or by dropping it on this window.</p>
    <p class="dim">No firmware of its own: each analyzer works with the firmware it already uses.</p>
  </div>

  <div class="buttons">
    <button class="btn primary open" onclick={onopen}>
      Open capture file...
      {#if file.shortcut}<span class="key">{shortcutLabel(file.shortcut)}</span>{/if}
    </button>
    <button class="btn open" onclick={oncapture}>
      New capture
      {#if capture.shortcut}<span class="key">{shortcutLabel(capture.shortcut)}</span>{/if}
    </button>
  </div>
</div>

<style>
  /* The same colors as the logo in terNIMA's welcome text and libNIMA's welcome page. */
  .welcome {
    --logo-teal: #2dd4bf;
    --logo-teal-shadow: #135950;
    --logo-orange: #fb923c;
    --logo-orange-shadow: #693d19;

    height: 100%;
    padding: 18px 2ch;
    overflow: auto;
    font-family: var(--font-mono);
    font-size: 14px;
    font-variant-ligatures: none;
    line-height: 18px;
    box-sizing: border-box;
  }

  :global(:root[data-theme="light"]) .welcome {
    --logo-teal: #0d9488;
    --logo-teal-shadow: #99f6e4;
    --logo-orange: #ea580c;
    --logo-orange-shadow: #fed7aa;
  }

  .logo {
    display: block;
    shape-rendering: crispEdges;
  }

  /* At the right, beside the rest, which flows around it. */
  .donate {
    float: right;
    margin: 0 0 12px 3ch;
  }

  .sig-face {
    fill: var(--logo-teal);
  }

  .sig-shadow {
    fill: var(--logo-teal-shadow);
  }

  .nima-face {
    fill: var(--logo-orange);
  }

  .nima-shadow {
    fill: none;
    stroke: var(--logo-orange-shadow);
    stroke-width: 1;
  }

  .lines {
    margin-top: 18px;
  }

  p {
    margin: 0;
  }

  .version {
    color: var(--accent);
  }

  .dim,
  .link {
    color: var(--muted);
  }

  .link {
    padding: 0;
    font: inherit;
    background: none;
    border: 0;
    cursor: pointer;
  }

  .link:hover {
    color: var(--accent);
    text-decoration: underline;
  }

  .table {
    display: grid;
    grid-template-columns: 14ch minmax(0, 1fr);
    margin-top: 18px;
    white-space: pre-wrap;
  }

  .label {
    color: var(--muted);
    white-space: nowrap;
  }

  .buttons {
    display: flex;
    flex-wrap: wrap;
    gap: 8px;
    margin-top: 18px;
  }

  .open {
    font-family: var(--font-ui);
    font-size: 13px;
  }

  .key {
    margin-left: 8px;
    opacity: 0.7;
  }
</style>
