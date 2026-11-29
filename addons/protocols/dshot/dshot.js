// DShot, from flight controllers to ESCs: DShot150, 300, 600 and 1200, the
// rate found from the bits or chosen, each 16-bit frame's throttle or command,
// its telemetry request bit, and its CRC checked; bidirectional DShot too,
// inverted with its CRC inverted, where the ESC's eRPM answers after each
// frame are passed over. Written as any decoder in your decoders folder is.

const COMMANDS = {
  0: "motor stop", 1: "beep 1", 2: "beep 2", 3: "beep 3", 4: "beep 4", 5: "beep 5", 6: "ESC info", 7: "spin direction 1", 8: "spin direction 2",
  9: "3D mode off", 10: "3D mode on", 11: "settings request", 12: "save settings", 13: "extended telemetry on", 14: "extended telemetry off",
  20: "spin direction normal", 21: "spin direction reversed", 22: "LED 0 on", 23: "LED 1 on", 24: "LED 2 on", 25: "LED 3 on",
  26: "LED 0 off", 27: "LED 1 off", 28: "LED 2 off", 29: "LED 3 off", 30: "audio stream mode", 31: "silent mode",
  32: "signal line telemetry off", 33: "signal line telemetry on", 34: "continuous eRPM telemetry", 35: "continuous eRPM period telemetry",
  42: "temperature telemetry", 43: "voltage telemetry", 44: "current telemetry", 45: "consumption telemetry", 46: "eRPM telemetry", 47: "eRPM period telemetry",
};
const RATES = [150, 300, 600, 1200];

export default {
  id: "dshot",
  name: "DShot",
  version: "1.0.0",
  signima: "1.0.0",
  description: "DShot150 to 1200 to ESCs: throttle, commands, telemetry bit and CRC; bidirectional too",
  channels: [{ id: "signal", name: "Signal" }],
  options: {
    rate: { name: "Rate", default: "auto", values: ["auto", "150", "300", "600", "1200"] },
    bidirectional: { name: "Bidirectional (inverted)", default: false },
  },
  rows: { frames: "Frames", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const inverted = s.options.bidirectional;
    const begin = inverted ? "fall" : "rise";
    const finish = inverted ? "rise" : "fall";
    const fixed = s.options.rate === "auto" ? null : (s.samplerate / (Number(s.options.rate) * 1000));
    let pending = null;

    for (;;) {
      const first = pending ?? (yield { signal: begin }).at;
      pending = null;
      const starts = [first];
      const highs = [];
      let broken = false;
      for (let index = 0; index < 16; index++) {
        const { at: end } = yield { signal: finish };
        highs.push(end - starts[index]);
        if (index === 15) break;
        const { at: next } = yield { signal: begin };
        const period = next - starts[index];
        // A bit's period: the same all frame long; a long one is the gap before the next frame.
        const expected = fixed ?? (index > 0 ? (starts[index] - starts[0]) / index : null);
        if (expected !== null && period > expected * 1.6) {
          s.put(first, starts[index] + highs[index], "errors", `${index + 1} bits, then a pause: not a frame of 16`);
          pending = next;
          broken = true;
          break;
        }
        starts.push(next);
      }
      if (broken) continue;
      const bit = fixed ?? (starts[15] - starts[0]) / 15;
      const rate = s.samplerate / bit / 1000;
      const near = RATES.find((value) => Math.abs(rate - value) < value * 0.15);
      let value = 0;
      starts.forEach((start, index) => {
        const one = highs[index] / bit > 0.56 ? 1 : 0;
        value = (value << 1) | one;
        s.put(start, Math.round(start + bit), "bits", String(one));
      });
      const end = Math.round(starts[15] + bit);
      const data = value >> 4;
      const throttle = data >> 1;
      const telemetry = data & 1;
      let crc = (data ^ (data >> 4) ^ (data >> 8)) & 15;
      if (inverted) crc = ~crc & 15;
      const sent = value & 15;
      const what = throttle === 0 ? "disarmed" : throttle < 48 ? `command ${throttle}: ${COMMANDS[throttle] ?? "reserved"}` : `throttle ${throttle} (${(((throttle - 48) / 1999) * 100).toFixed(1)} %)`;
      s.put(first, end, "frames", `${near ? `DShot${near} ` : ""}${what}${telemetry ? ", telemetry asked" : ""}`);
      if (sent !== crc) s.put(first, end, "errors", `CRC ${sent}, not ${crc}`);
      if (!near && !fixed) s.put(first, end, "errors", `${rate.toFixed(0)} kbit/s is no DShot rate`);
      s.out(first, end, { throttle, telemetry, crcOk: sent === crc, rate: near ?? rate });
      // Bidirectional: the ESC answers on the same wire some 30 µs later, at 5/4 the rate: pass it over.
      if (inverted) s.seek(end + 40 * bit);
    }
  },
};
