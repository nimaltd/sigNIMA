// Wiegand, from card and keypad readers, on D0 and D1: a short low pulse on
// D0 is a 0, on D1 a 1. A frame ends when the lines stay idle. 26-bit
// (H10301), 34-bit and 37-bit (H10304) frames show their facility code and
// card number with both parity bits checked; 4- and 8-bit frames are keypad
// keys; any other length shows its bits. Written as any decoder in your
// decoders folder is.

const KEYS = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "*", "#"];

export default {
  id: "wiegand",
  name: "Wiegand",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Wiegand card and keypad readers on D0 and D1: 26, 34 and 37-bit cards, keys, parity checked",
  channels: [
    { id: "d0", name: "D0" },
    { id: "d1", name: "D1" },
  ],
  options: {
    gap: { name: "Frame ends after idle (ms)", default: 10 },
  },
  rows: { frames: "Frames", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const gap = (Number(s.options.gap) || 10) / 1000 * s.samplerate;
    // How finely the idle after a bit is looked through: a pulse is 20 µs or longer, and 1 ms at most.
    const step = Math.max(1, Math.floor(s.samplerate * 10e-6));
    const longest = s.samplerate * 1e-3;

    /** Whether another bit comes within the gap after `from`: a pulse on either line, low and soon high again. */
    const more = (from) => {
      for (let at = from + step; at < from + gap && at < s.samples; at += step) {
        for (const pin of ["d0", "d1"]) {
          if (s.level(pin, at) !== 0) continue;
          // A line that stays low is no bit: the reader went quiet, or lost its power.
          for (let back = at; back < at + longest && back < s.samples; back += step) if (s.level(pin, back) === 1) return true;
          return false;
        }
      }
      return false;
    };

    let bits = [];
    for (;;) {
      const { at, matched } = yield [{ d0: "fall" }, { d1: "fall" }];
      if (matched[0] && matched[1]) {
        s.put(at, at + 1, "errors", "D0 and D1 low together");
        continue;
      }
      const bit = matched[1] ? 1 : 0;
      const { at: end } = yield { [bit ? "d1" : "d0"]: "rise" };
      bits.push({ bit, start: at, end });
      s.put(at, end, "bits", String(bit));
      if (more(end)) continue;

      const values = bits.map((item) => item.bit);
      const start = bits[0].start;
      const last = bits[bits.length - 1].end;
      const number = (from, to) => values.slice(from, to).reduce((sum, value) => sum * 2 + value, 0);
      const ones = (from, to) => values.slice(from, to).filter(Boolean).length;
      let text;
      let ok = true;
      const card = (facilityBits) => {
        const half = Math.floor(values.length / 2);
        // The first bit makes the first half even, the last bit makes the second half odd.
        ok = ones(0, half) % 2 === 0 && ones(half, values.length) % 2 === 1;
        const facility = number(1, 1 + facilityBits);
        const id = number(1 + facilityBits, values.length - 1);
        return `${values.length}-bit: facility ${facility}, card ${id}`;
      };
      if (values.length === 26) text = card(8);
      else if (values.length === 34) text = card(16);
      else if (values.length === 37) text = card(16);
      else if (values.length === 4) text = `key ${KEYS[number(0, 4)] ?? number(0, 4)}`;
      else if (values.length === 8) {
        const key = number(4, 8);
        ok = number(0, 4) === (~key & 15);
        text = `key ${KEYS[key] ?? key}`;
      } else text = `${values.length} bits: ${values.join("")}`;
      s.put(start, last, "frames", text);
      if (!ok) s.put(start, last, "errors", values.length === 8 ? "the key's check nibble is wrong" : "a parity bit is wrong");
      s.out(start, last, { bits: values, text, ok });
      bits = [];
    }
  },
};
