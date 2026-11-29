// PWM and servo: each pulse's width, duty cycle and frequency, or, for a
// hobby servo, the angle its pulse asks for. Written as any decoder in your
// decoders folder is.

/** A time in seconds, with the unit that fits it: 1.50 ms, 20.0 µs. */
function time(seconds) {
  const units = [
    [1, "s"],
    [1e-3, "ms"],
    [1e-6, "µs"],
    [1e-9, "ns"],
  ];
  for (const [size, unit] of units) {
    if (Math.abs(seconds) >= size) return `${Number((seconds / size).toPrecision(3))} ${unit}`;
  }
  return `${Number((seconds / 1e-9).toPrecision(3))} ns`;
}

/** A frequency in Hz, with the unit that fits it: 50 Hz, 1.00 kHz. */
function frequency(hertz) {
  const units = [
    [1e9, "GHz"],
    [1e6, "MHz"],
    [1e3, "kHz"],
  ];
  for (const [size, unit] of units) {
    if (hertz >= size) return `${Number((hertz / size).toPrecision(3))} ${unit}`;
  }
  return `${Number(hertz.toPrecision(3))} Hz`;
}

export default {
  id: "pwm",
  name: "PWM and servo",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Pulse width, duty cycle and frequency, or a servo's angle",
  channels: [{ id: "pwm", name: "PWM" }],
  options: {
    polarity: { name: "Pulse", default: "high", values: ["high", "low"] },
    show: { name: "Show", default: "duty", values: ["duty", "width", "servo"] },
    servoMin: { name: "Servo pulse at 0° (µs)", default: 1000 },
    servoMax: { name: "Servo pulse at full angle (µs)", default: 2000 },
    servoRange: { name: "Servo full angle (°)", default: 180 },
  },
  rows: { pulses: "Pulses", periods: "Periods" },

  *decode(s) {
    const { polarity, show, servoMin, servoMax, servoRange } = s.options;
    const begins = polarity === "high" ? "rise" : "fall";
    const ends = polarity === "high" ? "fall" : "rise";
    let { at: start } = yield { pwm: begins };
    for (;;) {
      const { at: end } = yield { pwm: ends };
      const width = (end - start) / s.samplerate;
      // The pulse is shown as soon as it ends: the last one too, with no period after it.
      let text;
      if (show === "servo") {
        const angle = ((width * 1e6 - servoMin) / (servoMax - servoMin)) * servoRange;
        text = `${time(width)} · ${Number(angle.toFixed(1))}°`;
      } else if (show === "width") {
        text = time(width);
      } else {
        text = null;
      }
      const { at: next } = yield { pwm: begins };
      const period = (next - start) / s.samplerate;
      const duty = (width / period) * 100;
      s.put(start, end, "pulses", text ?? `${Number(duty.toFixed(1))} %`);
      s.put(start, next, "periods", `${frequency(1 / period)}, ${time(period)}`);
      s.out(start, next, { width, period, duty });
      start = next;
    }
  },
};
