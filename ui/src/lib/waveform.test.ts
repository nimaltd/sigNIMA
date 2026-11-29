// Run with npm test: Node runs TypeScript as it is.

import assert from "node:assert/strict";
import { test } from "node:test";
import { channelLabel, channelNumber, firstEndingAfter, formatCount, formatValue, formatFrequency, formatTick, formatTime, laneBoxes, tickStep, ticks } from "./waveform.ts";

test("a channel shows its number, then its name", () => {
  // An analyzer's channels are their numbers alone.
  assert.equal(channelLabel("D1", 1), "D1");
  assert.equal(channelLabel("7", 0), "D7");
  assert.equal(channelLabel("ch2", 2), "CH2");
  // One given a name keeps its number in front of it.
  assert.equal(channelLabel("D1", 1, "UART TX"), "D1 UART TX");
  assert.equal(channelLabel("D1", 1, "   "), "D1");
  // A file's names: its place for a number, unless the name starts with one.
  assert.equal(channelLabel("UART TX", 1), "D1 UART TX");
  assert.equal(channelLabel("CLK", 0, "Clock"), "D0 Clock");
  assert.equal(channelLabel("D3 UART TX", 0), "D3 UART TX");
  assert.equal(channelLabel("D3_UART_TX", 0), "D3 UART_TX");
  assert.equal(channelLabel("bus[0]", 4), "D4 bus[0]");
  assert.equal(channelLabel("2nd clock", 5), "D5 2nd clock");
  assert.equal(channelNumber("D12 SCK", 0), "D12");
});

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

test("a span is found by where it ends, though it started before", () => {
  const list = [
    { start: 0, end: 10 },
    { start: 10, end: 20 },
    { start: 20, end: 30 },
  ];
  assert.equal(firstEndingAfter(list, 15), 1);
  assert.equal(firstEndingAfter(list, 20), 2);
  assert.equal(firstEndingAfter(list, 40), 3);
});

test("a lane of a million spans in view draws about a box a pixel", () => {
  const list = Array.from({ length: 1_000_000 }, (_, index) => ({ start: index * 10, end: index * 10 + 8 }));
  const boxes = laneBoxes(list, 0, 10_000_000, 1000);
  assert.ok(boxes.length <= 1000, `${boxes.length} boxes`);
  assert.ok(boxes.length >= 990, `${boxes.length} boxes`);
  // Each pixel once, in order.
  boxes.forEach((box, index) => index > 0 && assert.ok(Math.floor(box.x0) > Math.floor(boxes[index - 1].x0)));
});

test("a wide span that starts in a pixel full of narrow ones is still drawn", () => {
  const list = [
    { start: 0, end: 1 },
    { start: 1, end: 2 },
    { start: 2, end: 3 },
    { start: 3, end: 900 },
    { start: 900, end: 901 },
  ];
  const boxes = laneBoxes(list, 0, 1000, 100);
  assert.deepEqual(
    boxes.map((box) => box.index),
    [0, 3, 4],
  );
});

test("spans close enough to read are each drawn where they are", () => {
  const list = [
    { start: 100, end: 200 },
    { start: 200, end: 300 },
    { start: 300, end: 400 },
  ];
  const boxes = laneBoxes(list, 150, 350, 200);
  assert.deepEqual(
    boxes.map((box) => [box.index, box.x0, box.x1]),
    [
      [0, -2, 50],
      [1, 50, 150],
      [2, 150, 202],
    ],
  );
});

test("analog values read in their unit, with the prefix that fits", () => {
  assert.equal(formatValue(3.3, "V"), "3.3 V");
  assert.equal(formatValue(-0.0125, "V"), "-12.5 mV");
  assert.equal(formatValue(0.00025, "V"), "250 µV");
  assert.equal(formatValue(0, "V"), "0 V");
  assert.equal(formatValue(1.778e-16, "V"), "0 V");
  // A unit with a prefix of its own takes no other.
  assert.equal(formatValue(187500.123, "µV"), "187500 µV");
  assert.equal(formatValue(1234.567, ""), "1234.6");
  assert.equal(formatValue(Number.NaN, "V"), "-");
});
