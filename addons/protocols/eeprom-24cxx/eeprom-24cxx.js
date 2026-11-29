// I2C EEPROMs, the 24 series: 24C01 to 24C512 and 24CM01/02 from Microchip,
// ST, Atmel and the rest, on top of I2C. Each access as the chip sees it: a
// byte or page written at an address, a random read (the address written,
// then read from it), a read from where the last one ended, and the polling
// while a write cycle runs, when the chip does not answer. The address is one
// byte or two, as the option says or as a random read shows it. Written as any
// decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

/** I2C's values in transfers, start to stop: each a list of parts, a part an address and its bytes. */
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

export default {
  id: "eeprom-24cxx",
  name: "EEPROM 24Cxx",
  version: "1.0.0",
  signima: "1.0.0",
  description: "I2C EEPROMs, 24C01 to 24CM02: writes, random and current-address reads, and write-cycle polling",
  on: "i2c",
  group: "device",
  options: {
    address: { name: "I2C address", default: "auto", values: ["auto", "0x50", "0x51", "0x52", "0x53", "0x54", "0x55", "0x56", "0x57"] },
    width: { name: "Address bytes", default: "auto", values: ["auto", "1", "2"] },
  },
  rows: { operations: "Operations", data: "Data", errors: "Errors" },

  decode(s) {
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    // Two address bytes, as on 24C32 and up, until a random read shows one.
    let width = s.options.width === "auto" ? 2 : Number(s.options.width);
    const fixedWidth = s.options.width !== "auto";
    const all = transfers(s.input);
    if (!fixedWidth) {
      // A random read writes only the address, then reads with a repeated start: its length is the width.
      for (const parts of all) {
        if (parts.length >= 2 && !parts[0].read && parts[1].read && (parts[0].bytes.length === 1 || parts[0].bytes.length === 2)) {
          width = parts[0].bytes.length;
          break;
        }
      }
    }
    // Where the chip's address counter is, per chip.
    const pointer = new Map();
    const say = (start, end, text) => s.put(start, end, "operations", text);
    const show = (bytes) => bytes.forEach((byte) => s.put(byte.start, byte.end, "data", hex(byte.value)));
    const where = (value) => hex(value, width * 2);

    for (const parts of all) {
      const chip = parts[0].address;
      const isEeprom = wanted === null ? chip >= 0x50 && chip <= 0x57 : chip === wanted;
      if (!isEeprom) continue;
      const first = parts[0];
      const last = parts[parts.length - 1];
      if (!first.ack) {
        say(first.start, first.end, "No answer: busy with a write cycle");
        continue;
      }
      if (!first.read) {
        const addressBytes = first.bytes.slice(0, width);
        const memory = addressBytes.reduce((sum, byte) => sum * 256 + byte.value, 0);
        const data = first.bytes.slice(width);
        if (addressBytes.length < width) {
          say(first.start, first.end, "Write with no address");
          s.put(first.start, first.end, "errors", `${addressBytes.length} of ${width} address bytes`);
          continue;
        }
        const read = parts[1];
        if (data.length === 0 && read && read.read) {
          // A random read.
          const bytes = read.bytes;
          say(first.start, last.end, `Read ${bytes.length} byte${bytes.length === 1 ? "" : "s"} from ${where(memory)}`);
          show(bytes);
          pointer.set(chip, memory + bytes.length);
          s.out(first.start, last.end, { read: true, address: memory, data: bytes.map((byte) => byte.value) });
          continue;
        }
        if (data.length === 0) {
          say(first.start, first.end, `Set address ${where(memory)}`);
          pointer.set(chip, memory);
          continue;
        }
        say(first.start, first.end, `Write ${data.length} byte${data.length === 1 ? "" : "s"} at ${where(memory)}`);
        show(data);
        const nacked = data.find((byte) => !byte.ack);
        if (nacked) s.put(nacked.start, nacked.end, "errors", "the chip did not take this byte: write-protected, or past its page");
        pointer.set(chip, memory + data.length);
        s.out(first.start, first.end, { read: false, address: memory, data: data.map((byte) => byte.value) });
        continue;
      }
      // A read with no address written first: from where the counter is.
      const known = pointer.get(chip);
      say(first.start, first.end, `Read ${first.bytes.length} byte${first.bytes.length === 1 ? "" : "s"} from ${known === undefined ? "the current address" : where(known)}`);
      show(first.bytes);
      if (known !== undefined) pointer.set(chip, known + first.bytes.length);
      s.out(first.start, first.end, { read: true, address: known ?? null, data: first.bytes.map((byte) => byte.value) });
    }
  },
};
