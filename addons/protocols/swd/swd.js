// SWD, ARM's Serial Wire Debug: a clock and one data line, read on SWCLK's
// rise, LSB first. A request of eight bits, a turnaround, a three-bit ACK, and
// 32 bits of data with their parity, read or written. Line resets and the
// switch from JTAG are shown too, and the debug port's and a memory access
// port's registers are named, the access port's bank followed through SELECT.
// Written as any decoder in your decoders folder is.

const DP_READ = { 0x0: "IDCODE", 0x4: "CTRL/STAT", 0x8: "RESEND", 0xc: "RDBUFF" };
const DP_WRITE = { 0x0: "ABORT", 0x4: "CTRL/STAT", 0x8: "SELECT", 0xc: "TARGETSEL" };
const MEM_AP = {
  0x00: "CSW",
  0x04: "TAR",
  0x08: "TAR (high)",
  0x0c: "DRW",
  0x10: "BD0",
  0x14: "BD1",
  0x18: "BD2",
  0x1c: "BD3",
  0xf4: "CFG",
  0xf8: "BASE",
  0xfc: "IDR",
};
const ACKS = { 1: "OK", 2: "WAIT", 4: "FAULT", 7: "No reply" };
/** JTAG to SWD, 0xE79E, as its 16 bits come, LSB first. */
const SWITCH = [0, 1, 1, 1, 1, 0, 0, 1, 1, 1, 1, 0, 0, 1, 1, 1];

const hex = (value, digits) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;

export default {
  id: "swd",
  name: "SWD",
  version: "1.0.0",
  signima: "0.0.1",
  description: "ARM Serial Wire Debug: requests, ACKs, data, and the registers they reach",
  channels: [
    { id: "swclk", name: "SWCLK" },
    { id: "swdio", name: "SWDIO" },
  ],
  rows: { requests: "Requests", acks: "ACKs", data: "Data", resets: "Resets", errors: "Errors" },

  *decode(s) {
    // Bits waiting to be read, each with where its clock rose.
    const waiting = [];
    let ones = 0;
    let onesFrom = 0;
    let select = 0;
    const read = function* () {
      if (waiting.length > 0) return waiting.shift();
      const { at, pins } = yield { swclk: "rise" };
      const bit = { at, bit: pins.swdio };
      // A line reset: 50 or more clocks with SWDIO high.
      if (bit.bit === 1) {
        if (ones === 0) onesFrom = at;
        ones++;
      } else {
        if (ones >= 50) s.put(onesFrom, at, "resets", "Line reset");
        ones = 0;
      }
      return bit;
    };
    const take = function* (count) {
      const out = [];
      for (let index = 0; index < count; index++) out.push(yield* read());
      return out;
    };
    const value = (bits) => bits.reduce((sum, bit, index) => sum + bit.bit * 2 ** index, 0);
    let recent = [];
    // A request comes from idle: after a low bit, or straight after the packet before it.
    let idle = true;

    for (;;) {
      const first = yield* read();
      const fromIdle = idle;
      idle = first.bit === 0;
      recent = [...recent.slice(-15), first];
      if (recent.length === 16 && recent.every((bit, index) => bit.bit === SWITCH[index])) {
        s.put(recent[0].at, first.at, "resets", "JTAG to SWD");
        recent = [];
        continue;
      }
      // A request starts with a 1, and ends with a 0 stop bit, a 1 park bit and its parity right.
      if (first.bit !== 1 || !fromIdle) continue;
      const rest = yield* take(7);
      const request = [first, ...rest];
      const [, apndp, rnw, a2, a3, parity, stop, park] = request.map((bit) => bit.bit);
      if (stop !== 0 || park !== 1 || (apndp ^ rnw ^ a2 ^ a3) !== parity) {
        // Not a request: look again from the bit after this one's start.
        waiting.unshift(...rest);
        continue;
      }
      recent = [];
      const address = a2 * 4 + a3 * 8;
      const ap = apndp === 1;
      const reading = rnw === 1;
      let register;
      if (ap) {
        const full = ((select >> 4) & 0xf) * 16 + address;
        register = `AP${select >>> 24} ${MEM_AP[full] ?? hex(full, 2)}`;
      } else {
        register = `DP ${(reading ? DP_READ : DP_WRITE)[address]}`;
      }
      const ends = rest[6].at + (rest[6].at - rest[5].at);
      s.put(first.at, ends, "requests", `${reading ? "Read" : "Write"} ${register}`);
      // Turnaround, then the target's ACK.
      yield* read();
      const ackBits = yield* take(3);
      const ack = value(ackBits);
      s.put(ackBits[0].at, ackBits[2].at + (ackBits[2].at - ackBits[1].at), "acks", ACKS[ack] ?? `ACK ${ack}?`);
      if (ack !== 1) {
        // No data after WAIT or FAULT: the host takes the line back.
        if (!reading) yield* read();
        idle = true;
        continue;
      }
      if (!reading) yield* read();
      const data = yield* take(33);
      const word = value(data.slice(0, 32));
      const parityOk = data.slice(0, 32).reduce((sum, bit) => sum ^ bit.bit, 0) === data[32].bit;
      const end = data[32].at + (data[32].at - data[31].at);
      s.put(data[0].at, end, "data", hex(word, 8));
      if (!parityOk) s.put(data[0].at, end, "errors", "Parity wrong");
      s.out(first.at, end, { ap, read: reading, address, register, value: word, ok: parityOk });
      if (!ap && !reading && address === 0x8) select = word;
      // A read ends with the turnaround back to the host.
      if (reading) yield* read();
      idle = true;
    }
  },
};
