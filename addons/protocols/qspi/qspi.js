// QSPI, and dual and single SPI flash: a clock, a chip select and up to four
// data lines. Each transaction is read in its phases: a command, an address,
// mode bits, dummy clocks and data, each on one, two or four lines, MSB first.
//
// Read as flash commands, the command says the rest: Quad I/O read's address
// on four lines and its six clocks of mode and dummy, Page program's data on
// IO0, Read status's on IO1. Read as fixed phases, the options say them; read
// as data only, every clock is data. QPI puts everything on four lines, and
// DTR reads both edges of the clock after the command. Written as any decoder
// in your decoders folder is.

/**
 * SPI NOR flash commands, as Winbond, Macronix, Micron, ISSI and GigaDevice share them:
 * [name, address lines (0 for none), data lines (0 for none), dummy clocks, mode bytes, data "in" or "out",
 * address bytes when the command says them].
 */
const COMMANDS = {
  0x03: ["Read", 1, 1, 0, 0, "in"],
  0x0b: ["Fast read", 1, 1, 8, 0, "in"],
  0x3b: ["Dual output read", 1, 2, 8, 0, "in"],
  0xbb: ["Dual I/O read", 2, 2, 0, 1, "in"],
  0x6b: ["Quad output read", 1, 4, 8, 0, "in"],
  0xeb: ["Quad I/O read", 4, 4, 4, 1, "in"],
  0xe7: ["Quad I/O word read", 4, 4, 2, 1, "in"],
  0x13: ["Read (4-byte)", 1, 1, 0, 0, "in", 4],
  0x0c: ["Fast read (4-byte)", 1, 1, 8, 0, "in", 4],
  0x3c: ["Dual output read (4-byte)", 1, 2, 8, 0, "in", 4],
  0xbc: ["Dual I/O read (4-byte)", 2, 2, 0, 1, "in", 4],
  0x6c: ["Quad output read (4-byte)", 1, 4, 8, 0, "in", 4],
  0xec: ["Quad I/O read (4-byte)", 4, 4, 4, 1, "in", 4],
  0x0d: ["DTR fast read", 1, 1, 6, 0, "in"],
  0xbd: ["DTR dual I/O read", 2, 2, 6, 1, "in"],
  0xed: ["DTR quad I/O read", 4, 4, 7, 1, "in"],
  0x02: ["Page program", 1, 1, 0, 0, "out"],
  0x32: ["Quad page program", 1, 4, 0, 0, "out"],
  0x12: ["Page program (4-byte)", 1, 1, 0, 0, "out", 4],
  0x34: ["Quad page program (4-byte)", 1, 4, 0, 0, "out", 4],
  0x20: ["Sector erase 4K", 1, 0, 0, 0],
  0x52: ["Block erase 32K", 1, 0, 0, 0],
  0xd8: ["Block erase 64K", 1, 0, 0, 0],
  0x21: ["Sector erase 4K (4-byte)", 1, 0, 0, 0, null, 4],
  0x5c: ["Block erase 32K (4-byte)", 1, 0, 0, 0, null, 4],
  0xdc: ["Block erase 64K (4-byte)", 1, 0, 0, 0, null, 4],
  0xc7: ["Chip erase", 0, 0, 0, 0],
  0x60: ["Chip erase", 0, 0, 0, 0],
  0x06: ["Write enable", 0, 0, 0, 0],
  0x04: ["Write disable", 0, 0, 0, 0],
  0x50: ["Volatile status write enable", 0, 0, 0, 0],
  0x05: ["Read status 1", 0, 1, 0, 0, "in"],
  0x35: ["Read status 2", 0, 1, 0, 0, "in"],
  0x15: ["Read status 3", 0, 1, 0, 0, "in"],
  0x01: ["Write status 1", 0, 1, 0, 0, "out"],
  0x31: ["Write status 2", 0, 1, 0, 0, "out"],
  0x11: ["Write status 3", 0, 1, 0, 0, "out"],
  0x9f: ["JEDEC ID", 0, 1, 0, 0, "in"],
  0x90: ["Manufacturer and device ID", 1, 1, 0, 0, "in"],
  0x92: ["Manufacturer and device ID, dual", 2, 2, 0, 1, "in"],
  0x94: ["Manufacturer and device ID, quad", 4, 4, 4, 1, "in"],
  0x4b: ["Unique ID", 0, 1, 32, 0, "in"],
  0x5a: ["Read SFDP", 1, 1, 8, 0, "in"],
  0xab: ["Release power-down, device ID", 0, 1, 24, 0, "in"],
  0xb9: ["Power-down", 0, 0, 0, 0],
  0x66: ["Reset enable", 0, 0, 0, 0],
  0x99: ["Reset", 0, 0, 0, 0],
  0xb7: ["Enter 4-byte address", 0, 0, 0, 0],
  0xe9: ["Exit 4-byte address", 0, 0, 0, 0],
  0x75: ["Suspend", 0, 0, 0, 0],
  0x7a: ["Resume", 0, 0, 0, 0],
  0x44: ["Erase security register", 1, 0, 0, 0],
  0x42: ["Program security register", 1, 1, 0, 0, "out"],
  0x48: ["Read security register", 1, 1, 8, 0, "in"],
};

const hex = (value, digits) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

export default {
  id: "qspi",
  name: "QSPI",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Quad, dual and single SPI flash: commands, addresses, mode bits, dummy clocks and data",
  channels: [
    { id: "sck", name: "SCK" },
    { id: "cs", name: "CS" },
    { id: "io0", name: "IO0" },
  ],
  optional: [
    { id: "io1", name: "IO1" },
    { id: "io2", name: "IO2" },
    { id: "io3", name: "IO3" },
  ],
  options: {
    frame: { name: "Read as", default: "flash commands", values: ["flash commands", "fixed phases", "data only"] },
    mode: { name: "SPI mode (CPOL, CPHA)", default: 0, values: [0, 1, 2, 3] },
    csActive: { name: "CS active", default: "low", values: ["low", "high"] },
    qpi: { name: "QPI: everything on 4 lines", default: "no", values: ["no", "yes"] },
    dtr: { name: "DTR: both edges after the command", default: "no", values: ["no", "yes"] },
    addressBytes: { name: "Address bytes", default: 3, values: [0, 1, 2, 3, 4] },
    dummyCycles: { name: "Dummy clocks (-1: as the command says)", default: -1 },
    commandLines: { name: "Fixed: command lines (0: none)", default: 1, values: [0, 1, 2, 4] },
    commandBits: { name: "Fixed: command bits", default: 8, values: [8, 16] },
    addressLines: { name: "Fixed: address lines", default: 1, values: [1, 2, 4] },
    modeLines: { name: "Fixed: mode-bit lines", default: 1, values: [1, 2, 4] },
    modeBytes: { name: "Fixed: mode bytes", default: 0, values: [0, 1, 2, 4] },
    dataLines: { name: "Fixed and data only: data lines", default: 4, values: [1, 2, 4] },
    singleData: { name: "Fixed and data only: one-line data on", default: "IO1 (read)", values: ["IO1 (read)", "IO0 (write)"] },
  },
  rows: { command: "Command", address: "Address", mode: "Mode bits", dummy: "Dummy", data: "Data", errors: "Errors" },

  *decode(s) {
    const o = s.options;
    const readOn = o.mode === 0 || o.mode === 3 ? "rise" : "fall";
    const otherEdge = readOn === "rise" ? "fall" : "rise";
    const selected = o.csActive === "low" ? 0 : 1;
    const released = o.csActive === "low" ? "rise" : "fall";
    const qpi = o.qpi === "yes";
    const dtr = o.dtr === "yes";

    for (;;) {
      // The first sample CS is active: at the start, or after the last transaction let it go.
      const selectedAt = (yield { cs: selected === 0 ? "low" : "high" }).at;
      // The transaction's clock edges, until CS lets go.
      const edges = [];
      let end;
      for (;;) {
        const { at, pins, matched } = yield [{ sck: readOn }, { sck: otherEdge }, { cs: released }];
        if (matched[2]) {
          end = at;
          break;
        }
        edges.push({ at, reading: matched[0], pins });
      }
      if (edges.length === 0) continue;

      let place = 0;
      let both = false;
      /** The next edge data is read on: the reading edge, or after the command with DTR, both. */
      const nextEdge = () => {
        while (place < edges.length && !(both || edges[place].reading)) place++;
        return place < edges.length ? edges[place++] : null;
      };
      /** From here on, both edges carry data: starting at the next reading edge. */
      const doubleFrom = () => {
        while (place < edges.length && !edges[place].reading) place++;
        both = true;
      };
      const pin = (pins, name) => {
        if (!s.has(name)) throw new Error(`connect ${name.toUpperCase()}: a phase is on more lines than are connected`);
        return pins[name];
      };
      /** A transfer's bits, MSB first: on one line, IO0 out or IO1 in; on two, IO1 IO0; on four, IO3 to IO0. */
      const bitsOf = (pins, lines, from) => {
        if (lines === 1) return [from === "in" ? pin(pins, "io1") : pins.io0];
        if (lines === 2) return [pin(pins, "io1"), pins.io0];
        return [pin(pins, "io3"), pin(pins, "io2"), pin(pins, "io1"), pins.io0];
      };
      /** A phase of `count` bits on `lines` lines; null when CS let go before it ended. */
      const phase = (count, lines, from = "out") => {
        let value = 0;
        let got = 0;
        let start = null;
        let last = null;
        while (got < count) {
          const edge = nextEdge();
          if (!edge) return null;
          start ??= edge.at;
          last = edge.at;
          for (const bit of bitsOf(edge.pins, lines, from)) {
            if (got < count) value = value * 2 + bit;
            got++;
          }
        }
        return { value, start, end: last + 1 };
      };
      const short = (what) => s.put(edges[0].at, end, "errors", `CS let go in the ${what}`);
      /** Bytes on `lines` until CS lets go. */
      const data = (lines, from) => {
        const bytes = [];
        for (;;) {
          const byte = phase(8, lines, from);
          if (!byte) break;
          s.put(byte.start, byte.end, "data", hex(byte.value, 2));
          bytes.push(byte.value);
        }
        return bytes;
      };

      let command = null;
      let address = null;
      let bytes = [];
      if (o.frame === "data only") {
        bytes = data(o.dataLines, o.singleData.startsWith("IO1") ? "in" : "out");
      } else {
        let addressLines;
        let addressBytes = o.addressBytes;
        let modeLines;
        let modeBytes;
        let dummy;
        let dataLines;
        let from;
        if (o.frame === "fixed phases") {
          if (o.commandLines > 0) {
            const read = phase(o.commandBits, o.commandLines);
            if (!read) {
              short("command");
              continue;
            }
            command = read.value;
            s.put(read.start, read.end, "command", hex(command, o.commandBits / 4));
          }
          addressLines = o.addressLines;
          modeLines = o.modeLines;
          modeBytes = o.modeBytes;
          dummy = Math.max(0, o.dummyCycles);
          dataLines = o.dataLines;
          from = o.singleData.startsWith("IO1") ? "in" : "out";
        } else {
          const read = phase(8, qpi ? 4 : 1);
          if (!read) {
            short("command");
            continue;
          }
          command = read.value;
          const known = COMMANDS[command];
          s.put(read.start, read.end, "command", `${hex(command, 2)} ${known ? known[0] : "?"}`);
          // An unknown command: what follows is shown as data.
          const [, a = 0, d = qpi ? 4 : 1, dummyClocks = 0, mode = 0, direction = "in", bytesSaid] = known ?? [];
          addressLines = qpi ? 4 : a;
          addressBytes = a === 0 ? 0 : (bytesSaid ?? o.addressBytes);
          modeLines = qpi ? 4 : a;
          modeBytes = mode;
          dummy = o.dummyCycles >= 0 && (dummyClocks > 0 || mode > 0) ? o.dummyCycles : dummyClocks;
          dataLines = qpi && d > 0 ? 4 : d;
          from = direction ?? "in";
        }
        if (dtr) doubleFrom();
        if (addressBytes > 0) {
          const read = phase(addressBytes * 8, addressLines);
          if (!read) {
            short("address");
            continue;
          }
          address = read.value;
          s.put(read.start, read.end, "address", hex(address, addressBytes * 2));
        }
        if (modeBytes > 0) {
          const read = phase(modeBytes * 8, modeLines);
          if (!read) {
            short("mode bits");
            continue;
          }
          s.put(read.start, read.end, "mode", `M ${hex(read.value, modeBytes * 2)}`);
        }
        if (dummy > 0) {
          // Dummy clocks are counted in clocks: two edges each with DTR.
          let first = null;
          let last = null;
          for (let index = 0; index < dummy * (both ? 2 : 1); index++) {
            const edge = nextEdge();
            if (!edge) break;
            first ??= edge.at;
            last = edge.at;
          }
          if (first === null) {
            short("dummy clocks");
            continue;
          }
          s.put(first, last + 1, "dummy", `${dummy} dummy`);
        }
        if (dataLines > 0) bytes = data(dataLines, from);
      }
      s.out(selectedAt, end, { command, address, data: bytes });
    }
  },
};
