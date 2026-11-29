// A quadrature encoder's A and B, and its index Z if it has one: each step
// counted up or down, x4, x2 or x1, the position after it, the speed in steps
// a second or, with the counts a turn given, in rpm, and the position at each
// index pulse. A and B changing in the same sample is a step missed. Written
// as any decoder in your decoders folder is.

/** Steps between the states A·2 + B: +1 when A leads B. */
const STEP = {
  "0>2": 1, "2>3": 1, "3>1": 1, "1>0": 1,
  "2>0": -1, "3>2": -1, "1>3": -1, "0>1": -1,
};

export default {
  id: "quadrature",
  name: "Quadrature encoder",
  version: "1.0.0",
  signima: "1.0.0",
  description: "A quadrature encoder's A, B and index: position, direction and speed",
  channels: [
    { id: "a", name: "A" },
    { id: "b", name: "B" },
  ],
  optional: [{ id: "z", name: "Z (index)" }],
  options: {
    decoding: { name: "Counting", default: "x4", values: ["x4", "x2", "x1"] },
    turn: { name: "Counts a turn (0: speed in steps/s)", default: 0 },
  },
  rows: { position: "Position", speed: "Speed", index: "Index", errors: "Errors" },

  *decode(s) {
    const mode = s.options.decoding;
    const turn = Number(s.options.turn) || 0;
    const hasZ = s.has("z");
    let state = s.level("a", 0) * 2 + s.level("b", 0);
    let position = 0;
    let last = null;
    let lastDirection = 0;

    const waits = [{ a: "edge" }, { b: "edge" }];
    if (hasZ) waits.push({ z: "rise" });
    for (;;) {
      const { at, pins, matched } = yield waits;
      if (hasZ && matched[2]) {
        s.put(at, at + 1, "index", `Index at ${position}`);
        s.out(at, at, { index: true, position });
        if (!matched[0] && !matched[1]) continue;
      }
      const next = pins.a * 2 + pins.b;
      if (next === state) continue;
      const delta = STEP[`${state}>${next}`];
      if (delta === undefined) {
        s.put(last ?? at, at, "errors", "A and B changed together: a step missed");
        state = next;
        continue;
      }
      // x2 counts each edge of A; x1 one edge of A, its rise when A leads.
      const counts = mode === "x4" || (mode === "x2" && matched[0]) || (mode === "x1" && matched[0] && ((delta > 0 && pins.a === 1) || (delta < 0 && pins.a === 0)));
      state = next;
      if (!counts) continue;
      position += delta;
      const start = last ?? at;
      s.put(start, at, "position", String(position));
      if (last !== null && delta === lastDirection) {
        const rate = s.samplerate / (at - last);
        s.put(start, at, "speed", turn ? `${((rate * 60) / turn).toFixed(1)} rpm ${delta > 0 ? "CW" : "CCW"}` : `${rate.toFixed(rate >= 100 ? 0 : 1)} steps/s ${delta > 0 ? "up" : "down"}`);
      }
      s.out(start, at, { position, step: delta });
      last = at;
      lastDirection = delta;
    }
  },
};
