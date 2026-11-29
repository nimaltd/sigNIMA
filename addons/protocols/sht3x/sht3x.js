// Sensirion's SHT3x (SHT30, SHT31, SHT35) and SHT4x (SHT40, SHT41, SHT45)
// humidity and temperature sensors on top of I2C: each command, and each
// measurement in °C and %RH with the CRC-8 of every word checked; the serial
// number and the SHT3x's status register too. Written as any decoder in your
// decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const SHT3X = {
  0x2400: "measure, high repeatability",
  0x240b: "measure, medium repeatability",
  0x2416: "measure, low repeatability",
  0x2c06: "measure, high repeatability, clock stretching",
  0x2c0d: "measure, medium repeatability, clock stretching",
  0x2c10: "measure, low repeatability, clock stretching",
  0x2032: "periodic 0.5/s, high",
  0x2130: "periodic 1/s, high",
  0x2236: "periodic 2/s, high",
  0x2334: "periodic 4/s, high",
  0x2737: "periodic 10/s, high",
  0xe000: "fetch data",
  0x2b32: "ART",
  0x3093: "stop periodic",
  0x30a2: "soft reset",
  0x306d: "heater on",
  0x3066: "heater off",
  0xf32d: "read status",
  0x3041: "clear status",
  0x3780: "read serial number",
  0x3682: "read serial number",
};

const SHT4X = {
  0xfd: "measure, high precision",
  0xf6: "measure, medium precision",
  0xe0: "measure, low precision",
  0x89: "read serial number",
  0x94: "soft reset",
  0x39: "heater 200 mW, 1 s",
  0x32: "heater 200 mW, 0.1 s",
  0x2f: "heater 110 mW, 1 s",
  0x24: "heater 110 mW, 0.1 s",
  0x1e: "heater 20 mW, 1 s",
  0x15: "heater 20 mW, 0.1 s",
};

/** Sensirion's CRC-8: polynomial 0x31, from 0xFF. */
function crc8(bytes) {
  let crc = 0xff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 0x31) & 0xff : (crc << 1) & 0xff;
  }
  return crc;
}

function transfers(input) {
  const out = [];
  let parts = [];
  let part = null;
  for (const item of input) {
    const value = item.value;
    if (!value || typeof value !== "object") continue;
    if (value.kind === "address") {
      part = { address: value.address, read: value.read, ack: value.ack, start: item.start, end: item.end, bytes: [] };
      parts.push(part);
    } else if (value.kind === "data" && part) {
      part.bytes.push({ start: item.start, end: item.end, value: value.value, ack: value.ack });
      part.end = item.end;
    } else if (value.kind === "stop") {
      if (parts.length) out.push(parts);
      parts = [];
      part = null;
    }
  }
  if (parts.length) out.push(parts);
  return out;
}

export default {
  id: "sht3x",
  name: "SHT3x / SHT4x",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Sensirion SHT3x and SHT4x on I2C: commands, °C and %RH with each CRC checked, status and serial",
  on: "i2c",
  group: "device",
  options: {
    chip: { name: "Chip", default: "auto", values: ["auto", "SHT3x", "SHT4x"] },
    address: { name: "I2C address", default: "auto", values: ["auto", "0x44", "0x45", "0x46"] },
  },
  rows: { commands: "Commands", values: "Values", errors: "Errors" },

  decode(s) {
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    let chip = s.options.chip === "auto" ? null : s.options.chip;
    let last = null;

    for (const parts of transfers(s.input)) {
      const address = parts[0].address;
      const mine = wanted === null ? address >= 0x44 && address <= 0x46 : address === wanted;
      if (!mine) continue;
      for (const part of parts) {
        const bytes = part.bytes;
        if (!part.read) {
          if (bytes.length === 0) continue;
          // SHT3x commands are two bytes, SHT4x commands one.
          const kind = chip ?? (bytes.length >= 2 ? "SHT3x" : "SHT4x");
          if (!chip && s.options.chip === "auto") chip = kind;
          const code = kind === "SHT3x" ? ((bytes[0].value << 8) | (bytes[1]?.value ?? 0)) : bytes[0].value;
          const name = (kind === "SHT3x" ? SHT3X : SHT4X)[code];
          const end = bytes[kind === "SHT3x" ? Math.min(1, bytes.length - 1) : 0].end;
          s.put(bytes[0].start, end, "commands", name ?? `command ${hex(code, kind === "SHT3x" ? 4 : 2)}`);
          if (!name) s.put(bytes[0].start, end, "errors", `${hex(code, kind === "SHT3x" ? 4 : 2)} is not a command this decoder knows`);
          last = { kind, code, name: name ?? "" };
          continue;
        }
        if (bytes.length === 0) continue;
        // Words of two bytes, each with its CRC.
        const words = [];
        for (let at = 0; at + 2 < bytes.length + 0; at += 3) {
          const word = (bytes[at].value << 8) | bytes[at + 1].value;
          const crc = bytes[at + 2].value;
          const ok = crc8([bytes[at].value, bytes[at + 1].value]) === crc;
          if (!ok) s.put(bytes[at].start, bytes[at + 2].end, "errors", `CRC ${hex(crc)}, not ${hex(crc8([bytes[at].value, bytes[at + 1].value]))}`);
          words.push({ word, start: bytes[at].start, end: bytes[at + 2].end });
        }
        const kind = last?.kind ?? chip ?? "SHT3x";
        const name = last?.name ?? "";
        if (name.includes("serial")) {
          const serial = words.reduce((sum, item) => sum * 65536 + item.word, 0);
          s.put(part.start, part.end, "values", `serial ${serial}`);
        } else if (name === "read status" && words.length) {
          const status = words[0].word;
          const flags = [status & 0x8000 ? "alert" : "", status & 0x2000 ? "heater on" : "", status & 0x0800 ? "RH alert" : "", status & 0x0400 ? "T alert" : "", status & 0x0010 ? "reset seen" : "", status & 2 ? "command failed" : "", status & 1 ? "last write CRC wrong" : ""].filter(Boolean);
          s.put(part.start, part.end, "values", `status ${hex(status, 4)}: ${flags.join(", ") || "clear"}`);
        } else if (words.length >= 2) {
          const celsius = -45 + (175 * words[0].word) / 65535;
          const humidity = kind === "SHT4x" ? Math.min(100, Math.max(0, -6 + (125 * words[1].word) / 65535)) : (100 * words[1].word) / 65535;
          s.put(part.start, part.end, "values", `${celsius.toFixed(2)} °C, ${humidity.toFixed(1)} %RH`);
          s.out(part.start, part.end, { celsius, humidity });
        }
      }
    }
  },
};
