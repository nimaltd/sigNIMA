// I2S and its kin: a bit clock, a word select saying left or right, and the
// data, MSB first. In I2S the word starts one clock after the word select
// changes; left-justified starts with the change, and right-justified ends with
// it. Written as any decoder in your decoders folder is.

export default {
  id: "i2s",
  name: "I2S",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Digital audio: I2S, left-justified and right-justified samples",
  channels: [
    { id: "sck", name: "SCK" },
    { id: "ws", name: "WS" },
    { id: "sd", name: "SD" },
  ],
  options: {
    format: { name: "Format", default: "I2S", values: ["I2S", "left-justified", "right-justified"] },
    bits: { name: "Bits a sample", default: 16, values: [8, 16, 18, 20, 24, 32] },
    left: { name: "Left while WS is", default: "low", values: ["low", "high"] },
    edge: { name: "Data read on SCK's", default: "rise", values: ["rise", "fall"] },
    show: { name: "Show as", default: "signed", values: ["signed", "unsigned", "hex"] },
  },
  rows: { left: "Left", right: "Right" },

  *decode(s) {
    const { format, bits: size, left, edge, show } = s.options;
    const leftWs = left === "low" ? 0 : 1;
    const text = (value) => {
      if (show === "hex") return `0x${value.toString(16).toUpperCase().padStart(Math.ceil(size / 4), "0")}`;
      if (show === "signed" && value >= 2 ** (size - 1)) return String(value - 2 ** size);
      return String(value);
    };

    /** A word's bits as they came: the sample is its first `size`, or its last for right-justified. */
    const word = (bits, channel, end) => {
      if (bits.length === 0) return;
      const used = format === "right-justified" ? bits.slice(-size) : bits.slice(0, size);
      let value = 0;
      for (const bit of used) value = value * 2 + bit.bit;
      // A slot shorter than the sample: the bits not sent are zeros.
      value *= 2 ** (size - used.length);
      const row = channel === leftWs ? "left" : "right";
      s.put(bits[0].at, end, row, text(value));
      s.out(bits[0].at, end, { channel: row, value });
    };

    let previousWs = null;
    let bits = [];
    let channel = null;
    let started = false;
    for (;;) {
      const { at, pins } = yield { sck: edge };
      // Whose bit this is: in I2S the word select changed a clock before.
      const owner = format === "I2S" ? previousWs : pins.ws;
      previousWs = pins.ws;
      if (owner === null) continue;
      if (channel !== null && owner !== channel) {
        // The first word may have begun before the capture did: it is left out.
        if (started) word(bits, channel, at);
        started = true;
        bits = [];
      }
      channel = owner;
      bits.push({ at, bit: pins.sd });
    }
  },
};
