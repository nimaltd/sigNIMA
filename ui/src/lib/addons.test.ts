// Run with npm test: Node runs TypeScript as it is.

import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { compareVersions, groupOf, type Protocol, readIndex, sha256, standing, versionOf } from "./addons.ts";

const uart: Protocol = {
  id: "uart",
  name: "UART",
  description: "",
  version: "1.2.0",
  signima: "0.2.0",
  file: "protocols/uart/uart.js",
  sha256: "",
};

test("versions are three numbers, compared as numbers", () => {
  assert.deepEqual(versionOf("1.10.2"), [1, 10, 2]);
  assert.equal(versionOf("1.2"), null);
  assert.ok(compareVersions("1.10.0", "1.9.9") > 0);
  assert.ok(compareVersions("0.0.1", "0.1.0") < 0);
  assert.equal(compareVersions("2.0.0", "2.0.0"), 0);
});

test("a protocol stands as installed, to update, to install, or out of reach", () => {
  assert.deepEqual(standing(uart, "1.2.0", "0.2.0"), { kind: "current" });
  assert.deepEqual(standing(uart, "1.1.0", "0.2.0"), { kind: "update", to: "1.2.0" });
  assert.deepEqual(standing(uart, undefined, "0.3.0"), { kind: "available" });
  // Too new for this sigNIMA: the one installed stays, and none is installed where there is none.
  assert.deepEqual(standing(uart, "1.1.0", "0.1.0"), { kind: "needs", signima: "0.2.0" });
  assert.deepEqual(standing(uart, undefined, "0.1.0"), { kind: "needs", signima: "0.2.0" });
  // One installed that is newer than the index's is kept as it is.
  assert.deepEqual(standing(uart, "1.3.0", "0.1.0"), { kind: "current" });
});

test("the index the installer holds is read, and each file is as its checksum says", async () => {
  const root = new URL("../../../addons/", import.meta.url);
  const protocols = readIndex(JSON.parse(readFileSync(new URL("index.json", root), "utf8")));
  const ids = protocols.map((protocol) => protocol.id);
  // The four sigNIMA was first built with, Phase 8's and the ADS1299, among the rest.
  for (const id of ["ads1299", "can", "dht", "i2c", "i2s", "jtag", "manchester", "modbus-rtu", "onewire", "pwm", "qspi", "spi", "swd", "uart", "usb", "ws2812"]) {
    assert.ok(ids.includes(id), id);
  }
  // One for each folder, none twice.
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, readdirSync(new URL("protocols/", root)).length);
  for (const protocol of protocols) {
    const bytes = readFileSync(new URL(protocol.file, root));
    const buffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    assert.equal(await sha256(buffer), protocol.sha256, protocol.file);
  }
  assert.throws(() => readIndex({ format: "something else", protocols: [] }));
});

test("a decoder is listed as a protocol, a device, or a component on a bus", () => {
  assert.equal(groupOf({}), "Protocols");
  // Modbus RTU sits on a UART, and is a protocol still.
  assert.equal(groupOf({ on: "uart" }), "Protocols");
  assert.equal(groupOf({ group: "device" }), "Devices");
  assert.equal(groupOf({ group: "device", on: "spi" }), "Components on a bus");
});
