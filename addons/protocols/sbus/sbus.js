// Futaba's S.BUS, from RC receivers to flight controllers and servos, on top
// of UART set to 100000 baud, 8 bits, even parity, 2 stop bits, inverted: each
// 25-byte frame's 16 proportional channels of 11 bits, the two digital
// channels, and the frame-lost and failsafe flags. Channels show as their
// values, or as the pulse widths in µs they stand for. Written as any decoder
// in your decoders folder is.

export default {
  id: "sbus",
  name: "S.BUS (RC receivers)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "S.BUS on UART at 100000 8E2 inverted: 16 channels, digital channels, frame lost and failsafe",
  on: "uart",
  options: {
    show: { name: "Channels as", default: "values", values: ["values", "µs"] },
  },
  rows: { frames: "Frames", channels: "Channels", errors: "Errors" },

  decode(s) {
    const micros = s.options.show === "µs";
    const bytes = s.input.filter((item) => typeof item.value === "number");
    let at = 0;
    while (at < bytes.length) {
      const byte = bytes[at];
      const gap = at === 0 ? Infinity : byte.start - bytes[at - 1].end;
      const length = byte.end - byte.start;
      // A frame starts with 0x0F after a pause longer than two bytes.
      if (byte.value !== 0x0f || gap < 2 * length) {
        at++;
        continue;
      }
      const frame = bytes.slice(at, at + 25);
      if (frame.length < 25) {
        s.put(byte.start, bytes[bytes.length - 1].end, "errors", `a frame of ${frame.length} bytes, not 25`);
        break;
      }
      const data = frame.map((item) => item.value);
      const channels = [];
      let bits = 0;
      let count = 0;
      for (let index = 1; index <= 22 && channels.length < 16; index++) {
        bits |= data[index] << count;
        count += 8;
        while (count >= 11 && channels.length < 16) {
          channels.push(bits & 0x7ff);
          bits >>>= 11;
          count -= 11;
        }
      }
      const flags = data[23];
      const footer = data[24];
      const end = frame[24].end;
      const shown = channels.map((value, index) => `${index + 1}:${micros ? Math.round(value * 0.625 + 880) : value}`);
      s.put(byte.start, end, "frames", [flags & 4 ? "frame lost" : "", flags & 8 ? "failsafe" : "", `CH17 ${flags & 1}`, `CH18 ${(flags >> 1) & 1}`].filter(Boolean).join(", "));
      s.put(frame[1].start, frame[22].end, "channels", shown.join(" "));
      if (flags & 8) s.put(byte.start, end, "errors", "failsafe: the receiver lost the transmitter");
      if (footer !== 0x00 && (footer & 0x0f) !== 0x04) s.put(frame[24].start, end, "errors", `footer 0x${footer.toString(16).toUpperCase().padStart(2, "0")}, not 0x00`);
      s.out(byte.start, end, { channels, ch17: flags & 1, ch18: (flags >> 1) & 1, lost: (flags & 4) !== 0, failsafe: (flags & 8) !== 0 });
      at += 25;
    }
  },
};
