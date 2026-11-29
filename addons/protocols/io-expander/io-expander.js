// I2C I/O expanders on top of I2C: NXP and TI's PCF8574, PCF8574A and PCF8575,
// which are written and read as their pins with no registers, and Microchip's
// MCP23017 and MCP23008, whose registers are read and written with names: the
// direction, pull-ups, pins and latches, each shown pin by pin. Written as any
// decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
const bits = (value, count = 8) => value.toString(2).padStart(count, "0");

const MCP23017 = ["IODIRA", "IODIRB", "IPOLA", "IPOLB", "GPINTENA", "GPINTENB", "DEFVALA", "DEFVALB", "INTCONA", "INTCONB", "IOCON", "IOCON", "GPPUA", "GPPUB", "INTFA", "INTFB", "INTCAPA", "INTCAPB", "GPIOA", "GPIOB", "OLATA", "OLATB"];
const MCP23008 = ["IODIR", "IPOL", "GPINTEN", "DEFVAL", "INTCON", "IOCON", "GPPU", "INTF", "INTCAP", "GPIO", "OLAT"];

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

/** What a register's value says, pin by pin. */
function meaning(name, value) {
  if (name.startsWith("IODIR")) {
    const inputs = [];
    for (let pin = 0; pin < 8; pin++) if (value & (1 << pin)) inputs.push(pin);
    return inputs.length === 8 ? "all inputs" : inputs.length === 0 ? "all outputs" : `inputs ${inputs.join(", ")}, the rest outputs`;
  }
  if (name === "IOCON") return [value & 0x80 ? "BANK" : "", value & 0x40 ? "MIRROR" : "", value & 0x20 ? "SEQOP off" : "", value & 4 ? "ODR" : "", value & 2 ? "INTPOL high" : ""].filter(Boolean).join(", ") || "defaults";
  return `pins ${bits(value)}`;
}

export default {
  id: "io-expander",
  name: "I/O expander (PCF8574, MCP23017)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "PCF8574, PCF8574A, PCF8575, MCP23017 and MCP23008 on I2C: pins written and read, registers by name",
  on: "i2c",
  group: "device",
  options: {
    chip: { name: "Chip", default: "PCF8574", values: ["PCF8574", "PCF8575", "MCP23017", "MCP23008"] },
    address: { name: "I2C address (auto: the chip's range)", default: "auto" },
  },
  rows: { pins: "Pins", registers: "Registers", errors: "Errors" },

  decode(s) {
    const chip = s.options.chip;
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    const mcp = chip === "MCP23017" || chip === "MCP23008";
    const names = chip === "MCP23008" ? MCP23008 : MCP23017;
    const pointers = new Map();
    const inRange = (address) =>
      wanted !== null ? address === wanted : chip === "PCF8574" ? (address >= 0x20 && address <= 0x27) || (address >= 0x38 && address <= 0x3f) : address >= 0x20 && address <= 0x27;

    for (const parts of transfers(s.input)) {
      const address = parts[0].address;
      if (!inRange(address)) continue;
      for (const part of parts) {
        const bytes = part.bytes;
        if (bytes.length === 0) continue;
        if (!mcp) {
          // No registers: each byte is the pins, or two for a PCF8575's P0x and P1x.
          const wide = chip === "PCF8575";
          for (let at = 0; at < bytes.length; at += wide ? 2 : 1) {
            const low = bytes[at].value;
            const high = wide ? bytes[at + 1]?.value : null;
            const end = (wide ? bytes[at + 1] ?? bytes[at] : bytes[at]).end;
            const text = wide && high !== null && high !== undefined ? `P17-P10 ${bits(high)}, P07-P00 ${bits(low)}` : `P7-P0 ${bits(low)}`;
            s.put(bytes[at].start, end, "pins", `${part.read ? "read" : "set"} ${text}`);
            s.out(bytes[at].start, end, { read: part.read, pins: wide && high !== null && high !== undefined ? low | (high << 8) : low });
          }
          continue;
        }
        let from;
        let values;
        if (!part.read) {
          from = bytes[0].value;
          pointers.set(address, from);
          values = bytes.slice(1);
        } else {
          from = pointers.get(address);
          if (from === undefined) {
            s.put(part.start, part.end, "errors", "a read with no register written before it");
            continue;
          }
          values = bytes;
        }
        values.forEach((byte, index) => {
          const register = (from + index) % names.length;
          const name = names[register] ?? `register ${hex(register)}`;
          s.put(byte.start, byte.end, "registers", `${name} ${part.read ? "=" : "←"} ${hex(byte.value)}: ${meaning(name, byte.value)}`);
          if (name.startsWith("GPIO") || name.startsWith("OLAT")) s.put(byte.start, byte.end, "pins", `${name} ${bits(byte.value)}`);
          s.out(byte.start, byte.end, { register: name, value: byte.value, read: part.read });
        });
        if (values.length) pointers.set(address, (from + values.length) % names.length);
      }
    }
  },
};
