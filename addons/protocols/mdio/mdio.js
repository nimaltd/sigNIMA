// MDIO, the management bus of Ethernet PHYs (IEEE 802.3 clause 22 and clause
// 45), on MDC and MDIO: each frame's operation, PHY or port address, register
// or device, and data, read as MDC rises. Clause 22's standard registers are
// named, with what control and status say; a read no PHY answered is said to
// be one. Written as any decoder in your decoders folder is.

const hex = (value, digits = 4) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const REGISTERS = {
  0: "BMCR",
  1: "BMSR",
  2: "PHYID1",
  3: "PHYID2",
  4: "ANAR",
  5: "ANLPAR",
  6: "ANER",
  7: "ANNPTR",
  8: "ANNPRR",
  9: "GBCR",
  10: "GBSR",
  13: "MMDACR",
  14: "MMDAADR",
  15: "GBESR",
};

function meaning(register, value) {
  if (register === 0) {
    if (value & 0x8000) return "reset";
    const speed = [10, 100, 1000, "?"][((value >> 6) & 1) * 2 + ((value >> 13) & 1)];
    const parts = [value & 0x1000 ? "auto-negotiation" : `${speed} Mbit/s ${value & 0x100 ? "full" : "half"} duplex`];
    if (value & 0x4000) parts.push("loopback");
    if (value & 0x0800) parts.push("power down");
    if (value & 0x0400) parts.push("isolate");
    if (value & 0x0200) parts.push("restart auto-negotiation");
    return parts.join(", ");
  }
  if (register === 1) {
    const parts = [value & 4 ? "link up" : "link down", value & 0x20 ? "auto-negotiation done" : ""];
    if (value & 0x10) parts.push("remote fault");
    return parts.filter(Boolean).join(", ");
  }
  if (register === 4 || register === 5) {
    const abilities = [[5, "10 half"], [6, "10 full"], [7, "100 half"], [8, "100 full"], [10, "pause"]].filter(([bit]) => value & (1 << bit)).map(([, name]) => name);
    return abilities.join(", ") || "nothing";
  }
  return "";
}

export default {
  id: "mdio",
  name: "MDIO",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Ethernet PHY management, clause 22 and 45, on MDC and MDIO: reads and writes, with register names",
  channels: [
    { id: "mdc", name: "MDC" },
    { id: "mdio", name: "MDIO" },
  ],
  options: {},
  rows: { frames: "Frames", fields: "Fields", errors: "Errors" },

  *decode(s) {
    // A frame starts with a 0 after the preamble's ones, or after idle, high.
    let ones = 0;
    for (;;) {
      const { at, pins } = yield { mdc: "rise" };
      if (pins.mdio === 1) {
        ones++;
        continue;
      }
      if (ones === 0) continue;
      ones = 0;
      const bits = [{ at, bit: 0 }];
      while (bits.length < 32) {
        const next = yield { mdc: "rise" };
        bits.push({ at: next.at, bit: next.pins.mdio });
      }
      const take = (from, count) => bits.slice(from, from + count).reduce((sum, item) => (sum << 1) | item.bit, 0);
      const field = (from, count, text) => s.put(bits[from].at, bits[Math.min(31, from + count)].at, "fields", text);
      const start = take(0, 2);
      const op = take(2, 2);
      const port = take(4, 5);
      const second = take(9, 5);
      const ta = take(14, 2);
      const data = take(16, 16);
      const end = bits[31].at + (bits[31].at - bits[30].at);
      const read = (start === 1 && op === 2) || (start === 0 && (op === 3 || op === 2));
      // A read whose turnaround's second bit nobody pulled low: no PHY at that address.
      const answered = !read || (ta & 1) === 0;
      if (start === 1) {
        const name = REGISTERS[second] ?? `register ${second}`;
        if (op !== 1 && op !== 2) {
          s.put(bits[0].at, end, "errors", `clause 22 operation ${op.toString(2).padStart(2, "0")}: 01 writes, 10 reads`);
          continue;
        }
        field(0, 2, "ST");
        field(2, 2, read ? "Read" : "Write");
        field(4, 5, `PHY ${port}`);
        field(9, 5, name);
        field(16, 16, hex(data));
        if (!answered) {
          s.put(bits[0].at, end, "frames", `Read PHY ${port} ${name}: no answer`);
          s.put(bits[0].at, end, "errors", `no PHY answered at address ${port}`);
          continue;
        }
        if (!read && ta !== 2) s.put(bits[14].at, bits[16].at, "errors", `turnaround ${ta.toString(2).padStart(2, "0")} on a write, not 10`);
        const said = meaning(second, data);
        s.put(bits[0].at, end, "frames", `${read ? "Read" : "Write"} PHY ${port} ${name} ${read ? "=" : "←"} ${hex(data)}${said ? `: ${said}` : ""}`);
        s.out(bits[0].at, end, { clause: 22, read, phy: port, register: second, value: data });
      } else {
        const verb = ["Address", "Write", "Read, increment", "Read"][op];
        field(0, 2, "ST 00");
        field(2, 2, verb);
        field(4, 5, `port ${port}`);
        field(9, 5, `MMD ${second}`);
        field(16, 16, hex(data));
        if (!answered) {
          s.put(bits[0].at, end, "frames", `${verb} port ${port} MMD ${second}: no answer`);
          s.put(bits[0].at, end, "errors", `no PHY answered at port ${port}`);
          continue;
        }
        s.put(bits[0].at, end, "frames", `${verb} port ${port} MMD ${second}${op === 0 ? ` register ${hex(data)}` : ` ${read ? "=" : "←"} ${hex(data)}`}`);
        s.out(bits[0].at, end, { clause: 45, op: verb, port, device: second, value: data });
      }
    }
  },
};
