// DMX512 and RDM, the stage lighting bus, from an RS-485 transceiver's RX:
// each packet's break and mark-after-break with their lengths checked, its
// start code (dimmer data, RDM, text and the rest), and each slot's value at
// 250 kbaud, 8 bits and 2 stop bits. Written as any decoder in your decoders
// folder is.

const START_CODES = { 0x00: "dimmer data", 0xcc: "RDM", 0x17: "text", 0x55: "test", 0xcf: "system information", 0x91: "manufacturer" };

export default {
  id: "dmx512",
  name: "DMX512",
  version: "1.0.0",
  signima: "1.0.0",
  description: "DMX512 lighting from an RS-485 RX: break, MAB, start code, and each slot's value",
  channels: [{ id: "rx", name: "RX" }],
  options: {
    invert: { name: "Inverted", default: false },
  },
  rows: { packets: "Packets", slots: "Slots", errors: "Errors" },

  *decode(s) {
    const bit = s.samplerate / 250000;
    if (!(bit >= 2)) throw new Error(`${s.samplerate} samples a second is too few for DMX512's 250 kbaud: 500 kHz or more`);
    const us = (samples) => (samples / s.samplerate) * 1e6;
    const invert = s.options.invert;
    const low = invert ? "rise" : "fall";
    const high = invert ? "fall" : "rise";
    const mark = (at) => (s.level("rx", Math.round(at)) === 1) !== invert;
    let pending = null;
    let slot = -1;

    for (;;) {
      const fall = pending ?? (yield { rx: low }).at;
      pending = null;
      const startBit = fall;
      // A break is low for at least 88 µs; a byte is low for at most 9 bits.
      if (!mark(startBit + bit * 10.5) && !mark(startBit + bit * 10)) {
        const { at: rise } = yield { rx: high };
        const breakUs = us(rise - startBit);
        if (breakUs < 88 * 0.9) {
          s.put(startBit, rise, "errors", `a low of ${breakUs.toFixed(0)} µs: not a byte, and too short for a break`);
          continue;
        }
        const { at: next } = yield { rx: low };
        const mab = us(next - rise);
        s.put(startBit, next, "packets", `Break ${breakUs.toFixed(0)} µs, MAB ${mab.toFixed(1)} µs`);
        if (mab < 8 * 0.9) s.put(rise, next, "errors", `MAB of ${mab.toFixed(1)} µs: 8 µs at least`);
        slot = 0;
        pending = next;
        continue;
      }
      // A byte: start bit, 8 bits LSB first, 2 stop bits.
      if (mark(startBit + bit / 2)) continue;
      let value = 0;
      for (let index = 0; index < 8; index++) if (mark(startBit + bit * (index + 1.5))) value |= 1 << index;
      const end = Math.round(startBit + bit * 11);
      if (!mark(startBit + bit * 9.5)) s.put(startBit, end, "errors", "no stop bit");
      if (slot === 0) {
        s.put(startBit, end, "slots", `start code 0x${value.toString(16).toUpperCase().padStart(2, "0")}${START_CODES[value] ? `: ${START_CODES[value]}` : ""}`);
      } else if (slot > 0) {
        if (slot > 512) s.put(startBit, end, "errors", "more than 512 slots");
        s.put(startBit, end, "slots", `${slot}: ${value}`);
        s.out(startBit, end, { slot, value });
      }
      if (slot >= 0) slot++;
      s.seek(startBit + bit * 9.5);
    }
  },
};
