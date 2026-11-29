// Avia Semiconductor's HX711, the 24-bit ADC of load cells and scales, on
// PD_SCK and DOUT: each conversion, its 24 bits read as PD_SCK falls, as a
// signed value, and as a weight once a scale and an offset are given; the
// pulses after it, which choose the next channel and gain (25: A at 128, 26: B
// at 32, 27: A at 64); a read started before DOUT said the conversion was
// ready; and power-down, PD_SCK held high. Written as any decoder in your
// decoders folder is.

export default {
  id: "hx711",
  name: "HX711",
  version: "1.0.0",
  signima: "1.0.0",
  description: "HX711 load-cell ADC on PD_SCK and DOUT: each 24-bit reading, the next gain and channel, and weight",
  group: "device",
  channels: [
    { id: "sck", name: "PD_SCK" },
    { id: "dout", name: "DOUT" },
  ],
  options: {
    offset: { name: "Offset (reading at no load)", default: 0 },
    scale: { name: "Counts a unit (0: readings only)", default: 0 },
    unit: { name: "Unit", default: "g" },
  },
  rows: { readings: "Readings", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const us = (samples) => (samples / s.samplerate) * 1e6;
    const offset = Number(s.options.offset) || 0;
    const scale = Number(s.options.scale) || 0;
    // A conversion's pulses come close together; a pause of 50 µs or more ends them.
    const gap = Math.max(2, Math.round(s.samplerate * 50e-6));
    const step = Math.max(1, Math.floor(s.samplerate * 0.25e-6));
    /** Whether another pulse comes within the gap after `from`: PD_SCK high, and low again within 60 µs, or it is power-down. */
    const longest = Math.round(s.samplerate * 60e-6);
    const comes = (from) => {
      for (let at = from + 1; at < from + gap && at < s.samples; at += step) {
        if (s.level("sck", at) !== 1) continue;
        for (let back = at; back < at + longest && back < s.samples; back += step) if (s.level("sck", back) === 0) return true;
        return false;
      }
      return false;
    };

    for (;;) {
      const { at: first } = yield { sck: "rise" };
      const ready = s.level("dout", first - 1) === 0;
      const pulses = [];
      let rise = first;
      for (;;) {
        const { at: fall, pins } = yield { sck: "fall" };
        if (us(fall - rise) > 60) {
          s.put(rise, fall, "readings", "Power down");
          break;
        }
        pulses.push({ rise, fall, bit: pins.dout });
        if (!comes(fall)) break;
        rise = (yield { sck: "rise" }).at;
      }
      if (pulses.length === 0) continue;
      const start = pulses[0].rise;
      const end = pulses[pulses.length - 1].fall;
      if (!ready) s.put(start, end, "errors", "read before DOUT said the conversion was ready");
      if (pulses.length < 25 || pulses.length > 27) {
        s.put(start, end, "errors", `${pulses.length} pulses: a reading takes 25, 26 or 27`);
        if (pulses.length < 24) continue;
      }
      let raw = 0;
      pulses.slice(0, 24).forEach((pulse) => {
        raw = (raw << 1) | pulse.bit;
        s.put(pulse.rise, pulse.fall, "bits", String(pulse.bit));
      });
      const value = (raw << 8) >> 8;
      const next = { 25: "A at gain 128", 26: "B at gain 32", 27: "A at gain 64" }[pulses.length] ?? "?";
      const weight = scale ? `, ${((value - offset) / scale).toFixed(2)} ${s.options.unit}` : "";
      s.put(start, end, "readings", `${value}${weight}; next: ${next}`);
      if (raw === 0x7fffff || raw === 0x800000) s.put(start, end, "errors", "the reading is at the end of its range");
      s.out(start, end, { value, next, pulses: pulses.length });
    }
  },
};
