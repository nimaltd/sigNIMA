<script lang="ts">
  import { onMount } from "svelte";
  import { BAUDS, type Found, LENGTHS, SUMP_LENGTHS, analyzers, ratesOf, scanAnalyzers, triggerOf } from "./analyzers.svelte";
  import WaveformView from "./WaveformView.svelte";
  import { type Tab, changed } from "./tabs.svelte";
  import { formatCount, formatFrequency, formatTime } from "./waveform";

  // A capture tab: which analyzer, how fast, how long, Run and Stop, and how it
  // goes; once a run is done, its waveforms and decoders, as a file's are. A SUMP
  // analyzer also takes a baud rate and a trigger, and its length is in samples,
  // as many as its memory holds. A device sigrok-cli found has rates of its own.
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
  /** The kind of the analyzer chosen, even while it is not plugged in. */
  const kind: Found["kind"] = $derived(
    found?.kind ?? (tab.device.startsWith("sump:") ? "sump" : tab.device.startsWith("sigrok:") ? "sigrok" : "fx2"),
  );
  const rates = $derived(ratesOf(kind, found));
  const rate = $derived(tab.sampleRate || defaultRate(kind, rates));
  /** The length chosen, in seconds; 0 runs until stopped. */
  const seconds = $derived(tab.samples === 0 ? 0 : tab.samples / rate);
  const trigger = $derived(triggerOf(tab.trigger));

  onMount(() => {
    if (!analyzers.scanned) void scanAnalyzers().then(pickFirst);
    else pickFirst();
  });

  /** The rate a tab starts at: an FX2 board's fastest, 1 MHz for SUMP, and for sigrok-cli the device's fastest to 10 MHz. */
  function defaultRate(of: Found["kind"], list: number[]): number {
    if (of === "sump") return 1_000_000;
    if (of === "fx2") return 24_000_000;
    return list.filter((value) => value <= 10_000_000).at(-1) ?? list[0] ?? 1_000_000;
  }

  /**
   * A rate and length that suit an analyzer of a kind: a second at 24 MHz for an FX2 board, a second at its
   * fastest to 10 MHz for sigrok-cli, 4096 samples at 1 MHz for SUMP.
   */
  function suit(of: Found["kind"]) {
    const list = rates;
    const fits = tab.sampleRate > 0 && (list.length === 0 || list.includes(tab.sampleRate));
    if (of === "sump") {
      if (!fits) tab.sampleRate = defaultRate(of, list);
      if (!SUMP_LENGTHS.includes(tab.samples)) tab.samples = 4096;
    } else if (!fits || !LENGTHS.includes(tab.samples / tab.sampleRate)) {
      // SUMP's count of samples is no length in seconds.
      tab.sampleRate = defaultRate(of, list);
      tab.samples = tab.sampleRate;
    }
  }

  /**
   * The first FX2 board, or else the first analyzer sigrok-cli found, for a tab that has none yet. A serial port
   * is picked by hand, as nothing says what is on it, and so is sigrok's demo device.
   */
  function pickFirst() {
    if (!tab.device) {
      const board =
        analyzers.found.find((analyzer) => analyzer.kind === "fx2") ??
        analyzers.found.find((analyzer) => analyzer.kind === "sigrok" && !analyzer.id.startsWith("sigrok:demo"));
      if (board) tab.device = board.id;
    }
    if (!tab.sampleRate) suit(kind);
    changed();
  }

  function setDevice(id: string) {
    // `kind` follows the device at once: what it was must be read first.
    const before = kind;
    tab.device = id;
    if (kind !== before) suit(kind);
    changed();
  }

  function setRate(value: number) {
    if (kind === "fx2") {
      const length = seconds;
      tab.samples = Math.round(length * value);
    }
    tab.sampleRate = value;
    changed();
  }

  function setLength(value: number) {
    tab.samples = kind === "sump" ? value : Math.round(value * rate);
    changed();
  }

  function setTrigger(channel: string, high: boolean) {
    tab.trigger = channel === "" ? "" : `D${channel} ${high ? "high" : "low"}`;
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
      <select class="field" value={tab.device} disabled={tab.run.running} onchange={(event) => setDevice(event.currentTarget.value)}>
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
    {#if kind === "sump"}
      <label>
        Baud
        <select
          class="field"
          value={tab.baud || 115200}
          disabled={tab.run.running}
          onchange={(event) => {
            tab.baud = Number(event.currentTarget.value);
            changed();
          }}
        >
          {#each BAUDS as value (value)}
            <option {value}>{value}</option>
          {/each}
        </select>
      </label>
    {/if}
    <label>
      Rate
      <select class="field" value={rate} disabled={tab.run.running} onchange={(event) => setRate(Number(event.currentTarget.value))}>
        {#each rates as value (value)}
          <option {value}>{formatFrequency(value)}</option>
        {/each}
      </select>
    </label>
    {#if kind === "sump"}
      <label title="As many as the analyzer's memory holds, at most">
        Samples
        <select class="field" value={tab.samples} disabled={tab.run.running} onchange={(event) => setLength(Number(event.currentTarget.value))}>
          {#each SUMP_LENGTHS as value (value)}
            <option {value}>{formatCount(value)} · {formatTime(value / rate)}</option>
          {/each}
        </select>
      </label>
      <label title="The capture starts when this channel is at this level; a tenth of it comes from before">
        Trigger
        <select
          class="field"
          value={trigger ? String(trigger.channel) : ""}
          disabled={tab.run.running}
          onchange={(event) => setTrigger(event.currentTarget.value, trigger?.high ?? true)}
        >
          <option value="">None</option>
          {#each Array.from({ length: 32 }, (_, index) => index) as channel (channel)}
            <option value={String(channel)}>D{channel}</option>
          {/each}
        </select>
        {#if trigger}
          <select
            class="field"
            value={trigger.high ? "high" : "low"}
            disabled={tab.run.running}
            onchange={(event) => setTrigger(String(trigger.channel), event.currentTarget.value === "high")}
          >
            <option value="high">high</option>
            <option value="low">low</option>
          </select>
        {/if}
      </label>
    {:else}
      <label>
        Length
        <select class="field" value={seconds} disabled={tab.run.running} onchange={(event) => setLength(Number(event.currentTarget.value))}>
          {#each LENGTHS as value (value)}
            <option {value}>{lengthText(value)}</option>
          {/each}
        </select>
      </label>
    {/if}
    {#if tab.run.running}
      <button class="btn primary" title="Stop, keeping what came (Shift+F5)" onclick={() => tab.stopCapture()}>Stop</button>
    {:else}
      <button
        class="btn primary"
        title="Capture (F5)"
        disabled={!found}
        onclick={() => void tab.startCapture(found)}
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
      {:else if analyzers.scanned && !analyzers.found.some((analyzer) => analyzer.kind !== "sump") && !found}
        No analyzer found: on Windows an FX2 board needs the WinUSB driver, which Zadig installs, as for PulseView. A
        SUMP analyzer is picked by its serial port{analyzers.sigrok ? "" : ", and other analyzers need sigrok-cli"}.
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
      <p class="dim">
        A SUMP analyzer, such as an Open Bench Logic Sniffer or a microcontroller board running SUMP firmware, is
        picked by its serial port. Nothing is sent to a port until Run, and the analyzer says what it is before
        anything else.
      </p>
      <p class="dim">
        {#if analyzers.sigrok}
          Every other analyzer sigrok supports comes through sigrok-cli {analyzers.sigrok.version}, as do its
          demo device, to try sigNIMA with no analyzer at all.
        {:else}
          Every other analyzer sigrok supports, such as DSLogic, Kingst LA and the Raspberry Pi Pico, comes through
          sigrok-cli, once it is installed: sigNIMA finds it in PATH and where its installer puts it, or where
          SIGROK_CLI says.
        {/if}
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
