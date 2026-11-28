// Run with npm test: Node runs TypeScript as it is.

import assert from "node:assert/strict";
import { test } from "node:test";
import { formatCount, formatFrequency, formatTick, formatTime, tickStep, ticks } from "./waveform.ts";

test("times read in the unit that fits them", () => {
  assert.equal(formatTime(0), "0 s");
  assert.equal(formatTime(0.0000125), "12.5 µs");
  assert.equal(formatTime(0.001), "1 ms");
  assert.equal(formatTime(1.5), "1.5 s");
  assert.equal(formatTime(-0.00025), "-250 µs");
  assert.equal(formatTime(1 / 24e6), "41.67 ns");
});

test("a point in time has the digits its step needs", () => {
  assert.equal(formatTick(2.0832, 2e-4), "2.0832 s");
  assert.equal(formatTick(0.5, 0.5), "500 ms");
  assert.equal(formatTick(0.0000125, 5e-7), "12.5 µs");
  assert.equal(formatTick(0, 1e-3), "0 s");
});

test("frequencies and rates read as sigrok writes them", () => {
  assert.equal(formatFrequency(24e6), "24 MHz");
  assert.equal(formatFrequency(1500), "1.5 kHz");
  assert.equal(formatFrequency(115200), "115.2 kHz");
  assert.equal(formatFrequency(0.5), "0.5 Hz");
});

test("counts have their thousands marked", () => {
  assert.equal(formatCount(100_000_000), "100,000,000");
});

test("the ruler steps by 1, 2 and 5", () => {
  assert.equal(tickStep(1e-6, 100), 1e-4);
  assert.equal(tickStep(1.5e-6, 100), 2e-4);
  assert.equal(tickStep(3e-6, 100), 5e-4);
  assert.equal(tickStep(6e-6, 100), 1e-3);
});

test("ticks fall on whole steps inside the range", () => {
  assert.deepEqual(ticks(0.05, 0.31, 0.1), [0.1, 0.2, 0.3]);
  assert.deepEqual(ticks(0, 0.2, 0.1), [0, 0.1, 0.2]);
});
