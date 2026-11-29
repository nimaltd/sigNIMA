// JTAG: the TAP's sixteen states, driven by TMS on each rise of TCK, and the
// instruction and data registers shifted in on TDI and out on TDO, LSB first,
// shown with how many bits each had once it is updated. Written as any decoder
// in your decoders folder is.

/** Each state: its name, and where TMS low and high take it. */
const STATES = {
  TLR: ["Test-Logic-Reset", "RTI", "TLR"],
  RTI: ["Run-Test/Idle", "RTI", "SelDR"],
  SelDR: ["Select-DR-Scan", "CapDR", "SelIR"],
  CapDR: ["Capture-DR", "ShDR", "Ex1DR"],
  ShDR: ["Shift-DR", "ShDR", "Ex1DR"],
  Ex1DR: ["Exit1-DR", "PaDR", "UpDR"],
  PaDR: ["Pause-DR", "PaDR", "Ex2DR"],
  Ex2DR: ["Exit2-DR", "ShDR", "UpDR"],
  UpDR: ["Update-DR", "RTI", "SelDR"],
  SelIR: ["Select-IR-Scan", "CapIR", "TLR"],
  CapIR: ["Capture-IR", "ShIR", "Ex1IR"],
  ShIR: ["Shift-IR", "ShIR", "Ex1IR"],
  Ex1IR: ["Exit1-IR", "PaIR", "UpIR"],
  PaIR: ["Pause-IR", "PaIR", "Ex2IR"],
  Ex2IR: ["Exit2-IR", "ShIR", "UpIR"],
  UpIR: ["Update-IR", "RTI", "SelDR"],
};

/** Bits, LSB first, as hex: any number of them. */
function hex(bits) {
  let value = 0n;
  bits.forEach((bit, index) => {
    if (bit) value |= 1n << BigInt(index);
  });
  return `0x${value.toString(16).toUpperCase().padStart(Math.max(1, Math.ceil(bits.length / 4)), "0")}`;
}

export default {
  id: "jtag",
  name: "JTAG",
  version: "1.0.0",
  signima: "0.0.1",
  description: "IEEE 1149.1 JTAG: the TAP's states, and the IR and DR shifted in and out",
  channels: [
    { id: "tck", name: "TCK" },
    { id: "tms", name: "TMS" },
  ],
  optional: [
    { id: "tdi", name: "TDI" },
    { id: "tdo", name: "TDO" },
  ],
  options: {
    start: { name: "State at the start", default: "Test-Logic-Reset", values: ["Test-Logic-Reset", "Run-Test/Idle"] },
  },
  rows: { states: "States", ir: "IR", tdi: "TDI", tdo: "TDO" },

  *decode(s) {
    const hasTdi = s.has("tdi");
    const hasTdo = s.has("tdo");
    let state = s.options.start === "Run-Test/Idle" ? "RTI" : "TLR";
    let stateFrom = null;
    let high = 0;
    let shiftIn = [];
    let shiftOut = [];
    let shiftFrom = 0;
    let previous = 0;
    for (;;) {
      const { at, pins } = yield { tck: "rise" };
      stateFrom ??= at;
      // Bits shift on every rise in a Shift state, the last one too, as TMS takes it to Exit1.
      if (state === "ShDR" || state === "ShIR") {
        if (shiftIn.length === 0 && shiftOut.length === 0) shiftFrom = at;
        if (hasTdi) shiftIn.push(pins.tdi);
        if (hasTdo) shiftOut.push(pins.tdo);
      }
      // Five rises with TMS high reach Test-Logic-Reset from anywhere.
      high = pins.tms ? high + 1 : 0;
      const next = high >= 5 ? "TLR" : STATES[state][1 + pins.tms];
      if (next !== state) {
        s.put(stateFrom, at, "states", STATES[state][0]);
        stateFrom = at;
      }
      if (next === "UpIR" || next === "UpDR") {
        const count = Math.max(shiftIn.length, shiftOut.length);
        const end = at + Math.max(1, at - previous);
        if (next === "UpIR") {
          const parts = [];
          if (hasTdi) parts.push(hex(shiftIn));
          if (hasTdo) parts.push(`out ${hex(shiftOut)}`);
          s.put(shiftFrom, end, "ir", `${parts.join(", ")} (${count} bits)`);
          s.out(shiftFrom, end, { register: "IR", in: hasTdi ? hex(shiftIn) : null, out: hasTdo ? hex(shiftOut) : null, bits: count });
        } else {
          if (hasTdi) s.put(shiftFrom, end, "tdi", `${hex(shiftIn)} (${count} bits)`);
          if (hasTdo) s.put(shiftFrom, end, "tdo", `${hex(shiftOut)} (${count} bits)`);
          s.out(shiftFrom, end, { register: "DR", in: hasTdi ? hex(shiftIn) : null, out: hasTdo ? hex(shiftOut) : null, bits: count });
        }
        shiftIn = [];
        shiftOut = [];
      }
      if (next === "TLR" || next === "CapDR" || next === "CapIR") {
        shiftIn = [];
        shiftOut = [];
      }
      state = next;
      previous = at;
    }
  },
};
