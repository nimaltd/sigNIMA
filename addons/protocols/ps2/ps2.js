// PS/2 keyboards and mice on CLK and DATA: frames from the device, read as
// CLK falls, and from the host, after its request (CLK held low), read as CLK
// rises with the device's ACK; each with its odd parity checked. A keyboard's
// scan codes, set 2, show as keys pressed and released, and the host's
// commands and the device's answers by name. Written as any decoder in your
// decoders folder is.

const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;

const KEYS = {
  0x1c: "A", 0x32: "B", 0x21: "C", 0x23: "D", 0x24: "E", 0x2b: "F", 0x34: "G", 0x33: "H", 0x43: "I", 0x3b: "J", 0x42: "K", 0x4b: "L", 0x3a: "M",
  0x31: "N", 0x44: "O", 0x4d: "P", 0x15: "Q", 0x2d: "R", 0x1b: "S", 0x2c: "T", 0x3c: "U", 0x2a: "V", 0x1d: "W", 0x22: "X", 0x35: "Y", 0x1a: "Z",
  0x45: "0", 0x16: "1", 0x1e: "2", 0x26: "3", 0x25: "4", 0x2e: "5", 0x36: "6", 0x3d: "7", 0x3e: "8", 0x46: "9",
  0x29: "Space", 0x5a: "Enter", 0x66: "Backspace", 0x0d: "Tab", 0x76: "Esc", 0x12: "Left Shift", 0x59: "Right Shift", 0x14: "Left Ctrl",
  0x11: "Left Alt", 0x58: "Caps Lock", 0x05: "F1", 0x06: "F2", 0x04: "F3", 0x0c: "F4", 0x03: "F5", 0x0b: "F6", 0x83: "F7", 0x0a: "F8",
  0x01: "F9", 0x09: "F10", 0x78: "F11", 0x07: "F12", 0x0e: "`", 0x4e: "-", 0x55: "=", 0x54: "[", 0x5b: "]", 0x5d: "\\", 0x4c: ";",
  0x52: "'", 0x41: ",", 0x49: ".", 0x4a: "/", 0x77: "Num Lock", 0x7e: "Scroll Lock", 0x7c: "Keypad *", 0x7b: "Keypad -", 0x79: "Keypad +",
  0x71: "Keypad .", 0x70: "Keypad 0", 0x69: "Keypad 1", 0x72: "Keypad 2", 0x7a: "Keypad 3", 0x6b: "Keypad 4", 0x73: "Keypad 5",
  0x74: "Keypad 6", 0x6c: "Keypad 7", 0x75: "Keypad 8", 0x7d: "Keypad 9",
};
const EXTENDED = {
  0x75: "Up", 0x72: "Down", 0x6b: "Left", 0x74: "Right", 0x6c: "Home", 0x69: "End", 0x7d: "Page Up", 0x7a: "Page Down", 0x70: "Insert",
  0x71: "Delete", 0x14: "Right Ctrl", 0x11: "Right Alt", 0x1f: "Left GUI", 0x27: "Right GUI", 0x2f: "Menu", 0x4a: "Keypad /", 0x5a: "Keypad Enter",
};
const COMMANDS = {
  0xff: "Reset", 0xfe: "Resend", 0xf6: "Set default", 0xf5: "Disable", 0xf4: "Enable", 0xf3: "Set typematic rate", 0xf2: "Read ID",
  0xf0: "Scan code set", 0xee: "Echo", 0xed: "Set LEDs", 0xe8: "Set resolution", 0xe9: "Status request", 0xea: "Stream mode", 0xeb: "Read data",
};
const ANSWERS = { 0xfa: "ACK", 0xaa: "Self-test passed", 0xfc: "Self-test failed", 0xee: "Echo", 0xfe: "Resend", 0x00: "Overrun / mouse ID", 0xff: "Error" };

export default {
  id: "ps2",
  name: "PS/2",
  version: "1.0.0",
  signima: "1.0.0",
  description: "PS/2 keyboards and mice on CLK and DATA: both directions, parity checked, keys by name",
  channels: [
    { id: "clk", name: "CLK" },
    { id: "data", name: "DATA" },
  ],
  options: {
    device: { name: "Device", default: "keyboard", values: ["keyboard", "mouse", "bytes"] },
  },
  rows: { bytes: "Bytes", keys: "Keys", errors: "Errors" },

  *decode(s) {
    const us = (samples) => (samples / s.samplerate) * 1e6;
    const keyboard = s.options.device === "keyboard";
    let extended = false;
    let release = false;
    let lastCommand = null;
    let mouse = [];

    const fromDevice = (value, start, end) => {
      if (lastCommand !== null && ANSWERS[value] !== undefined && (value === 0xfa || value === 0xfe)) {
        s.put(start, end, "bytes", `${hex(value)} ${ANSWERS[value]}`);
        return;
      }
      if (!keyboard) {
        s.put(start, end, "bytes", hex(value));
        if (s.options.device === "mouse") {
          mouse.push({ value, start, end });
          if (mouse.length === 3 && mouse[0].value & 0x08) {
            const [flags, x, y] = mouse.map((item) => item.value);
            const dx = flags & 0x10 ? x - 256 : x;
            const dy = flags & 0x20 ? y - 256 : y;
            const buttons = [flags & 1 ? "left" : "", flags & 2 ? "right" : "", flags & 4 ? "middle" : ""].filter(Boolean);
            s.put(mouse[0].start, end, "keys", `x ${dx > 0 ? "+" : ""}${dx}, y ${dy > 0 ? "+" : ""}${dy}${buttons.length ? `, ${buttons.join(" ")}` : ""}`);
            mouse = [];
          } else if (mouse.length >= 3 || !(mouse[0].value & 0x08)) mouse = [];
        }
        return;
      }
      if (value === 0xe0) {
        extended = true;
        s.put(start, end, "bytes", "0xE0 extended");
        return;
      }
      if (value === 0xf0) {
        release = true;
        s.put(start, end, "bytes", "0xF0 release");
        return;
      }
      const answer = ANSWERS[value];
      if (answer && !release && !extended && (value === 0xaa || value === 0xfc || value === 0xfa || value === 0xee)) {
        s.put(start, end, "bytes", `${hex(value)} ${answer}`);
        return;
      }
      const name = (extended ? EXTENDED : KEYS)[value] ?? `key ${extended ? "E0 " : ""}${hex(value)}`;
      s.put(start, end, "bytes", hex(value));
      s.put(start, end, "keys", `${name} ${release ? "released" : "pressed"}`);
      s.out(start, end, { key: name, pressed: !release });
      extended = false;
      release = false;
    };

    for (;;) {
      const { at: fall } = yield { clk: "fall" };
      const { at: rise } = yield { clk: "rise" };
      // The host's request to send: CLK held low far longer than a device's clock, then DATA low.
      if (us(rise - fall) > 60 && s.level("data", rise) === 0) {
        let value = 0;
        let ones = 0;
        let start = rise;
        for (let index = 0; index < 9; index++) {
          const { at, pins } = yield { clk: "rise" };
          if (index === 0) start = at;
          if (index < 8) {
            value |= pins.data << index;
            ones += pins.data;
          } else ones += pins.data;
        }
        const { at: stopAt, pins: stopPins } = yield { clk: "rise" };
        const { at: ackAt, pins: ackPins } = yield { clk: "fall" };
        const ack = ackPins.data === 0;
        const name = COMMANDS[value];
        s.put(fall, stopAt, "bytes", `host ${hex(value)}${name ? ` ${name}` : ""}`);
        lastCommand = value;
        if (ones % 2 !== 1) s.put(start, stopAt, "errors", "parity wrong");
        if (stopPins.data !== 1) s.put(stopAt, stopAt + 1, "errors", "no stop bit from the host");
        if (!ack) s.put(ackAt, ackAt + 1, "errors", "the device did not ACK");
        s.out(fall, stopAt, { host: true, value });
        continue;
      }
      // From the device: the start bit is read at this fall; then data, parity and stop at the next ten.
      if (s.level("data", fall) !== 0) continue;
      let value = 0;
      let ones = 0;
      let end = rise;
      let good = true;
      for (let index = 0; index < 10; index++) {
        const { at, pins } = yield { clk: "fall" };
        end = at;
        if (index < 8) {
          value |= pins.data << index;
          ones += pins.data;
        } else if (index === 8) ones += pins.data;
        else if (pins.data !== 1) good = false;
      }
      const { at: after } = yield { clk: "rise" };
      fromDevice(value, fall, after);
      if (ones % 2 !== 1) s.put(fall, end, "errors", "parity wrong");
      if (!good) s.put(end, end + 1, "errors", "no stop bit");
      s.out(fall, after, { host: false, value });
    }
  },
};
