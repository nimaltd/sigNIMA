<script lang="ts">
  import { onMount } from "svelte";
  import type { ChannelView, Measure } from "./capture.svelte";
  import { settings, unzoomed } from "./settings.svelte";
  import type { Tab } from "./tabs.svelte";
  import { appScheme } from "./theme.svelte";
  import { CHANNEL_COLORS, CHANNEL_COLORS_LIGHT, formatCount, formatFrequency, formatTick, formatTime, tickStep, ticks } from "./waveform";

  // A capture's channels as waveforms: zoomed with the wheel at the pointer, moved by dragging, cursor A placed with a
  // click and B with Shift and a click. The pulse under the pointer is measured.
  let { tab, active }: { tab: Tab; active: boolean } = $props();

  const capture = $derived(tab.capture!);

  /** The names' column, and the ruler's band, in CSS pixels. */
  const GUTTER = 128;
  const RULER = 26;
  /** A drag starts once the pointer moved this far; less is a click. */
  const DRAG = 4;

  let host: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let height = $state(0);
  const traceWidth = $derived(Math.max(1, width - GUTTER));
  const rowHeight = $derived(Math.max(22, Math.round(unzoomed(settings.font_size) * 2.2)));

  /** What Rust last drew from, and for which range. */
  let views: ChannelView[] = [];
  let drawn = { from: 0, to: 1 };
  let fetching = false;
  let fetchAgain = false;

  let pointer: { x: number; y: number } | null = $state(null);
  let drag: { x: number; from: number; to: number; moved: boolean } | null = null;
  /** The channel under the pointer, the sample there, and its pulse. */
  let hover: { channel: number; at: number; measure: Measure | null } | null = $state(null);
  let between: { channel: number; edges: number } | null = $state(null);

  function sampleAt(x: number): number {
    return capture.from + ((x - GUTTER) / traceWidth) * (capture.to - capture.from);
  }

  function xOf(sample: number, from = capture.from, to = capture.to): number {
    return GUTTER + ((sample - from) / (to - from)) * traceWidth;
  }

  /** Asks Rust for what is in view; one request at a time, and the newest wins. */
  async function fetchView() {
    if (!capture.info || width === 0) return;
    if (fetching) {
      fetchAgain = true;
      return;
    }
    fetching = true;
    const range = { from: capture.from, to: capture.to };
    try {
      views = await capture.view(Math.round(traceWidth));
      drawn = range;
      draw();
    } catch (error) {
      capture.problem = String(error);
    } finally {
      fetching = false;
      if (fetchAgain) {
        fetchAgain = false;
        void fetchView();
      }
    }
  }

  function draw() {
    if (!canvas || !capture.info) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    const style = getComputedStyle(host);
    const color = (name: string) => style.getPropertyValue(name).trim();
    const font = unzoomed(settings.font_size);

    ctx.fillStyle = color("--bg");
    ctx.fillRect(0, 0, width, height);

    const info = capture.info;
    const rate = info.sample_rate;
    const span = capture.to - capture.from;

    // The ruler, and the grid under it.
    ctx.fillStyle = color("--panel");
    ctx.fillRect(0, 0, width, RULER);
    const step = tickStep(span / rate / traceWidth, 110);
    ctx.font = `${Math.round(font * 0.85)}px ${color("--font-mono")}`;
    ctx.textBaseline = "middle";
    for (const second of ticks(capture.from / rate, capture.to / rate, step)) {
      const x = Math.round(xOf(second * rate)) + 0.5;
      ctx.strokeStyle = color("--border");
      ctx.beginPath();
      ctx.moveTo(x, RULER);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.strokeStyle = color("--muted");
      ctx.beginPath();
      ctx.moveTo(x, RULER - 7);
      ctx.lineTo(x, RULER);
      ctx.stroke();
      ctx.fillStyle = color("--muted");
      ctx.fillText(formatTick(second, step), x + 4, RULER / 2);
    }

    // The channels.
    info.channels.forEach((name, index) => {
      const top = RULER + index * rowHeight;
      if (top > height) return;
      const high = top + rowHeight * 0.22;
      const low = top + rowHeight * 0.78;
      const wires = appScheme() === "light" ? CHANNEL_COLORS_LIGHT : CHANNEL_COLORS;
      const wire = wires[index % wires.length];

      if (hover?.channel === index) {
        ctx.fillStyle = color("--hover");
        ctx.fillRect(0, top, width, rowHeight);
      }
      ctx.strokeStyle = color("--border");
      ctx.beginPath();
      ctx.moveTo(0, top + rowHeight + 0.5);
      ctx.lineTo(width, top + rowHeight + 0.5);
      ctx.stroke();

      ctx.fillStyle = wire;
      ctx.fillRect(8, top + rowHeight / 2 - 5, 4, 10);
      ctx.fillStyle = color("--text");
      ctx.font = `${Math.round(font)}px ${color("--font-mono")}`;
      ctx.fillText(name.length > 12 ? `${name.slice(0, 11)}…` : name, 18, top + rowHeight / 2);

      const view = views[index];
      if (!view) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, top, traceWidth, rowHeight);
      ctx.clip();
      ctx.strokeStyle = wire;
      ctx.fillStyle = wire;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "miter";
      const y = (level: boolean) => (level ? high : low);
      if (view.edges) {
        // Every edge where it is, from the range Rust drew, moved to the range in view.
        let level = view.level;
        ctx.beginPath();
        ctx.moveTo(GUTTER, y(level));
        for (const edge of view.edges) {
          const x = xOf(edge, capture.from, capture.to);
          ctx.lineTo(x, y(level));
          level = !level;
          ctx.lineTo(x, y(level));
        }
        ctx.lineTo(GUTTER + traceWidth, y(level));
        ctx.stroke();
      } else if (view.columns) {
        // A pixel a column: a line where it holds a level, a block where it changes.
        const scale = (drawn.to - drawn.from) / span;
        const shift = ((drawn.from - capture.from) / span) * traceWidth;
        ctx.beginPath();
        let previous = -1;
        view.columns.forEach((value, column) => {
          const x = GUTTER + shift + column * scale;
          if (value === 2) {
            ctx.globalAlpha = 0.55;
            ctx.fillRect(x, high, Math.max(1, scale), low - high);
            ctx.globalAlpha = 1;
          } else {
            const level = value === 1;
            if (previous === (level ? 0 : 1)) {
              ctx.moveTo(x, high);
              ctx.lineTo(x, low);
            }
            ctx.moveTo(x, y(level));
            ctx.lineTo(x + Math.max(1, scale), y(level));
          }
          previous = value;
        });
        ctx.stroke();
      }
      ctx.restore();
    });

    // The cursors, and the pointer's line.
    const cursor = (sample: number | null, label: string, stroke: string) => {
      if (sample === null) return;
      const x = Math.round(xOf(sample)) + 0.5;
      if (x < GUTTER || x > width) return;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x, height);
      ctx.stroke();
      ctx.fillStyle = stroke;
      ctx.fillRect(x - 9, 2, 18, RULER - 6);
      ctx.fillStyle = color("--on-accent");
      ctx.font = `bold ${Math.round(font * 0.85)}px ${color("--font-ui")}`;
      ctx.fillText(label, x - 4, RULER / 2);
    };
    cursor(capture.cursorA, "A", color("--accent"));
    cursor(capture.cursorB, "B", color("--accent-2"));
    if (pointer && pointer.x > GUTTER && !drag?.moved) {
      ctx.strokeStyle = color("--muted");
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(Math.round(pointer.x) + 0.5, RULER);
      ctx.lineTo(Math.round(pointer.x) + 0.5, height);
      ctx.stroke();
      ctx.setLineDash([]);
    }
  }

  // What to fetch again: the range, the size and the rows. What to draw again: the cursors, the pointer, the theme.
  $effect(() => {
    void capture.info;
    void capture.from;
    void capture.to;
    void width;
    void height;
    void rowHeight;
    void fetchView();
  });
  $effect(() => {
    void capture.cursorA;
    void capture.cursorB;
    void pointer;
    void hover;
    void appScheme();
    draw();
  });

  /** Measures the pulse under the pointer: one question at a time. */
  let measuring = false;
  async function measureAt(x: number, y: number) {
    if (!capture.info || measuring) return;
    const channel = Math.floor((y - RULER) / rowHeight);
    if (x < GUTTER || y < RULER || channel >= capture.info.channels.length) {
      hover = null;
      return;
    }
    measuring = true;
    const at = sampleAt(x);
    try {
      hover = { channel, at, measure: await capture.measure(channel, at) };
      if (capture.cursorA !== null && capture.cursorB !== null) {
        between = { channel, edges: await capture.count(channel, capture.cursorA, capture.cursorB) };
      }
    } finally {
      measuring = false;
    }
  }

  function onwheel(event: WheelEvent) {
    event.preventDefault();
    const span = capture.to - capture.from;
    if (event.shiftKey || Math.abs(event.deltaX) > Math.abs(event.deltaY)) {
      const delta = event.shiftKey ? event.deltaY : event.deltaX;
      capture.pan((delta / traceWidth) * span);
      return;
    }
    capture.zoom(event.deltaY > 0 ? 1.25 : 0.8, sampleAt(Math.max(GUTTER, event.offsetX)));
  }

  function onpointerdown(event: PointerEvent) {
    if (event.button !== 0) return;
    canvas.setPointerCapture(event.pointerId);
    drag = { x: event.offsetX, from: capture.from, to: capture.to, moved: false };
  }

  function onpointermove(event: PointerEvent) {
    pointer = { x: event.offsetX, y: event.offsetY };
    if (drag) {
      const dx = event.offsetX - drag.x;
      if (Math.abs(dx) >= DRAG) drag.moved = true;
      if (drag.moved) {
        const shift = (dx / traceWidth) * (drag.to - drag.from);
        capture.setRange(drag.from - shift, drag.to - shift);
        return;
      }
    }
    void measureAt(event.offsetX, event.offsetY);
  }

  function onpointerup(event: PointerEvent) {
    if (drag && !drag.moved && event.offsetX >= GUTTER) {
      const sample = Math.round(sampleAt(event.offsetX));
      if (event.shiftKey) capture.cursorB = sample;
      else capture.cursorA = sample;
    }
    drag = null;
  }

  function onkeydown(event: KeyboardEvent) {
    if (!active || event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select")) return;
    const span = capture.to - capture.from;
    const keys: Record<string, () => void> = {
      Escape: () => {
        capture.cursorA = null;
        capture.cursorB = null;
        between = null;
      },
      Home: () => capture.fit(),
      ArrowLeft: () => capture.pan(-span / 10),
      ArrowRight: () => capture.pan(span / 10),
      "+": () => capture.zoom(0.5),
      "=": () => capture.zoom(0.5),
      "-": () => capture.zoom(2),
    };
    const run = keys[event.key];
    if (run) {
      event.preventDefault();
      run();
    }
  }

  onMount(() => {
    const resize = new ResizeObserver(() => {
      width = host.clientWidth;
      height = host.clientHeight;
    });
    resize.observe(host);
    return () => resize.disconnect();
  });

  const rate = $derived(capture.info?.sample_rate ?? 1);
  /** Seconds a pixel: a point on screen is told to this, and no finer. */
  const perPixel = $derived((capture.to - capture.from) / rate / traceWidth);
  const delta = $derived(
    capture.cursorA !== null && capture.cursorB !== null ? (capture.cursorB - capture.cursorA) / rate : null,
  );

  /** The pulse under the pointer, in words. */
  function pulseText(measure: Measure): string {
    const width = formatTime((measure.end - measure.start) / rate);
    const parts = [`${measure.high ? "high" : "low"} ${width}`];
    if (measure.period !== null && measure.high_width !== null) {
      parts.push(`period ${formatTime(measure.period / rate)} (${formatFrequency(rate / measure.period)})`);
      parts.push(`duty ${((measure.high_width / measure.period) * 100).toFixed(1)} %`);
    }
    return parts.join(", ");
  }
</script>

<svelte:window {onkeydown} />

<div class="waveforms">
  <div class="toolbar">
    {#if capture.info}
      <span class="what" title={capture.path}>{tab.name}</span>
      <span class="dim">
        {formatFrequency(capture.info.sample_rate)} · {formatCount(capture.info.samples)} samples ·
        {formatTime(capture.info.samples / capture.info.sample_rate)}
      </span>
      <button class="btn small" title="Come closer (+)" onclick={() => capture.zoom(0.5)}>Zoom in</button>
      <button class="btn small" title="Go back (-)" onclick={() => capture.zoom(2)}>Zoom out</button>
      <button class="btn small" title="The whole capture (Home)" onclick={() => capture.fit()}>Fit</button>
      <span class="spacer"></span>
      {#if capture.note}<span class="dim note" title={capture.note}>{capture.note}</span>{/if}
    {:else if capture.loading}
      <span class="dim">Opening {capture.path}...</span>
    {/if}
  </div>

  {#if capture.problem}
    <p class="problem">Could not open {capture.path}: {capture.problem}</p>
  {/if}

  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div class="canvas" bind:this={host}>
    <canvas
      bind:this={canvas}
      style:width={`${width}px`}
      style:height={`${height}px`}
      {onwheel}
      {onpointerdown}
      {onpointermove}
      {onpointerup}
      onpointerleave={() => {
        pointer = null;
        hover = null;
      }}
    ></canvas>
  </div>

  <div class="readout">
    <span class="a">A {capture.cursorA === null ? "click" : formatTick(capture.cursorA / rate, perPixel)}</span>
    <span class="b">B {capture.cursorB === null ? "Shift+click" : formatTick(capture.cursorB / rate, perPixel)}</span>
    {#if delta !== null}
      <span>B−A {formatTime(delta)}{delta !== 0 ? ` (${formatFrequency(1 / Math.abs(delta))})` : ""}</span>
      {#if between && capture.info}
        <span class="dim">{between.edges} edges on {capture.info.channels[between.channel]}</span>
      {/if}
    {/if}
    <span class="spacer"></span>
    {#if hover && capture.info}
      <span>
        <strong>{capture.info.channels[hover.channel]}</strong>
        at {formatTick(hover.at / rate, perPixel)}:
        {hover.measure ? pulseText(hover.measure) : "no edge on both sides"}
      </span>
    {/if}
  </div>
</div>

<style>
  .waveforms {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .toolbar,
  .readout {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px 12px;
    padding: 6px 12px;
    font-size: 12px;
    background: var(--panel);
    border-bottom: 1px solid var(--border);
  }

  .readout {
    min-height: 28px;
    font-family: var(--font-mono);
    border-top: 1px solid var(--border);
    border-bottom: 0;
  }

  .what {
    font-weight: 600;
  }

  .dim {
    color: var(--muted);
  }

  .note {
    max-width: 40ch;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .spacer {
    flex: 1;
  }

  .a {
    color: var(--accent);
  }

  .b {
    color: var(--accent-2);
  }

  .problem {
    margin: 8px 12px;
    color: var(--bad);
  }

  .canvas {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  canvas {
    display: block;
    cursor: crosshair;
    touch-action: none;
  }
</style>
