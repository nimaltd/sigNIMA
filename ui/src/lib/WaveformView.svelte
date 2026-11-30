<script lang="ts">
  import { onDestroy, onMount } from "svelte";
  import type { AnalogStats, AnalogView, ChannelView, Measure } from "./capture.svelte";
  import { settings, unzoomed } from "./settings.svelte";
  import { catalog } from "./decode/catalog.svelte";
  import DecodedList from "./decode/DecodedList.svelte";
  import type { Annotation } from "./decode/engine";
  import { type Tab, changed } from "./tabs.svelte";
  import { appScheme } from "./theme.svelte";
  import {
    CHANNEL_COLORS,
    CHANNEL_COLORS_LIGHT,
    channelNumber,
    formatCount,
    formatFrequency,
    formatTick,
    formatTime,
    formatValue,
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

  /**
   * The names' column, wide enough for the longest name up to a point, and the ruler's band, in CSS pixels. A
   * channel's name is in the monospace font, a decoder row's in a smaller proportional one.
   */
  const GUTTER = $derived.by(() => {
    const font = unzoomed(settings.font_size);
    const longest = (names: string[]) => Math.max(0, ...names.map((name) => name.length));
    const names = [...tab.labels, ...(capture.info?.analog.map((analog) => analog.name) ?? [])];
    const wanted = Math.max(longest(names) * font * 0.62, longest(lanes.map((lane) => lane.label)) * font * 0.85 * 0.56);
    return Math.min(260, Math.max(128, Math.ceil(30 + wanted)));
  });
  const RULER = 26;
  /** A drag starts once the pointer moved this far; less is a click. */
  const DRAG = 4;

  let host: HTMLDivElement;
  let canvas: HTMLCanvasElement;
  let width = $state(0);
  let height = $state(0);
  const traceWidth = $derived(Math.max(1, width - GUTTER));
  const rowHeight = $derived(Math.max(22, Math.round(unzoomed(settings.font_size) * 2.2)));
  /**
   * Each channel's row: where it starts and how high it is, double for a signal shown double, and none for one left
   * out of the view.
   */
  const layout = $derived.by(() => {
    const tall = new Set(tab.tall);
    const hidden = new Set(tab.hidden);
    const tops: number[] = [];
    const heights: number[] = [];
    let y = RULER;
    (capture.info?.channels ?? []).forEach((name, index) => {
      const size = hidden.has(name) ? 0 : tall.has(index) ? rowHeight * 2 : rowHeight;
      tops.push(y);
      heights.push(size);
      y += size;
    });
    // An analog channel's row, after the digital ones, three rows high.
    const analogTops: number[] = [];
    const analogHeights: number[] = [];
    for (const meta of capture.info?.analog ?? []) {
      const size = hidden.has(meta.name) ? 0 : rowHeight * 3;
      analogTops.push(y);
      analogHeights.push(size);
      y += size;
    }
    return { tops, heights, analogTops, analogHeights, end: y };
  });

  /** Every channel, digital then analog, by the name it came with and as it shows, for the Channels menu. */
  const channelList = $derived([
    ...(capture.info?.channels ?? []).map((name, index) => ({ name, label: tab.labels[index] ?? name })),
    ...(capture.info?.analog ?? []).map((meta) => ({ name: meta.name, label: meta.name })),
  ]);
  const shownCount = $derived(channelList.filter((item) => !tab.hidden.includes(item.name)).length);
  /** Whether the Channels menu is open. */
  let choosing = $state(false);
  let chooser: HTMLElement | undefined = $state();

  /** The analog channel whose row is at `y` on the canvas, rows scrolled as they are, or -1 for none. */
  function analogAt(y: number): number {
    if (y < RULER) return -1;
    const at = y + scrollY;
    return layout.analogTops.findIndex((top, index) => at >= top && at < top + layout.analogHeights[index]);
  }

  /** The analog channels' colors, as scopes have them: yellow, cyan, magenta, green. */
  const ANALOG_COLORS = ["#facc15", "#22d3ee", "#f472b6", "#a3e635", "#fb923c"];
  const ANALOG_COLORS_LIGHT = ["#ca8a04", "#0891b2", "#db2777", "#65a30d", "#ea580c"];

  /** The channel whose row is at `y` on the canvas, rows scrolled as they are, or -1 for none. */
  function channelAt(y: number): number {
    if (y < RULER) return -1;
    const at = y + scrollY;
    return layout.tops.findIndex((top, index) => at >= top && at < top + layout.heights[index]);
  }
  const laneHeight = $derived(Math.max(18, Math.round(unzoomed(settings.font_size) * 1.7)));

  /**
   * How far the rows are scrolled, in CSS pixels: the ruler stays, and the channels and the decoders' rows move
   * under it when there are more than fit. The canvas holds what shows; the box around it scrolls.
   */
  let scrollY = $state(0);
  /** How high all the rows are, the ruler with them. */
  const contentHeight = $derived.by(() => layout.end + lanes.length * laneHeight);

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
  /** What Rust last drew of the analog channels, and for which range. */
  let analogViews: AnalogView[] = [];
  let analogDrawn = { from: 0, to: 1 };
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
      const [digital, analog] = await Promise.all([capture.view(Math.round(traceWidth)), capture.analogView(Math.round(traceWidth))]);
      views = digital;
      drawn = range;
      analogViews = analog;
      analogDrawn = range;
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
  /** The text cut to `room` pixels, with an ellipsis where it was cut. */
  function fitted(ctx: CanvasRenderingContext2D, text: string, room: number): string {
    if (ctx.measureText(text).width <= room) return text;
    let keep = text.length - 1;
    while (keep > 1 && ctx.measureText(`${text.slice(0, keep)}…`).width > room) keep--;
    return `${text.slice(0, keep).trimEnd()}…`;
  }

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
    const scroll = Math.min(scrollY, Math.max(0, contentHeight - height));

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

    // The channels, and under them the decoders' rows, scrolled under the ruler.
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, RULER, width, height - RULER);
    ctx.clip();
    const wires = theme === "light" ? CHANNEL_COLORS_LIGHT : CHANNEL_COLORS;
    info.channels.forEach((name, index) => {
      const top = rowTops[index] - scroll;
      const rows = rowHeights[index];
      if (rows === 0 || top > height || top + rows < RULER) return;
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
      ctx.fillText(fitted(ctx, tab.labels[index] ?? name, GUTTER - 24), 18, top + rows / 2);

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

    // The analog channels: a line through the samples close in, the lowest to the highest a pixel holds far out.
    const tints = theme === "light" ? ANALOG_COLORS_LIGHT : ANALOG_COLORS;
    info.analog.forEach((meta, index) => {
      const top = layout.analogTops[index] - scroll;
      const rows = layout.analogHeights[index];
      if (rows === 0 || top > height || top + rows < RULER) return;
      const tint = tints[index % tints.length];
      if (analogHover?.channel === index) {
        ctx.fillStyle = color("--hover");
        ctx.fillRect(0, top, width, rows);
      }
      ctx.strokeStyle = color("--border");
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, top + rows + 0.5);
      ctx.lineTo(width, top + rows + 0.5);
      ctx.stroke();
      ctx.fillStyle = tint;
      ctx.fillRect(8, top + rows / 2 - 10, 4, 20);
      ctx.fillStyle = color("--text");
      ctx.font = `${Math.round(font)}px ${color("--font-mono")}`;
      ctx.fillText(fitted(ctx, meta.name, GUTTER - 24), 18, top + rows / 2);

      // Its scale: from a little under its lowest to a little over its highest.
      const low = meta.low ?? -1;
      const high = meta.high ?? 1;
      const swing = high - low || Math.abs(high) || 1;
      const bottom = low - swing * 0.08;
      const range = swing * 1.16;
      const y = (value: number) => top + rows - 3 - ((value - bottom) / range) * (rows - 6);

      ctx.save();
      ctx.beginPath();
      ctx.rect(GUTTER, top, trace, rows);
      ctx.clip();
      // Its highest, its lowest and zero, where zero is between them: dashed lines under the signal.
      const marks = [high, low, ...(low < 0 && high > 0 ? [0] : [])];
      ctx.strokeStyle = color("--border");
      ctx.setLineDash([2, 4]);
      for (const mark of marks) {
        const at = Math.round(y(mark)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(GUTTER, at);
        ctx.lineTo(GUTTER + trace, at);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      const view = analogViews[index];
      ctx.strokeStyle = tint;
      ctx.fillStyle = tint;
      ctx.lineWidth = 1.5;
      if (view?.values) {
        const values = view.values;
        const pixelsPerSample = trace / span;
        ctx.beginPath();
        let drawing = false;
        for (let place = 0; place < values.length; place++) {
          const value = values[place];
          if (value === null) {
            drawing = false;
            continue;
          }
          const x = xOf(view.first + place);
          if (drawing) ctx.lineTo(x, y(value));
          else ctx.moveTo(x, y(value));
          drawing = true;
        }
        ctx.stroke();
        // Close enough to tell the samples apart: a dot each.
        if (pixelsPerSample >= 8) {
          for (let place = 0; place < values.length; place++) {
            const value = values[place];
            if (value !== null) ctx.fillRect(xOf(view.first + place) - 2, y(value) - 2, 4, 4);
          }
        }
      } else if (view?.ranges) {
        // A pixel a column, from a view of a range that may be older than the one in view, as the digital columns are.
        const ranges = view.ranges;
        const columns = ranges.length / 2;
        const scale = (analogDrawn.to - analogDrawn.from) / span;
        const shift = ((analogDrawn.from - from) / span) * trace;
        const columnWidth = Math.max(1, scale);
        const bars = new Path2D();
        const firstColumn = Math.max(0, Math.floor(-shift / scale) - 1);
        const lastColumn = Math.min(columns, Math.ceil((trace - shift) / scale) + 1);
        for (let column = firstColumn; column < lastColumn; column++) {
          const lowest = ranges[column * 2];
          const highest = ranges[column * 2 + 1];
          if (lowest === null || highest === null) continue;
          const x = GUTTER + shift + column * scale;
          const y0 = y(highest);
          const y1 = y(lowest);
          bars.rect(x, y0, columnWidth, Math.max(1.5, y1 - y0));
        }
        ctx.globalAlpha = 0.85;
        ctx.fill(bars);
        ctx.globalAlpha = 1;
      }
      // What the marks are, said over the signal, each on a patch of the background.
      ctx.font = `${Math.round(font * 0.75)}px ${color("--font-mono")}`;
      for (const mark of marks) {
        const text = formatValue(mark, meta.unit);
        const at = Math.round(y(mark)) + (mark === low ? -7 : mark === high ? 7 : 0);
        const wide = ctx.measureText(text).width + 6;
        ctx.globalAlpha = 0.8;
        ctx.fillStyle = color("--bg");
        ctx.fillRect(GUTTER + 2, at - 7, wide, 14);
        ctx.globalAlpha = 1;
        ctx.fillStyle = color("--muted");
        ctx.fillText(text, GUTTER + 5, at);
      }
      ctx.restore();
    });

    // What the decoders found, a lane a row, under the channels.
    const lanesTop = layout.end - scroll;
    lanes.forEach((lane, index) => {
      const top = lanesTop + index * laneRows;
      if (top > height || top + laneRows < RULER) return;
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
      ctx.fillText(fitted(ctx, lane.label, GUTTER - 24), 18, top + laneRows / 2);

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
    ctx.restore();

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
    void tab.labels;
    void analogHover;
    void GUTTER;
    void scrollY;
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

  /** The analog channel under the pointer, the sample there, and its value. */
  let analogHover: { channel: number; at: number; value: number | null } | null = $state(null);
  /** What the analog channel under the pointer did between the cursors, and for which channel and cursors. */
  let analogBetween: { channel: number; key: string; stats: AnalogStats | null } | null = $state(null);

  /** Measures the pulse under the pointer, or an analog channel's value there: one question at a time. */
  let measuring = false;
  async function measureAt(x: number, y: number) {
    if (!capture.info || measuring) return;
    const analog = analogAt(y);
    if (x >= GUTTER && analog >= 0) {
      measuring = true;
      const at = sampleAt(x);
      try {
        hover = null;
        analogHover = { channel: analog, at, value: await capture.analogValue(analog, at) };
        // Between the cursors: asked again only when the channel or a cursor moved, as it reads every sample there.
        if (capture.cursorA !== null && capture.cursorB !== null) {
          const key = `${analog}:${capture.cursorA}:${capture.cursorB}`;
          if (analogBetween?.key !== key) {
            analogBetween = { channel: analog, key, stats: await capture.analogStats(analog, capture.cursorA, capture.cursorB) };
          }
        }
      } finally {
        measuring = false;
      }
      return;
    }
    analogHover = null;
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
    // Over the names, the wheel scrolls the rows, as the box around the canvas does by itself.
    if (event.offsetX < GUTTER && !event.ctrlKey && !event.shiftKey) return;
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

  /**
   * The time scroll bar's thumb, in pixels along its track: as wide as the part in view is of the whole capture, and
   * 16 pixels at the least, so it can be taken hold of however far in the view is.
   */
  const thumb = $derived.by(() => {
    const total = capture.total;
    const span = capture.to - capture.from;
    const width = Math.min(traceWidth, Math.max(16, (span / total) * traceWidth));
    const room = traceWidth - width;
    const left = total > span ? (capture.from / (total - span)) * room : 0;
    return { left, width, room };
  });
  /** The thumb being dragged: where the pointer took it, and where it was. */
  let thumbDrag: { x: number; left: number } | null = $state(null);

  function onthumbdown(event: PointerEvent) {
    if (event.button !== 0) return;
    event.stopPropagation();
    (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
    thumbDrag = { x: event.clientX, left: thumb.left };
  }

  function onthumbmove(event: PointerEvent) {
    if (!thumbDrag || thumb.room <= 0) return;
    const left = Math.min(thumb.room, Math.max(0, thumbDrag.left + event.clientX - thumbDrag.x));
    const span = capture.to - capture.from;
    const from = (left / thumb.room) * (capture.total - span);
    capture.setRange(from, from + span);
  }

  /** A click on the track beside the thumb moves the view a page that way, as a scroll bar does. */
  function ontrackdown(event: PointerEvent) {
    if (event.button !== 0 || event.target !== event.currentTarget) return;
    const span = capture.to - capture.from;
    capture.pan(event.offsetX < thumb.left ? -span * 0.9 : span * 0.9);
  }

  /** The wheel over the scroll bar moves through time. */
  function ontimewheel(event: WheelEvent) {
    event.preventDefault();
    const delta = Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY;
    capture.pan((delta / traceWidth) * (capture.to - capture.from) * 2);
  }

  /** The channel being renamed, in the field over its name. */
  let renaming: { channel: number; value: string } | null = $state(null);

  /** The analog channel being made digital, and the level typed for it. */
  let leveling: { channel: number; value: string } | null = $state(null);

  /** Makes the analog channel digital at the level typed, with a twentieth of its swing to spare; empty stops it. */
  function level() {
    if (!leveling || !capture.info) return;
    const meta = capture.info.analog[leveling.channel];
    const typed = leveling.value.trim();
    const value = Number(typed);
    leveling = null;
    if (!meta) return;
    if (typed === "") {
      void tab.setThreshold(meta.name, null);
    } else if (Number.isFinite(value)) {
      const swing = (meta.high ?? 1) - (meta.low ?? 0);
      void tab.setThreshold(meta.name, { level: value, hysteresis: Math.abs(swing) / 20 });
    }
  }

  /**
   * A right-click on a channel's name renames it: the name it was given, or the one it came with. On an analog
   * channel's, it asks the level to make it digital at.
   */
  function oncontextmenu(event: MouseEvent) {
    if (event.offsetX >= GUTTER || !capture.info) return;
    const analog = analogAt(event.offsetY);
    if (analog >= 0) {
      event.preventDefault();
      const meta = capture.info.analog[analog];
      const known = tab.thresholds[meta.name]?.level;
      const middle = ((meta.low ?? 0) + (meta.high ?? 0)) / 2;
      leveling = { channel: analog, value: String(Number((known ?? middle).toPrecision(4))) };
      return;
    }
    const channel = channelAt(event.offsetY);
    if (channel < 0) return;
    event.preventDefault();
    const original = capture.info.channels[channel];
    renaming = { channel, value: tab.labels[channel].slice(channelNumber(original, channel).length).trim() };
  }

  /** Keeps the name typed; an empty one takes the name away. */
  function rename() {
    if (!renaming || !capture.info) return;
    const original = capture.info.channels[renaming.channel];
    // A file's own name, typed as it was, is no name given.
    const own = tab.labels[renaming.channel] === original ? "" : original;
    tab.rename(original, renaming.value === own ? "" : renaming.value);
    renaming = null;
  }

  /** Puts the cursor in the field as it shows, with what is there chosen. */
  function chosen(field: HTMLInputElement) {
    field.focus();
    field.select();
  }

  function onkeydown(event: KeyboardEvent) {
    if (!active || event.ctrlKey || event.metaKey || event.altKey) return;
    if (choosing && event.key === "Escape") {
      choosing = false;
      return;
    }
    if (event.target instanceof HTMLElement && event.target.closest("input, textarea, select")) return;
    const span = capture.to - capture.from;
    const keys: Record<string, () => void> = {
      Escape: () => {
        capture.cursorA = null;
        capture.cursorB = null;
        between = null;
        analogBetween = null;
      },
      Home: () => capture.fit(),
      End: () => capture.showEnd(),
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
  /** The pulse under the pointer in words: its level and width, and its period, frequency and duty where it has them. */
  function pulseParts(measure: Measure) {
    const repeats = measure.period !== null && measure.high_width !== null;
    return {
      level: measure.high ? "high" : "low",
      width: formatTime((measure.end - measure.start) / rate),
      period: repeats ? formatTime(measure.period! / rate) : "",
      frequency: repeats ? formatFrequency(rate / measure.period!) : "",
      duty: repeats ? `${((measure.high_width! / measure.period!) * 100).toFixed(1)} %` : "",
    };
  }

  /** The longest channel name, in characters: the readout keeps that much room for it, so nothing after it moves. */
  const nameWidth = $derived(
    Math.max(2, ...tab.labels.map((label) => label.length), ...(capture.info?.analog.map((analog) => analog.name.length) ?? [])),
  );
</script>

<svelte:window
  {onkeydown}
  onpointerdown={(event) => {
    if (choosing && chooser && event.target instanceof Node && !chooser.contains(event.target)) choosing = false;
  }}
/>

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
      <span class="chooser" bind:this={chooser}>
        <button
          class="btn small"
          class:on={shownCount < channelList.length}
          aria-expanded={choosing}
          title="Choose the channels shown; decoders still read every one"
          onclick={() => (choosing = !choosing)}
        >
          Channels{shownCount < channelList.length ? ` ${shownCount} of ${channelList.length}` : ""}
        </button>
        {#if choosing}
          <div class="channel-menu" role="dialog" aria-label="Channels shown">
            <div class="channel-menu-head">
              <button class="btn small" onclick={() => tab.setHidden([])}>All</button>
              <button class="btn small" onclick={() => tab.setHidden(channelList.map((item) => item.name))}>None</button>
            </div>
            <div class="channel-menu-list">
              {#each channelList as item (item.name)}
                <label class="channel-menu-row">
                  <input type="checkbox" checked={!tab.hidden.includes(item.name)} onchange={() => tab.toggleHidden(item.name)} />
                  <span>{item.label}</span>
                </label>
              {/each}
            </div>
          </div>
        {/if}
      </span>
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
                .map(([pin, channel]) => `${meta?.channels.concat(meta.optional).find((item) => item.id === pin)?.name ?? pin}=${tab.labels[channel] ?? channel}`)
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
  <div class="canvas" id="waveforms" bind:this={host} onscroll={() => (scrollY = host.scrollTop)}>
    <div class="rows" style:height={`${Math.max(contentHeight, height)}px`}>
    <canvas
      bind:this={canvas}
      style:width={`${width}px`}
      style:height={`${height}px`}
      {onwheel}
      {onpointerdown}
      {onpointermove}
      {onpointerup}
      {oncontextmenu}
      title={pointer && pointer.x < GUTTER
        ? analogAt(pointer.y) >= 0
          ? "Right-click: make it digital at a level, for decoders"
          : "Click: double height. Right-click: rename"
        : undefined}
      onpointerleave={() => {
        pointer = null;
        hover = null;
        analogHover = null;
      }}
    ></canvas>
    {#if renaming}
      {@const at = renaming.channel}
      <input
        class="rename"
        aria-label="Name for {capture.info ? channelNumber(capture.info.channels[at], at) : ''}"
        placeholder="A name, such as UART TX"
        style:top={`${layout.tops[at] + Math.max(0, (layout.heights[at] - 24) / 2)}px`}
        style:width={`${GUTTER - 20}px`}
        bind:value={renaming.value}
        use:chosen
        onblur={rename}
        onkeydown={(event) => {
          if (event.key === "Enter") rename();
          if (event.key === "Escape") {
            event.stopPropagation();
            renaming = null;
          }
        }}
      />
    {/if}
    {#if leveling && capture.info}
      {@const meta = capture.info.analog[leveling.channel]}
      <input
        class="rename"
        aria-label="The level to make {meta?.name} digital at"
        title="Digital at this level, in {meta?.unit || 'its unit'}, for decoders and the decoded list: a new channel. Empty stops making it."
        placeholder="Digital at, such as 1.65"
        style:top={`${layout.analogTops[leveling.channel] + (layout.analogHeights[leveling.channel] - 24) / 2}px`}
        style:width={`${GUTTER - 20}px`}
        bind:value={leveling.value}
        use:chosen
        onblur={level}
        onkeydown={(event) => {
          if (event.key === "Enter") level();
          if (event.key === "Escape") {
            event.stopPropagation();
            leveling = null;
          }
        }}
      />
    {/if}
    </div>
  </div>

  {#if capture.info}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div class="timebar" onwheel={ontimewheel}>
      <!-- svelte-ignore a11y_click_events_have_key_events -->
      <div
        class="track"
        role="scrollbar"
        aria-label="Time"
        aria-orientation="horizontal"
        aria-controls="waveforms"
        aria-valuemin={0}
        aria-valuemax={capture.total}
        aria-valuenow={Math.round(capture.from)}
        tabindex="-1"
        style:margin-left={`${GUTTER}px`}
        style:width={`${traceWidth}px`}
        onpointerdown={ontrackdown}
      >
        <div
          class="thumb"
          class:moving={thumbDrag !== null}
          style:left={`${thumb.left}px`}
          style:width={`${thumb.width}px`}
          onpointerdown={onthumbdown}
          onpointermove={onthumbmove}
          onpointerup={() => (thumbDrag = null)}
          onpointercancel={() => (thumbDrag = null)}
        ></div>
      </div>
    </div>
  {/if}

  {#if tab.showList && tab.decoding.uses.length > 0}
    <DecodedList decoding={tab.decoding} {capture} onpick={pick} />
  {/if}

  <div class="readout">
    <!-- Each value has room of its own, as wide as the widest it can be, so moving the pointer moves no text. -->
    <span class="a">A <span class="cell left" style:width="12ch">{capture.cursorA === null ? "click" : formatTick(capture.cursorA / rate, perPixel)}</span></span>
    <span class="b">B <span class="cell left" style:width="12ch">{capture.cursorB === null ? "Shift+click" : formatTick(capture.cursorB / rate, perPixel)}</span></span>
    {#if delta !== null}
      <span>B−A <span class="cell left" style:width="21ch">{formatTime(delta)}{delta !== 0 ? ` (${formatFrequency(1 / Math.abs(delta))})` : ""}</span></span>
      {#if analogHover && analogBetween?.stats && capture.info}
        {@const stats = analogBetween.stats}
        {@const unit = capture.info.analog[analogBetween.channel]?.unit ?? ""}
        <span class="dim cell left" style:width="72ch"
          >{capture.info.analog[analogBetween.channel]?.name}: {formatValue(stats.min, unit)} to {formatValue(stats.max, unit)}, mean {formatValue(
            stats.mean,
            unit,
          )}, RMS {formatValue(stats.rms, unit)}{stats.period ? `, ${formatFrequency(rate / stats.period)}` : ""}</span
        >
      {:else if between && capture.info}
        <span class="dim"><span class="cell" style:width="9ch">{formatCount(between.edges)}</span> edges on <span class="cell left" style:width="{nameWidth}ch">{tab.labels[between.channel]}</span></span>
      {/if}
    {/if}
    <span class="spacer"></span>
    {#if hover && capture.info}
      {@const pulse = hover.measure ? pulseParts(hover.measure) : null}
      <span class="hovering" style:min-width="{nameWidth + 76}ch">
        <strong class="cell left" style:width="{nameWidth}ch">{tab.labels[hover.channel]}</strong>
        at <span class="cell" style:width="12ch">{formatTick(hover.at / rate, perPixel)}</span>:
        {#if pulse}
          <span class="cell left" style:width="4ch">{pulse.level}</span>
          <span class="cell" style:width="8ch">{pulse.width}</span>{#if pulse.period},
            period <span class="cell" style:width="8ch">{pulse.period}</span>
            <span class="cell" style:width="11ch">({pulse.frequency})</span>, duty
            <span class="cell" style:width="7ch">{pulse.duty}</span>{/if}
        {:else}
          no edge on both sides
        {/if}
      </span>
    {:else if analogHover && capture.info}
      {@const meta = capture.info.analog[analogHover.channel]}
      <span class="hovering" style:min-width="{nameWidth + 76}ch">
        <strong class="cell left" style:width="{nameWidth}ch">{meta?.name}</strong>
        at <span class="cell" style:width="12ch">{formatTick(analogHover.at / rate, perPixel)}</span>:
        <span class="cell" style:width="12ch">{analogHover.value === null ? "no value" : formatValue(analogHover.value, meta?.unit ?? "")}</span>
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


  /* A value in room of its own, right-aligned as numbers are, or left for words. */
  .cell {
    display: inline-block;
    overflow: hidden;
    white-space: pre;
    text-align: right;
    text-overflow: ellipsis;
    vertical-align: bottom;
  }

  .cell.left {
    text-align: left;
  }

  .hovering {
    white-space: nowrap;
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

  .chooser {
    position: relative;
  }

  .channel-menu {
    position: absolute;
    top: calc(100% + 4px);
    left: 0;
    z-index: 20;
    min-width: 200px;
    padding: 6px;
    background: var(--panel);
    border: 1px solid var(--border);
    border-radius: 6px;
    box-shadow: 0 8px 24px rgb(0 0 0 / 0.25);
  }

  .channel-menu-head {
    display: flex;
    gap: 6px;
    padding-bottom: 6px;
    border-bottom: 1px solid var(--border);
  }

  .channel-menu-list {
    max-height: 320px;
    padding-top: 4px;
    overflow-y: auto;
  }

  .channel-menu-row {
    display: flex;
    align-items: center;
    gap: 8px;
    padding: 3px 4px;
    font-family: var(--font-mono);
    white-space: nowrap;
    border-radius: 4px;
    cursor: pointer;
  }

  .channel-menu-row:hover {
    background: var(--hover);
  }

  .timebar {
    padding: 3px 0;
    background: var(--panel);
    border-top: 1px solid var(--border);
  }

  .track {
    position: relative;
    height: 10px;
    background: var(--bg);
    border-radius: 5px;
    cursor: pointer;
  }

  .thumb {
    position: absolute;
    top: 0;
    height: 100%;
    background: var(--muted);
    border-radius: 5px;
    opacity: 0.55;
    cursor: grab;
  }

  .thumb:hover,
  .thumb.moving {
    background: var(--accent);
    opacity: 0.85;
  }

  .thumb.moving {
    cursor: grabbing;
  }

  .canvas {
    position: relative;
    flex: 1;
    min-height: 0;
    overflow-x: hidden;
    overflow-y: auto;
  }

  /* As high as all the rows: the canvas stays in view as they scroll. */
  .rows {
    position: relative;
  }

  .rename {
    position: absolute;
    left: 14px;
    height: 24px;
    padding: 0 6px;
    font-family: var(--font-mono);
    font-size: 12px;
    color: var(--text);
    background: var(--bg);
    border: 1px solid var(--accent);
    border-radius: 4px;
    outline: none;
  }

  canvas {
    position: sticky;
    top: 0;
    display: block;
    cursor: crosshair;
    touch-action: none;
  }
</style>
