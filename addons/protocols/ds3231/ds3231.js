// Maxim's DS3231 and DS3232 real-time clocks, and the DS1307, on top of I2C
// at 0x68: the time and date read or set, in BCD as the chip keeps them, the
// alarms, control and status, the aging offset, and the DS3231's temperature.
// Written as any decoder in your decoders folder is.

const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;
const bcd = (value) => (value >> 4) * 10 + (value & 15);
const two = (value) => String(value).padStart(2, "0");
const DAYS = ["", "Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

const DS3231 = ["seconds", "minutes", "hours", "day", "date", "month", "year", "A1 seconds", "A1 minutes", "A1 hours", "A1 day/date", "A2 minutes", "A2 hours", "A2 day/date", "control", "status", "aging", "temperature MSB", "temperature LSB"];
const DS1307 = ["seconds", "minutes", "hours", "day", "date", "month", "year", "control"];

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

/** An hours register, 12- or 24-hour. */
function hours(value) {
  if (value & 0x40) return { hour: bcd(value & 0x1f), suffix: value & 0x20 ? " PM" : " AM" };
  return { hour: bcd(value & 0x3f), suffix: "" };
}

export default {
  id: "ds3231",
  name: "DS3231 / DS1307 RTC",
  version: "1.0.0",
  signima: "1.0.0",
  description: "DS3231, DS3232 and DS1307 real-time clocks on I2C: time and date, alarms, control, status, temperature",
  on: "i2c",
  group: "device",
  options: {
    chip: { name: "Chip", default: "DS3231", values: ["DS3231", "DS1307"] },
  },
  rows: { time: "Time", registers: "Registers", errors: "Errors" },

  decode(s) {
    const ds1307 = s.options.chip === "DS1307";
    const names = ds1307 ? DS1307 : DS3231;
    const memory = new Array(256).fill(null);
    let pointer = null;

    const nameOf = (register) => names[register] ?? (ds1307 && register >= 0x08 && register <= 0x3f ? `RAM ${hex(register)}` : `register ${hex(register)}`);

    const meaning = (register, value) => {
      if (ds1307) {
        if (register === 0 && value & 0x80) return "clock halted";
        if (register === 7) return `SQW ${value & 0x10 ? ["1 Hz", "4.096 kHz", "8.192 kHz", "32.768 kHz"][value & 3] : `off, OUT ${value >> 7}`}`;
        return "";
      }
      if (register === 0x0e) {
        const parts = [value & 0x80 ? "oscillator off on battery" : "", value & 0x40 ? "SQW on battery" : "", value & 0x20 ? "convert temperature" : "", value & 4 ? "INT" : `SQW ${["1 Hz", "1.024 kHz", "4.096 kHz", "8.192 kHz"][(value >> 3) & 3]}`, value & 2 ? "A2 on" : "", value & 1 ? "A1 on" : ""];
        return parts.filter(Boolean).join(", ");
      }
      if (register === 0x0f) {
        const parts = [value & 0x80 ? "oscillator stopped" : "", value & 8 ? "32 kHz on" : "", value & 4 ? "busy" : "", value & 2 ? "A2 fired" : "", value & 1 ? "A1 fired" : ""];
        return parts.filter(Boolean).join(", ") || "clear";
      }
      if (register === 0x10) return `aging ${(value << 24) >> 24}`;
      return "";
    };

    /** The time, once the registers from 0 to 6 are known. */
    const time = (start, end, write) => {
      if (memory.slice(0, 7).some((value) => value === null)) return;
      const { hour, suffix } = hours(memory[2]);
      const century = !ds1307 && memory[5] & 0x80 ? 2100 : 2000;
      const text = `${century + bcd(memory[6])}-${two(bcd(memory[5] & 0x1f))}-${two(bcd(memory[4] & 0x3f))} ${DAYS[memory[3] & 7] ?? "?"} ${two(hour)}:${two(bcd(memory[1] & 0x7f))}:${two(bcd(memory[0] & 0x7f))}${suffix}`;
      const halted = ds1307 && memory[0] & 0x80 ? ", clock halted" : "";
      s.put(start, end, "time", `${write ? "Set to " : ""}${text}${halted}`);
      s.out(start, end, { time: text, write });
      if (bcd(memory[0] & 0x7f) > 59 || bcd(memory[1] & 0x7f) > 59 || bcd(memory[5] & 0x1f) > 12 || bcd(memory[4] & 0x3f) > 31) {
        s.put(start, end, "errors", "a time or date out of range: are these BCD?");
      }
    };

    const temperature = (start, end) => {
      if (ds1307 || memory[0x11] === null || memory[0x12] === null) return;
      const celsius = ((memory[0x11] << 24) >> 24) + (memory[0x12] >> 6) * 0.25;
      s.put(start, end, "time", `${celsius.toFixed(2)} °C`);
    };

    const show = (bytes, from, write) => {
      bytes.forEach((byte, index) => {
        const register = (from + index) & 0xff;
        memory[register] = byte.value;
        if (register <= 6) return;
        const said = meaning(register, byte.value);
        s.put(byte.start, byte.end, "registers", `${nameOf(register)} ${write ? "←" : "="} ${hex(byte.value)}${said ? `: ${said}` : ""}`);
      });
      if (bytes.length === 0) return;
      const to = from + bytes.length - 1;
      if (from <= 6) time(bytes[0].start, bytes[bytes.length - 1].end, write);
      if (from <= 0x12 && to >= 0x11) temperature(bytes[0].start, bytes[bytes.length - 1].end);
    };

    for (const parts of transfers(s.input)) {
      if (parts[0].address !== 0x68) continue;
      for (const part of parts) {
        if (!part.read) {
          if (part.bytes.length === 0) continue;
          pointer = part.bytes[0].value;
          show(part.bytes.slice(1), pointer, true);
          pointer = (pointer + part.bytes.length - 1) & 0xff;
          continue;
        }
        if (pointer === null) {
          s.put(part.start, part.end, "errors", "a read with no register written before it");
          continue;
        }
        show(part.bytes, pointer, false);
        pointer = (pointer + part.bytes.length) & 0xff;
        if (!ds1307 && pointer > 0x12) pointer = 0;
        if (ds1307 && pointer > 0x3f) pointer = 0;
      }
    }
  },
};
