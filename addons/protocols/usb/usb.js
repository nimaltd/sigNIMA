// USB low and full speed, from D+ and D-: the line states J, K and SE0, NRZI
// bits with a stuffed 0 after six 1s, and packets from SYNC to EOP: the PID
// and its check, tokens with their address and endpoint, start of frame,
// data and handshakes, the CRC5 and CRC16 checked. Full speed wants 36 MHz
// or more, low speed 6 MHz or more. Written as any decoder in your decoders
// folder is.

const PIDS = {
  0x1: "OUT",
  0x9: "IN",
  0x5: "SOF",
  0xd: "SETUP",
  0x3: "DATA0",
  0xb: "DATA1",
  0x7: "DATA2",
  0xf: "MDATA",
  0x2: "ACK",
  0xa: "NAK",
  0xe: "STALL",
  0x6: "NYET",
  0xc: "PRE",
  0x8: "SPLIT",
  0x4: "PING",
};
const TOKENS = new Set([0x1, 0x9, 0xd, 0x4]);
const DATA = new Set([0x3, 0xb, 0x7, 0xf]);

/** The CRC5's residual over a token's 16 bits, as they came: 0b01100 when it is right. */
function crc5(bits) {
  let crc = 0x1f;
  for (const bit of bits) {
    const top = ((crc >> 4) & 1) ^ bit;
    crc = (crc << 1) & 0x1f;
    if (top) crc ^= 0x05;
  }
  return crc;
}

/** The CRC16's residual over data and its CRC, as they came: 0x800D when it is right. */
function crc16(bits) {
  let crc = 0xffff;
  for (const bit of bits) {
    const top = ((crc >> 15) & 1) ^ bit;
    crc = (crc << 1) & 0xffff;
    if (top) crc ^= 0x8005;
  }
  return crc;
}

const hex = (value, digits = 2) => value.toString(16).toUpperCase().padStart(digits, "0");

export default {
  id: "usb",
  name: "USB",
  version: "1.0.0",
  signima: "0.0.1",
  description: "USB 1.1 low and full speed: packets, PIDs, addresses, data and CRCs",
  channels: [
    { id: "dp", name: "D+" },
    { id: "dm", name: "D-" },
  ],
  options: {
    speed: { name: "Speed", default: "auto", values: ["auto", "full (12 Mbit/s)", "low (1.5 Mbit/s)"] },
  },
  rows: { packets: "Packets", fields: "Fields", bus: "Bus", errors: "Errors" },

  *decode(s) {
    // The speed: as asked, or from the idle line, J being D+ high at full speed and D- at low.
    let full;
    if (s.options.speed.startsWith("full")) full = true;
    else if (s.options.speed.startsWith("low")) full = false;
    else {
      let at = 0;
      while (s.level("dp", at) === s.level("dm", at)) {
        const { at: next } = yield [{ dp: "edge" }, { dm: "edge" }];
        at = next;
      }
      full = s.level("dp", at) === 1;
    }
    const bit = s.samplerate / (full ? 12e6 : 1.5e6);
    if (!(bit >= 2)) {
      throw new Error(`${full ? "full" : "low"} speed needs ${full ? 24 : 3} MHz at least: ${s.samplerate / 1e6} MHz is too few samples a bit`);
    }
    const stateOf = (dp, dm) => (dp === dm ? (dp ? "SE1" : "SE0") : (dp === 1) === full ? "J" : "K");

    // A packet's bits, stuff bits taken out, each with where it starts.
    let packet = null;
    let ones = 0;
    let dataState = "J";

    /** A packet from its bits: SYNC, PID, and what that PID carries. */
    const finish = (bits, end) => {
      if (bits.length < 16) {
        s.put(bits[0]?.at ?? end, end, "errors", `A packet of ${bits.length} bits`);
        return;
      }
      const field = (from, count) => bits.slice(from, from + count).reduce((sum, item, index) => sum + item.value * 2 ** index, 0);
      const span = (from, count, text) => s.put(bits[from].at, bits[from + count]?.at ?? end, "fields", text);
      const sync = field(0, 8);
      span(0, 8, "SYNC");
      if (sync !== 0x80) s.put(bits[0].at, bits[8].at, "errors", `SYNC 0x${hex(sync)}, not 0x80`);
      const pidByte = field(8, 8);
      const pid = pidByte & 0xf;
      const name = PIDS[pid] ?? `PID 0x${hex(pid, 1)}`;
      span(8, 8, `PID ${name}`);
      if (pidByte >> 4 !== (~pid & 0xf)) s.put(bits[8].at, bits[16]?.at ?? end, "errors", "PID check wrong");
      const rest = bits.slice(16);
      const crcOk = (residual, good, label, from, count) => {
        const ok = residual === good;
        span(from, count, `${label} ${ok ? "ok" : "wrong"}`);
        if (!ok) s.put(bits[from].at, end, "errors", `${label} wrong`);
      };
      let text = name;
      let value = { pid: name };
      if (TOKENS.has(pid) || pid === 0x5) {
        if (rest.length !== 16) {
          s.put(bits[16]?.at ?? end, end, "errors", `${name} with ${rest.length} bits, not 16`);
        } else if (pid === 0x5) {
          const frame = field(16, 11);
          span(16, 11, `Frame ${frame}`);
          crcOk(crc5(rest.map((item) => item.value)), 0x0c, "CRC5", 27, 5);
          text = `SOF ${frame}`;
          value = { pid: name, frame };
        } else {
          const address = field(16, 7);
          const endpoint = field(23, 4);
          span(16, 7, `Address ${address}`);
          span(23, 4, `Endpoint ${endpoint}`);
          crcOk(crc5(rest.map((item) => item.value)), 0x0c, "CRC5", 27, 5);
          text = `${name} ${address}.${endpoint}`;
          value = { pid: name, address, endpoint };
        }
      } else if (DATA.has(pid)) {
        if (rest.length % 8 !== 0 || rest.length < 16) {
          s.put(bits[16].at, end, "errors", `${name} with ${rest.length} bits, not whole bytes and a CRC`);
        } else {
          const count = rest.length / 8 - 2;
          const data = [];
          for (let index = 0; index < count; index++) {
            const byte = field(16 + index * 8, 8);
            data.push(byte);
            span(16 + index * 8, 8, hex(byte));
          }
          crcOk(crc16(rest.map((item) => item.value)), 0x800d, "CRC16", 16 + count * 8, 16);
          text = `${name}${data.length ? ` ${data.map((byte) => hex(byte)).join(" ")}` : " (empty)"}`;
          value = { pid: name, data };
        }
      } else if (rest.length > 0) {
        s.put(bits[16].at, end, "errors", `${name} with ${rest.length} bits after its PID`);
      }
      s.put(bits[0].at, end, "packets", text);
      s.out(bits[0].at, end, value);
    };

    /** A line state that lasted from `start` to `end`. */
    const state = (line, start, end) => {
      const count = Math.max(1, Math.round((end - start) / bit));
      const length = (end - start) / count;
      if (line === "SE0" || line === "SE1") {
        if (packet) {
          // SE0 ends a packet: its End Of Packet.
          finish(packet, start);
          s.put(start, end, "fields", "EOP");
          packet = null;
        } else if (line === "SE0" && end - start > s.samplerate * 2.5e-6) {
          s.put(start, end, "bus", "Reset");
        } else if (line === "SE0") {
          s.put(start, end, "bus", "Keep-alive");
        }
        dataState = "J";
        return;
      }
      if (!packet) {
        // Idle is J: a K begins a packet, its SYNC.
        if (line === "J") return;
        packet = [];
        ones = 0;
        dataState = "J";
      }
      for (let index = 0; index < count; index++) {
        // NRZI: a change is a 0, no change a 1.
        const value = index === 0 && line !== dataState ? 0 : 1;
        const at = start + index * length;
        if (ones === 6) {
          ones = 0;
          if (value === 1) s.put(at, at + length, "errors", "Stuff error: seven 1s");
          continue;
        }
        ones = value === 1 ? ones + 1 : 0;
        packet.push({ at, value });
      }
      dataState = line;
    };

    let line = stateOf(s.level("dp", 0), s.level("dm", 0));
    let from = 0;
    for (;;) {
      const { at, pins } = yield [{ dp: "edge" }, { dm: "edge" }];
      const next = stateOf(pins.dp, pins.dm);
      if (next === line) continue;
      // A state shorter than half a bit is D+ and D- not changing at once: it is no state of its own.
      if ((line === "SE0" || line === "SE1") && at - from < bit / 2) {
        line = next;
        continue;
      }
      state(line, from, at);
      line = next;
      from = at;
    }
  },
};
