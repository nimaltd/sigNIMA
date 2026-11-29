// MIPI I3C in SDR mode on SCL and SDA: starts, repeated starts and stops, each
// address with read or write, the broadcast address 0x7E, CCCs by name,
// broadcast and direct, data bytes with their T-bit (the parity of a byte
// written, the end or more of a byte read), and dynamic address assignment
// (ENTDAA): each target's provisioned ID, BCR and DCR, and the address it gets.
// HDR modes are named and passed over. Addresses listed as I2C take an ACK
// after each byte, as legacy I2C devices on an I3C bus do. Written as any
// decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const BROADCAST = {
  0x00: "ENEC", 0x01: "DISEC", 0x02: "ENTAS0", 0x03: "ENTAS1", 0x04: "ENTAS2", 0x05: "ENTAS3", 0x06: "RSTDAA", 0x07: "ENTDAA",
  0x08: "DEFTGTS", 0x09: "SETMWL", 0x0a: "SETMRL", 0x0b: "ENTTM", 0x0c: "SETBUSCON", 0x12: "ENDXFER", 0x28: "SETXTIME", 0x29: "SETAASA",
  0x2a: "RSTACT", 0x2b: "DEFGRPA", 0x2c: "RSTGRPA", 0x2d: "MLANE",
};
const DIRECT = {
  0x80: "ENEC", 0x81: "DISEC", 0x82: "ENTAS0", 0x83: "ENTAS1", 0x84: "ENTAS2", 0x85: "ENTAS3", 0x86: "RSTDAA", 0x87: "SETDASA",
  0x88: "SETNEWDA", 0x89: "SETMWL", 0x8a: "SETMRL", 0x8b: "GETMWL", 0x8c: "GETMRL", 0x8d: "GETPID", 0x8e: "GETBCR", 0x8f: "GETDCR",
  0x90: "GETSTATUS", 0x91: "GETACCCR", 0x92: "ENDXFER", 0x93: "SETBRGTGT", 0x94: "GETMXDS", 0x95: "GETCAPS", 0x96: "SETROUTE",
  0x97: "D2DXFER", 0x98: "SETXTIME", 0x99: "GETXTIME", 0x9a: "RSTACT", 0x9b: "SETGRPA", 0x9c: "RSTGRPA", 0x9d: "MLANE",
};

const cccName = (code) => (code >= 0x20 && code <= 0x27 ? `ENTHDR${code - 0x20}` : (code < 0x80 ? BROADCAST : DIRECT)[code] ?? `CCC ${hex(code)}`);
/** The T-bit of a byte written: it makes the nine bits odd. */
const oddParity = (value) => {
  let ones = 0;
  for (let bit = 0; bit < 8; bit++) ones += (value >> bit) & 1;
  return ones % 2 === 0 ? 1 : 0;
};

export default {
  id: "i3c",
  name: "I3C",
  version: "1.0.0",
  signima: "1.0.0",
  description: "MIPI I3C SDR on SCL and SDA: addresses, CCCs, T-bits, and dynamic address assignment",
  channels: [
    { id: "scl", name: "SCL" },
    { id: "sda", name: "SDA" },
  ],
  options: {
    i2c: { name: "I2C addresses (as 0x50,0x68)", default: "" },
  },
  rows: { control: "Start and stop", address: "Address", data: "Data", ccc: "CCC", errors: "Errors" },

  *decode(s) {
    const legacy = new Set(String(s.options.i2c).split(/[,\s]+/).filter(Boolean).map((text) => Number(text)));
    const START = { sda: "fall", scl: "high" };
    const STOP = { sda: "rise", scl: "high" };

    let { at } = yield START;
    let repeated = false;
    // What the frame since the start is: after ENTDAA, each address request; after a direct CCC, its targets.
    let ccc = null;
    let daa = false;

    for (;;) {
      s.put(at, at + 1, "control", repeated ? "Repeated start" : "Start");
      let bits = [];
      let first = 0;
      let address = null;
      let read = false;
      let i2c = false;
      let daaBits = null;
      let ended = false;
      for (;;) {
        const { at: now, pins, matched } = yield [{ scl: "rise" }, START, STOP];
        if (matched[1] || matched[2]) {
          // A stop or a repeated start comes with a clock of its own: SCL rises, then SDA changes.
          if (bits.length > 1 && !daaBits) s.put(first, now, "errors", `${bits.length - 1} bits, then a ${matched[1] ? "repeated start" : "stop"}`);
          at = now;
          repeated = matched[1];
          if (matched[2]) {
            s.put(now, now + 1, "control", "Stop");
            ccc = null;
            daa = false;
            ({ at } = yield START);
            repeated = false;
          }
          ended = true;
          break;
        }
        if (bits.length === 0) first = now;
        bits.push(pins.sda);
        if (address === null) {
          if (bits.length < 9) continue;
          const byte = bits.slice(0, 8).reduce((sum, bit) => (sum << 1) | bit, 0);
          address = byte >> 1;
          read = (byte & 1) === 1;
          const ack = bits[8] === 0;
          i2c = legacy.has(address);
          const label = address === 0x7e ? "broadcast 0x7E" : hex(address);
          s.put(first, now, "address", `${read ? "Read" : "Write"} ${label}${ack ? "" : ", NACK"}`);
          s.out(first, now, { kind: "address", address, read, ack });
          if (daa && address === 0x7e && read) daaBits = ack ? [] : null;
          bits = [];
          continue;
        }
        if (daaBits) {
          // ENTDAA: 64 bits from the target, then 7 address bits and parity from the controller, then the target's ACK.
          daaBits.push({ bit: pins.sda, at: now });
          bits = [];
          if (daaBits.length === 64) {
            const value = daaBits.reduce((sum, item) => sum * 2n + BigInt(item.bit), 0n);
            const pid = value >> 16n;
            const bcr = Number((value >> 8n) & 0xffn);
            const dcr = Number(value & 0xffn);
            s.put(daaBits[0].at, now, "ccc", `PID ${hex(Number(pid), 12)}, BCR ${hex(bcr)}, DCR ${hex(dcr)}`);
          }
          if (daaBits.length === 72) {
            const given = daaBits.slice(64, 71).reduce((sum, item) => (sum << 1) | item.bit, 0);
            // The parity bit makes the eight bits odd.
            const ones = given.toString(2).split("").filter((bit) => bit === "1").length;
            const right = (ones + daaBits[71].bit) % 2 === 1;
            s.put(daaBits[64].at, now, "ccc", `dynamic address ${hex(given)}`);
            if (!right) s.put(daaBits[64].at, now, "errors", "the parity of the dynamic address is wrong");
            s.out(daaBits[64].at, now, { kind: "daa", address: given });
          }
          if (daaBits.length === 73) {
            s.put(now, now + 1, "data", pins.sda === 0 ? "ACK" : "NACK");
            daaBits = null;
          }
          continue;
        }
        if (bits.length < 9) continue;
        const value = bits.slice(0, 8).reduce((sum, bit) => (sum << 1) | bit, 0);
        const ninth = bits[8];
        bits = [];
        if (i2c) {
          s.put(first, now, "data", `${hex(value)} ${ninth === 0 ? "ACK" : "NACK"}`);
          s.out(first, now, { kind: "data", value, read, i2c: true });
          continue;
        }
        if (!read) {
          const parityOk = oddParity(value) === ninth;
          if (address === 0x7e && ccc === null) {
            ccc = value;
            s.put(first, now, "ccc", cccName(value));
            if (value === 0x07) daa = true;
            if (value >= 0x20 && value <= 0x27) {
              // HDR: everything up to the HDR exit pattern and the stop is passed over.
              const { at: stop } = yield STOP;
              s.put(now, stop, "data", "HDR transfer, not decoded");
              s.put(stop, stop + 1, "control", "Stop");
              ccc = null;
              daa = false;
              ({ at } = yield START);
              repeated = false;
              ended = true;
              break;
            }
          } else {
            s.put(first, now, "data", hex(value));
          }
          if (!parityOk) s.put(first, now, "errors", `T-bit ${ninth}: the parity of ${hex(value)} is wrong`);
          s.out(first, now, { kind: "data", value, read, ccc: address === 0x7e });
        } else {
          s.put(first, now, "data", `${hex(value)} ${ninth ? "(more)" : "(end)"}`);
          s.out(first, now, { kind: "data", value, read });
        }
      }
      if (!ended) break;
    }
  },
};
