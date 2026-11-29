// USB Power Delivery on a CC line: BMC bits at about 300 kbit/s, the
// preamble, SOP, SOP', SOP'' and hard and cable resets, 4b5b symbols, and each
// message: its header, its data objects (source and sink capabilities with
// each PDO's voltage and current, requests, and the rest by name) and its
// CRC-32 checked. The bit rate is followed from the preamble. Written as any
// decoder in your decoders folder is.

/** 4b5b, indexed by the five bits with the first one sent as bit 0: a nibble, or a K-code. */
const SYMBOLS = [
  "E", "E", "E", "E", "E", "E", "Sync-3", "RST-1", "E", 1, 4, 5, "E", "EOP", 6, 7,
  "E", "Sync-2", 8, 9, 2, 3, 10, 11, "Sync-1", "RST-2", 12, 13, 14, 15, 0, "E",
];
const ORDERED = {
  "Sync-1,Sync-1,Sync-1,Sync-2": "SOP",
  "Sync-1,Sync-1,Sync-3,Sync-3": "SOP'",
  "Sync-1,Sync-3,Sync-1,Sync-3": "SOP''",
  "RST-1,RST-1,RST-1,RST-2": "Hard Reset",
  "RST-1,Sync-1,RST-1,Sync-3": "Cable Reset",
};
const CONTROL = [
  "Reserved", "GoodCRC", "GotoMin", "Accept", "Reject", "Ping", "PS_RDY", "Get_Source_Cap", "Get_Sink_Cap", "DR_Swap", "PR_Swap", "VCONN_Swap",
  "Wait", "Soft_Reset", "Data_Reset", "Data_Reset_Complete", "Not_Supported", "Get_Source_Cap_Extended", "Get_Status", "FR_Swap",
  "Get_PPS_Status", "Get_Country_Codes", "Get_Sink_Cap_Extended", "Get_Source_Info", "Get_Revision",
];
const DATA = {
  1: "Source_Capabilities", 2: "Request", 3: "BIST", 4: "Sink_Capabilities", 5: "Battery_Status", 6: "Alert", 7: "Get_Country_Info",
  8: "Enter_USB", 9: "EPR_Request", 10: "EPR_Mode", 11: "Source_Info", 12: "Revision", 15: "Vendor_Defined",
};

const hex = (value, digits = 8) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;
const volts = (value) => `${Number(value.toFixed(2))} V`;
const amps = (value) => `${Number(value.toFixed(2))} A`;

/** The CRC-32 of Ethernet over bytes, as USB PD uses it. */
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return ~crc >>> 0;
}

/** What a power data object says. */
function pdoText(pdo, sink) {
  const kind = pdo >>> 30;
  if (kind === 0) {
    const voltage = ((pdo >>> 10) & 0x3ff) * 0.05;
    const current = (pdo & 0x3ff) * 0.01;
    return `Fixed ${volts(voltage)} ${amps(current)}${!sink && pdo & 0x20000000 ? ", dual role" : ""}`;
  }
  if (kind === 1) return `Battery ${volts(((pdo >>> 10) & 0x3ff) * 0.05)} to ${volts(((pdo >>> 20) & 0x3ff) * 0.05)}, ${((pdo & 0x3ff) * 0.25).toFixed(2)} W`;
  if (kind === 2) return `Variable ${volts(((pdo >>> 10) & 0x3ff) * 0.05)} to ${volts(((pdo >>> 20) & 0x3ff) * 0.05)}, ${amps((pdo & 0x3ff) * 0.01)}`;
  if (((pdo >>> 28) & 3) === 0) return `PPS ${volts(((pdo >>> 8) & 0xff) * 0.1)} to ${volts(((pdo >>> 17) & 0xff) * 0.1)}, ${amps((pdo & 0x7f) * 0.05)}`;
  return `APDO ${hex(pdo)}`;
}

export default {
  id: "usb-pd",
  name: "USB Power Delivery",
  version: "1.0.0",
  signima: "1.0.0",
  description: "USB PD on a CC line: BMC, SOP, messages, capabilities with each PDO, requests and the CRC-32",
  channels: [{ id: "cc", name: "CC" }],
  options: {},
  rows: { messages: "Messages", objects: "Data objects", symbols: "Symbols", errors: "Errors" },

  *decode(s) {
    const nominal = s.samplerate / 300000;
    if (!(nominal >= 4)) throw new Error(`${s.samplerate} samples a second is too few for USB PD's 300 kbit/s: 1.2 MHz or more`);

    let ui = nominal;
    let previous = null;
    let half = null;
    let bits = [];
    let message = null;

    const reset = () => {
      bits = [];
      half = null;
      message = null;
      ui = nominal;
    };

    /** A symbol from five bits, the first sent as bit 0. */
    const symbolAt = (from) => SYMBOLS[bits.slice(from, from + 5).reduce((sum, item, index) => sum | (item.bit << index), 0)];

    const finish = (end) => {
      const nibbles = message.nibbles;
      const bytes = [];
      for (let at = 0; at + 1 < nibbles.length; at += 2) bytes.push({ value: nibbles[at].value | (nibbles[at + 1].value << 4), start: nibbles[at].start, end: nibbles[at + 1].end });
      if (bytes.length < 6) {
        s.put(message.start, end, "errors", `${message.kind} with ${bytes.length} bytes: too short for a header and a CRC`);
        return;
      }
      const header = bytes[0].value | (bytes[1].value << 8);
      const count = (header >> 12) & 7;
      const type = header & 0x1f;
      const extended = (header & 0x8000) !== 0;
      const objects = [];
      for (let index = 0; index < count && 2 + index * 4 + 3 < bytes.length; index++) {
        const at = 2 + index * 4;
        objects.push({ value: (bytes[at].value | (bytes[at + 1].value << 8) | (bytes[at + 2].value << 16) | (bytes[at + 3].value << 24)) >>> 0, start: bytes[at].start, end: bytes[at + 3].end });
      }
      const crcAt = 2 + count * 4;
      const payload = bytes.slice(0, crcAt).map((byte) => byte.value);
      const sent = bytes.slice(crcAt, crcAt + 4);
      const crc = sent.length === 4 ? (sent[0].value | (sent[1].value << 8) | (sent[2].value << 16) | (sent[3].value << 24)) >>> 0 : null;
      const name = extended ? `Extended ${type}` : count === 0 ? CONTROL[type] ?? `Control ${type}` : DATA[type] ?? `Data ${type}`;
      const sop = message.kind === "SOP";
      const roles = sop ? `${header & 0x100 ? "Source" : "Sink"}, ${header & 0x20 ? "DFP" : "UFP"}` : header & 0x100 ? "Cable plug" : "Port";
      const revision = ["1.0", "2.0", "3.x", "?"][(header >> 6) & 3];
      const id = (header >> 9) & 7;
      s.put(message.start, end, "messages", `${message.kind} ${name}: ${roles}, PD ${revision}, ID ${id}`);
      const sink = type === 4;
      objects.forEach((object, index) => {
        let text = hex(object.value);
        if (!extended && (type === 1 || type === 4)) text = `PDO ${index + 1}: ${pdoText(object.value, sink)}`;
        else if (!extended && type === 2) {
          const position = (object.value >>> 28) & 0xf;
          text = `Request PDO ${position}: ${amps(((object.value >>> 10) & 0x3ff) * 0.01)} operating, ${amps((object.value & 0x3ff) * 0.01)} max`;
        } else if (!extended && type === 15) text = `VDM ${hex(object.value)}${index === 0 ? `: SVID ${hex(object.value >>> 16, 4)}, ${object.value & 0x8000 ? "structured" : "unstructured"}` : ""}`;
        s.put(object.start, object.end, "objects", text);
      });
      if (crc === null) s.put(message.start, end, "errors", "no CRC-32 before EOP");
      else if (crc !== crc32(payload)) s.put(sent[0].start, sent[3].end, "errors", `CRC-32 ${hex(crc)}, not ${hex(crc32(payload))}`);
      s.out(message.start, end, { sop: message.kind, type: name, header, objects: objects.map((object) => object.value), crcOk: crc === crc32(payload) });
    };

    /** After each bit: find the ordered set that starts a message, then read its symbols until EOP. */
    const onBit = () => {
      if (!message) {
        if (bits.length < 20) return;
        const from = bits.length - 20;
        const names = [0, 5, 10, 15].map((offset) => symbolAt(from + offset));
        const kind = ORDERED[names.join(",")];
        if (!kind) return;
        const start = bits[from].start;
        const end = bits[bits.length - 1].end;
        s.put(start, end, "symbols", kind);
        if (kind === "Hard Reset" || kind === "Cable Reset") {
          s.put(start, end, "messages", kind);
          s.out(start, end, { sop: kind });
          bits = [];
          return;
        }
        message = { kind, start, nibbles: [], from: bits.length };
        return;
      }
      if (bits.length - message.from < 5) return;
      const symbol = symbolAt(message.from);
      const start = bits[message.from].start;
      const end = bits[message.from + 4].end;
      message.from += 5;
      if (symbol === "EOP") {
        s.put(start, end, "symbols", "EOP");
        finish(end);
        message = null;
        bits = [];
        return;
      }
      if (typeof symbol !== "number") {
        s.put(start, end, "errors", `symbol ${symbol === "E" ? "not in 4b5b" : symbol} inside a message`);
        message = null;
        bits = [];
        return;
      }
      message.nibbles.push({ value: symbol, start, end });
    };

    for (;;) {
      const { at } = yield { cc: "edge" };
      if (previous === null || at - previous > 4 * nominal) {
        // Activity after idle: a new preamble.
        reset();
        previous = at;
        continue;
      }
      const interval = at - previous;
      if (interval < 0.75 * ui) {
        // Half a bit: a 1 is two of them.
        if (half === null) half = previous;
        else {
          bits.push({ bit: 1, start: half, end: at });
          ui = 0.9 * ui + 0.1 * (at - half);
          half = null;
          onBit();
        }
      } else {
        if (half !== null) {
          s.put(half, at, "errors", "half a bit, then a whole one");
          half = null;
        }
        bits.push({ bit: 0, start: previous, end: at });
        ui = 0.9 * ui + 0.1 * interval;
        onBit();
      }
      previous = at;
    }
  },
};
