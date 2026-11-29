// Stepper motor drivers' STEP and DIR (A4988, DRV8825, TMC2209 and the
// rest), and EN if it is connected: each step counted up or down as DIR says,
// the position after it, the step rate, or rpm with the steps a turn given,
// each change of direction, and steps sent while the driver is disabled.
// Written as any decoder in your decoders folder is.

export default {
  id: "step-dir",
  name: "STEP / DIR",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Stepper drivers' STEP, DIR and EN: position, direction, step rate or rpm",
  channels: [
    { id: "step", name: "STEP" },
    { id: "dir", name: "DIR" },
  ],
  optional: [{ id: "en", name: "EN" }],
  options: {
    edge: { name: "Step on", default: "rise", values: ["rise", "fall"] },
    up: { name: "DIR high counts", default: "up", values: ["up", "down"] },
    turn: { name: "Steps a turn (0: rate in steps/s)", default: 0 },
    enable: { name: "EN active", default: "low", values: ["low", "high"] },
  },
  rows: { position: "Position", speed: "Speed", direction: "Direction", errors: "Errors" },

  *decode(s) {
    const turn = Number(s.options.turn) || 0;
    const hasEnable = s.has("en");
    const enabledLevel = s.options.enable === "low" ? 0 : 1;
    let position = 0;
    let last = null;
    let lastDirection = null;
    for (;;) {
      const { at, pins } = yield { step: s.options.edge };
      const direction = (pins.dir === 1) === (s.options.up === "up") ? 1 : -1;
      if (hasEnable && pins.en !== enabledLevel) {
        s.put(last ?? at, at, "errors", "a step while the driver is disabled");
      }
      position += direction;
      const start = last ?? at;
      s.put(start, at, "position", String(position));
      if (direction !== lastDirection) s.put(at, at + 1, "direction", direction > 0 ? "up" : "down");
      else if (last !== null) {
        const rate = s.samplerate / (at - last);
        s.put(start, at, "speed", turn ? `${((rate * 60) / turn).toFixed(1)} rpm` : `${rate.toFixed(rate >= 100 ? 0 : 1)} steps/s`);
      }
      s.out(start, at, { position, step: direction });
      last = at;
      lastDirection = direction;
    }
  },
};
