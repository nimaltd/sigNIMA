// Infrared remote controls, from an IR receiver module's output (TSOP38238,
// VS1838B and the like: low while it sees a burst): NEC, extended NEC and
// Samsung's, with their address and command, the inverses checked, and repeat
// codes; and Philips RC5, with its toggle bit, address and command. Written as
// any decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

export default {
  id: "ir-remote",
  name: "IR remote (NEC, RC5)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Infrared remotes from a receiver's output: NEC, extended NEC, Samsung and RC5 codes",
  channels: [{ id: "ir", name: "IR" }],
  options: {
    protocol: { name: "Protocol", default: "auto", values: ["auto", "NEC", "RC5"] },
    activeHigh: { name: "Burst is high (not a receiver module)", default: false },
  },
  rows: { codes: "Codes", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const us = (samples) => (samples / s.samplerate) * 1e6;
    const markStart = s.options.activeHigh ? "rise" : "fall";
    const markEnd = s.options.activeHigh ? "fall" : "rise";
    const isMark = (at) => (s.level("ir", Math.round(at)) === 1) === s.options.activeHigh;
    const near = (value, target, slack = 0.25) => Math.abs(value - target) <= target * slack;
    const protocol = s.options.protocol;
    let pending = null;

    for (;;) {
      const start = pending ?? (yield { ir: markStart }).at;
      pending = null;
      const leaderEnd = (yield { ir: markEnd }).at;
      const leader = us(leaderEnd - start);

      // NEC: a 9 ms burst (Samsung's: 4.5 ms), then 4.5 ms of space for a code or 2.25 ms for a repeat.
      if (protocol !== "RC5" && (near(leader, 9000) || near(leader, 4500, 0.15))) {
        const next = (yield { ir: markStart }).at;
        const space = us(next - leaderEnd);
        const samsung = near(leader, 4500, 0.15);
        if (!samsung && near(space, 2250)) {
          const end = (yield { ir: markEnd }).at;
          s.put(start, end, "codes", "NEC repeat");
          s.out(start, end, { protocol: "NEC", repeat: true });
          continue;
        }
        if (!near(space, 4500)) {
          s.put(start, next, "errors", `a ${(leader / 1000).toFixed(1)} ms burst, then ${(space / 1000).toFixed(2)} ms of space: no NEC code`);
          pending = next;
          continue;
        }
        // 32 bits, LSB first: a 562 µs burst, then 562 µs of space for a 0, or 1687 µs for a 1.
        let value = 0;
        let markAt = next;
        let good = true;
        let end = next;
        for (let index = 0; index < 32; index++) {
          const markEndAt = (yield { ir: markEnd }).at;
          const following = (yield { ir: markStart }).at;
          const gap = us(following - markEndAt);
          if (!near(us(markEndAt - markAt), 562, 0.5) || gap > 2500) {
            s.put(markAt, following, "errors", `bit ${index}: not a NEC bit`);
            good = false;
            pending = following;
            break;
          }
          const one = gap > 1125 ? 1 : 0;
          value = (value | (one << index)) >>> 0;
          s.put(markAt, following, "bits", String(one));
          markAt = following;
          end = following;
        }
        if (!good) continue;
        const stop = (yield { ir: markEnd }).at;
        end = stop;
        const address = value & 0xff;
        const notAddress = (value >> 8) & 0xff;
        const command = (value >> 16) & 0xff;
        const notCommand = (value >>> 24) & 0xff;
        const name = samsung ? "Samsung" : "NEC";
        let text;
        if (address === (~notAddress & 0xff)) text = `${name}: address ${hex(address)}, command ${hex(command)}`;
        else text = `${name}: address ${hex(address | (notAddress << 8), 4)}, command ${hex(command)}`;
        s.put(start, end, "codes", text);
        if (command !== (~notCommand & 0xff)) s.put(start, end, "errors", `command ${hex(command)} and its inverse ${hex(notCommand)} do not match`);
        s.out(start, end, { protocol: name, address: address === (~notAddress & 0xff) ? address : address | (notAddress << 8), command, raw: value });
        continue;
      }

      // RC5: bits of 1.778 ms, each burst in one half; a 1 has its burst in the second half.
      if (protocol !== "NEC" && (near(leader, 889, 0.35) || near(leader, 1778, 0.3))) {
        const half = 889 * (s.samplerate / 1e6);
        // The first start bit is a 1: its burst begins in the middle of the bit.
        const middle = start;
        let value = 1;
        for (let index = 1; index < 14; index++) {
          const at = middle + index * 2 * half;
          const one = isMark(at + half / 2) && !isMark(at - half / 2) ? 1 : !isMark(at + half / 2) && isMark(at - half / 2) ? 0 : -1;
          if (one < 0) {
            value = -1;
            break;
          }
          value = (value << 1) | one;
          s.put(Math.round(at - half), Math.round(at + half), "bits", String(one));
        }
        const end = Math.round(middle + 13 * 2 * half + half);
        if (value < 0) {
          s.put(start, end, "errors", "a burst that starts no RC5 code");
          s.seek(end);
          continue;
        }
        const field = (value >> 12) & 1;
        const toggle = (value >> 11) & 1;
        const address = (value >> 6) & 0x1f;
        const command = (value & 0x3f) | (field ? 0 : 0x40);
        s.put(Math.round(start - half), end, "codes", `RC5: address ${address}, command ${command}, toggle ${toggle}`);
        s.out(Math.round(start - half), end, { protocol: "RC5", address, command, toggle });
        s.seek(end);
        continue;
      }
      if (leader > 300) s.put(start, leaderEnd, "errors", `a ${Math.round(leader)} µs burst that starts no code this decoder knows`);
    }
  },
};
