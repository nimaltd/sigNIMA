// Run with npm test: Node runs TypeScript as it is.

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import i2c from "../../../../addons/protocols/i2c/i2c.js";
import { type Decoder, type Output, type Signal, run } from "./engine.ts";
import { crc, describe, packetDecoder } from "./packet.ts";

const modbusText = readFileSync(new URL("../../../../addons/protocols/modbus-rtu/modbus-rtu.yaml", import.meta.url), "utf8");

/** Bytes as a UART decoder hands them on: 10 samples a byte, a gap of `pause` samples after the ones marked. */
function uartBytes(frames: number[][], pause = 100): Output[] {
  const out: Output[] = [];
  let at = 0;
  for (const frame of frames) {
    for (const byte of frame) {
      out.push({ start: at, end: at + 10, value: byte });
      at += 11;
    }
    at += pause;
  }
  return out;
}

function decode(text: string, input: Output[], file = "test.yaml") {
  const decoder = packetDecoder(describe(text, file));
  return run(decoder, { signals: {}, samplerate: 1_000_000, samples: 1_000_000_000, input });
}

function texts(result: ReturnType<typeof run>, row: string): string[] {
  return result.annotations.filter((annotation) => annotation.row === row).map((annotation) => annotation.text);
}

const CHECK = [..."123456789"].map((character) => character.charCodeAt(0));

test("every CRC gives its check value for 123456789", () => {
  assert.equal(crc("crc8", CHECK), 0xf4);
  assert.equal(crc("crc8-maxim", CHECK), 0xa1);
  assert.equal(crc("crc16-modbus", CHECK), 0x4b37);
  assert.equal(crc("crc16-ccitt", CHECK), 0x29b1);
  assert.equal(crc("crc16-xmodem", CHECK), 0x31c3);
  assert.equal(crc("crc32", CHECK), 0xcbf43926);
  assert.equal(crc("sum8", CHECK), 0xdd);
  assert.equal(crc("xor8", CHECK), 0x31);
});

test("Modbus RTU frames are split by silence, named, and their CRC checked", () => {
  const request = [0x01, 0x03, 0x00, 0x00, 0x00, 0x0a, 0xc5, 0xcd];
  const broken = [0x01, 0x06, 0x00, 0x01, 0x00, 0x03, 0x00, 0x00];
  const result = decode(modbusText, uartBytes([request, broken]), "modbus-rtu.yaml");
  assert.equal(result.problem, undefined);
  assert.deepEqual(texts(result, "packets"), [
    "address=1 function=Read holding registers data=00 00 00 0A CRC ok",
    "address=1 function=Write single register data=00 01 00 03 CRC bad",
  ]);
  assert.equal(texts(result, "errors").length, 1);
  assert.match(texts(result, "errors")[0], /crc is 0x0000, and should be 0x/);
});

test("a packet with a sync byte, a length, names and bit fields is found after junk", () => {
  const text = `
name: Sensor
on: uart
frame:
  - sync: 0xAA
  - len: u8
  - cmd: { type: u8, names: { 1: READ, 2: WRITE } }
  - flags: { type: u8, bits: { 7: busy, 3-0: channel } }
  - data: { bytes: len }
  - sum: { type: sum8, over: [len, cmd, flags, data] }
`;
  const packet = [0xaa, 2, 1, 0x85, 0x10, 0x20];
  packet.push((2 + 1 + 0x85 + 0x10 + 0x20) & 0xff);
  const result = decode(text, uartBytes([[0x00, 0x55, ...packet, ...packet]], 0));
  assert.deepEqual(texts(result, "packets"), [
    "len=2 cmd=READ flags=busy=1 channel=5 data=10 20 CRC ok",
    "len=2 cmd=READ flags=busy=1 channel=5 data=10 20 CRC ok",
  ]);
  assert.deepEqual(texts(result, "errors"), ["skipped 2 bytes"]);
});

test("text lines end with CR LF, which are not part of the text", () => {
  const text = "name: Lines\non: uart\nend: [0x0D, 0x0A]\nframe:\n  - line: text\n";
  const bytes = [..."Hello\r\nsigNIMA\r\n"].map((character) => character.charCodeAt(0));
  const result = decode(text, uartBytes([bytes], 0));
  assert.deepEqual(texts(result, "packets"), ['line="Hello"', 'line="sigNIMA"']);
});

test("on I2C, each transaction is a packet of its own", () => {
  const scl: number[] = [];
  const sda: number[] = [];
  const hold = (clock: number, data: number, count = 2) => {
    for (let index = 0; index < count; index++) {
      scl.push(clock);
      sda.push(data);
    }
  };
  const sendByte = (byte: number) => {
    for (let bit = 7; bit >= 0; bit--) {
      const level = (byte >> bit) & 1;
      hold(0, level);
      hold(1, level);
      hold(0, level);
    }
    hold(0, 0);
    hold(1, 0);
    hold(0, 0);
  };
  hold(1, 1, 4);
  for (const transaction of [
    [0xa0, 0x00, 0x2a],
    [0xa0, 0x01, 0x7f],
  ]) {
    hold(1, 0);
    for (const byte of transaction) sendByte(byte);
    hold(0, 0);
    hold(1, 0);
    hold(1, 1, 4);
  }
  const signal = (levels: number[]): Signal => {
    const edges: number[] = [];
    for (let index = 1; index < levels.length; index++) if (levels[index] !== levels[index - 1]) edges.push(index);
    return { initial: levels[0] === 1, edges };
  };
  const bus = run(i2c as Decoder, { signals: { scl: signal(scl), sda: signal(sda) }, samplerate: 1_000_000, samples: scl.length });
  const text = "name: EEPROM write\non: i2c\nframe:\n  - register: { type: u8, show: hex }\n  - value: u8\n";
  const result = decode(text, bus.outputs);
  assert.deepEqual(texts(result, "packets"), ["register=0x00 value=42", "register=0x01 value=127"]);
});

test("on CAN, each frame's data is a packet, from the IDs asked for", () => {
  // Frames as the CAN decoder hands them on: a temperature in tenths of a degree and a mode, from ID 0x120.
  const frame = (at: number, id: number, data: number[]): Output => ({
    start: at,
    end: at + 100,
    value: { kind: "frame", id, ext: false, rtr: false, fd: false, data },
  });
  const input = [frame(0, 0x120, [0x01, 0x2c, 2]), frame(200, 0x300, [9, 9, 9]), frame(400, 0x120, [0xff, 0x9c, 1])];
  const text = `
name: Sensor
on: can
ids: [0x120]
endian: big
frame:
  - temperature: i16
  - mode: { type: u8, names: { 1: idle, 2: run } }
`;
  const result = decode(text, input);
  assert.equal(result.problem, undefined);
  assert.deepEqual(texts(result, "packets"), ["temperature=300 mode=run", "temperature=-100 mode=idle"]);
});

test("on SPI, an ADS1299's data frames: a status, and 24-bit channels in µV", () => {
  // Bytes as the SPI decoder hands them on, MISO's, each chip select's ended by its release.
  const frame = (at: number, words: number[]): Output[] => {
    const bytes = words.flatMap((word) => [(word >> 16) & 0xff, (word >> 8) & 0xff, word & 0xff]);
    const out: Output[] = bytes.map((miso, index) => ({ start: at + index * 10, end: at + index * 10 + 8, value: { mosi: 0, miso } }));
    return [...out, { start: at + bytes.length * 10, end: at + bytes.length * 10, value: { release: true } }];
  };
  const input = [...frame(0, [0xc00000, 256, 0xffffff]), ...frame(1000, [0xc01000, 0x7fffff, 0])];
  // 2 × VREF / gain / 2^24 volts a code: 4.5 V and a gain of 24, in µV.
  const text = `
name: ADS1299, two channels
on: spi
line: miso
endian: big
frame:
  - status: { type: u24, show: hex }
  - ch1: { type: i24, scale: 0.0223517, unit: µV }
  - ch2: { type: i24, scale: 0.0223517, unit: µV }
`;
  const result = decode(text, input);
  assert.equal(result.problem, undefined);
  assert.deepEqual(texts(result, "packets"), [
    "status=0xC00000 ch1=5.72204 µV ch2=-0.0223517 µV",
    "status=0xC01000 ch1=187500 µV ch2=0 µV",
  ]);
  // A decoder on top gets what they are worth.
  const values = result.outputs.map((output) => (output.value as { values: Record<string, number> }).values);
  assert.equal(values[0].ch1, 256 * 0.0223517);
  assert.equal(values[0].status, 0xc00000);
});

test("a description that is wrong says where", () => {
  assert.throws(() => describe("name: X\non: uart\nframe: [ { a: u8 }\n", "x.yaml"), /line \d+/);
  assert.throws(() => describe("name: X\non: uart\nframe:\n  - a: u12\n", "x.yaml"), /frame item 1 \(a\): a type of u12/);
  assert.throws(() => describe("name: X\non: uart\nframe:\n  - a: { bytes: n }\n", "x.yaml"), /takes its length from n/);
  assert.throws(() => describe("name: X\non: uart\nframe:\n  - a: { type: i24, scale: much }\n", "x.yaml"), /a scale of "much"/);
  assert.throws(() => describe("name: X\nframe:\n  - a: u8\n", "x.yaml"), /on: uart/);
  // JSON is YAML too.
  assert.equal(describe('{"name": "J", "on": "uart", "frame": [{"a": "u16be"}]}', "j.json").id, "j");
});

test("the description Decode > New packet description writes reads as it is", () => {
  const template = readFileSync(new URL("../../../../src-tauri/src/packet_template.yaml", import.meta.url), "utf8");
  const description = describe(template.replace("NAME", "my-packet"), "my-packet.yaml");
  assert.equal(description.id, "my-packet");
  assert.deepEqual(description.frame.map((field) => field.name), ["sync", "len", "cmd", "flags", "data", "crc"]);
  const payload = [3, 1, 0x05, 0x10, 0x20, 0x30];
  const check = crc("crc16-modbus", payload);
  const result = decode(template.replace("NAME", "my-packet"), uartBytes([[0xaa, ...payload, check & 0xff, check >> 8]]));
  assert.deepEqual(texts(result, "packets"), ["len=3 cmd=READ flags=busy=0 channel=5 data=10 20 30 CRC ok"]);
});
