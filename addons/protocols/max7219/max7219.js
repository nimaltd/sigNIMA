// Maxim's MAX7219 and MAX7221 LED drivers, seven-segment digits or an 8x8
// matrix, on top of SPI (mode 0, MSB first, 8-bit words, LOAD or CS
// connected): each 16-bit word, its register and what it sets, for one chip
// or several in a chain. A digit shows as its Code B character where decode
// mode is on, or as its segments. The word sent last goes to the first chip
// in the chain, nearest the microcontroller. Written as any decoder in your
// decoders folder is.

const CODE_B = ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9", "-", "E", "H", "L", "P", " "];

const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;

export default {
  id: "max7219",
  name: "MAX7219 / MAX7221",
  version: "1.0.0",
  signima: "1.0.0",
  description: "MAX7219 and MAX7221 LED drivers on SPI: digits, intensity, scan limit, shutdown, chained chips",
  on: "spi",
  group: "device",
  options: {},
  rows: { registers: "Registers", digits: "Digits", errors: "Errors" },

  decode(s) {
    // Each chip's decode mode, by its place in the chain from the microcontroller.
    const decodeMode = [];

    const transaction = (words) => {
      if (words.length % 2) s.put(words[0].start, words[words.length - 1].end, "errors", `${words.length} bytes: each chip takes 2`);
      const chips = Math.floor(words.length / 2);
      for (let index = 0; index < chips; index++) {
        const high = words[index * 2];
        const low = words[index * 2 + 1];
        // The first word shifted in ends in the last chip.
        const chip = chips - index;
        const label = chips > 1 ? `chip ${chip}: ` : "";
        const register = high.mosi & 15;
        const value = low.mosi;
        let text;
        if (register === 0) text = "no-op";
        else if (register <= 8) {
          const digit = register - 1;
          const decoded = ((decodeMode[chip] ?? 0) >> digit) & 1;
          const shown = decoded ? `'${CODE_B[value & 15]}'${value & 0x80 ? " with DP" : ""}` : `segments ${value.toString(2).padStart(8, "0")}`;
          text = `digit ${digit} ← ${shown}`;
          s.put(high.start, low.end, "digits", `${label}${decoded ? CODE_B[value & 15] + (value & 0x80 ? "." : "") : hex(value)}`);
        } else if (register === 9) {
          decodeMode[chip] = value;
          text = `decode mode ← ${value === 0 ? "none" : value === 0xff ? "Code B on all digits" : `Code B on ${hex(value)}`}`;
        } else if (register === 10) text = `intensity ← ${value & 15} (${2 * (value & 15) + 1}/32)`;
        else if (register === 11) text = `scan limit ← digits 0 to ${value & 7}`;
        else if (register === 12) text = value & 1 ? "shutdown ← off: normal operation" : "shutdown ← on";
        else if (register === 15) text = value & 1 ? "display test on" : "display test off";
        else text = `register ${hex(register)}?`;
        s.put(high.start, low.end, "registers", `${label}${text}`);
        if (register === 13 || register === 14) s.put(high.start, low.end, "errors", `${label}register ${hex(register)} does not exist`);
        s.out(high.start, low.end, { chip, register, value });
      }
    };

    let words = [];
    for (const item of s.input) {
      const value = item.value;
      if (!value || typeof value !== "object") continue;
      if (value.release) {
        if (words.length) transaction(words);
        words = [];
      } else if (typeof value.mosi === "number") {
        words.push({ start: item.start, end: item.end, mosi: value.mosi });
      }
    }
    if (words.length) transaction(words);
  },
};
