// 1-Wire: one line pulled up, every slot begun by the master pulling it low.
// A long low is a reset, and the devices answer with a presence pulse; a short
// low leaves a 1, a long one writes a 0, and a device reading a 0 holds the
// line low past the sample point. Bytes go LSB first: a ROM command after each
// reset, and its ROM code, checked by its CRC, then the device's own commands.
// Written as any decoder in your decoders folder is.

/** The ROM commands, which come first after a reset. */
const ROM = {
  0x33: "Read ROM",
  0x55: "Match ROM",
  0xcc: "Skip ROM",
  0xf0: "Search ROM",
  0xec: "Alarm search",
  0x3c: "Overdrive skip ROM",
  0x69: "Overdrive match ROM",
  0xa5: "Resume",
};

/** The function commands most 1-Wire devices take, as the DS18B20 has them. */
const FUNCTIONS = {
  0x44: "Convert T",
  0xbe: "Read scratchpad",
  0x4e: "Write scratchpad",
  0x48: "Copy scratchpad",
  0xb8: "Recall E²",
  0xb4: "Read power supply",
  0xf0: "Read memory",
  0x0f: "Write scratchpad",
  0xaa: "Read scratchpad",
  0x55: "Copy scratchpad",
};

/** Dallas/Maxim's CRC-8, over a ROM code's first seven bytes. */
function crc8(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    let value = byte;
    for (let bit = 0; bit < 8; bit++) {
      const mix = (crc ^ value) & 1;
      crc >>= 1;
      if (mix) crc ^= 0x8c;
      value >>= 1;
    }
  }
  return crc;
}

const hex = (value) => value.toString(16).toUpperCase().padStart(2, "0");

export default {
  id: "onewire",
  name: "1-Wire",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Dallas/Maxim 1-Wire: resets, presence, ROM codes and commands",
  channels: [{ id: "owr", name: "OWR" }],
  options: {
    speed: { name: "Speed", default: "standard", values: ["standard", "overdrive"] },
  },
  rows: { commands: "Commands", bytes: "Bytes", bits: "Bits", resets: "Resets", errors: "Errors" },

  *decode(s) {
    const overdrive = s.options.speed === "overdrive";
    // A low this long is a reset; one shorter than the sample point leaves a 1.
    const resetUs = overdrive ? 40 : 400;
    const sampleUs = overdrive ? 2 : 15;
    const us = (samples) => (samples / s.samplerate) * 1e6;

    // What the bytes since the last reset are: the ROM command, the ROM code, a search, or the device's.
    let phase = "rom";
    let rom = [];
    let search = [];
    let bits = [];
    let byteStart = 0;
    /** A fall already waited for, while looking for a presence pulse that was not there. */
    let pending = null;

    const byte = (value, start, end) => {
      s.put(start, end, "bytes", `0x${hex(value)}`);
      s.out(start, end, value);
      if (phase === "rom") {
        s.put(start, end, "commands", ROM[value] ?? `ROM command 0x${hex(value)}?`);
        phase = value === 0x33 || value === 0x55 || value === 0x69 ? "code" : value === 0xf0 || value === 0xec ? "search" : "device";
        rom = [];
      } else if (phase === "code") {
        rom.push({ value, start, end });
        if (rom.length === 8) {
          const values = rom.map((item) => item.value);
          const ok = crc8(values.slice(0, 7)) === values[7];
          const serial = values.slice(1, 7).reverse().map(hex).join("");
          s.put(rom[0].start, end, "commands", `ROM ${hex(values[0])}-${serial}${ok ? "" : " (CRC wrong)"}`);
          if (!ok) s.put(rom[0].start, end, "errors", `ROM code CRC 0x${hex(values[7])}, not 0x${hex(crc8(values.slice(0, 7)))}`);
          phase = "device";
        }
      } else if (phase === "device") {
        s.put(start, end, "commands", FUNCTIONS[value] ?? `0x${hex(value)}`);
        phase = "data";
      }
    };

    for (;;) {
      const fall = pending ?? (yield { owr: "fall" }).at;
      pending = null;
      const { at: rise } = yield { owr: "rise" };
      const low = us(rise - fall);
      if (low >= resetUs) {
        s.put(fall, rise, "resets", "Reset");
        if (bits.length > 0) s.put(byteStart, fall, "errors", `${bits.length} bits before the reset`);
        bits = [];
        phase = "rom";
        // A presence pulse: a device pulls the line low a little after it is let go.
        const { at: next } = yield { owr: "fall" };
        const wait = us(next - rise);
        if (wait < (overdrive ? 8 : 70)) {
          const { at: back } = yield { owr: "rise" };
          s.put(next, back, "resets", "Presence");
        } else {
          s.put(rise, next, "errors", "No presence pulse");
          pending = next;
        }
        continue;
      }
      // A slot: low past the sample point is a 0.
      const bit = low < sampleUs ? 1 : 0;
      s.put(fall, rise, "bits", String(bit));
      if (phase === "search") {
        // Each ROM bit is two read and one written: the written one is the ROM's.
        search.push(bit);
        if (search.length % 3 === 0) rom.push(bit);
        if (search.length === 192) {
          const values = [];
          for (let index = 0; index < 8; index++) values.push(rom.slice(index * 8, index * 8 + 8).reduce((sum, one, at) => sum | (one << at), 0));
          s.put(fall, rise, "commands", `Found ${hex(values[0])}-${values.slice(1, 7).reverse().map(hex).join("")}`);
          search = [];
          rom = [];
          phase = "device";
        }
        continue;
      }
      if (bits.length === 0) byteStart = fall;
      bits.push(bit);
      if (bits.length === 8) {
        byte(
          bits.reduce((sum, one, at) => sum | (one << at), 0),
          byteStart,
          rise,
        );
        bits = [];
      }
    }
  },
};
