// UART: one wire, idle high, each frame a start bit, the data, maybe a parity
// bit, and stop bits. Written as any decoder in your decoders folder is: copy
// it there, change it, and it takes this one's place.

/** A byte as text: the character itself when it is printable, or its hex. */
function show(value, bits, format) {
  const hex = `0x${value.toString(16).toUpperCase().padStart(Math.ceil(bits / 4), "0")}`;
  if (format === "hex") return hex;
  if (format === "dec") return String(value);
  const printable = value >= 0x20 && value < 0x7f;
  if (format === "ascii") return printable ? String.fromCharCode(value) : hex;
  return printable ? `'${String.fromCharCode(value)}'` : { 10: "\\n", 13: "\\r", 9: "\\t" }[value] ?? hex;
}

export default {
  id: "uart",
  name: "UART",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Asynchronous serial: start bit, data, parity, stop bits",
  channels: [{ id: "rx", name: "RX" }],
  options: {
    baud: { name: "Baud rate", default: 115200 },
    bits: { name: "Data bits", default: 8, values: [5, 6, 7, 8, 9] },
    parity: { name: "Parity", default: "none", values: ["none", "even", "odd"] },
    stop: { name: "Stop bits", default: 1, values: [1, 1.5, 2] },
    order: { name: "Bit order", default: "lsb", values: ["lsb", "msb"] },
    invert: { name: "Inverted", default: false },
    format: { name: "Show as", default: "auto", values: ["auto", "ascii", "hex", "dec"] },
  },
  rows: { data: "Data", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const { baud, bits, parity, stop, order, invert, format } = s.options;
    const bit = s.samplerate / baud;
    if (!(bit >= 2)) throw new Error(`${baud} baud is too fast to read at ${s.samplerate} samples a second`);
    // The line's level as the UART means it: 1 is idle, mark.
    const mark = (at) => (s.level("rx", Math.round(at)) === 1) !== invert;
    for (;;) {
      const { at: start } = yield { rx: invert ? "rise" : "fall" };
      // A start bit is still low in its middle; a glitch is not.
      if (mark(start + bit / 2)) continue;
      let value = 0;
      let ones = 0;
      for (let index = 0; index < bits; index++) {
        const one = mark(start + bit * (index + 1.5)) ? 1 : 0;
        ones += one;
        value = order === "lsb" ? value | (one << index) : (value << 1) | one;
        s.put(Math.round(start + bit * (index + 1)), Math.round(start + bit * (index + 2)), "bits", String(one));
      }
      let next = 1 + bits;
      let parityOk = true;
      if (parity !== "none") {
        const one = mark(start + bit * (next + 0.5)) ? 1 : 0;
        parityOk = (ones + one) % 2 === (parity === "even" ? 0 : 1);
        next += 1;
      }
      const end = Math.round(start + bit * (next + stop));
      const framed = mark(start + bit * (next + 0.5));
      s.put(start, end, "data", show(value, bits, format));
      if (!parityOk) s.put(start, end, "errors", "Parity error");
      if (!framed) s.put(Math.round(start + bit * next), end, "errors", "Frame error: no stop bit");
      s.out(start, end, value);
      // The next start bit comes after this one's stop bit has begun.
      s.seek(start + bit * (next + 0.5));
    }
  },
};
