// SPI NOR flash, the 25 series: Winbond's W25Q, Macronix's MX25, GigaDevice's
// GD25, ISSI, Micron and the rest, on top of SPI (mode 0 or 3, MSB first, 8-bit
// words, CS connected). Each command with its address and data: reads, page
// programs, erases, the status registers with what their bits say, and the
// JEDEC ID with its maker and size. Dual and quad reads are named; their data
// is on more lines, which the QSPI decoder reads. Written as any decoder in
// your decoders folder is.

/** Each command: its name, the address bytes it takes (true: 3 or 4 as the chip is set), dummy bytes, and where its data is. */
const COMMANDS = {
  0x01: { name: "WRITE STATUS 1", data: "mosi", status: 1 },
  0x02: { name: "PAGE PROGRAM", address: true, data: "mosi" },
  0x03: { name: "READ", address: true, data: "miso" },
  0x04: { name: "WRITE DISABLE" },
  0x05: { name: "READ STATUS 1", data: "miso", status: 1 },
  0x06: { name: "WRITE ENABLE" },
  0x0b: { name: "FAST READ", address: true, dummy: 1, data: "miso" },
  0x0c: { name: "FAST READ (4-byte)", address: 4, dummy: 1, data: "miso" },
  0x11: { name: "WRITE STATUS 3", data: "mosi", status: 3 },
  0x12: { name: "PAGE PROGRAM (4-byte)", address: 4, data: "mosi" },
  0x13: { name: "READ (4-byte)", address: 4, data: "miso" },
  0x15: { name: "READ STATUS 3", data: "miso", status: 3 },
  0x20: { name: "SECTOR ERASE 4 KB", address: true },
  0x21: { name: "SECTOR ERASE 4 KB (4-byte)", address: 4 },
  0x31: { name: "WRITE STATUS 2", data: "mosi", status: 2 },
  0x32: { name: "QUAD PAGE PROGRAM", address: true, quad: true },
  0x35: { name: "READ STATUS 2", data: "miso", status: 2 },
  0x38: { name: "ENTER QPI" },
  0x3b: { name: "DUAL OUTPUT READ", address: true, quad: true },
  0x4b: { name: "READ UNIQUE ID", dummy: 4, data: "miso" },
  0x50: { name: "VOLATILE STATUS WRITE ENABLE" },
  0x52: { name: "BLOCK ERASE 32 KB", address: true },
  0x5a: { name: "READ SFDP", address: 3, dummy: 1, data: "miso" },
  0x60: { name: "CHIP ERASE" },
  0x66: { name: "ENABLE RESET" },
  0x6b: { name: "QUAD OUTPUT READ", address: true, quad: true },
  0x75: { name: "SUSPEND" },
  0x7a: { name: "RESUME" },
  0x90: { name: "MANUFACTURER / DEVICE ID", address: 3, data: "miso", id: "pair" },
  0x99: { name: "RESET" },
  0x9f: { name: "JEDEC ID", data: "miso", id: "jedec" },
  0xab: { name: "RELEASE POWER-DOWN / DEVICE ID", dummy: 3, data: "miso" },
  0xb7: { name: "ENTER 4-BYTE ADDRESS MODE" },
  0xb9: { name: "POWER DOWN" },
  0xbb: { name: "DUAL I/O READ", address: true, quad: true },
  0xc7: { name: "CHIP ERASE" },
  0xd8: { name: "BLOCK ERASE 64 KB", address: true },
  0xdc: { name: "BLOCK ERASE 64 KB (4-byte)", address: 4 },
  0xe9: { name: "EXIT 4-BYTE ADDRESS MODE" },
  0xeb: { name: "QUAD I/O READ", address: true, quad: true },
  0xff: { name: "EXIT QPI / CONTINUOUS READ" },
};

/** JEDEC manufacturer IDs. */
const MAKERS = {
  0x01: "Infineon (Spansion, Cypress)",
  0x0b: "XTX",
  0x1f: "Adesto (Atmel)",
  0x20: "Micron (ST)",
  0x5e: "Zbit",
  0x68: "Boya",
  0x85: "Puya",
  0x9d: "ISSI",
  0xa1: "Fudan",
  0xbf: "Microchip (SST)",
  0xc2: "Macronix",
  0xc8: "GigaDevice",
  0xef: "Winbond",
};

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

/** What a status register's bits say: register 1, 2 or 3, as Winbond's are. */
function statusText(register, value) {
  if (register === 1) {
    const bits = [value & 1 ? "BUSY" : "ready", value & 2 ? "WEL" : ""];
    const protect = (value >> 2) & 7;
    if (protect) bits.push(`BP ${protect}`);
    if (value & 0x20) bits.push("TB");
    if (value & 0x40) bits.push("SEC");
    if (value & 0x80) bits.push("SRP");
    return bits.filter(Boolean).join(", ");
  }
  if (register === 2) {
    const bits = [];
    if (value & 1) bits.push("SRL");
    if (value & 2) bits.push("QE");
    const lock = (value >> 3) & 7;
    if (lock) bits.push(`LB ${lock}`);
    if (value & 0x40) bits.push("CMP");
    if (value & 0x80) bits.push("SUS");
    return bits.join(", ") || "all clear";
  }
  const bits = [];
  if (value & 1) bits.push("ADS (4-byte)");
  if (value & 2) bits.push("ADP");
  if (value & 4) bits.push("WPS");
  bits.push(`drive ${[100, 75, 50, 25][(value >> 5) & 3]} %`);
  return bits.join(", ");
}

/** A size in the unit that reads best. */
function size(bytes) {
  return bytes >= 1024 * 1024 ? `${bytes / 1024 / 1024} MB` : `${bytes / 1024} KB`;
}

export default {
  id: "spi-flash",
  name: "SPI flash (25 series, W25Q)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SPI NOR flash: reads, programs, erases, status registers and the JEDEC ID",
  on: "spi",
  group: "device",
  options: {
    address: { name: "Address bytes", default: "auto", values: ["auto", "3", "4"] },
  },
  rows: { commands: "Commands", address: "Address", data: "Data", status: "Status", errors: "Errors" },

  decode(s) {
    let fourByte = s.options.address === "4";
    const fixed = s.options.address !== "auto";

    /** One selection of the chip: a command, then what it takes. */
    const transaction = (words) => {
      const first = words[0];
      const command = COMMANDS[first.mosi];
      if (!command) {
        s.put(first.start, first.end, "commands", `${hex(first.mosi)}?`);
        s.put(first.start, first.end, "errors", `${hex(first.mosi)} is not a command this decoder knows`);
        return;
      }
      if (first.mosi === 0xb7 && !fixed) fourByte = true;
      if (first.mosi === 0xe9 && !fixed) fourByte = false;
      const addressBytes = command.address === true ? (fourByte ? 4 : 3) : command.address ?? 0;
      let at = 1;
      let address = null;
      if (addressBytes) {
        const part = words.slice(at, at + addressBytes);
        if (part.length < addressBytes) {
          s.put(first.start, words[words.length - 1].end, "errors", `${command.name} with ${part.length} of its ${addressBytes} address bytes`);
          s.put(first.start, first.end, "commands", command.name);
          return;
        }
        address = part.reduce((sum, word) => sum * 256 + word.mosi, 0);
        s.put(part[0].start, part[part.length - 1].end, "address", hex(address, addressBytes * 2));
        at += addressBytes;
      }
      at += command.dummy ?? 0;
      const data = command.data ? words.slice(at).map((word) => ({ ...word, value: word[command.data] })) : [];
      const last = words[words.length - 1];
      for (const byte of data) s.put(byte.start, byte.end, "data", hex(byte.value));

      let summary = command.name;
      if (command.quad) summary += ": its data is on more lines, read with QSPI";
      else if (command.data && data.length && !command.status && !command.id) summary += `: ${data.length} byte${data.length === 1 ? "" : "s"}`;
      if (address !== null && !command.id) summary += ` ${command.data ? (command.data === "miso" ? "from" : "at") : "at"} ${hex(address, addressBytes * 2)}`;
      s.put(first.start, last.end, "commands", summary);

      if (command.status && data.length) {
        // A status register read again and again while it is busy: each byte is its value then.
        for (const byte of data) s.put(byte.start, byte.end, "status", `SR${command.status} ${hex(byte.value)}: ${statusText(command.status, byte.value)}`);
      }
      if (command.id === "jedec" && data.length >= 3) {
        const [maker, type, capacity] = data.map((byte) => byte.value);
        const bytes = capacity >= 0x10 && capacity <= 0x22 ? 2 ** capacity : null;
        s.put(data[0].start, data[2].end, "status", `${MAKERS[maker] ?? `maker ${hex(maker)}`}, type ${hex(type)}${bytes ? `, ${size(bytes)}` : `, capacity ${hex(capacity)}`}`);
      }
      if (command.id === "pair" && data.length >= 2) {
        s.put(data[0].start, data[1].end, "status", `${MAKERS[data[0].value] ?? `maker ${hex(data[0].value)}`}, device ${hex(data[1].value)}`);
      }
      if (command.name.startsWith("WRITE STATUS")) {
        // Some chips take status 2 after status 1 in one 0x01 command.
        data.forEach((byte, index) => {
          const register = command.status + index;
          if (register <= 3) s.put(byte.start, byte.end, "status", `SR${register} ← ${hex(byte.value)}: ${statusText(register, byte.value)}`);
        });
      }
      if (first.mosi === 0x02 || first.mosi === 0x12) {
        const page = address !== null ? address % 256 : 0;
        if (page + data.length > 256) s.put(first.start, last.end, "errors", `${data.length} bytes from ${page} in a page of 256: the end wraps to the page's start`);
      }
      s.out(first.start, last.end, { command: first.mosi, name: command.name, address, data: data.map((byte) => byte.value) });
    };

    let words = [];
    let wide = false;
    for (const item of s.input) {
      const value = item.value;
      if (!value || typeof value !== "object") continue;
      if (value.release) {
        if (words.length) transaction(words);
        words = [];
      } else if (typeof value.mosi === "number" || typeof value.miso === "number") {
        if ((value.mosi ?? 0) > 0xff || (value.miso ?? 0) > 0xff) wide = true;
        words.push({ start: item.start, end: item.end, mosi: value.mosi ?? 0, miso: value.miso ?? 0 });
      }
    }
    if (words.length) transaction(words);
    if (wide) s.put(0, 0, "errors", "SPI's words are wider than 8 bits: set its word size to 8");
  },
};
