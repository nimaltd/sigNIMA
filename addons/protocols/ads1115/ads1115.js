// TI's ADS1113, ADS1114 and ADS1115 (16-bit) and ADS1013 to ADS1015 (12-bit)
// ADCs on top of I2C: the configuration written, with its input, range, mode
// and rate, and each conversion read, in volts at the range the last
// configuration set. Written as any decoder in your decoders folder is.

const hex = (value, digits = 4) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const INPUTS = ["AIN0 - AIN1", "AIN0 - AIN3", "AIN1 - AIN3", "AIN2 - AIN3", "AIN0", "AIN1", "AIN2", "AIN3"];
const RANGES = [6.144, 4.096, 2.048, 1.024, 0.512, 0.256, 0.256, 0.256];
const RATES_16 = [8, 16, 32, 64, 128, 250, 475, 860];
const RATES_12 = [128, 250, 490, 920, 1600, 2400, 3300, 3300];
const POINTERS = ["conversion", "config", "Lo_thresh", "Hi_thresh"];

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
  id: "ads1115",
  name: "ADS1115 / ADS1015",
  version: "1.0.0",
  signima: "1.0.0",
  description: "TI ADS111x and ADS101x ADCs on I2C: configuration, and each conversion in volts",
  on: "i2c",
  group: "device",
  options: {
    chip: { name: "Chip", default: "ADS1115", values: ["ADS1115", "ADS1015"] },
    address: { name: "I2C address", default: "auto", values: ["auto", "0x48", "0x49", "0x4A", "0x4B"] },
  },
  rows: { registers: "Registers", values: "Values", errors: "Errors" },

  decode(s) {
    const twelve = s.options.chip === "ADS1015";
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    const pointers = new Map();
    const ranges = new Map();
    const inputs = new Map();

    const configText = (value) => {
      const parts = [value & 0x8000 ? "start" : "", INPUTS[(value >> 12) & 7], `±${RANGES[(value >> 9) & 7]} V`, value & 0x100 ? "single-shot" : "continuous", `${(twelve ? RATES_12 : RATES_16)[(value >> 5) & 7]} SPS`];
      if ((value & 3) !== 3) parts.push(`comparator after ${[1, 2, 4][value & 3]}`);
      return parts.filter(Boolean).join(", ");
    };

    for (const parts of transfers(s.input)) {
      const address = parts[0].address;
      const mine = wanted === null ? address >= 0x48 && address <= 0x4b : address === wanted;
      if (!mine) continue;
      for (const part of parts) {
        if (!part.read) {
          if (part.bytes.length === 0) continue;
          const pointer = part.bytes[0].value & 3;
          pointers.set(address, pointer);
          if (part.bytes.length >= 3) {
            const value = (part.bytes[1].value << 8) | part.bytes[2].value;
            if (pointer === 1) {
              ranges.set(address, RANGES[(value >> 9) & 7]);
              inputs.set(address, INPUTS[(value >> 12) & 7]);
            }
            s.put(part.bytes[0].start, part.bytes[2].end, "registers", `${POINTERS[pointer]} ← ${hex(value)}${pointer === 1 ? `: ${configText(value)}` : ""}`);
            s.out(part.bytes[0].start, part.bytes[2].end, { register: POINTERS[pointer], value, write: true });
          }
          continue;
        }
        const pointer = pointers.get(address);
        if (pointer === undefined) {
          s.put(part.start, part.end, "errors", "a read with no register written before it");
          continue;
        }
        if (part.bytes.length < 2) continue;
        const value = (part.bytes[0].value << 8) | part.bytes[1].value;
        const start = part.bytes[0].start;
        const end = part.bytes[1].end;
        if (pointer === 0) {
          const code = twelve ? ((value << 16) >> 16) >> 4 : (value << 16) >> 16;
          const range = ranges.get(address) ?? 2.048;
          const volts = (code * range) / (twelve ? 2048 : 32768);
          s.put(start, end, "registers", `conversion = ${hex(value)}`);
          s.put(start, end, "values", `${inputs.get(address) ?? "input"}: ${volts.toFixed(4)} V${ranges.has(address) ? "" : " (at ±2.048 V, the default)"}`);
          s.out(start, end, { register: "conversion", value, volts });
        } else {
          s.put(start, end, "registers", `${POINTERS[pointer]} = ${hex(value)}${pointer === 1 ? `: ${configText(value & 0x7fff)}${value & 0x8000 ? ", idle" : ", converting"}` : ""}`);
          s.out(start, end, { register: POINTERS[pointer], value, write: false });
        }
      }
    }
  },
};
