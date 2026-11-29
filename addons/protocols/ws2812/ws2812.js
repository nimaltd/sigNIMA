// WS2812 and SK6812, the addressable LEDs: one wire, each bit a high pulse,
// short for 0 and long for 1, 24 bits an LED (32 with white), and a long low
// to latch. Written as any decoder in your decoders folder is.

const hex = (value) => value.toString(16).toUpperCase().padStart(2, "0");

export default {
  id: "ws2812",
  name: "WS2812",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Addressable LEDs: WS2812, WS2812B, SK6812, NeoPixel",
  group: "device",
  channels: [{ id: "din", name: "DIN" }],
  options: {
    order: { name: "Colour order", default: "GRB", values: ["GRB", "RGB", "BRG", "GRBW", "RGBW"] },
    threshold: { name: "A 1 is high longer than (ns)", default: 625 },
    reset: { name: "Latch after low (µs)", default: 50 },
  },
  rows: { leds: "LEDs", bits: "Bits", latches: "Latches", errors: "Errors" },

  *decode(s) {
    const { order, threshold, reset } = s.options;
    const size = order.length * 8;
    const ns = (samples) => (samples / s.samplerate) * 1e9;
    let led = 0;
    let bits = [];
    let { at: rise } = yield { din: "rise" };
    for (;;) {
      const { at: fall } = yield { din: "fall" };
      const bit = ns(fall - rise) > threshold ? 1 : 0;
      bits.push({ bit, start: rise, fall });
      if (bits.length === size) {
        // MSB first, each colour in the order the LED takes them.
        const colours = {};
        [...order].forEach((name, index) => {
          let value = 0;
          for (let at = index * 8; at < index * 8 + 8; at++) value = (value << 1) | bits[at].bit;
          colours[name] = value;
        });
        const end = fall + (fall - rise);
        const white = "W" in colours ? ` W${hex(colours.W)}` : "";
        s.put(bits[0].start, end, "leds", `${led} #${hex(colours.R)}${hex(colours.G)}${hex(colours.B)}${white}`);
        s.out(bits[0].start, end, { led, red: colours.R, green: colours.G, blue: colours.B, white: colours.W });
        led++;
        bits = [];
      }
      const { at: next } = yield { din: "rise" };
      s.put(rise, Math.min(next, fall + (fall - rise) * 2), "bits", String(bit));
      if (ns(next - fall) >= reset * 1000) {
        if (bits.length > 0) s.put(bits[0].start, fall, "errors", `${bits.length} of ${size} bits before the latch`);
        s.put(fall, next, "latches", `Latch, ${led} LED${led === 1 ? "" : "s"}`);
        led = 0;
        bits = [];
      }
      rise = next;
    }
  },
};
