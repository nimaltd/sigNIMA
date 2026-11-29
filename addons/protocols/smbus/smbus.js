// SMBus on top of I2C: each transaction by its kind (quick command, send and
// receive byte, write and read byte or word, block write and read, process
// call), words LSB first, and the PEC, a CRC-8 over the whole transaction,
// checked where it is sent. Commands can be named as PMBus names them, with
// LINEAR11 and LINEAR16 values in their units, or as a Smart Battery's.
// Written as any decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const PMBUS = {
  0x00: "PAGE", 0x01: "OPERATION", 0x02: "ON_OFF_CONFIG", 0x03: "CLEAR_FAULTS", 0x10: "WRITE_PROTECT", 0x11: "STORE_DEFAULT_ALL", 0x12: "RESTORE_DEFAULT_ALL",
  0x19: "CAPABILITY", 0x20: "VOUT_MODE", 0x21: "VOUT_COMMAND", 0x24: "VOUT_MAX", 0x40: "VOUT_OV_FAULT_LIMIT", 0x44: "VOUT_UV_FAULT_LIMIT",
  0x46: "IOUT_OC_FAULT_LIMIT", 0x4f: "OT_FAULT_LIMIT", 0x51: "OT_WARN_LIMIT", 0x55: "VIN_OV_FAULT_LIMIT", 0x59: "VIN_UV_FAULT_LIMIT",
  0x78: "STATUS_BYTE", 0x79: "STATUS_WORD", 0x7a: "STATUS_VOUT", 0x7b: "STATUS_IOUT", 0x7c: "STATUS_INPUT", 0x7d: "STATUS_TEMPERATURE", 0x7e: "STATUS_CML", 0x80: "STATUS_MFR_SPECIFIC",
  0x88: "READ_VIN", 0x89: "READ_IIN", 0x8a: "READ_VCAP", 0x8b: "READ_VOUT", 0x8c: "READ_IOUT", 0x8d: "READ_TEMPERATURE_1", 0x8e: "READ_TEMPERATURE_2", 0x8f: "READ_TEMPERATURE_3",
  0x90: "READ_FAN_SPEED_1", 0x94: "READ_DUTY_CYCLE", 0x95: "READ_FREQUENCY", 0x96: "READ_POUT", 0x97: "READ_PIN", 0x98: "PMBUS_REVISION",
  0x99: "MFR_ID", 0x9a: "MFR_MODEL", 0x9b: "MFR_REVISION", 0x9c: "MFR_LOCATION", 0x9d: "MFR_DATE", 0x9e: "MFR_SERIAL",
};
/** PMBus readings in LINEAR11, and their units. */
const PMBUS_UNITS = { 0x88: "V", 0x89: "A", 0x8a: "V", 0x8c: "A", 0x8d: "°C", 0x8e: "°C", 0x8f: "°C", 0x90: "RPM", 0x94: "%", 0x95: "kHz", 0x96: "W", 0x97: "W" };
const PMBUS_TEXT = new Set([0x99, 0x9a, 0x9b, 0x9c, 0x9d, 0x9e]);

const SBS = {
  0x00: "ManufacturerAccess", 0x01: "RemainingCapacityAlarm", 0x02: "RemainingTimeAlarm", 0x03: "BatteryMode", 0x08: "Temperature", 0x09: "Voltage", 0x0a: "Current",
  0x0b: "AverageCurrent", 0x0c: "MaxError", 0x0d: "RelativeStateOfCharge", 0x0e: "AbsoluteStateOfCharge", 0x0f: "RemainingCapacity", 0x10: "FullChargeCapacity",
  0x11: "RunTimeToEmpty", 0x12: "AverageTimeToEmpty", 0x13: "AverageTimeToFull", 0x14: "ChargingCurrent", 0x15: "ChargingVoltage", 0x16: "BatteryStatus",
  0x17: "CycleCount", 0x18: "DesignCapacity", 0x19: "DesignVoltage", 0x1a: "SpecificationInfo", 0x1b: "ManufactureDate", 0x1c: "SerialNumber",
  0x20: "ManufacturerName", 0x21: "DeviceName", 0x22: "DeviceChemistry", 0x23: "ManufacturerData",
};
const SBS_TEXT = new Set([0x20, 0x21, 0x22]);

/** SMBus's PEC: CRC-8, polynomial 0x07, from 0. */
function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x80 ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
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

/** PMBus's LINEAR11: a signed 5-bit exponent over a signed 11-bit mantissa. */
function linear11(word) {
  const exponent = (((word >> 11) & 0x1f) << 27) >> 27;
  const mantissa = ((word & 0x7ff) << 21) >> 21;
  return mantissa * 2 ** exponent;
}

export default {
  id: "smbus",
  name: "SMBus / PMBus",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SMBus transactions on I2C with the PEC checked; PMBus and Smart Battery commands by name, with their values",
  on: "i2c",
  options: {
    commands: { name: "Commands", default: "SMBus", values: ["SMBus", "PMBus", "Smart Battery"] },
    pec: { name: "PEC", default: "auto", values: ["auto", "on", "off"] },
    address: { name: "I2C address (any: all)", default: "any" },
  },
  rows: { transactions: "Transactions", values: "Values", errors: "Errors" },

  decode(s) {
    const table = s.options.commands === "PMBus" ? PMBUS : s.options.commands === "Smart Battery" ? SBS : {};
    const wanted = s.options.address === "any" ? null : Number(s.options.address);
    let voutExponent = null;

    const nameOf = (command) => table[command] ?? `command ${hex(command)}`;

    /** What a value read or written says, for the commands this knows. */
    const valueText = (command, data) => {
      const word = data.length >= 2 ? data[0] | (data[1] << 8) : data[0];
      if (s.options.commands === "PMBus") {
        if (command === 0x20 && data.length === 1) {
          voutExponent = ((data[0] & 0x1f) << 27) >> 27;
          return data[0] >> 5 === 0 ? `LINEAR, exponent ${voutExponent}` : `mode ${data[0] >> 5}`;
        }
        if (command === 0x8b && data.length >= 2) return voutExponent === null ? `${word} (VOUT_MODE not read)` : `${(word * 2 ** voutExponent).toFixed(3)} V`;
        if (PMBUS_UNITS[command] && data.length >= 2) return `${linear11(word).toFixed(3)} ${PMBUS_UNITS[command]}`;
        if (command === 0x79 && data.length >= 2) {
          const flags = ["NONE_OF_THE_ABOVE", "CML", "TEMPERATURE", "VIN_UV", "IOUT_OC", "VOUT_OV", "OFF", "BUSY", "UNKNOWN", "OTHER", "FANS", "POWER_GOOD#", "MFR", "INPUT", "IOUT/POUT", "VOUT"].filter((_, bit) => word & (1 << bit));
          return flags.join(" ") || "all clear";
        }
        if (command === 0x98 && data.length) return `PMBus ${1 + (data[0] >> 4)}.${data[0] & 15}`;
      }
      if (s.options.commands === "Smart Battery" && data.length >= 2) {
        const signed = (word << 16) >> 16;
        if (command === 0x08) return `${(word / 10 - 273.15).toFixed(1)} °C`;
        if (command === 0x09 || command === 0x15 || command === 0x19) return `${word} mV`;
        if (command === 0x0a || command === 0x0b || command === 0x14) return `${signed} mA`;
        if (command === 0x0d || command === 0x0e) return `${word} %`;
        if (command === 0x0f || command === 0x10 || command === 0x18) return `${word} mAh`;
        if (command === 0x11 || command === 0x12 || command === 0x13) return word === 65535 ? "not discharging" : `${word} min`;
        if (command === 0x17) return `${word} cycles`;
        if (command === 0x1b) return `${1980 + (word >> 9)}-${String((word >> 5) & 15).padStart(2, "0")}-${String(word & 31).padStart(2, "0")}`;
      }
      return "";
    };

    for (const parts of transfers(s.input)) {
      const first = parts[0];
      if (wanted !== null && first.address !== wanted) continue;
      const last = parts[parts.length - 1];
      // Every byte as it went on the wire, address bytes too, for the PEC.
      const wire = [];
      for (const part of parts) {
        wire.push((part.address << 1) | (part.read ? 1 : 0));
        for (const byte of part.bytes) wire.push(byte.value);
      }
      const lastByte = last.bytes[last.bytes.length - 1];
      const pecMatches = wire.length >= 3 && lastByte && crc8(wire.slice(0, -1)) === lastByte.value;
      const pec = s.options.pec === "on" || (s.options.pec === "auto" && pecMatches);
      const strip = (bytes, isLast) => (pec && isLast ? bytes.slice(0, -1) : bytes);
      const say = (text) => s.put(first.start, last.end, "transactions", text);
      const values = (start, end, text) => text && s.put(start, end, "values", text);

      if (parts.length === 1) {
        const bytes = strip(first.bytes, true).map((byte) => byte.value);
        if (!first.read && bytes.length === 0) say(`Quick command, write, ${hex(first.address)}`);
        else if (first.read && bytes.length === 1) say(`Receive byte ${hex(bytes[0])}`);
        else if (first.read && bytes.length === 0) say(`Quick command, read, ${hex(first.address)}`);
        else if (!first.read && bytes.length === 1) say(`Send byte: ${nameOf(bytes[0])}`);
        else if (!first.read && bytes.length >= 3 && bytes[1] === bytes.length - 2) {
          const data = bytes.slice(2);
          say(`Block write ${nameOf(bytes[0])}: ${data.length} bytes`);
          if (PMBUS_TEXT.has(bytes[0]) || SBS_TEXT.has(bytes[0])) values(first.start, last.end, `'${String.fromCharCode(...data)}'`);
        } else if (!first.read && bytes.length === 2) {
          say(`Write byte ${nameOf(bytes[0])} ← ${hex(bytes[1])}`);
          values(first.start, last.end, valueText(bytes[0], bytes.slice(1)));
        } else if (!first.read && bytes.length === 3) {
          say(`Write word ${nameOf(bytes[0])} ← ${hex(bytes[1] | (bytes[2] << 8), 4)}`);
          values(first.start, last.end, valueText(bytes[0], bytes.slice(1)));
        } else {
          say(`${first.read ? "Read" : "Write"} of ${bytes.length} bytes`);
        }
      } else {
        const command = first.bytes[0]?.value;
        const read = parts[1];
        const data = strip(read.bytes, true).map((byte) => byte.value);
        if (command === undefined || first.read || !read.read) {
          say("Not an SMBus transaction: a repeated start with no command before it");
          continue;
        }
        const written = first.bytes.slice(1).map((byte) => byte.value);
        if (written.length === 2 && data.length === 2) {
          say(`Process call ${nameOf(command)}: ${hex(written[0] | (written[1] << 8), 4)} → ${hex(data[0] | (data[1] << 8), 4)}`);
        } else if (data.length === 1) {
          say(`Read byte ${nameOf(command)} = ${hex(data[0])}`);
        } else if (data.length === 2 && !(data[0] === 1 && (PMBUS_TEXT.has(command) || SBS_TEXT.has(command)))) {
          say(`Read word ${nameOf(command)} = ${hex(data[0] | (data[1] << 8), 4)}`);
        } else if (data.length >= 1 && data[0] === data.length - 1) {
          const block = data.slice(1);
          say(`Block read ${nameOf(command)}: ${block.length} bytes`);
          if (PMBUS_TEXT.has(command) || SBS_TEXT.has(command) || block.every((byte) => byte >= 0x20 && byte < 0x7f)) values(read.start, read.end, `'${String.fromCharCode(...block)}'`);
          s.out(first.start, last.end, { command, data: block });
          continue;
        } else {
          say(`Read ${nameOf(command)}: ${data.length} bytes`);
        }
        values(read.start, read.end, valueText(command, data));
        s.out(first.start, last.end, { command, data });
      }
      if (pec) {
        if (!pecMatches) s.put(lastByte?.start ?? last.start, lastByte?.end ?? last.end, "errors", `PEC ${hex(lastByte?.value ?? 0)}, not ${hex(crc8(wire.slice(0, -1)))}`);
        else s.put(lastByte.start, lastByte.end, "values", "PEC right");
      }
    }
  },
};
