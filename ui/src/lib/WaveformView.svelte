<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { ChannelView, Measure } from "./capture.svelte";
  import { settings, unzoomed } from "./settings.svelte";
  import { catalog } from "./decode/catalog.svelte";
  import DecodedList from "./decode/DecodedList.svelte";
  import type { Annotation } from "./decode/engine";
  import { type Tab, changed } from "./tabs.svelte";
  import { appScheme } from "./theme.svelte";
  import {
    CHANNEL_COLORS,
    CHANNEL_COLORS_LIGHT,
    formatCount,
    formatFrequency,
    formatTick,
    formatTime,
    laneBoxes,
    tickStep,
    ticks,
  } from "./waveform";

  // A capture's channels as waveforms: zoomed with the wheel at the pointer, moved by dragging, cursor A placed with a
  // click and B with Shift and a click. The pulse under the pointer is measured.
  let {
    tab,
    active,
    ondecoder,
  }: {
    tab: Tab;
    active: boolean;
    /** Opens the decoder dialog: to change the decoder at this place in the tab's list, or with null to add one. */
    ondecoder: (index: number | null) => void;
  } = $props();

  /** The decoders' colors, in the order they were added. */
  const DECODER_COLORS = ["#2dd4bf", "#fb923c", "#60a5fa", "#f472b6", "#a3e635", "#facc15"];

  /** A row of what a decoder found, under the channels. */
  type Lane = { use: number; row: string; label: string; list: Annotation[]; color: string };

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
  /** Each channel's row: where it starts and how high it is, double for a signal shown double. */
  const layout = $derived.by(() => {
    const tall = new Set(tab.tall);
    const tops: number[] = [];
    const heights: number[] = [];
    let y = RULER;
    (capture.info?.channels ?? []).forEach((_, index) => {
      const size = tall.has(index) ? rowHeight * 2 : rowHeight;
      tops.push(y);
      heights.push(size);
      y += size;
    });
    return { tops, heights, end: y };
  });

  /** The channel whose row is at `y`, or -1 for none. */
  function channelAt(y: number): number {
    return layout.tops.findIndex((top, index) => y >= top && y < top + layout.heights[index]);
  }
  const laneHeight = $derived(Math.max(18, Math.round(unzoomed(settings.font_size) * 1.7)));

  /** Every row a decoder found something in, in the decoders' order and their rows' order. */
  const lanes = $derived.by((): Lane[] => {
    void tab.decoding.version;
    const out: Lane[] = [];
    tab.decoding.uses.forEach((use, index) => {
      const meta = tab.decoding.meta(use);
      const found = tab.decoding.found[index];
      if (!meta || !found) return;
      for (const [row, name] of Object.entries(meta.rows)) {
        const list = found.rows.get(row);
        if (list && list.length > 0) {
          out.push({ use: index, row, label: `${meta.name} ${name}`, list, color: DECODER_COLORS[index % DECODER_COLORS.length] });
        }
      }
    });
    return out;
  });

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
      scheduleDraw();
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

  // Drawing runs on every move of the pointer: what it reads of the reactive state it reads once, into plain
  // numbers, as each read of a $state costs, and a lane of a million decoded bytes would read it millions of times.
  function draw() {
    if (!canvas || !capture.info) return;
    const ratio = window.devicePixelRatio || 1;
    const pixelsWide = Math.round(width * ratio);
    const pixelsHigh = Math.round(height * ratio);
    // A new size clears the canvas and its settings; the same size keeps the buffer, so they are set again here.
    if (canvas.width !== pixelsWide || canvas.height !== pixelsHigh) {
      canvas.width = pixelsWide;
      canvas.height = pixelsHigh;
    }
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1;
    ctx.setLineDash([]);
    const style = getComputedStyle(host);
    const colors = new Map<string, string>();
    const color = (name: string) => {
      let found = colors.get(name);
      if (found === undefined) {
        found = style.getPropertyValue(name).trim();
        colors.set(name, found);
      }
      return found;
    };
    const font = unzoomed(settings.font_size);
    const info = capture.info;
    const rate = info.sample_rate;
    const from = capture.from;
    const to = capture.to;
    const span = to - from;
    const trace = traceWidth;
    const xOf = (sample: number) => GUTTER + ((sample - from) / span) * trace;
    const theme = appScheme();
    const hovered = hover?.channel ?? -1;
    const rowTops = layout.tops;
    const rowHeights = layout.heights;
    const laneRows = laneHeight;

    ctx.fillStyle = color("--bg");
    ctx.fillRect(0, 0, width, height);

    // The ruler, and the grid under it.
    ctx.fillStyle = color("--panel");
    ctx.fillRect(0, 0, width, RULER);
    const step = tickStep(span / rate / trace, 110);
    ctx.font = `${Math.round(font * 0.85)}px ${color("--font-mono")}`;
    ctx.textBaseline = "middle";
    for (const second of ticks(from / rate, to / rate, step)) {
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
    const wires = theme === "light" ? CHANNEL_COLORS_LIGHT : CHANNEL_COLORS;
    info.channels.forEach((name, index) => {
      const top = rowTops[index];
      const rows = rowHeights[index];
      if (top > height) return;
      const high = top + rows * 0.22;
      const low = top + rows * 0.78;
      const wire = wires[index % wires.length];

      if (hovered === index) {
        ctx.fillStyle = color("--hover");
        ctx.fillRect(0, top, width, rows);
      }
      ctx.strokeStyle = color("--border");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, top + rows + 0.5);
      ctx.lineTo(width, top + rows + 0.5);
      ctx.stroke();

      ctx.fillStyle = wire;
      ctx.fillRect(8, top + rows / 2 - 5, 4, 10);
      ctx.fillStyle = color("--text");
      ctx.font = `${Math.round(font)}px ${color("--font-mono")}`;
      ctx.fillText(name.length > 12 ? `${name.slice(0, 11)}…` : name, 18, top + rows / 2);

      const view = views[index];
      if (!view) return;
      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, top, trace, rows);
      ctx.clip();
      ctx.strokeStyle = wire;
      ctx.fillStyle = wire;
      ctx.lineWidth = 1.5;
      ctx.lineJoin = "miter";
      const y = (level: boolean) => (level ? high : low);
      if (view.edges) {
        // Every edge where it is, from the range Rust drew, moved to the range in view: those before it only
        // set the level it starts at, and those after it are not drawn, so a view drawn zoomed far in from an
        // older, wider one costs no more than what shows.
        const edges = view.edges;
        let level = view.level;
        let index = 0;
        while (index < edges.length && edges[index] <= from) {
          level = !level;
          index++;
        }
        ctx.beginPath();
        ctx.moveTo(GUTTER, y(level));
        for (; index < edges.length && edges[index] < to; index++) {
          const x = xOf(edges[index]);
          ctx.lineTo(x, y(level));
          level = !level;
          ctx.lineTo(x, y(level));
        }
        ctx.lineTo(GUTTER + trace, y(level));
        ctx.stroke();
      } else if (view.columns) {
        // A pixel a column: a line where it holds a level, a block where it changes. The blocks fill as one path,
        // and the lines stroke as another.
        // Only the columns in view are drawn, cut to it: zooming in on an older, wider view while the new one
        // comes, a column can be wider than the screen, and those off it would cost as much as those on it.
        const scale = (drawn.to - drawn.from) / span;
        const shift = ((drawn.from - from) / span) * trace;
        const columnWidth = Math.max(1, scale);
        const blocks = new Path2D();
        ctx.beginPath();
        const columns = view.columns;
        const firstColumn = Math.max(0, Math.floor(-shift / scale) - 1);
        const lastColumn = Math.min(columns.length, Math.ceil((trace - shift) / scale) + 1);
        let previous = firstColumn > 0 ? columns[firstColumn - 1] : -1;
        for (let column = firstColumn; column < lastColumn; column++) {
          const value = columns[column];
          const x = GUTTER + shift + column * scale;
          const x0 = Math.max(GUTTER, x);
          const x1 = Math.min(GUTTER + trace, x + columnWidth);
          if (x1 > x0) {
            if (value === 2) {
              blocks.rect(x0, high, x1 - x0, low - high);
            } else {
              const level = value === 1;
              if (previous === (level ? 0 : 1) && x >= GUTTER) {
                ctx.moveTo(x, high);
                ctx.lineTo(x, low);
              }
              ctx.moveTo(x0, y(level));
              ctx.lineTo(x1, y(level));
            }
          }
          previous = value;
        }
        ctx.stroke();
        ctx.globalAlpha = 0.55;
        ctx.fill(blocks);
        ctx.globalAlpha = 1;
      }
      ctx.restore();
    });

    // What the decoders found, a lane a row, under the channels.
    const lanesTop = layout.end;
    lanes.forEach((lane, index) => {
      const top = lanesTop + index * laneRows;
      if (top > height) return;
      ctx.strokeStyle = color("--border");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, top + laneRows + 0.5);
      ctx.lineTo(width, top + laneRows + 0.5);
      ctx.stroke();
      ctx.fillStyle = lane.color;
      ctx.fillRect(8, top + laneRows / 2 - 4, 4, 8);
      ctx.fillStyle = color("--muted");
      ctx.font = `${Math.round(font * 0.85)}px ${color("--font-ui")}`;
      ctx.fillText(lane.label.length > 16 ? `${lane.label.slice(0, 15)}…` : lane.label, 18, top + laneRows / 2);

      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, top, trace, laneRows);
      ctx.clip();
      ctx.font = `${Math.round(font * 0.85)}px ${color("--font-mono")}`;
      const boxTop = top + 2;
      const boxHeight = laneRows - 4;
      // Many in one pixel come as one box: zoomed out on a long capture, a lane is a box a pixel at most.
      const boxes = laneBoxes(lane.list, from, to, trace);
      const fills = new Path2D();
      const outlines = new Path2D();
      const words: { text: string; x: number }[] = [];
      for (const box of boxes) {
        const x0 = GUTTER + box.x0;
        const boxWidth = Math.max(1, box.x1 - box.x0);
        fills.rect(x0, boxTop, boxWidth, boxHeight);
        if (boxWidth >= 3) outlines.rect(x0 + 0.5, boxTop + 0.5, boxWidth - 1, boxHeight - 1);
        if (boxWidth > 12) {
          const said = lane.list[box.index].text;
          const text = ctx.measureText(said).width <= boxWidth - 6 ? said : "…";
          if (text !== "…" || boxWidth > 18) words.push({ text, x: Math.max(x0, GUTTER) + 3 });
        }
      }
      ctx.globalAlpha = 0.28;
      ctx.fillStyle = lane.color;
      ctx.fill(fills);
      ctx.globalAlpha = 1;
      ctx.strokeStyle = lane.color;
      ctx.lineWidth = 1;
      ctx.stroke(outlines);
      ctx.fillStyle = color("--text");
      for (const word of words) ctx.fillText(word.text, word.x, top + laneRows / 2);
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

  // What to fetch again: the range, the size and the rows.
  $effect(() => {
    void capture.info;
    void capture.from;
    void capture.to;
    void width;
    void height;
    void rowHeight;
    void fetchView();
  });
  // What to draw again: the range, the size, the cursors, the pointer, the lanes and the theme. Drawn once a
  // frame at most: a wheel sends many changes a frame, and each would draw it all.
  let frame = 0;
  function scheduleDraw() {
    if (!frame) {
      frame = requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    }
  }
  $effect(() => {
    void capture.info;
    void capture.from;
    void capture.to;
    void capture.cursorA;
    void capture.cursorB;
    void width;
    void height;
    void layout;
    void laneHeight;
    void pointer;
    void hover;
    void lanes;
    void appScheme();
    scheduleDraw();
  });
  onDestroy(() => cancelAnimationFrame(frame));

  // The decoders run again when the capture opens, when one is added, changed or taken away, and when the
  // decoders folder changes: a decoder saved there decodes at once. A capture still being taken is decoded
  // once it is done.
  $effect(() => {
    void tab.decoding.uses;
    void catalog.version;
    if (capture.info && catalog.version > 0 && !capture.live) void tab.decoding.run(capture);
  });

  /** Shows a decoded line in the middle of the waveforms, closer if it is too small to see. */
  function pick(annotation: Annotation) {
    capture.showSpan(annotation.start, annotation.end);
  }

  /** Find: decoded text, and which of what has it is shown; -1 before the first is. */
  let findText = $state("");
  let findAt = $state(-1);
  /** What the decoders found with the text in it, any case, in the order it came. */
  const matches = $derived.by(() => {
    void tab.decoding.version;
    const wanted = findText.trim().toLowerCase();
    if (!wanted) return [];
    const out: Annotation[] = [];
    for (const found of tab.decoding.found) {
      for (const annotation of found.annotations) {
        if (annotation.text.toLowerCase().includes(wanted)) out.push(annotation);
      }
    }
    return out.sort((a, b) => a.start - b.start || a.end - b.end);
  });

  /** Shows the next of what has the text, or with -1 the one before, going round. */
  function findStep(step: 1 | -1) {
    const count = matches.length;
    if (count === 0) return;
    findAt = findAt < 0 ? (step > 0 ? 0 : count - 1) : (findAt + step + count) % count;
    capture.showSpan(matches[findAt].start, matches[findAt].end, true);
  }

  function removeDecoder(index: number) {
    tab.decoding.remove(index);
    changed();
  }

  /** Measures the pulse under the pointer: one question at a time. */
  let measuring = false;
  async function measureAt(x: number, y: number) {
    if (!capture.info || measuring) return;
    const channel = channelAt(y);
    if (x < GUTTER || channel < 0) {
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
    // A click on a signal's name shows it double, or back as it was.
    if (drag && !drag.moved && event.offsetX < GUTTER) {
      const channel = channelAt(event.offsetY);
      if (channel >= 0) tab.toggleTall(channel);
    }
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

  {#if capture.info}
    <div class="decoders">
      {#each tab.decoding.uses as use, index (index)}
        {@const meta = tab.decoding.meta(use)}
        {@const found = tab.decoding.found[index]}
        <span class="chip" class:bad={!meta || found?.problem} style:--chip={DECODER_COLORS[index % DECODER_COLORS.length]}>
          <button class="chip-name" title={found?.problem ?? "Change it"} onclick={() => ondecoder(index)}>
            {meta?.name ?? use.id}:
            {#if use.on !== undefined}
              on {tab.decoding.meta(tab.decoding.uses[use.on])?.name ?? tab.decoding.uses[use.on]?.id ?? "?"}
            {:else}
              {Object.entries(use.channels)
                .map(([pin, channel]) => `${meta?.channels.concat(meta.optional).find((item) => item.id === pin)?.name ?? pin}=${capture.info?.channels[channel] ?? channel}`)
                .join(" ")}
            {/if}
            {#if found?.problem}<span class="chip-problem">{found.problem}</span>{/if}
          </button>
          <button class="chip-x" title="Take it away" aria-label="Take {meta?.name ?? use.id} away" onclick={() => removeDecoder(index)}>×</button>
        </span>
      {/each}
      <button class="btn small" onclick={() => ondecoder(null)}>Add decoder...</button>
      {#if tab.decoding.running}<span class="dim">Decoding...</span>{/if}
      <span class="spacer"></span>
      {#if tab.decoding.uses.length > 0}
        <input
          class="field find"
          placeholder="Find decoded"
          title="Enter shows the next with this text, Shift+Enter the one before"
          spellcheck="false"
          value={findText}
          oninput={(event) => {
            findText = event.currentTarget.value;
            findAt = -1;
          }}
          onkeydown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              findStep(event.shiftKey ? -1 : 1);
            }
          }}
        />
        {#if findText.trim()}
          <button class="btn small" title="The one before (Shift+Enter)" disabled={matches.length === 0} onclick={() => findStep(-1)}>‹</button>
          <button class="btn small" title="The next (Enter)" disabled={matches.length === 0} onclick={() => findStep(1)}>›</button>
          <span class="dim">{matches.length === 0 ? "none" : findAt < 0 ? `${matches.length} found` : `${findAt + 1} of ${matches.length}`}</span>
        {/if}
      {/if}
      {#if tab.decoding.uses.length > 0}
        <button class="btn small" class:on={tab.showList} aria-pressed={tab.showList} onclick={() => (tab.showList = !tab.showList)}>
          Decoded list
        </button>
      {/if}
    </div>
  {/if}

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

  {#if tab.showList && tab.decoding.uses.length > 0}
    <DecodedList decoding={tab.decoding} {capture} onpick={pick} />
  {/if}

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

  .decoders {
    display: flex;
    flex-wrap: wrap;
    align-items: center;
    gap: 6px;
    padding: 4px 12px;
    font-size: 12px;
    border-bottom: 1px solid var(--border);
  }

  .chip {
    display: inline-flex;
    align-items: center;
    max-width: 60ch;
    border: 1px solid var(--chip);
    border-radius: 999px;
  }

  .chip.bad {
    border-color: var(--bad);
  }

  .chip-name,
  .chip-x {
    padding: 2px 4px 2px 10px;
    overflow: hidden;
    font: inherit;
    color: var(--text);
    text-overflow: ellipsis;
    white-space: nowrap;
    background: none;
    border: 0;
    cursor: pointer;
  }

  .chip-x {
    padding: 2px 10px 2px 4px;
    color: var(--muted);
  }

  .chip-x:hover {
    color: var(--bad);
  }

  .chip-problem {
    margin-left: 6px;
    color: var(--bad);
  }

  .btn.on {
    border-color: var(--accent);
  }

  .find {
    width: 16ch;
    height: 24px;
    font-size: 12px;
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
