// Solomon Systech's SSD1306 and Sino Wealth's SH1106 OLED controllers, 128x64
// and 128x32, on top of I2C: the control byte, each command with its
// parameters and what they set, and the display data with the page and column
// it goes to. Written as any decoder in your decoders folder is.

const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;

/** Commands with parameters: how many bytes follow each. */
const PARAMETERS = { 0x81: 1, 0x8d: 1, 0x20: 1, 0x21: 2, 0x22: 2, 0xa8: 1, 0xd3: 1, 0xda: 1, 0xd5: 1, 0xd9: 1, 0xdb: 1, 0x26: 6, 0x27: 6, 0x29: 5, 0x2a: 5, 0xa3: 2, 0xad: 1 };

function transfers(input) {
  const out = [];
  let parts = [];
  let part = null;
  for (const item of input) {
    const value = item.value;
    if (!value || typeof value !== "object") continue;
    if (value.kind === "address") {
      part = { address: value.address, read: value.read, ack: value.ack, start: item.start, end: item.end, bytes: [] };
      parts.push(part);
    } else if (value.kind === "data" && part) {
      part.bytes.push({ start: item.start, end: item.end, value: value.value, ack: value.ack });
      part.end = item.end;
    } else if (value.kind === "stop") {
      if (parts.length) out.push(parts);
      parts = [];
      part = null;
    }
  }
  if (parts.length) out.push(parts);
  return out;
}

/** What a command and its parameters say. */
function commandText(code, params) {
  const p = params[0] ?? 0;
  if (code === 0xae) return "display off";
  if (code === 0xaf) return "display on";
  if (code === 0xa4) return "show RAM";
  if (code === 0xa5) return "all pixels on";
  if (code === 0xa6) return "normal";
  if (code === 0xa7) return "inverted";
  if (code === 0x81) return `contrast ${p}`;
  if (code === 0x8d) return `charge pump ${p & 4 ? "on" : "off"}`;
  if (code === 0x20) return `addressing: ${["horizontal", "vertical", "page", "invalid"][p & 3]}`;
  if (code === 0x21) return `columns ${params[0]} to ${params[1]}`;
  if (code === 0x22) return `pages ${params[0]} to ${params[1]}`;
  if (code >= 0xb0 && code <= 0xb7) return `page ${code & 7}`;
  if (code <= 0x0f) return `column low nibble ${code}`;
  if (code >= 0x10 && code <= 0x1f) return `column high nibble ${code & 15}`;
  if (code >= 0x40 && code <= 0x7f) return `start line ${code & 0x3f}`;
  if (code === 0xa0 || code === 0xa1) return `segment remap ${code & 1 ? "on" : "off"}`;
  if (code === 0xc0 || code === 0xc8) return `COM scan ${code === 0xc8 ? "reversed" : "normal"}`;
  if (code === 0xa8) return `multiplex ${p + 1} lines`;
  if (code === 0xd3) return `display offset ${p}`;
  if (code === 0xda) return `COM pins ${p & 0x10 ? "alternative" : "sequential"}${p & 0x20 ? ", left/right remap" : ""}`;
  if (code === 0xd5) return `clock: divide ${(p & 15) + 1}, oscillator ${p >> 4}`;
  if (code === 0xd9) return `pre-charge ${p & 15}, ${p >> 4}`;
  if (code === 0xdb) return `VCOMH ${hex(p)}`;
  if (code === 0x2e) return "scroll off";
  if (code === 0x2f) return "scroll on";
  if (code === 0x26 || code === 0x27) return `scroll ${code === 0x26 ? "right" : "left"}, pages ${params[1]} to ${params[3]}`;
  if (code === 0xad) return `DC-DC ${p & 1 ? "on" : "off"} (SH1106)`;
  if (code >= 0x30 && code <= 0x33) return `pump ${[6.4, 7.4, 8.0, 9.0][code & 3]} V (SH1106)`;
  if (code === 0xe3) return "NOP";
  return hex(code);
}

export default {
  id: "ssd1306",
  name: "SSD1306 / SH1106 OLED",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SSD1306 and SH1106 OLED controllers on I2C: commands, parameters, and display data by page and column",
  on: "i2c",
  group: "device",
  options: {
    address: { name: "I2C address", default: "auto", values: ["auto", "0x3C", "0x3D"] },
  },
  rows: { commands: "Commands", data: "Display data", errors: "Errors" },

  decode(s) {
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    let mode = 2;
    let page = 0;
    let column = 0;
    let window = { first: 0, last: 127, firstPage: 0, lastPage: 7 };

    const run = (bytes) => {
      // Each command and as many parameters as it takes.
      let at = 0;
      while (at < bytes.length) {
        const code = bytes[at].value;
        const count = PARAMETERS[code] ?? 0;
        const params = bytes.slice(at + 1, at + 1 + count);
        const values = params.map((byte) => byte.value);
        const end = (params[params.length - 1] ?? bytes[at]).end;
        s.put(bytes[at].start, end, "commands", commandText(code, values));
        if (params.length < count) s.put(bytes[at].start, end, "errors", `${hex(code)} takes ${count} parameter${count === 1 ? "" : "s"}, and ${params.length} came`);
        if (code === 0x20) mode = values[0] & 3;
        if (code === 0x21 && values.length === 2) window = { ...window, first: values[0], last: values[1] };
        if (code === 0x22 && values.length === 2) window = { ...window, firstPage: values[0], lastPage: values[1] };
        if (code === 0x21) column = values[0] ?? column;
        if (code === 0x22) page = values[0] ?? page;
        if (code >= 0xb0 && code <= 0xb7) page = code & 7;
        if (code <= 0x0f) column = (column & 0xf0) | code;
        if (code >= 0x10 && code <= 0x1f) column = (column & 0x0f) | ((code & 15) << 4);
        s.out(bytes[at].start, end, { command: code, parameters: values });
        at += 1 + count;
      }
    };

    const pixels = (bytes) => {
      if (bytes.length === 0) return;
      const fromPage = page;
      const fromColumn = column;
      for (let index = 0; index < bytes.length; index++) {
        // Where the next byte goes, as the addressing mode moves on.
        if (mode === 0) {
          column++;
          if (column > window.last) {
            column = window.first;
            page = page >= window.lastPage ? window.firstPage : page + 1;
          }
        } else if (mode === 1) {
          page++;
          if (page > window.lastPage) {
            page = window.firstPage;
            column = column >= window.last ? window.first : column + 1;
          }
        } else {
          column = (column + 1) % 132;
        }
      }
      s.put(bytes[0].start, bytes[bytes.length - 1].end, "data", `${bytes.length} byte${bytes.length === 1 ? "" : "s"} from page ${fromPage}, column ${fromColumn}`);
      s.out(bytes[0].start, bytes[bytes.length - 1].end, { page: fromPage, column: fromColumn, data: bytes.map((byte) => byte.value) });
    };

    for (const parts of transfers(s.input)) {
      for (const part of parts) {
        const isDisplay = wanted === null ? part.address === 0x3c || part.address === 0x3d : part.address === wanted;
        if (!isDisplay || part.read) continue;
        // Control bytes: Co 1 says one more byte, then another control byte; Co 0 says the rest are of one kind.
        let at = 0;
        while (at < part.bytes.length) {
          const control = part.bytes[at].value;
          const data = (control & 0x40) !== 0;
          if ((control & 0x3f) !== 0) s.put(part.bytes[at].start, part.bytes[at].end, "errors", `control byte ${hex(control)}: its low six bits are 0`);
          if (control & 0x80) {
            const one = part.bytes.slice(at + 1, at + 2);
            if (data) pixels(one);
            else run(one);
            at += 2;
          } else {
            const rest = part.bytes.slice(at + 1);
            if (data) pixels(rest);
            else run(rest);
            at = part.bytes.length;
          }
        }
      }
    }
  },
};
