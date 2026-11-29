// SPI TFT displays with MIPI DCS commands: Ilitek's ILI9341 and ILI9488,
// Sitronix's ST7735, ST7789 and ST7796, and GC9A01, on top of SPI (8-bit words)
// with the D/C pin read beside it: low for a command, high for its parameters.
// Each command with what its parameters say: the window set by CASET and
// RASET, MADCTL's rotation, COLMOD's pixel format, and the pixels written,
// RGB565 or RGB666. The bytes are read as one stream, so CS may stay low or
// go high between bytes. Written as any decoder in your decoders folder is.

const COMMANDS = {
  0x00: "NOP",
  0x01: "SWRESET",
  0x04: "RDDID",
  0x09: "RDDST",
  0x0a: "RDDPM",
  0x0b: "RDDMADCTL",
  0x0c: "RDDCOLMOD",
  0x10: "SLPIN",
  0x11: "SLPOUT",
  0x12: "PTLON",
  0x13: "NORON",
  0x20: "INVOFF",
  0x21: "INVON",
  0x26: "GAMSET",
  0x28: "DISPOFF",
  0x29: "DISPON",
  0x2a: "CASET",
  0x2b: "RASET",
  0x2c: "RAMWR",
  0x2e: "RAMRD",
  0x30: "PTLAR",
  0x33: "VSCRDEF",
  0x34: "TEOFF",
  0x35: "TEON",
  0x36: "MADCTL",
  0x37: "VSCSAD",
  0x38: "IDMOFF",
  0x39: "IDMON",
  0x3a: "COLMOD",
  0x3c: "RAMWRC",
  0x44: "TESCAN",
  0x51: "WRDISBV",
  0x53: "WRCTRLD",
  0xb0: "RAMCTRL / IFMODE",
  0xb1: "FRMCTR1",
  0xb2: "FRMCTR2 / PORCTRL",
  0xb3: "FRMCTR3",
  0xb4: "INVCTR",
  0xb6: "DFUNCTR",
  0xb7: "ENTRYMODE / GCTRL",
  0xbb: "VCOMS",
  0xc0: "PWCTR1",
  0xc1: "PWCTR2",
  0xc2: "PWCTR3",
  0xc3: "PWCTR4",
  0xc4: "PWCTR5",
  0xc5: "VMCTR1",
  0xc6: "FRCTRL2",
  0xc7: "VMCTR2",
  0xcb: "PWCTRA",
  0xcf: "PWCTRB",
  0xd0: "PWCTRL1",
  0xd3: "RDID4",
  0xda: "RDID1",
  0xdb: "RDID2",
  0xdc: "RDID3",
  0xe0: "GMCTRP1",
  0xe1: "GMCTRN1",
  0xe8: "DTCA",
  0xea: "DTCB",
  0xed: "PWRSEQ",
  0xf2: "ENABLE3G",
  0xf6: "INTERFACE",
  0xf7: "PUMPRATIO",
};

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

export default {
  id: "tft-spi",
  name: "TFT display (ILI9341, ST7735, ST7789)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SPI TFT displays with MIPI DCS commands, D/C read beside SPI: commands, window, format and pixels",
  on: "spi",
  group: "device",
  channels: [{ id: "dc", name: "D/C" }],
  options: {
    pixels: { name: "Pixels", default: "show", values: ["show", "hide"] },
  },
  rows: { commands: "Commands", parameters: "Parameters", pixels: "Pixels", errors: "Errors" },

  decode(s) {
    // 16 bits a pixel until COLMOD says otherwise.
    let pixelBytes = 2;
    const showPixels = s.options.pixels === "show";

    /** A command and the parameters after it. */
    const command = (word, params) => {
      const code = word.mosi;
      const name = COMMANDS[code] ?? hex(code);
      const end = params.length ? params[params.length - 1].end : word.end;
      const values = params.map((param) => param.mosi);
      const word16 = (at) => ((values[at] ?? 0) << 8) | (values[at + 1] ?? 0);
      let summary = name;
      if ((code === 0x2a || code === 0x2b) && values.length >= 4) {
        summary = `${name}: ${code === 0x2a ? "columns" : "rows"} ${word16(0)} to ${word16(2)}`;
      } else if (code === 0x36 && values.length) {
        const value = values[0];
        const parts = [value & 0x80 ? "MY" : "", value & 0x40 ? "MX" : "", value & 0x20 ? "MV" : "", value & 0x10 ? "ML" : "", value & 0x08 ? "BGR" : "RGB"].filter(Boolean);
        summary = `${name}: ${parts.join(" ")}`;
      } else if (code === 0x3a && values.length) {
        const bits = { 3: 12, 5: 16, 6: 18, 7: 24 }[values[0] & 7];
        if (bits) pixelBytes = bits === 16 ? 2 : bits === 12 ? 1.5 : 3;
        summary = `${name}: ${bits ? `${bits} bits a pixel` : hex(values[0])}`;
      } else if ((code === 0x2c || code === 0x3c) && params.length) {
        const count = Math.floor(params.length / pixelBytes);
        summary = `${name}: ${count} pixel${count === 1 ? "" : "s"}`;
        if (showPixels && pixelBytes === 2) {
          for (let at = 0; at + 1 < params.length; at += 2) s.put(params[at].start, params[at + 1].end, "pixels", hex(word16(at), 4));
        } else if (showPixels && pixelBytes === 3) {
          for (let at = 0; at + 2 < params.length; at += 3) {
            const rgb = values.slice(at, at + 3).map((value) => value.toString(16).toUpperCase().padStart(2, "0")).join("");
            s.put(params[at].start, params[at + 2].end, "pixels", `#${rgb}`);
          }
        }
      } else if (code === 0x51 && values.length) {
        summary = `${name}: brightness ${values[0]}`;
      } else if (code === 0x37 && values.length >= 2) {
        summary = `${name}: line ${word16(0)}`;
      }
      s.put(word.start, end, "commands", summary);
      if (params.length && code !== 0x2c && code !== 0x3c) {
        s.put(params[0].start, end, "parameters", values.map((value) => hex(value)).join(" "));
      }
      if (!COMMANDS[code]) s.put(word.start, word.end, "errors", `${hex(code)} is not a command this decoder knows`);
      s.out(word.start, end, { command: code, name, parameters: code === 0x2c || code === 0x3c ? [] : values, pixels: code === 0x2c || code === 0x3c ? values.length / pixelBytes : 0 });
    };

    let current = null;
    let params = [];
    for (const item of s.input) {
      const value = item.value;
      if (!value || typeof value !== "object" || typeof value.mosi !== "number") continue;
      const word = { start: item.start, end: item.end, mosi: value.mosi };
      // D/C is set before the byte and held through it: read it at the byte's first clock.
      if (s.level("dc", item.start) === 0) {
        if (current) command(current, params);
        current = word;
        params = [];
      } else if (current) {
        params.push(word);
      } else {
        s.put(word.start, word.end, "errors", "data with no command before it");
      }
    }
    if (current) command(current, params);
  },
};
