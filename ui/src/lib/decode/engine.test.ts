// Run with npm test: Node runs TypeScript as it is, and the protocols the
// installer holds as they are, so they are tested as a user's decoder would run.

import assert from "node:assert/strict";
import { test } from "node:test";
import i2c from "../../../../addons/protocols/i2c/i2c.js";
import spi from "../../../../addons/protocols/spi/spi.js";
import uart from "../../../../addons/protocols/uart/uart.js";
import template from "../../../../src-tauri/src/decoder_template.js";
import { type Decoder, type Signal, problemOf, run } from "./engine.ts";

/** A channel from its level at every sample. */
function signal(levels: number[]): Signal {
  const edges: number[] = [];
  for (let index = 1; index < levels.length; index++) {
    if (levels[index] !== levels[index - 1]) edges.push(index);
  }
  return { initial: levels[0] === 1, edges };
}

function texts(result: ReturnType<typeof run>, row: string): string[] {
  return result.annotations.filter((annotation) => annotation.row === row).map((annotation) => annotation.text);
}

test("a wait finds edges and levels together", () => {
  const decoder: Decoder = {
    id: "probe",
    name: "Probe",
    channels: [
      { id: "a", name: "A" },
      { id: "b", name: "B" },
    ],
    rows: { hits: "Hits" },
    *decode(s) {
      // A rises while B is high: at 6, not at 2.
      const first = yield { a: "rise", b: "high" };
      s.put(first.at, first.at, "hits", `rise ${first.at}`);
      // Either B falls or A falls, whichever comes first.
      const either = yield [{ b: "fall" }, { a: "fall" }];
      s.put(either.at, either.at, "hits", `either ${either.at} ${either.matched.join(",")}`);
      // A level only: B low.
      const low = yield { b: "low" };
      s.put(low.at, low.at, "hits", `low ${low.at}`);
    },
  };
  const a = signal([0, 0, 1, 1, 0, 0, 1, 1, 1, 0, 0, 0]);
  const b = signal([0, 0, 0, 0, 1, 1, 1, 1, 0, 0, 0, 0]);
  const result = run(decoder, { signals: { a, b }, samplerate: 1, samples: 12 });
  assert.deepEqual(texts(result, "hits"), ["rise 6", "either 8 true,false", "low 9"]);
});

test("UART reads the bytes, LSB first, with a stop bit", () => {
  const perBit = 10;
  const levels: number[] = Array(30).fill(1);
  for (const byte of [0x48, 0x69]) {
    const frame = [0, ...Array.from({ length: 8 }, (_, bit) => (byte >> bit) & 1), 1];
    for (const level of frame) levels.push(...Array(perBit).fill(level));
    levels.push(...Array(15).fill(1));
  }
  const result = run(uart as Decoder, {
    signals: { rx: signal(levels) },
    samplerate: 1_000_000,
    samples: levels.length,
    options: { baud: 100_000 },
  });
  assert.equal(result.problem, undefined);
  assert.deepEqual(texts(result, "data"), ["'H'", "'i'"]);
  assert.deepEqual(texts(result, "errors"), []);
  assert.deepEqual(result.outputs.map((output) => output.value), [0x48, 0x69]);
});

test("UART says a frame error when the stop bit is low", () => {
  const levels = [...Array(20).fill(1), ...Array(100).fill(0), ...Array(20).fill(1)];
  const result = run(uart as Decoder, {
    signals: { rx: signal(levels) },
    samplerate: 1_000_000,
    samples: levels.length,
    options: { baud: 100_000 },
  });
  assert.deepEqual(texts(result, "data"), ["0x00"]);
  assert.equal(texts(result, "errors").length, 1);
});

test("SPI mode 0 reads a byte each way while CS is low", () => {
  const sck: number[] = [];
  const mosi: number[] = [];
  const miso: number[] = [];
  const cs: number[] = [];
  const idle = (count: number) => {
    for (let index = 0; index < count; index++) {
      sck.push(0);
      mosi.push(0);
      miso.push(0);
      cs.push(1);
    }
  };
  idle(10);
  const out = 0xa5;
  const back = 0x3c;
  for (let bit = 7; bit >= 0; bit--) {
    // The data is set while the clock is low, and read on the rise.
    for (const clock of [0, 0, 1, 1]) {
      sck.push(clock);
      mosi.push((out >> bit) & 1);
      miso.push((back >> bit) & 1);
      cs.push(0);
    }
  }
  idle(10);
  const result = run(spi as Decoder, {
    signals: { sck: signal(sck), mosi: signal(mosi), miso: signal(miso), cs: signal(cs) },
    samplerate: 1_000_000,
    samples: sck.length,
  });
  assert.equal(result.problem, undefined);
  assert.deepEqual(texts(result, "mosi"), ["0xA5"]);
  assert.deepEqual(texts(result, "miso"), ["0x3C"]);
});

test("I2C reads a write to 0x50 of one byte, with its ACKs", () => {
  const scl: number[] = [];
  const sda: number[] = [];
  const hold = (clock: number, data: number, count = 2) => {
    for (let index = 0; index < count; index++) {
      scl.push(clock);
      sda.push(data);
    }
  };
  hold(1, 1, 4);
  hold(1, 0); // start: SDA falls with SCL high
  const sendBit = (bit: number) => {
    hold(0, bit);
    hold(1, bit);
    hold(0, bit);
  };
  for (const byte of [0xa0, 0x12]) {
    for (let bit = 7; bit >= 0; bit--) sendBit((byte >> bit) & 1);
    sendBit(0); // ACK
  }
  hold(0, 0);
  hold(1, 0);
  hold(1, 1, 4); // stop: SDA rises with SCL high
  const result = run(i2c as Decoder, {
    signals: { scl: signal(scl), sda: signal(sda) },
    samplerate: 1_000_000,
    samples: scl.length,
  });
  assert.equal(result.problem, undefined);
  assert.deepEqual(texts(result, "control"), ["Start", "Stop"]);
  assert.deepEqual(texts(result, "address"), ["Write 0x50"]);
  assert.deepEqual(texts(result, "data"), ["0x12"]);
  assert.deepEqual(texts(result, "ack"), ["ACK", "ACK"]);
});

test("a decoder that is not one is told why", () => {
  assert.equal(problemOf(uart), null);
  assert.match(problemOf({ id: "x", name: "X", rows: { a: "A" } }) ?? "", /decode/);
  assert.match(problemOf({ id: "x y", name: "X" }) ?? "", /id/);
  assert.match(problemOf(undefined) ?? "", /export default/);
});

test("a decoder that throws stops with its message", () => {
  const broken: Decoder = {
    id: "broken",
    name: "Broken",
    channels: [{ id: "a", name: "A" }],
    rows: { a: "A" },
    *decode(s) {
      yield { a: "rise" };
      s.put(0, 1, "nowhere", "x");
    },
  };
  const result = run(broken, { signals: { a: signal([0, 1]) }, samplerate: 1, samples: 2 });
  assert.match(result.problem ?? "", /nowhere/);
});

test("the decoder Decode > New decoder writes works as it is", () => {
  assert.equal(problemOf(template), null);
  // High for 24 samples at 24 MHz: 1 µs.
  const levels = [...Array(10).fill(0), ...Array(24).fill(1), ...Array(10).fill(0)];
  const result = run(template as Decoder, { signals: { in: signal(levels) }, samplerate: 24_000_000, samples: levels.length });
  assert.deepEqual(texts(result, "high"), ["1.00 µs"]);
});
