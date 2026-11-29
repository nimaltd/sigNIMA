// Microchip's MCP2515 CAN controller (and the MCP25625) on top of SPI (mode 0,
// MSB first, 8-bit words, CS connected): its instructions, the registers read,
// written and bit-modified with names and what they say, and the CAN frames
// in its transmit and receive buffers: ID, standard or extended, RTR and data.
// Written as any decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const NAMES = {
  0x0c: "BFPCTRL",
  0x0d: "TXRTSCTRL",
  0x1c: "TEC",
  0x1d: "REC",
  0x28: "CNF3",
  0x29: "CNF2",
  0x2a: "CNF1",
  0x2b: "CANINTE",
  0x2c: "CANINTF",
  0x2d: "EFLG",
};
const BUFFER_FIELDS = ["CTRL", "SIDH", "SIDL", "EID8", "EID0", "DLC", "D0", "D1", "D2", "D3", "D4", "D5", "D6", "D7"];
const MODES = ["normal", "sleep", "loopback", "listen-only", "configuration"];
const INTERRUPTS = ["RX0IF", "RX1IF", "TX0IF", "TX1IF", "TX2IF", "ERRIF", "WAKIF", "MERRF"];

/** A register's name by its address. */
function nameOf(address) {
  const column = address & 15;
  const row = address >> 4;
  if (column === 0x0e) return "CANSTAT";
  if (column === 0x0f) return "CANCTRL";
  if (NAMES[address]) return NAMES[address];
  if (row <= 1 && column < 12) {
    const filter = row * 3 + Math.floor(column / 4);
    return `RXF${filter}${["SIDH", "SIDL", "EID8", "EID0"][column % 4]}`;
  }
  if (row === 2 && column < 8) return `RXM${column >> 2}${["SIDH", "SIDL", "EID8", "EID0"][column % 4]}`;
  if (row >= 3 && row <= 5) return `TXB${row - 3}${BUFFER_FIELDS[column]}`;
  if (row >= 6 && row <= 7) return `RXB${row - 6}${BUFFER_FIELDS[column]}`;
  return `register ${hex(address)}`;
}

/** What a register's value says, where it says more than its bits. */
function meaning(address, value) {
  const name = nameOf(address);
  if (name === "CANCTRL") {
    const parts = [`request ${MODES[value >> 5] ?? `mode ${value >> 5}`}`];
    if (value & 0x10) parts.push("abort all");
    if (value & 0x08) parts.push("one-shot");
    if (value & 0x04) parts.push(`CLKOUT /${2 ** (value & 3)}`);
    return parts.join(", ");
  }
  if (name === "CANSTAT") return `${MODES[value >> 5] ?? `mode ${value >> 5}`} mode`;
  if (name === "CANINTF" || name === "CANINTE") {
    const set = INTERRUPTS.filter((_, bit) => value & (1 << bit));
    return set.length ? set.join(" ") : "none";
  }
  if (name === "EFLG") {
    const flags = ["EWARN", "RXWAR", "TXWAR", "RXEP", "TXEP", "TXBO", "RX0OVR", "RX1OVR"].filter((_, bit) => value & (1 << bit));
    return flags.length ? flags.join(" ") : "no errors";
  }
  if (name === "CNF1") return `SJW ${(value >> 6) + 1} TQ, BRP ${value & 0x3f}`;
  if (/^TXB\dCTRL$/.test(name)) {
    const parts = [value & 0x08 ? "TXREQ" : "", value & 0x40 ? "ABTF" : "", value & 0x20 ? "MLOA" : "", value & 0x10 ? "TXERR" : ""].filter(Boolean);
    parts.push(`priority ${value & 3}`);
    return parts.join(", ");
  }
  if (/^TXB\dDLC$|^RXB\dDLC$/.test(name)) return `${value & 0x40 ? "RTR, " : ""}${value & 15} bytes`;
  return "";
}

export default {
  id: "mcp2515",
  name: "MCP2515",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Microchip MCP2515 CAN controller on SPI: instructions, registers and CAN frames",
  on: "spi",
  group: "device",
  options: {},
  rows: { commands: "Instructions", registers: "Registers", frames: "Frames", errors: "Errors" },

  decode(s) {
    // What the registers hold, as far as the capture has seen them.
    const memory = new Array(128).fill(null);

    /** The frame in a buffer, once its ID, DLC and data have been seen. */
    const frameIn = (base) => {
      const at = (offset) => memory[base + offset];
      if (at(1) === null || at(2) === null || at(5) === null) return null;
      const sidl = at(2);
      const extended = (sidl & 0x08) !== 0;
      const standard = (at(1) << 3) | (sidl >> 5);
      const id = extended ? standard * 2 ** 18 + ((sidl & 3) << 16) + ((at(3) ?? 0) << 8) + (at(4) ?? 0) : standard;
      // A received standard frame says RTR in SIDL's SRR bit; every other frame in DLC's RTR bit.
      const rtr = base >= 0x60 && !extended ? (sidl & 0x10) !== 0 : (at(5) & 0x40) !== 0;
      const length = Math.min(8, at(5) & 15);
      const data = [];
      for (let index = 0; index < length; index++) data.push(at(6 + index) ?? 0);
      return { id, extended, rtr, data };
    };

    /** Shows the frame in a buffer, when what was touched reaches its data. */
    const showFrame = (start, end, base, touchedTo) => {
      if (touchedTo < base + 5) return;
      const frame = frameIn(base);
      if (!frame) return;
      const buffer = base >= 0x60 ? `RX buffer ${(base - 0x60) >> 4}` : `TX buffer ${(base - 0x30) >> 4}`;
      const data = frame.rtr ? "remote" : frame.data.map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ") || "no data";
      s.put(start, end, "frames", `${buffer}: ID ${hex(frame.id, frame.extended ? 8 : 3)}${frame.extended ? " (ext)" : ""}, ${frame.rtr ? "RTR" : `${frame.data.length} bytes`}: ${data}`);
      s.out(start, end, { kind: "frame", buffer, ...frame });
    };

    /** Registers read or written in one go, from `address`, one value a word. */
    const registers = (words, address, line, write) => {
      words.forEach((word, index) => {
        const register = (address + index) & 0x7f;
        const value = word[line];
        memory[register] = value;
        const said = meaning(register, value);
        s.put(word.start, word.end, "registers", `${nameOf(register)} ${write ? "←" : "="} ${hex(value)}${said ? `: ${said}` : ""}`);
      });
      if (words.length === 0) return;
      const last = (address + words.length - 1) & 0x7f;
      for (const base of [0x30, 0x40, 0x50, 0x60, 0x70]) {
        if (address <= base + 13 && last >= base + 1) showFrame(words[0].start, words[words.length - 1].end, base, last);
      }
    };

    const transaction = (words) => {
      const first = words[0];
      const last = words[words.length - 1];
      const instruction = first.mosi;
      const say = (text) => s.put(first.start, last.end, "commands", text);
      if (instruction === 0xc0) return say("RESET");
      if (instruction === 0x03 || instruction === 0x02) {
        if (words.length < 2) return say(instruction === 3 ? "READ with no address" : "WRITE with no address");
        const address = words[1].mosi & 0x7f;
        const count = words.length - 2;
        say(`${instruction === 3 ? "READ" : "WRITE"} ${nameOf(address)}${count > 1 ? ` to ${nameOf((address + count - 1) & 0x7f)}` : ""}`);
        return registers(words.slice(2), address, instruction === 3 ? "miso" : "mosi", instruction === 2);
      }
      if ((instruction & 0xf9) === 0x90) {
        // READ RX BUFFER: buffer n from its SIDH, or from D0.
        const buffer = (instruction >> 2) & 1;
        const address = 0x61 + buffer * 0x10 + (instruction & 2 ? 5 : 0);
        say(`READ RX BUFFER ${buffer}${instruction & 2 ? " data" : ""}`);
        return registers(words.slice(1), address, "miso", false);
      }
      if ((instruction & 0xf8) === 0x40 && (instruction & 7) <= 5) {
        const buffer = (instruction & 7) >> 1;
        const address = 0x31 + buffer * 0x10 + (instruction & 1 ? 5 : 0);
        say(`LOAD TX BUFFER ${buffer}${instruction & 1 ? " data" : ""}`);
        return registers(words.slice(1), address, "mosi", true);
      }
      if ((instruction & 0xf8) === 0x80) {
        const buffers = [0, 1, 2].filter((buffer) => instruction & (1 << buffer));
        return say(`RTS ${buffers.length ? `TX buffer ${buffers.join(", ")}` : "none"}`);
      }
      if (instruction === 0xa0) {
        say("READ STATUS");
        const value = words[1]?.miso;
        if (value !== undefined) {
          const bits = ["RX0IF", "RX1IF", "TXREQ0", "TX0IF", "TXREQ1", "TX1IF", "TXREQ2", "TX2IF"].filter((_, bit) => value & (1 << bit));
          s.put(words[1].start, words[1].end, "registers", `status ${hex(value)}: ${bits.join(" ") || "none"}`);
        }
        return;
      }
      if (instruction === 0xb0) {
        say("RX STATUS");
        const value = words[1]?.miso;
        if (value !== undefined) {
          const which = ["no message", "message in RXB0", "message in RXB1", "messages in both"][value >> 6];
          const kind = ["standard data", "standard remote", "extended data", "extended remote"][(value >> 3) & 3];
          const filter = value & 7;
          s.put(words[1].start, words[1].end, "registers", `${which}, ${kind}, filter ${filter < 6 ? `RXF${filter}` : `RXF${filter - 6} rolled over to RXB1`}`);
        }
        return;
      }
      if (instruction === 0x05) {
        if (words.length < 4) return say("BIT MODIFY cut short");
        const address = words[1].mosi & 0x7f;
        const mask = words[2].mosi;
        const data = words[3].mosi;
        say(`BIT MODIFY ${nameOf(address)}`);
        if (memory[address] !== null) memory[address] = (memory[address] & ~mask) | (data & mask);
        s.put(words[2].start, words[3].end, "registers", `${nameOf(address)}: bits ${hex(mask)} ← ${hex(data & mask)}`);
        return;
      }
      say(`${hex(instruction)}?`);
      s.put(first.start, first.end, "errors", `${hex(instruction)} is no MCP2515 instruction`);
    };

    let words = [];
    for (const item of s.input) {
      const value = item.value;
      if (!value || typeof value !== "object") continue;
      if (value.release) {
        if (words.length) transaction(words);
        words = [];
      } else if (typeof value.mosi === "number" || typeof value.miso === "number") {
        words.push({ start: item.start, end: item.end, mosi: value.mosi ?? 0, miso: value.miso ?? 0 });
      }
    }
    if (words.length) transaction(words);
  },
};
