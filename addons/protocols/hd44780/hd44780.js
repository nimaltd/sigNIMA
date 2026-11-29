// Hitachi's HD44780 character LCDs and their clones (16x2, 20x4), on RS, E
// and D4 to D7, or D0 to D7: each instruction with what it sets, the cursor
// moved to a line and column, characters written, and the busy flag read when
// RW is connected. In 4 bits, the start-up writes of 0x3 then 0x2 are followed
// as the controller follows them, to pair the nibbles after. Data is taken as
// E falls. Written as any decoder in your decoders folder is.

const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;

/** Where a DDRAM address is on a 2- or 4-line display. */
function place(address, columns) {
  const starts = [0x00, 0x40, columns, 0x40 + columns];
  for (let line = 3; line >= 0; line--) {
    if (address >= starts[line] && address < starts[line] + (line < 2 ? 40 : columns)) return `line ${line + 1}, column ${address - starts[line] + 1}`;
  }
  return `address ${hex(address)}`;
}

function instruction(value, columns) {
  if (value & 0x80) return `cursor to ${place(value & 0x7f, columns)}`;
  if (value & 0x40) return `CGRAM address ${hex(value & 0x3f)}: character ${(value >> 3) & 7}, row ${value & 7}`;
  if (value & 0x20) return `function set: ${value & 0x10 ? "8" : "4"}-bit, ${value & 0x08 ? 2 : 1} line${value & 0x08 ? "s" : ""}, ${value & 0x04 ? "5x10" : "5x8"} dots`;
  if (value & 0x10) return `shift ${value & 0x08 ? "display" : "cursor"} ${value & 0x04 ? "right" : "left"}`;
  if (value & 0x08) return `display ${value & 4 ? "on" : "off"}, cursor ${value & 2 ? "on" : "off"}, blink ${value & 1 ? "on" : "off"}`;
  if (value & 0x04) return `entry mode: ${value & 2 ? "increment" : "decrement"}${value & 1 ? ", shift display" : ""}`;
  if (value & 0x02) return "return home";
  if (value & 0x01) return "clear display";
  return "0x00?";
}

export default {
  id: "hd44780",
  name: "HD44780 LCD",
  version: "1.0.0",
  signima: "1.0.0",
  description: "HD44780 character LCDs in 4 or 8 bits: instructions, cursor moves, text and the busy flag",
  group: "device",
  channels: [
    { id: "rs", name: "RS" },
    { id: "e", name: "E" },
    { id: "d4", name: "D4" },
    { id: "d5", name: "D5" },
    { id: "d6", name: "D6" },
    { id: "d7", name: "D7" },
  ],
  optional: [
    { id: "rw", name: "RW" },
    { id: "d0", name: "D0" },
    { id: "d1", name: "D1" },
    { id: "d2", name: "D2" },
    { id: "d3", name: "D3" },
  ],
  options: {
    columns: { name: "Columns", default: 16, values: [8, 16, 20, 24, 40] },
  },
  rows: { instructions: "Instructions", characters: "Characters", text: "Text", errors: "Errors" },

  *decode(s) {
    const columns = Number(s.options.columns) || 16;
    const eight = ["d0", "d1", "d2", "d3"].every((pin) => s.has(pin));
    const hasRw = s.has("rw");
    // In 4 bits the controller starts in 8-bit mode, taking one write of the high nibble at a time.
    let pairing = eight;
    let high = null;
    let text = null;

    const flush = () => {
      if (text) s.put(text.start, text.end, "text", `"${text.value}"`);
      text = null;
    };

    for (;;) {
      const { at: start } = yield { e: "rise" };
      const { at, pins } = yield { e: "fall" };
      const nibble = (pins.d7 << 3) | (pins.d6 << 2) | (pins.d5 << 1) | pins.d4;
      const read = hasRw && pins.rw === 1;
      let value;
      let from = start;
      if (eight) value = (nibble << 4) | (pins.d3 << 3) | (pins.d2 << 2) | (pins.d1 << 1) | pins.d0;
      else if (!pairing) value = nibble << 4;
      else if (high === null) {
        high = { nibble, start };
        continue;
      } else {
        value = (high.nibble << 4) | nibble;
        from = high.start;
        high = null;
      }
      if (read) {
        if (pins.rs === 0) s.put(from, at, "instructions", `busy flag: ${value & 0x80 ? "busy" : "ready"}, address ${hex(value & 0x7f)}`);
        else s.put(from, at, "characters", `read ${hex(value)}`);
        continue;
      }
      if (pins.rs === 1) {
        const printable = value >= 0x20 && value < 0x7f;
        const shown = printable ? String.fromCharCode(value) : value < 8 ? `[${value}]` : `[${hex(value)}]`;
        s.put(from, at, "characters", printable ? `'${shown}'` : shown);
        if (text) {
          text.value += shown;
          text.end = at;
        } else text = { start: from, end: at, value: shown };
        s.out(from, at, { data: value });
        continue;
      }
      flush();
      const said = instruction(value, columns);
      s.put(from, at, "instructions", pairing || eight ? said : `${said} (8-bit start-up)`);
      // A function set with DL 0 while still in 8-bit mode: from here the nibbles come in pairs.
      if (!eight && !pairing && (value & 0xf0) === 0x20) pairing = true;
      s.out(from, at, { instruction: value });
    }
  },
};
