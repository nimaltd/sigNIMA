// Trinamic's TMC2209, TMC2208, TMC2225 and TMC2226 stepper drivers on their
// one-wire UART (PDN_UART), on top of UART: each datagram, a write, a read
// request or the driver's reply, with its CRC-8 checked, the register by name
// and what its value sets: currents, microsteps, chopper, StallGuard, status.
// Requests and replies on the one wire come in the order they were sent.
// Written as any decoder in your decoders folder is.

const hex = (value, digits = 8) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;

const REGISTERS = {
  0x00: "GCONF", 0x01: "GSTAT", 0x02: "IFCNT", 0x03: "SLAVECONF", 0x04: "OTP_PROG", 0x05: "OTP_READ", 0x06: "IOIN", 0x07: "FACTORY_CONF",
  0x10: "IHOLD_IRUN", 0x11: "TPOWERDOWN", 0x12: "TSTEP", 0x13: "TPWMTHRS", 0x22: "VACTUAL", 0x40: "TCOOLTHRS", 0x41: "SGTHRS",
  0x42: "SG_RESULT", 0x6a: "MSCNT", 0x6b: "MSCURACT", 0x6c: "CHOPCONF", 0x6f: "DRV_STATUS", 0x70: "PWMCONF", 0x71: "PWM_SCALE", 0x72: "PWM_AUTO",
};

/** Trinamic's CRC-8: polynomial 0x07, each byte LSB first. */
function crc8(bytes) {
  let crc = 0;
  for (let byte of bytes) {
    for (let bit = 0; bit < 8; bit++) {
      crc = ((crc >> 7) ^ (byte & 1)) ? ((crc << 1) ^ 0x07) & 0xff : (crc << 1) & 0xff;
      byte >>= 1;
    }
  }
  return crc;
}

/** What a register's value says. */
function meaning(register, value) {
  const bits = (from, count) => (value >>> from) & ((1 << count) - 1);
  switch (register) {
    case 0x00:
      return [bits(0, 1) ? "external VREF" : "", bits(1, 1) ? "internal Rsense" : "", bits(2, 1) ? "SpreadCycle" : "StealthChop", bits(3, 1) ? "shaft reversed" : "", bits(6, 1) ? "PDN off (UART)" : "", bits(7, 1) ? "microsteps from MRES" : "", bits(8, 1) ? "step filter" : ""].filter(Boolean).join(", ");
    case 0x01:
      return [bits(0, 1) ? "reset" : "", bits(1, 1) ? "driver error" : "", bits(2, 1) ? "charge pump undervoltage" : ""].filter(Boolean).join(", ") || "clear";
    case 0x02:
      return `${bits(0, 8)} writes taken`;
    case 0x06:
      return `version 0x${bits(24, 8).toString(16).toUpperCase()}, ENN ${bits(0, 1)}, MS1 ${bits(2, 1)}, MS2 ${bits(3, 1)}, DIAG ${bits(4, 1)}, STEP ${bits(7, 1)}, DIR ${bits(9, 1)}`;
    case 0x10:
      return `hold ${bits(0, 5) + 1}/32, run ${bits(8, 5) + 1}/32, hold delay ${bits(16, 4)}`;
    case 0x12:
      return value >= 0xfffff ? "standstill" : `${value} clocks a step`;
    case 0x22:
      return value === 0 ? "STEP pin moves the motor" : `${(value << 8) >> 8} µsteps per 0.715 s`;
    case 0x41:
      return `stall at ${value * 2}`;
    case 0x42:
      return `load ${value & 0x3ff}`;
    case 0x6c: {
      const mres = bits(24, 4);
      return [`${256 >> Math.min(mres, 8)} microsteps`, bits(28, 1) ? "interpolate to 256" : "", `TOFF ${bits(0, 4)}${bits(0, 4) ? "" : " (driver off)"}`, `HSTRT ${bits(4, 3)}`, `HEND ${bits(7, 4)}`, bits(17, 1) ? "vsense high" : "", bits(29, 1) ? "double edge" : ""].filter(Boolean).join(", ");
    }
    case 0x6f:
      return [bits(31, 1) ? "standstill" : "moving", bits(30, 1) ? "StealthChop" : "SpreadCycle", `current ${bits(16, 5) + 1}/32`, bits(1, 1) ? "overtemperature" : bits(0, 1) ? "overtemperature warning" : "", bits(2, 1) || bits(3, 1) ? "short to GND" : "", bits(4, 1) || bits(5, 1) ? "low-side short" : "", bits(6, 1) || bits(7, 1) ? "open load" : ""].filter(Boolean).join(", ");
    case 0x70:
      return `PWM_OFS ${bits(0, 8)}, PWM_GRAD ${bits(8, 8)}, autoscale ${bits(18, 1) ? "on" : "off"}`;
    default:
      return "";
  }
}

export default {
  id: "tmc2209",
  name: "TMC2209 / TMC2208",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Trinamic TMC2209 and TMC2208 stepper drivers on their UART: writes, reads and replies with the CRC checked",
  on: "uart",
  group: "device",
  options: {},
  rows: { datagrams: "Datagrams", registers: "Registers", errors: "Errors" },

  decode(s) {
    const bytes = s.input.filter((item) => typeof item.value === "number");
    let at = 0;
    while (at < bytes.length) {
      // Every datagram starts with the sync nibble 0101.
      if ((bytes[at].value & 0x0f) !== 0x05 || at + 3 >= bytes.length) {
        at++;
        continue;
      }
      const second = bytes[at + 1].value;
      const third = bytes[at + 2].value;
      const reply = second === 0xff;
      const write = !reply && (third & 0x80) !== 0;
      const length = reply || write ? 8 : 4;
      const datagram = bytes.slice(at, at + length);
      if (datagram.length < length) break;
      const values = datagram.map((item) => item.value);
      const crcOk = crc8(values.slice(0, -1)) === values[length - 1];
      const register = third & 0x7f;
      const name = REGISTERS[register] ?? `register 0x${register.toString(16).toUpperCase().padStart(2, "0")}`;
      const start = datagram[0].start;
      const end = datagram[length - 1].end;
      if (length === 4) {
        s.put(start, end, "datagrams", `Read ${name}, driver ${second}`);
      } else {
        const value = ((values[3] << 24) | (values[4] << 16) | (values[5] << 8) | values[6]) >>> 0;
        s.put(start, end, "datagrams", reply ? `Reply ${name}` : `Write ${name}, driver ${second}`);
        const said = meaning(register, value);
        s.put(datagram[3].start, datagram[6].end, "registers", `${name} ${reply ? "=" : "←"} ${hex(value)}${said ? `: ${said}` : ""}`);
        s.out(start, end, { register, name, value, write, reply, driver: reply ? null : second });
      }
      if (!crcOk) s.put(datagram[length - 1].start, end, "errors", `CRC 0x${values[length - 1].toString(16).toUpperCase().padStart(2, "0")}, not 0x${crc8(values.slice(0, -1)).toString(16).toUpperCase().padStart(2, "0")}`);
      at += length;
    }
  },
};
