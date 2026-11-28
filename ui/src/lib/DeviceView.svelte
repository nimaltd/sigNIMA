<script lang="ts">
  import { onMount } from "svelte";
  import { LENGTHS, analyzers, scanAnalyzers } from "./analyzers.svelte";
  import WaveformView from "./WaveformView.svelte";
  import { type Tab, changed } from "./tabs.svelte";
  import { formatCount, formatFrequency, formatTime } from "./waveform";

  // A capture tab: which analyzer, how fast, how long, Run and Stop, and how it
  // goes; once a run is done, its waveforms and decoders, as a file's are.
  let {
    tab,
    active,
    ondecoder,
  }: {
    tab: Tab;
    active: boolean;
    ondecoder: (index: number | null) => void;
  } = $props();

  const found = $derived(analyzers.found.find((analyzer) => analyzer.id === tab.device));
  const rate = $derived(tab.sampleRate || 24_000_000);
  /** The length chosen, in seconds; 0 runs until stopped. */
  const seconds = $derived(tab.samples === 0 ? 0 : tab.samples / rate);

  onMount(() => {
    if (!analyzers.scanned) void scanAnalyzers().then(pickFirst);
    else pickFirst();
  });

  /** The first analyzer, for a tab that has none yet or one no longer plugged in, and the fastest rate. */
  function pickFirst() {
    if (!tab.sampleRate) {
      tab.sampleRate = 24_000_000;
      tab.samples = 24_000_000;
      changed();
    }
    if (!found && analyzers.found.length > 0 && !analyzers.found.some((analyzer) => analyzer.id === tab.device)) {
      tab.device = analyzers.found[0].id;
      changed();
    }
  }

  function setRate(value: number) {
    const length = seconds;
    tab.sampleRate = value;
    tab.samples = Math.round(length * value);
    changed();
  }

  function setLength(value: number) {
    tab.samples = Math.round(value * rate);
    changed();
  }

  function lengthText(value: number): string {
    return value === 0 ? "Until stopped" : formatTime(value);
  }

  const progress = $derived(tab.run.progress);
</script>

<div class="device">
  <div class="bar">
    <label>
      Analyzer
      <select
        class="field"
        value={tab.device}
        disabled={tab.run.running}
        onchange={(event) => {
          tab.device = event.currentTarget.value;
          changed();
        }}
      >
        {#if !found}
          <option value={tab.device}>{analyzers.found.length === 0 ? "None plugged in" : tab.device || "Pick one"}</option>
        {/if}
        {#each analyzers.found as analyzer (analyzer.id)}
          <option value={analyzer.id}>{analyzer.name}</option>
        {/each}
      </select>
    </label>
    <button class="btn small" disabled={analyzers.scanning || tab.run.running} onclick={() => void scanAnalyzers().then(pickFirst)}>
      {analyzers.scanning ? "Looking..." : "Look again"}
    </button>
    <label>
      Rate
      <select class="field" value={rate} disabled={tab.run.running} onchange={(event) => setRate(Number(event.currentTarget.value))}>
        {#each analyzers.rates as value (value)}
          <option {value}>{formatFrequency(value)}</option>
        {/each}
      </select>
    </label>
    <label>
      Length
      <select class="field" value={seconds} disabled={tab.run.running} onchange={(event) => setLength(Number(event.currentTarget.value))}>
        {#each LENGTHS as value (value)}
          <option {value}>{lengthText(value)}</option>
        {/each}
      </select>
    </label>
    {#if tab.run.running}
      <button class="btn primary" title="Stop, keeping what came (Shift+F5)" onclick={() => tab.stopCapture()}>Stop</button>
    {:else}
      <button
        class="btn primary"
        title="Capture (F5)"
        disabled={!found}
        onclick={() => void tab.startCapture(found?.wide ?? false)}
      >
        Run
      </button>
    {/if}
    <span class="status" class:bad={tab.run.problem || (progress?.lost ?? 0) > 0}>
      {#if tab.run.problem}
        {tab.run.problem}
      {:else if progress}
        {progress.state}{progress.samples > 0 ? `: ${formatCount(progress.samples)} samples in ${formatTime(progress.seconds)}` : ""}
        {#if progress.lost > 0}· {formatCount(progress.lost)} samples lost: USB could not keep up at this rate{/if}
      {:else if analyzers.problem}
        {analyzers.problem}
      {:else if analyzers.scanned && analyzers.found.length === 0}
        No FX2 analyzer plugged in. On Windows it needs the WinUSB driver, which Zadig installs, as for PulseView.
      {/if}
    </span>
  </div>

  {#if tab.capture}
    <div class="waves">
      <WaveformView {tab} {active} {ondecoder} />
    </div>
  {:else}
    <div class="hint">
      <p>Pick the analyzer, the rate and how long, and press Run.</p>
      <p class="dim">
        FX2 boards get sigrok's fx2lafw firmware each time they are plugged in, as PulseView does. The capture
        comes as it is taken, and its waveforms and decoders work as a file's do.
      </p>
    </div>
  {/if}
</div>

<style>
  .device {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .bar {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 8px 12px;
    padding: 6px 12px;
    font-size: 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }

  label {
    display: flex;
    align-items: center;
    gap: 6px;
    color: var(--muted);
  }

  .bar .field {
    height: 26px;
    font-size: 12px;
  }

  .status {
    color: var(--muted);
  }

  .status.bad {
    color: var(--bad);
  }

  .waves {
    flex: 1;
    min-height: 0;
  }

  .hint {
    padding: 24px 2ch;
    font-size: var(--view-size, 13px);
  }

  .hint p {
    margin: 0 0 8px;
  }

  .dim {
    color: var(--muted);
  }
</style>
