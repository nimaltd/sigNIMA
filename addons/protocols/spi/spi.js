// SPI: a clock, data out and in, and a chip select. Written as any decoder in
// your decoders folder is.

export default {
  id: "spi",
  name: "SPI",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Serial Peripheral Interface: SCK, MOSI, MISO and CS",
  channels: [{ id: "sck", name: "SCK" }],
  optional: [
    { id: "mosi", name: "MOSI" },
    { id: "miso", name: "MISO" },
    { id: "cs", name: "CS" },
  ],
  options: {
    mode: { name: "Mode (CPOL, CPHA)", default: 0, values: [0, 1, 2, 3] },
    bits: { name: "Word size", default: 8, values: [4, 5, 6, 7, 8, 9, 10, 12, 16, 24, 32] },
    order: { name: "Bit order", default: "msb", values: ["msb", "lsb"] },
    csActive: { name: "CS active", default: "low", values: ["low", "high"] },
  },
  rows: { mosi: "MOSI", miso: "MISO", errors: "Errors" },

  *decode(s) {
    const { mode, bits, order, csActive } = s.options;
    const lines = ["mosi", "miso"].filter((pin) => s.has(pin));
    if (lines.length === 0) throw new Error("connect MOSI, MISO or both");
    // Mode 0 and 3 read on the rising edge, 1 and 2 on the falling one.
    const readOn = mode === 0 || mode === 3 ? "rise" : "fall";
    const hasCs = s.has("cs");
    const selected = csActive === "low" ? "low" : "high";
    const released = csActive === "low" ? "rise" : "fall";
    const show = (value) => `0x${value.toString(16).toUpperCase().padStart(Math.ceil(bits / 4), "0")}`;

    // Where the last wait ended: whether the chip is selected is asked there.
    let now = 0;
    for (;;) {
      if (hasCs && s.level("cs", now) !== (selected === "low" ? 0 : 1)) {
        // Wait for the chip to be selected.
        ({ at: now } = yield { cs: selected === "low" ? "fall" : "rise" });
      }
      let words = { mosi: 0, miso: 0 };
      let count = 0;
      let first = 0;
      let last = 0;
      for (;;) {
        const waits = [{ sck: readOn }];
        if (hasCs) waits.push({ cs: released });
        const { at, pins, matched } = yield waits;
        now = at;
        if (hasCs && matched[1] && !matched[0]) {
          if (count > 0) s.put(first, at, "errors", `${count} of ${bits} bits before CS went away`);
          // A decoder on top, such as a packet description, ends its packet here.
          s.out(at, at, { release: true });
          break;
        }
        if (count === 0) first = at;
        for (const pin of lines) {
          const one = pins[pin];
          words[pin] = order === "msb" ? (words[pin] << 1) | one : words[pin] | (one << count);
        }
        count++;
        last = at;
        if (count === bits) {
          const end = last + Math.max(1, Math.round((last - first) / Math.max(1, bits - 1)));
          for (const pin of lines) s.put(first, end, pin, show(words[pin] >>> 0));
          s.out(first, end, { mosi: words.mosi >>> 0, miso: words.miso >>> 0 });
          words = { mosi: 0, miso: 0 };
          count = 0;
        }
      }
    }
  },
};
