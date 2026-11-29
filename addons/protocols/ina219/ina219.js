// TI's INA219 and INA226 current and power monitors on top of I2C: each
// 16-bit register read or written, MSB first, with what it says. The shunt
// voltage, and the current through the shunt resistor chosen; the bus
// voltage; and the current and power registers at the calibration the
// capture wrote. Written as any decoder in your decoders folder is.

const hex = (value, digits = 4) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const REGISTERS = {
  INA219: ["configuration", "shunt voltage", "bus voltage", "power", "current", "calibration"],
  INA226: ["configuration", "shunt voltage", "bus voltage", "power", "current", "calibration", "mask/enable", "alert limit"],
};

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

/** An amount in the unit that reads best. */
function unit(value, base) {
  const size = Math.abs(value);
  if (size !== 0 && size < 1e-3) return `${(value * 1e6).toFixed(1)} µ${base}`;
  if (size < 1) return `${(value * 1e3).toFixed(1)} m${base}`;
  return `${value.toFixed(3)} ${base}`;
}

export default {
  id: "ina219",
  name: "INA219 / INA226",
  version: "1.0.0",
  signima: "1.0.0",
  description: "TI INA219 and INA226 power monitors on I2C: shunt and bus voltage, current and power",
  on: "i2c",
  group: "device",
  options: {
    chip: { name: "Chip", default: "INA219", values: ["INA219", "INA226"] },
    shunt: { name: "Shunt resistor (Ω)", default: 0.1 },
    address: { name: "I2C address (auto: 0x40 to 0x4F)", default: "auto" },
  },
  rows: { registers: "Registers", values: "Values", errors: "Errors" },

  decode(s) {
    const chip = s.options.chip === "INA226" ? "INA226" : "INA219";
    const shunt = Number(s.options.shunt) || 0.1;
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    const names = REGISTERS[chip];
    const pointers = new Map();
    let currentLsb = null;

    const nameOf = (register) => names[register] ?? (chip === "INA226" && register === 0xfe ? "manufacturer ID" : chip === "INA226" && register === 0xff ? "die ID" : `register ${hex(register, 2)}`);

    /** What a register's value says. */
    const meaning = (register, value) => {
      const signed = (value << 16) >> 16;
      if (register === 0) {
        if (value & 0x8000) return "reset";
        if (chip === "INA219") {
          const range = value & 0x2000 ? 32 : 16;
          const gain = [40, 80, 160, 320][(value >> 11) & 3];
          return `bus ${range} V, shunt ±${gain} mV, mode ${value & 7}`;
        }
        const average = [1, 4, 16, 64, 128, 256, 512, 1024][(value >> 9) & 7];
        return `average ${average}, mode ${value & 7}`;
      }
      if (register === 1) {
        const volts = signed * (chip === "INA219" ? 10e-6 : 2.5e-6);
        return `${unit(volts, "V")}, ${unit(volts / shunt, "A")} through ${shunt} Ω`;
      }
      if (register === 2) {
        if (chip === "INA219") return `${unit((value >> 3) * 4e-3, "V")}${value & 1 ? ", overflow" : ""}${value & 2 ? ", ready" : ""}`;
        return unit(value * 1.25e-3, "V");
      }
      if (register === 3) return currentLsb === null ? "needs the calibration" : unit(value * currentLsb * (chip === "INA219" ? 20 : 25), "W");
      if (register === 4) return currentLsb === null ? "needs the calibration" : unit(signed * currentLsb, "A");
      if (register === 5) {
        if (value === 0) return "not calibrated";
        return `current LSB ${unit((chip === "INA219" ? 0.04096 : 0.00512) / (value * shunt), "A")}`;
      }
      if (register === 0xfe) return value === 0x5449 ? "TI" : "";
      return "";
    };

    for (const parts of transfers(s.input)) {
      const address = parts[0].address;
      const mine = wanted === null ? address >= 0x40 && address <= 0x4f : address === wanted;
      if (!mine) continue;
      for (const part of parts) {
        if (!part.read) {
          if (part.bytes.length === 0) continue;
          const register = part.bytes[0].value;
          pointers.set(address, register);
          if (part.bytes.length >= 3) {
            const value = (part.bytes[1].value << 8) | part.bytes[2].value;
            if (register === 5 && value) currentLsb = (chip === "INA219" ? 0.04096 : 0.00512) / (value * shunt);
            const said = meaning(register, value);
            s.put(part.bytes[0].start, part.bytes[2].end, "registers", `${nameOf(register)} ← ${hex(value)}${said ? `: ${said}` : ""}`);
            s.out(part.bytes[0].start, part.bytes[2].end, { register, value, write: true });
          } else if (part.bytes.length === 2) {
            s.put(part.bytes[0].start, part.bytes[1].end, "errors", "one byte of a 16-bit register");
          }
          continue;
        }
        const register = pointers.get(address);
        if (register === undefined) {
          s.put(part.start, part.end, "errors", "a read with no register written before it");
          continue;
        }
        if (part.bytes.length < 2) {
          s.put(part.start, part.end, "errors", "a read of less than 16 bits");
          continue;
        }
        const value = (part.bytes[0].value << 8) | part.bytes[1].value;
        if (register === 5 && value) currentLsb = (chip === "INA219" ? 0.04096 : 0.00512) / (value * shunt);
        s.put(part.bytes[0].start, part.bytes[1].end, "registers", `${nameOf(register)} = ${hex(value)}`);
        const said = meaning(register, value);
        if (said && register >= 1 && register <= 4) s.put(part.bytes[0].start, part.bytes[1].end, "values", `${nameOf(register)}: ${said}`);
        else if (said) s.put(part.bytes[0].start, part.bytes[1].end, "values", said);
        s.out(part.bytes[0].start, part.bytes[1].end, { register, value, write: false });
      }
    }
  },
};
