// A sigNIMA decoder. sigNIMA reads this file again each time it is saved.
//
// The default export says what the decoder is, and decode() reads the
// channels: `yield { pin: "rise" }` waits for a rising edge on a pin, and
// gives back where it was and every pin's level there. The conditions are
// rise, fall, edge, high and low; several in one { } must all hold at once,
// and [{ ... }, { ... }] waits for whichever comes first. `yield { skip: n }`
// goes on n samples.
//
// s.samplerate, s.samples and s.options are the capture's and the user's.
// s.level(pin, at) is a pin's level at any sample, 0 or 1.
// s.put(start, end, row, text) shows text under the waveforms.
// s.out(start, end, value) hands a value to a decoder on top of this one,
// which says `on: "this-id"` and reads s.input.
//
// UART, SPI and I2C are written this way too: see them in sigNIMA's sources.

export default {
  id: "NAME",
  name: "Pulse widths",
  description: "How long each high pulse is",
  channels: [{ id: "in", name: "IN" }],
  options: {
    unit: { name: "Unit", default: "µs", values: ["ns", "µs", "ms"] },
  },
  rows: { high: "High pulses" },

  *decode(s) {
    const scale = { ns: 1e9, "µs": 1e6, ms: 1e3 }[s.options.unit];
    for (;;) {
      const { at: start } = yield { in: "rise" };
      const { at: end } = yield { in: "fall" };
      const width = ((end - start) / s.samplerate) * scale;
      s.put(start, end, "high", `${width.toFixed(2)} ${s.options.unit}`);
    }
  },
};
