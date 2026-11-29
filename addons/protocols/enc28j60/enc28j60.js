// Microchip's ENC28J60 Ethernet controller on top of SPI (mode 0, MSB first,
// 8-bit words, CS connected): its opcodes, the control registers in the bank
// ECON1 selects, MAC and MII registers read past their dummy byte, PHY
// registers written and read through MIREGADR, and the buffer memory read and
// written, with each Ethernet frame's addresses and type. Written as any
// decoder in your decoders folder is.

const COMMON = { 0x1b: "EIE", 0x1c: "EIR", 0x1d: "ESTAT", 0x1e: "ECON2", 0x1f: "ECON1" };

const BANKS = [
  {
    0x00: "ERDPTL", 0x01: "ERDPTH", 0x02: "EWRPTL", 0x03: "EWRPTH", 0x04: "ETXSTL", 0x05: "ETXSTH", 0x06: "ETXNDL", 0x07: "ETXNDH",
    0x08: "ERXSTL", 0x09: "ERXSTH", 0x0a: "ERXNDL", 0x0b: "ERXNDH", 0x0c: "ERXRDPTL", 0x0d: "ERXRDPTH", 0x0e: "ERXWRPTL", 0x0f: "ERXWRPTH",
    0x10: "EDMASTL", 0x11: "EDMASTH", 0x12: "EDMANDL", 0x13: "EDMANDH", 0x14: "EDMADSTL", 0x15: "EDMADSTH", 0x16: "EDMACSL", 0x17: "EDMACSH",
  },
  {
    0x00: "EHT0", 0x01: "EHT1", 0x02: "EHT2", 0x03: "EHT3", 0x04: "EHT4", 0x05: "EHT5", 0x06: "EHT6", 0x07: "EHT7",
    0x08: "EPMM0", 0x09: "EPMM1", 0x0a: "EPMM2", 0x0b: "EPMM3", 0x0c: "EPMM4", 0x0d: "EPMM5", 0x0e: "EPMM6", 0x0f: "EPMM7",
    0x10: "EPMCSL", 0x11: "EPMCSH", 0x14: "EPMOL", 0x15: "EPMOH", 0x18: "ERXFCON", 0x19: "EPKTCNT",
  },
  {
    0x00: "MACON1", 0x02: "MACON3", 0x03: "MACON4", 0x04: "MABBIPG", 0x06: "MAIPGL", 0x07: "MAIPGH", 0x08: "MACLCON1", 0x09: "MACLCON2",
    0x0a: "MAMXFLL", 0x0b: "MAMXFLH", 0x12: "MICMD", 0x14: "MIREGADR", 0x16: "MIWRL", 0x17: "MIWRH", 0x18: "MIRDL", 0x19: "MIRDH",
  },
  {
    0x00: "MAADR5", 0x01: "MAADR6", 0x02: "MAADR3", 0x03: "MAADR4", 0x04: "MAADR1", 0x05: "MAADR2", 0x06: "EBSTSD", 0x07: "EBSTCON",
    0x08: "EBSTCSL", 0x09: "EBSTCSH", 0x0a: "MISTAT", 0x12: "EREVID", 0x15: "ECOCON", 0x17: "EFLOCON", 0x18: "EPAUSL", 0x19: "EPAUSH",
  },
];

const PHY = { 0x00: "PHCON1", 0x01: "PHSTAT1", 0x02: "PHID1", 0x03: "PHID2", 0x10: "PHCON2", 0x11: "PHSTAT2", 0x12: "PHIE", 0x13: "PHIR", 0x14: "PHLCON" };
const TYPES = { 0x0800: "IPv4", 0x0806: "ARP", 0x86dd: "IPv6", 0x8100: "VLAN", 0x88cc: "LLDP" };

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
const mac = (bytes) => bytes.map((byte) => byte.toString(16).padStart(2, "0")).join(":");

export default {
  id: "enc28j60",
  name: "ENC28J60",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Microchip ENC28J60 Ethernet controller on SPI: opcodes, banked registers, PHY registers and frames",
  on: "spi",
  group: "device",
  options: {},
  rows: { commands: "Opcodes", registers: "Registers", buffer: "Buffer", errors: "Errors" },

  decode(s) {
    let bank = 0;
    let miRegister = null;
    let miWriteLow = null;
    let miReadLow = null;

    const nameOf = (address) => COMMON[address] ?? BANKS[bank][address] ?? `bank ${bank} register ${hex(address)}`;
    /** MAC and MII registers send a dummy byte before their value. */
    const dummyFirst = (address) => !COMMON[address] && (bank === 2 || (bank === 3 && (address <= 0x05 || address === 0x0a)));

    const meaning = (address, value) => {
      const name = nameOf(address);
      if (name === "ECON1") return `bank ${value & 3}${value & 0x08 ? ", TXRTS" : ""}${value & 0x04 ? ", RXEN" : ""}${value & 0x80 ? ", TXRST" : ""}${value & 0x40 ? ", RXRST" : ""}`;
      if (name === "ESTAT") return [value & 1 ? "clock ready" : "clock not ready", value & 0x40 ? "TX aborted" : "", value & 2 ? "TX error" : ""].filter(Boolean).join(", ");
      if (name === "EIR") return ["RXERIF", "TXERIF", "", "TXIF", "LINKIF", "DMAIF", "PKTIF"].filter((bit, at) => bit && value & (1 << at)).join(" ") || "none";
      if (name === "EREVID") return `revision ${value}`;
      if (name === "EPKTCNT") return `${value} packets waiting`;
      if (name === "MICMD") return value & 1 ? "MIIRD: read PHY" : "MII read off";
      if (name === "MIREGADR") return PHY[value & 0x1f] ?? `PHY ${hex(value)}`;
      return "";
    };

    const learn = (address, value) => {
      const name = nameOf(address);
      if (name === "ECON1") bank = value & 3;
      if (name === "MIREGADR") miRegister = value & 0x1f;
      if (name === "MIWRL") miWriteLow = value;
      if (name === "MIRDL") miReadLow = value;
    };

    /** A PHY register written or read through MIWRL/MIWRH or MIRDL/MIRDH. */
    const phy = (word, address, value) => {
      const name = nameOf(address);
      const phyName = miRegister === null ? "PHY register" : PHY[miRegister] ?? `PHY ${hex(miRegister)}`;
      if (name === "MIWRH" && miWriteLow !== null) s.put(word.start, word.end, "registers", `${phyName} ← ${hex((value << 8) | miWriteLow, 4)}`);
      if (name === "MIRDH" && miReadLow !== null) s.put(word.start, word.end, "registers", `${phyName} = ${hex((value << 8) | miReadLow, 4)}`);
    };

    /** The Ethernet frame in bytes written to or read from the buffer, past `skip` bytes before it. */
    const frame = (bytes, words, skip) => {
      if (bytes.length < skip + 14) return;
      const dst = bytes.slice(skip, skip + 6);
      const src = bytes.slice(skip + 6, skip + 12);
      const type = (bytes[skip + 12] << 8) | bytes[skip + 13];
      const kind = TYPES[type] ?? (type <= 1500 ? `802.3 length ${type}` : hex(type, 4));
      s.put(words[skip].start, words[skip + 13].end, "buffer", `Ethernet: ${mac(src)} → ${mac(dst)}, ${kind}`);
    };

    const transaction = (words) => {
      const first = words[0];
      const last = words[words.length - 1];
      const opcode = first.mosi >> 5;
      const address = first.mosi & 0x1f;
      if (first.mosi === 0xff) {
        s.put(first.start, last.end, "commands", "SRC: system reset");
        bank = 0;
        return;
      }
      if (opcode === 0) {
        const dummy = dummyFirst(address) ? 1 : 0;
        const word = words[1 + dummy];
        s.put(first.start, last.end, "commands", `RCR ${nameOf(address)}`);
        if (!word) {
          s.put(first.start, last.end, "errors", `RCR ${nameOf(address)} with no value${dummy ? " past its dummy byte" : ""}`);
          return;
        }
        const said = meaning(address, word.miso);
        s.put(word.start, word.end, "registers", `${nameOf(address)} = ${hex(word.miso)}${said ? `: ${said}` : ""}`);
        phy(word, address, word.miso);
        learn(address, word.miso);
        s.out(first.start, last.end, { opcode: "RCR", register: nameOf(address), value: word.miso });
        return;
      }
      if (opcode === 2 || opcode === 4 || opcode === 5) {
        const verb = { 2: "WCR", 4: "BFS", 5: "BFC" }[opcode];
        const word = words[1];
        s.put(first.start, last.end, "commands", `${verb} ${nameOf(address)}`);
        if (!word) {
          s.put(first.start, last.end, "errors", `${verb} with no value`);
          return;
        }
        const arrow = opcode === 2 ? "←" : opcode === 4 ? "bits set:" : "bits cleared:";
        const said = opcode === 2 ? meaning(address, word.mosi) : "";
        s.put(word.start, word.end, "registers", `${nameOf(address)} ${arrow} ${hex(word.mosi)}${said ? `: ${said}` : ""}`);
        if (nameOf(address) === "ECON1") {
          if (opcode === 2) bank = word.mosi & 3;
          if (opcode === 4) bank |= word.mosi & 3;
          if (opcode === 5) bank &= ~word.mosi & 3;
        } else if (opcode === 2) {
          phy(word, address, word.mosi);
          learn(address, word.mosi);
        }
        s.out(first.start, last.end, { opcode: verb, register: nameOf(address), value: word.mosi });
        return;
      }
      if (first.mosi === 0x3a || first.mosi === 0x7a) {
        const read = first.mosi === 0x3a;
        const rest = words.slice(1);
        const bytes = rest.map((word) => (read ? word.miso : word.mosi));
        s.put(first.start, last.end, "commands", `${read ? "RBM" : "WBM"}: ${bytes.length} bytes`);
        if (read && bytes.length === 6) {
          // The receive header: the next packet's pointer and the status vector.
          const next = bytes[0] | (bytes[1] << 8);
          const length = bytes[2] | (bytes[3] << 8);
          const ok = (bytes[4] & 0x80) !== 0;
          s.put(rest[0].start, rest[5].end, "buffer", `next packet at ${hex(next, 4)}, ${length} bytes, ${ok ? "received OK" : "received with an error"}`);
          if (!ok) s.put(rest[0].start, rest[5].end, "errors", "the packet was received with an error");
        } else {
          // A transmit packet starts with its control byte.
          frame(bytes, rest, read ? 0 : 1);
        }
        s.out(first.start, last.end, { opcode: read ? "RBM" : "WBM", data: bytes });
        return;
      }
      s.put(first.start, first.end, "commands", `${hex(first.mosi)}?`);
      s.put(first.start, first.end, "errors", `${hex(first.mosi)} is no ENC28J60 opcode`);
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
