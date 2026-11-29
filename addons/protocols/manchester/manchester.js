// Manchester code: each bit is a change in the middle of its time, up or
// down, and a change between two bits only gets the line ready for the next.
// IEEE 802.3 reads a rise as 1; G. E. Thomas the other way round. Written as
// any decoder in your decoders folder is.
//
// Which changes are the bits' middles is found from two a whole bit apart:
// a change between two bits is never a bit from the middle before it. The
// changes before those two are then read back from them, and those after as
// they come.

export default {
  id: "manchester",
  name: "Manchester",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Manchester-coded bits, and words of them: IEEE 802.3 or G. E. Thomas",
  channels: [{ id: "data", name: "DATA" }],
  options: {
    rate: { name: "Bit rate (bit/s)", default: 10000 },
    convention: { name: "A rise is", default: "1 (IEEE 802.3)", values: ["1 (IEEE 802.3)", "0 (G. E. Thomas)"] },
    bits: { name: "Bits a word", default: 8, values: [4, 5, 6, 7, 8, 9, 10, 12, 16, 32] },
    order: { name: "Bit order", default: "msb", values: ["msb", "lsb"] },
  },
  rows: { words: "Words", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const { rate, convention, bits: size, order } = s.options;
    const period = s.samplerate / rate;
    if (!(period >= 4)) throw new Error(`${rate} bit/s is too fast to read at ${s.samplerate} samples a second`);
    const riseIs = convention.startsWith("1") ? 1 : 0;
    const show = (value) => `0x${value.toString(16).toUpperCase().padStart(Math.ceil(size / 4), "0")}`;
    const near = (gap) => Math.abs(gap - period) <= period / 4;

    let word = 0;
    let count = 0;
    let wordStart = 0;
    let end = 0;
    /** A bit, from the change in its middle. */
    const bit = (edge) => {
      const value = edge.level === 1 ? riseIs : 1 - riseIs;
      s.put(edge.at - period / 2, edge.at + period / 2, "bits", String(value));
      if (count === 0) wordStart = edge.at - period / 2;
      word = order === "msb" ? (word << 1) | value : word | (value << count);
      count++;
      end = edge.at + period / 2;
      if (count === size) {
        s.put(wordStart, end, "words", show(word >>> 0));
        s.out(wordStart, end, word >>> 0);
        word = 0;
        count = 0;
      }
    };
    /** The middles among changes read back from the last, a middle: each a bit before the one after it. */
    const middlesBack = (edges) => {
      const middles = [edges.length - 1];
      for (let at = edges.length - 2; at >= 0; at--) {
        if (near(edges[middles[0]].at - edges[at].at)) middles.unshift(at);
      }
      return middles.map((index) => edges[index]);
    };
    const finish = () => {
      if (count > 0) s.put(wordStart, end, "errors", `${count} of ${size} bits`);
      word = 0;
      count = 0;
    };

    const take = (match) => ({ at: match.at, level: match.pins.data });
    let first = take(yield { data: "edge" });
    for (;;) {
      // A frame: every change until one more than a bit and a quarter after the last.
      let edges = [first];
      let middle = null;
      let last = first.at;
      for (;;) {
        const next = take(yield { data: "edge" });
        if (next.at - last > period * 1.25) {
          // With no two changes a bit apart, the first change is taken as a middle.
          if (middle === null) for (const edge of middlesBack(edges.slice(0, 1))) bit(edge);
          finish();
          first = next;
          break;
        }
        last = next.at;
        if (middle === null) {
          edges.push(next);
          if (near(next.at - edges[edges.length - 2].at)) {
            for (const edge of middlesBack(edges)) bit(edge);
            middle = next.at;
          }
        } else if (near(next.at - middle)) {
          bit(next);
          middle = next.at;
        } else if (next.at - middle > period * 1.25) {
          // No change where the next bit's middle is: the bits are lost until two changes a bit apart again.
          s.put(middle, next.at, "errors", "No change in the middle of a bit");
          finish();
          middle = null;
          edges = [next];
        }
      }
    }
  },
};
