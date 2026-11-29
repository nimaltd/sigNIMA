// Bosch's BME280 and BMP280 environmental sensors on top of I2C: the
// registers read and written, their settings, and each measurement's raw
// values, and in °C, hPa and %RH once the capture has read the chip's own
// calibration, as a driver does at start, worked out with Bosch's formulas.
// Written as any decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const NAMES = {
  0xd0: "id",
  0xe0: "reset",
  0xf2: "ctrl_hum",
  0xf3: "status",
  0xf4: "ctrl_meas",
  0xf5: "config",
  0xf7: "press_msb",
  0xf8: "press_lsb",
  0xf9: "press_xlsb",
  0xfa: "temp_msb",
  0xfb: "temp_lsb",
  0xfc: "temp_xlsb",
  0xfd: "hum_msb",
  0xfe: "hum_lsb",
};

const OVERSAMPLING = ["skipped", "x1", "x2", "x4", "x8", "x16", "x16", "x16"];
const STANDBY = ["0.5 ms", "62.5 ms", "125 ms", "250 ms", "500 ms", "1000 ms", "10 ms", "20 ms"];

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

const nameOf = (register) =>
  NAMES[register] ?? (register >= 0x88 && register <= 0xa1 ? `calib${String(register - 0x88).padStart(2, "0")}` : register >= 0xe1 && register <= 0xf0 ? `calib${register - 0xe1 + 26}` : `register ${hex(register)}`);

function meaning(register, value) {
  if (register === 0xd0) return { 0x60: "BME280", 0x58: "BMP280", 0x56: "BMP280 sample", 0x57: "BMP280 sample", 0x61: "BME680" }[value] ?? "";
  if (register === 0xe0) return value === 0xb6 ? "soft reset" : "";
  if (register === 0xf2) return `humidity ${OVERSAMPLING[value & 7]}`;
  if (register === 0xf3) return [value & 8 ? "measuring" : "", value & 1 ? "copying calibration" : ""].filter(Boolean).join(", ") || "idle";
  if (register === 0xf4) return `temperature ${OVERSAMPLING[value >> 5]}, pressure ${OVERSAMPLING[(value >> 2) & 7]}, ${["sleep", "forced", "forced", "normal"][value & 3]} mode`;
  if (register === 0xf5) return `standby ${STANDBY[value >> 5]}, filter ${["off", 2, 4, 8, 16, 16, 16, 16][(value >> 2) & 7]}`;
  return "";
}

export default {
  id: "bme280",
  name: "BME280 / BMP280",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Bosch BME280 and BMP280 on I2C: settings, and temperature, pressure and humidity with the chip's calibration",
  on: "i2c",
  group: "device",
  options: {
    address: { name: "I2C address", default: "auto", values: ["auto", "0x76", "0x77"] },
  },
  rows: { registers: "Registers", measurements: "Measurements", errors: "Errors" },

  decode(s) {
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    const memory = new Array(256).fill(null);
    let pointer = null;

    const u16 = (at) => memory[at] | (memory[at + 1] << 8);
    const s16 = (at) => (u16(at) << 16) >> 16;
    const known = (from, to) => memory.slice(from, to + 1).every((value) => value !== null);

    /** Temperature, pressure and humidity from raw values, as Bosch's datasheet works them out. */
    const measure = (start, end) => {
      if (!known(0xf7, 0xfc)) return;
      const adcP = (memory[0xf7] << 12) | (memory[0xf8] << 4) | (memory[0xf9] >> 4);
      const adcT = (memory[0xfa] << 12) | (memory[0xfb] << 4) | (memory[0xfc] >> 4);
      const adcH = known(0xfd, 0xfe) ? (memory[0xfd] << 8) | memory[0xfe] : null;
      const parts = [];
      if (known(0x88, 0x9f)) {
        const [T1, T2, T3] = [u16(0x88), s16(0x8a), s16(0x8c)];
        let var1 = (adcT / 16384 - T1 / 1024) * T2;
        let var2 = (adcT / 131072 - T1 / 8192) ** 2 * T3;
        const tFine = var1 + var2;
        parts.push(`${(tFine / 5120).toFixed(2)} °C`);
        const P = [u16(0x8e), s16(0x90), s16(0x92), s16(0x94), s16(0x96), s16(0x98), s16(0x9a), s16(0x9c), s16(0x9e)];
        var1 = tFine / 2 - 64000;
        var2 = (var1 * var1 * P[5]) / 32768;
        var2 += var1 * P[4] * 2;
        var2 = var2 / 4 + P[3] * 65536;
        var1 = ((P[2] * var1 * var1) / 524288 + P[1] * var1) / 524288;
        var1 = (1 + var1 / 32768) * P[0];
        if (adcP !== 0x80000 && var1 !== 0) {
          let pressure = 1048576 - adcP;
          pressure = ((pressure - var2 / 4096) * 6250) / var1;
          var1 = (P[8] * pressure * pressure) / 2147483648;
          var2 = (pressure * P[7]) / 32768;
          pressure += (var1 + var2 + P[6]) / 16;
          parts.push(`${(pressure / 100).toFixed(2)} hPa`);
        }
        if (adcH !== null && adcH !== 0x8000 && memory[0xa1] !== null && known(0xe1, 0xe7)) {
          const H1 = memory[0xa1];
          const H2 = s16(0xe1);
          const H3 = memory[0xe3];
          const H4 = (((memory[0xe4] << 24) >> 20) | (memory[0xe5] & 15));
          const H5 = (((memory[0xe6] << 24) >> 20) | (memory[0xe5] >> 4));
          const H6 = (memory[0xe7] << 24) >> 24;
          let h = tFine - 76800;
          h = (adcH - (H4 * 64 + (H5 / 16384) * h)) * ((H2 / 65536) * (1 + (H6 / 67108864) * h * (1 + (H3 / 67108864) * h)));
          h *= 1 - (H1 * h) / 524288;
          parts.push(`${Math.min(100, Math.max(0, h)).toFixed(1)} %RH`);
        }
      } else {
        parts.push(`raw T ${adcT}, P ${adcP}${adcH !== null ? `, H ${adcH}` : ""}: no calibration read in this capture`);
      }
      s.put(start, end, "measurements", parts.join(", "));
      s.out(start, end, { adcT, adcP, adcH, text: parts.join(", ") });
    };

    for (const parts of transfers(s.input)) {
      const first = parts[0];
      const mine = wanted === null ? first.address === 0x76 || first.address === 0x77 : first.address === wanted;
      if (!mine) continue;
      for (const part of parts) {
        if (!part.read) {
          if (part.bytes.length === 0) continue;
          pointer = part.bytes[0].value;
          // Writes are register and value pairs.
          for (let at = 0; at + 1 < part.bytes.length; at += 2) {
            const register = part.bytes[at].value;
            const value = part.bytes[at + 1].value;
            memory[register] = value;
            const said = meaning(register, value);
            s.put(part.bytes[at].start, part.bytes[at + 1].end, "registers", `${nameOf(register)} ← ${hex(value)}${said ? `: ${said}` : ""}`);
          }
          continue;
        }
        if (pointer === null) {
          s.put(part.start, part.end, "errors", "a read with no register written before it");
          continue;
        }
        const from = pointer;
        part.bytes.forEach((byte, index) => (memory[(from + index) & 0xff] = byte.value));
        const to = from + part.bytes.length - 1;
        if (part.bytes.length && (from > 0xfc || to < 0xf7) && !(from <= 0xa1 && to >= 0x88) && !(from <= 0xf0 && to >= 0xe1)) {
          part.bytes.forEach((byte, index) => {
            const register = (from + index) & 0xff;
            const said = meaning(register, byte.value);
            s.put(byte.start, byte.end, "registers", `${nameOf(register)} = ${hex(byte.value)}${said ? `: ${said}` : ""}`);
          });
        } else if (part.bytes.length) {
          s.put(part.bytes[0].start, part.end, "registers", `${nameOf(from)} to ${nameOf(to & 0xff)}: ${part.bytes.length} bytes`);
        }
        pointer = (pointer + part.bytes.length) & 0xff;
        if (from <= 0xfc && to >= 0xf7) measure(part.bytes[0].start, part.end);
      }
    }
  },
};
