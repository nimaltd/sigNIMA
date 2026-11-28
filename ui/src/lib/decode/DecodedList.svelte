<script lang="ts">
  import { invoke } from "@tauri-apps/api/core";
  import { save } from "@tauri-apps/plugin-dialog";
  import type { CaptureState } from "../capture.svelte";
  import { formatCount, formatTick } from "../waveform";
  import type { Annotation } from "./engine";
  import type { Decoding } from "./decoding.svelte";

  // What the decoders found, one line each, searched and exported to CSV. Only
  // the lines on screen are drawn, so a list of a million costs nothing.
  let {
    decoding,
    capture,
    onpick,
  }: {
    decoding: Decoding;
    capture: CaptureState;
    /** Shows a line's place in the waveforms. */
    onpick: (annotation: Annotation) => void;
  } = $props();

  const LINE = 22;

  type Line = Annotation & { decoder: string; rowName: string };

  /** Which rows the list shows: one of them, or all. */
  let rowKey = $state("");
  let search = $state("");
  let top = $state(0);
  let viewHeight = $state(200);

  const rows = $derived.by(() => {
    void decoding.version;
    const out: { key: string; label: string }[] = [];
    decoding.uses.forEach((use, index) => {
      const meta = decoding.meta(use);
      if (!meta) return;
      for (const [row, name] of Object.entries(meta.rows)) {
        if (decoding.found[index]?.rows.has(row)) out.push({ key: `${index}:${row}`, label: `${meta.name}: ${name}` });
      }
    });
    return out;
  });

  // The first row with something in it, until one is picked: UART's data, not its bits.
  $effect(() => {
    if (rowKey !== "all" && !rows.some((row) => row.key === rowKey)) rowKey = rows[0]?.key ?? "all";
  });

  const lines = $derived.by(() => {
    void decoding.version;
    const out: Line[] = [];
    decoding.uses.forEach((use, index) => {
      const meta = decoding.meta(use);
      const found = decoding.found[index];
      if (!meta || !found) return;
      for (const [row, list] of found.rows) {
        if (rowKey !== "all" && rowKey !== `${index}:${row}`) continue;
        for (const annotation of list) out.push({ ...annotation, decoder: meta.name, rowName: meta.rows[row] ?? row });
      }
    });
    if (rowKey === "all") out.sort((a, b) => a.start - b.start);
    const wanted = search.trim().toLowerCase();
    return wanted ? out.filter((line) => line.text.toLowerCase().includes(wanted)) : out;
  });

  const rate = $derived(capture.info?.sample_rate ?? 1);
  const first = $derived(Math.max(0, Math.floor(top / LINE) - 5));
  const shown = $derived(lines.slice(first, first + Math.ceil(viewHeight / LINE) + 10));

  /** The list as CSV: a line each, with its time in seconds. */
  async function exportCsv() {
    const path = await save({ title: "Export decoded list", defaultPath: "decoded.csv", filters: [{ name: "CSV", extensions: ["csv"] }] });
    if (!path) return;
    const quote = (text: string) => (/[",\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text);
    const out = ["Start (s),End (s),Decoder,Row,Text"];
    for (const line of lines) {
      out.push([line.start / rate, line.end / rate, quote(line.decoder), quote(line.rowName), quote(line.text)].join(","));
    }
    try {
      await invoke("save_text", { path, text: `${out.join("\n")}\n` });
      capture.note = `Exported ${formatCount(lines.length)} lines to ${path}`;
    } catch (error) {
      capture.note = `Not exported: ${error}`;
    }
  }
</script>

<div class="list">
  <div class="bar">
    <select class="field" bind:value={rowKey} aria-label="Which rows">
      {#each rows as row (row.key)}
        <option value={row.key}>{row.label}</option>
      {/each}
      <option value="all">Every row</option>
    </select>
    <input class="field search" placeholder="Find" spellcheck="false" bind:value={search} />
    <span class="dim">{formatCount(lines.length)} lines</span>
    <span class="spacer"></span>
    <button class="btn small" disabled={lines.length === 0} onclick={() => void exportCsv()}>CSV...</button>
  </div>
  <div class="lines" bind:clientHeight={viewHeight} onscroll={(event) => (top = event.currentTarget.scrollTop)}>
    <div style:height={`${lines.length * LINE}px`} class="room">
      {#each shown as line, offset (first + offset)}
        <button class="line" style:top={`${(first + offset) * LINE}px`} onclick={() => onpick(line)}>
          <span class="time">{formatTick(line.start / rate, 1 / rate)}</span>
          <span class="dim">{line.decoder}</span>
          <span class="dim">{line.rowName}</span>
          <span class="text">{line.text}</span>
        </button>
      {/each}
    </div>
  </div>
</div>

<style>
  .list {
    display: flex;
    flex-direction: column;
    height: 30%;
    min-height: 120px;
    border-top: 1px solid var(--border);
  }

  .bar {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 4px 12px;
    font-size: 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }

  .bar .field {
    height: 26px;
    font-size: 12px;
  }

  .search {
    width: 200px;
  }

  .dim {
    color: var(--muted);
  }

  .spacer {
    flex: 1;
  }

  .lines {
    flex: 1;
    min-height: 0;
    overflow-y: auto;
  }

  .room {
    position: relative;
  }

  .line {
    position: absolute;
    left: 0;
    right: 0;
    display: grid;
    grid-template-columns: 18ch 10ch 12ch minmax(0, 1fr);
    gap: 12px;
    height: 22px;
    padding: 0 12px;
    font-family: var(--font-mono);
    font-size: var(--view-size, 13px);
    color: var(--text);
    text-align: left;
    white-space: nowrap;
    background: none;
    border: 0;
    cursor: pointer;
  }

  .line:hover {
    background: var(--hover);
  }

  .line > span {
    overflow: hidden;
    text-overflow: ellipsis;
  }

  .time {
    color: var(--accent);
  }
</style>
