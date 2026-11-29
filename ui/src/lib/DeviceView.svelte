<script lang="ts">
  import { onMount } from "svelte";
  import { BAUDS, type Found, LENGTHS, SUMP_LENGTHS, analyzers, ratesOf, scanAnalyzers } from "./analyzers.svelte";
  import WaveformView from "./WaveformView.svelte";
  import { MOST_RUNS, type Tab, changed } from "./tabs.svelte";
  import { MARKS, WORDS, conditionsOf, levelsOnly, nextWhen, summaryOf, withChannel } from "./trigger";
  import { formatCount, formatFrequency, formatTime } from "./waveform";

  // A capture tab: which analyzer, how fast, how long, Run and Stop, and how it
  // goes; once a run is done, its waveforms and decoders, as a file's are. A SUMP
  // analyzer also takes a baud rate, and its length is in samples, as many as its
  // memory holds. A device sigrok-cli found has rates of its own. A trigger, each
  // channel's edge or level, starts the capture; Run again keeps the last runs.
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
  /** The trigger's channels: as many as the analyzer has, named as it names them. */
  const triggerChannels = $derived(
    kind === "sump" ? 32 : kind === "sigrok" ? (found?.channels?.length ?? 8) : found?.wide ? 16 : 8,
  );
  const conditions = $derived(new Map(conditionsOf(tab.trigger).map((condition) => [condition.channel, condition.when])));
  /** A SUMP analyzer triggers on levels alone. */
  const levels = $derived(kind === "sump");

  function channelName(channel: number): string {
    return kind === "sigrok" ? (found?.channels?.[channel] ?? `D${channel}`) : `D${channel}`;
  }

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

  /** A click on a channel's trigger button: what it waits for goes round. */
  function stepTrigger(channel: number) {
    tab.trigger = withChannel(tab.trigger, channel, nextWhen(conditions.get(channel), levels));
    changed();
  }

  /** What the view can show while a capture runs: the newest so many seconds, or with 0 all of it. */
  const FOLLOWS = [0, 0.001, 0.01, 0.1, 1, 10];

  /** Shows the newest `seconds` while it runs, from now on and at once; 0 shows the whole capture. */
  function setFollow(seconds: number) {
    tab.follow = seconds;
    changed();
    const capture = tab.capture;
    if (!capture?.info) return;
    if (seconds > 0) capture.showEnd(seconds * capture.info.sample_rate);
    else capture.fit();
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
      <select class="field analyzer" title={found?.name ?? ""} value={tab.device} disabled={tab.run.running} onchange={(event) => setDevice(event.currentTarget.value)}>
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
    {:else}
      <label>
        Length
        <select class="field" value={seconds} disabled={tab.run.running} onchange={(event) => setLength(Number(event.currentTarget.value))}>
          {#each LENGTHS as value (value)}
            <option {value}>{lengthText(value)}</option>
          {/each}
        </select>
      </label>
      <label
        title="While it runs, the view shows the whole capture, or the newest so many seconds as they come. Looking further back, it stays there; End goes back to the newest."
      >
        Show
        <select class="field" value={tab.follow} onchange={(event) => setFollow(Number(event.currentTarget.value))}>
          {#each FOLLOWS as value (value)}
            <option {value}>{value === 0 ? "all of it" : `the last ${formatTime(value)}`}</option>
          {/each}
        </select>
      </label>
    {/if}
    <button
      class="btn small"
      class:on={tab.showTrigger || conditions.size > 0}
      aria-pressed={tab.showTrigger}
      title={conditions.size > 0
        ? `Starts when ${summaryOf(tab.trigger, channelName)}`
        : "When the capture starts: each channel's edge or level, all at once"}
      onclick={() => (tab.showTrigger = !tab.showTrigger)}
    >
      Trigger
    </button>
    <label class="check" title="Run again and again, keeping the last {MOST_RUNS} runs, until stopped">
      <input
        type="checkbox"
        checked={tab.again}
        onchange={(event) => {
          tab.again = event.currentTarget.checked;
          changed();
        }}
      />
      Again
    </label>
    {#if tab.again}
      <input
        class="field stop-on"
        placeholder="Stop on decoded text"
        title="Running again stops at the first run whose decoders find this text, and shows it"
        spellcheck="false"
        value={tab.stopOn}
        oninput={(event) => {
          tab.stopOn = event.currentTarget.value;
          changed();
        }}
      />
    {/if}
    {#if tab.run.running || tab.run.between}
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
    {#if tab.runs.length > 1}
      <select
        class="field"
        title="The runs kept, the newest last"
        value={tab.capture ? tab.runs.indexOf(tab.capture) : -1}
        onchange={(event) => tab.showRun(Number(event.currentTarget.value))}
      >
        {#each tab.runs as run, index (run)}
          <option value={index}>Run {run.run}</option>
        {/each}
      </select>
    {/if}
    <span class="status" class:bad={tab.run.problem || (progress?.lost ?? 0) > 0} class:found={tab.run.note.startsWith("Found")}>
      {#if tab.run.problem}
        {tab.run.problem}
      {:else if tab.run.note}
        {tab.run.note}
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

  {#if tab.showTrigger}
    <div class="trigger">
      <span class="dim">
        {levels ? "Starts when every channel set here has its level: a SUMP analyzer triggers on levels." : "Starts when every channel set here does so at once."}
        A tenth of the capture comes from before it.
      </span>
      <span class="channels">
        {#each Array.from({ length: triggerChannels }, (_, index) => index) as channel (channel)}
          {@const when = conditions.get(channel)}
          <button
            class="channel"
            class:set={when !== undefined}
            disabled={tab.run.running}
            title={when ? `${channelName(channel)} ${WORDS[when]}` : `${channelName(channel)}: any`}
            onclick={() => stepTrigger(channel)}
          >
            <span class="name">{channelName(channel)}</span>
            <span class="mark">{when ? MARKS[when] : "·"}</span>
          </button>
        {/each}
      </span>
      {#if levels && !levelsOnly(tab.trigger)}
        <span class="bad">A SUMP analyzer triggers on levels, high or low: take the edges out.</span>
      {/if}
      <button
        class="btn small"
        disabled={tab.run.running || conditions.size === 0}
        onclick={() => {
          tab.trigger = "";
          changed();
        }}
      >
        None
      </button>
    </div>
  {/if}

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
          Every other analyzer sigrok supports, such as DSLogic, Saleae's Logic16 and Logic Pro and ASIX SIGMA, comes
          through sigrok-cli, once it is installed, and with sigrok's newer builds Kingst LA and the Raspberry Pi Pico
          too: sigNIMA finds it in PATH and where its installer puts it, or where SIGROK_CLI says.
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

  /* An analyzer's name can be long: it is cut, and the list shows it whole. */
  .bar .analyzer {
    max-width: 260px;
  }

  .status {
    color: var(--muted);
  }

  .status.bad,
  .bad {
    color: var(--bad);
  }

  .status.found {
    color: var(--accent);
  }

  .btn.on {
    border-color: var(--accent);
  }

  .check {
    gap: 4px;
    color: var(--text);
  }

  .stop-on {
    width: 18ch;
  }

  .trigger {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 6px 12px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
  }

  .channels {
    display: flex;
    flex-wrap: wrap;
    gap: 4px;
  }

  .channel {
    display: inline-flex;
    align-items: center;
    gap: 4px;
    min-width: 52px;
    height: 24px;
    padding: 0 6px;
    font: inherit;
    font-family: var(--font-mono);
    color: var(--muted);
    background: var(--bg);
    border: 1px solid var(--border);
    border-radius: 4px;
    cursor: pointer;
  }

  .channel.set {
    color: var(--text);
    border-color: var(--accent);
  }

  .channel .mark {
    margin-left: auto;
    font-weight: 700;
    color: var(--accent);
  }

  .channel:disabled {
    cursor: default;
    opacity: 0.6;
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
