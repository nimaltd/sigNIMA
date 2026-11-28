<script lang="ts">
  import { NEW_TABS } from "./new-tab";
  import { isBuilt, phaseName } from "./roadmap";
  import type { Tab } from "./tabs.svelte";

  // A tab whose phase is not built yet: what it will do, and when it comes.
  let { tab }: { tab: Tab } = $props();

  const entry = $derived(NEW_TABS.find((item) => item.kind === tab.kind));
  const DOES: Record<Tab["kind"], string[]> = {
    device: [
      "Pick a logic analyzer, its channels, the sample rate and how long, and press Run.",
      "FX2 boards with fx2lafw first, then SUMP over serial, then every device sigrok-cli supports.",
      "Long captures go straight to disk; the waveforms and the decoders read them from there.",
    ],
    file: [
      "Open sigrok's .sr, VCD, CSV or Saleae's binary export, and save .sr, VCD and CSV.",
      "Waveforms from the whole capture down to single samples, with cursors and measurements.",
      "What sigNIMA saves, PulseView opens.",
    ],
  };
</script>

<div class="planned">
  <h2>{entry?.label ?? tab.name}</h2>
  {#if entry && !isBuilt(entry.phase)}
    <p class="when">Comes in Phase {entry.phase}: {phaseName(entry.phase)}.</p>
  {/if}
  <ul>
    {#each DOES[tab.kind] as line (line)}
      <li>{line}</li>
    {/each}
  </ul>
</div>

<style>
  .planned {
    height: 100%;
    padding: 24px 2ch;
    overflow: auto;
    box-sizing: border-box;
    font-size: var(--view-size, 13px);
  }

  h2 {
    margin: 0 0 8px;
    font-size: 1.3em;
  }

  .when {
    margin: 0 0 16px;
    color: var(--accent);
  }

  ul {
    margin: 0;
    padding-left: 2ch;
    color: var(--muted);
    line-height: 1.7;
  }
</style>
