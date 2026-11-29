// SD cards in SPI mode, on top of SPI (mode 0, MSB first, 8-bit words): each
// command with its argument and CRC7, the card's R1, R2, R3 or R7 response,
// data blocks read and written with their CRC16 checked, the card's answer to a
// write, and the CID and CSD with what they say. App commands (ACMD) follow a
// CMD55. The bytes are read as one stream, so a host that keeps the card
// selected across commands, or deselects it between bytes, reads the same.
// Written as any decoder in your decoders folder is.

const CMD = {
  0: "GO_IDLE_STATE",
  1: "SEND_OP_COND",
  6: "SWITCH_FUNC",
  8: "SEND_IF_COND",
  9: "SEND_CSD",
  10: "SEND_CID",
  12: "STOP_TRANSMISSION",
  13: "SEND_STATUS",
  16: "SET_BLOCKLEN",
  17: "READ_SINGLE_BLOCK",
  18: "READ_MULTIPLE_BLOCK",
  23: "SET_BLOCK_COUNT",
  24: "WRITE_BLOCK",
  25: "WRITE_MULTIPLE_BLOCK",
  27: "PROGRAM_CSD",
  28: "SET_WRITE_PROT",
  29: "CLR_WRITE_PROT",
  30: "SEND_WRITE_PROT",
  32: "ERASE_WR_BLK_START",
  33: "ERASE_WR_BLK_END",
  38: "ERASE",
  42: "LOCK_UNLOCK",
  55: "APP_CMD",
  56: "GEN_CMD",
  58: "READ_OCR",
  59: "CRC_ON_OFF",
};

const ACMD = {
  13: "SD_STATUS",
  22: "SEND_NUM_WR_BLOCKS",
  23: "SET_WR_BLK_ERASE_COUNT",
  41: "SD_SEND_OP_COND",
  42: "SET_CLR_CARD_DETECT",
  51: "SEND_SCR",
};

/** Commands whose answer is a block of data from the card: its length, or 0 for the block length set. */
const READS = { 9: 16, 10: 16, 17: 0, 18: 0, 6: 64, 30: 4, 56: 0 };
const APP_READS = { 13: 64, 22: 4, 51: 8 };
/** Commands answered with R1 and then busy. */
const BUSY = new Set([12, 28, 29, 38]);

const R1_BITS = ["idle", "erase reset", "illegal command", "CRC error", "erase sequence error", "address error", "parameter error"];

const hex = (value, digits = 2) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;

function crc7(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    for (let bit = 7; bit >= 0; bit--) {
      const top = ((crc >> 6) & 1) ^ ((byte >> bit) & 1);
      crc = (crc << 1) & 0x7f;
      if (top) crc ^= 0x09;
    }
  }
  return crc;
}

/** CRC-16-CCITT, polynomial 0x1021, from 0: an SD card's data CRC. */
function crc16(bytes) {
  let crc = 0;
  for (const byte of bytes) {
    crc ^= byte << 8;
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc;
}

function r1Text(value) {
  const set = R1_BITS.filter((_, bit) => value & (1 << bit));
  return set.length ? set.join(", ") : "ready";
}

function bytesText(bytes) {
  const gb = bytes / 1e9;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1e6).toFixed(0)} MB`;
}

/** What a CSD says: its version and the card's size. */
function csdText(b) {
  const version = b[0] >> 6;
  if (version === 1) {
    const size = ((b[7] & 0x3f) << 16) | (b[8] << 8) | b[9];
    return `CSD 2.0: ${bytesText((size + 1) * 512 * 1024)}, SDHC/SDXC`;
  }
  if (version === 0) {
    const blockLength = 2 ** (b[5] & 15);
    const size = ((b[6] & 3) << 10) | (b[7] << 2) | (b[8] >> 6);
    const multiply = 2 ** ((((b[9] & 3) << 1) | (b[10] >> 7)) + 2);
    return `CSD 1.0: ${bytesText((size + 1) * multiply * blockLength)}, SDSC`;
  }
  return `CSD version ${version}`;
}

/** What a CID says: maker, product, revision, serial and date. */
function cidText(b) {
  const text = (from, to) => String.fromCharCode(...b.slice(from, to)).replace(/[^\x20-\x7e]/g, "?");
  const serial = ((b[9] << 24) | (b[10] << 16) | (b[11] << 8) | b[12]) >>> 0;
  const year = 2000 + (((b[13] & 15) << 4) | (b[14] >> 4));
  const month = b[14] & 15;
  return `CID: maker ${hex(b[0])}, OEM '${text(1, 3)}', product '${text(3, 8)}', rev ${b[8] >> 4}.${b[8] & 15}, serial ${hex(serial, 8)}, ${year}-${String(month).padStart(2, "0")}`;
}

export default {
  id: "sd-spi",
  name: "SD card (SPI mode)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SD cards in SPI mode: commands, responses, data blocks with CRC16, CID and CSD",
  on: "spi",
  group: "device",
  options: {
    data: { name: "Data bytes", default: "show", values: ["show", "hide"] },
  },
  rows: { commands: "Commands", responses: "Responses", data: "Data", errors: "Errors" },

  decode(s) {
    const words = [];
    for (const item of s.input) {
      const value = item.value;
      if (value && typeof value === "object" && (typeof value.mosi === "number" || typeof value.miso === "number")) {
        words.push({ start: item.start, end: item.end, mosi: value.mosi ?? 0xff, miso: value.miso ?? 0xff });
      }
    }
    const showData = s.options.data === "show";
    const isCommand = (word) => (word.mosi & 0xc0) === 0x40;
    let blockLength = 512;
    let app = false;
    let i = 0;

    /** Skips bytes the card keeps busy, low on MISO. */
    const skipBusy = () => {
      const from = i;
      while (i < words.length && words[i].miso === 0x00 && !isCommand(words[i])) i++;
      if (i > from) s.put(words[from].start, words[i - 1].end, "responses", "Busy");
    };

    /** A data block from `line` after its token: its bytes and CRC16. Gives the bytes, or null when they run out. */
    const block = (line, token, length, what) => {
      const bytes = words.slice(i, i + length + 2);
      if (bytes.length < length + 2) {
        s.put(token.start, words[words.length - 1].end, "errors", `a data block cut short: ${Math.max(0, bytes.length - 2)} of ${length} bytes`);
        i = words.length;
        return null;
      }
      const values = bytes.slice(0, length).map((word) => word[line]);
      const crc = (bytes[length][line] << 8) | bytes[length + 1][line];
      const ok = crc16(values) === crc;
      if (showData) bytes.slice(0, length).forEach((word, index) => s.put(word.start, word.end, "data", hex(values[index])));
      s.put(token.start, bytes[length + 1].end, "responses", `${what}: ${length} bytes, CRC ${ok ? "right" : "wrong"}`);
      // A host may send any CRC once CRC checks are off, as they are in SPI mode after CMD0: only the card's are checked.
      if (!ok && line === "miso") s.put(bytes[length].start, bytes[length + 1].end, "errors", `CRC16 ${hex(crc, 4)}, not ${hex(crc16(values), 4)}`);
      i += length + 2;
      return values;
    };

    while (i < words.length) {
      const word = words[i];
      if (!isCommand(word) || i + 5 >= words.length) {
        i++;
        continue;
      }
      const frame = words.slice(i, i + 6);
      const bytes = frame.map((item) => item.mosi);
      const index = bytes[0] & 0x3f;
      const argument = ((bytes[1] << 24) | (bytes[2] << 16) | (bytes[3] << 8) | bytes[4]) >>> 0;
      const isApp = app;
      app = false;
      const name = isApp ? `ACMD${index} ${ACMD[index] ?? ""}`.trim() : `CMD${index} ${CMD[index] ?? ""}`.trim();
      let detail = "";
      if (!isApp && index === 8) detail = `: ${(argument >> 8) & 15 ? "2.7-3.6 V" : "voltage ?"}, check ${hex(argument & 0xff)}`;
      else if (isApp && index === 41) detail = argument & 0x40000000 ? ": SDHC/SDXC allowed" : ": SDSC only";
      else if (!isApp && index === 16) detail = `: ${argument} bytes`;
      else if (!isApp && index === 59) detail = argument & 1 ? ": CRC on" : ": CRC off";
      else if (argument !== 0) detail = ` ${hex(argument, 8)}`;
      s.put(frame[0].start, frame[5].end, "commands", `${name}${detail}`);
      const expected = (crc7(bytes.slice(0, 5)) << 1) | 1;
      if (!isApp && (index === 0 || index === 8) && bytes[5] !== expected) {
        s.put(frame[5].start, frame[5].end, "errors", `CRC7 ${hex(bytes[5])}, not ${hex(expected)}: the card checks it for CMD${index}`);
      }
      i += 6;
      if (!isApp && index === 12) i += 1;

      // R1: the first byte from the card with its top bit clear, within 8 bytes.
      let j = i;
      while (j < words.length && j < i + 9 && words[j].miso & 0x80) j++;
      if (j >= words.length || j >= i + 9) {
        s.put(frame[0].start, frame[5].end, "errors", `${name}: no response from the card`);
        continue;
      }
      const r1 = words[j].miso;
      i = j + 1;
      let response = `R1 ${hex(r1)}: ${r1Text(r1)}`;
      let end = words[j].end;
      const extra = (count) => {
        const more = words.slice(i, i + count);
        i += more.length;
        if (more.length) end = more[more.length - 1].end;
        return more.map((item) => item.miso);
      };
      if (!isApp && index === 8 && !(r1 & 4)) {
        const r7 = extra(4);
        response = `R7: ${r1Text(r1)}, ${(r7[2] & 15) === 1 ? "2.7-3.6 V accepted" : "voltage not accepted"}, check ${hex(r7[3] ?? 0)}`;
      } else if (!isApp && index === 58) {
        const ocr = extra(4).reduce((sum, byte) => sum * 256 + byte, 0);
        response = `R3: ${r1Text(r1)}, OCR ${hex(ocr, 8)}: ${ocr & 0x80000000 ? `powered up, ${ocr & 0x40000000 ? "SDHC/SDXC" : "SDSC"}` : "still powering up"}`;
      } else if (!isApp && index === 13) {
        const r2 = extra(1)[0] ?? 0;
        const bits = ["card locked", "WP erase skip / lock-unlock failed", "error", "card controller error", "card ECC failed", "WP violation", "erase parameter", "out of range"];
        const set = bits.filter((_, bit) => r2 & (1 << bit));
        response = `R2: ${r1Text(r1)}${set.length ? `, ${set.join(", ")}` : ""}`;
      }
      s.put(words[j].start, end, "responses", response);
      // An SD 1.x card does not know CMD8, and says so: that is how a host tells it from a newer one.
      const sd1 = !isApp && index === 8 && (r1 & 0x7c) === 4;
      if (r1 & 0x7c && !sd1) s.put(words[j].start, end, "errors", `${name}: ${r1Text(r1 & 0x7c)}`);
      s.out(frame[0].start, end, { command: isApp ? `ACMD${index}` : `CMD${index}`, argument, r1 });

      if (!isApp && index === 55) app = true;
      if (!isApp && index === 16 && r1 === 0) blockLength = argument;
      if (!isApp && BUSY.has(index)) skipBusy();
      if (r1 & 0x7c) continue;

      const reads = isApp ? APP_READS : READS;
      if (reads[index] !== undefined) {
        const length = reads[index] || blockLength;
        const multiple = !isApp && index === 18;
        for (;;) {
          // The data token, 0xFE, or an error token, 0000xxxx; a command from the host ends a multiple read.
          while (i < words.length && words[i].miso === 0xff && !(multiple && isCommand(words[i]))) i++;
          if (i >= words.length || (multiple && isCommand(words[i]))) break;
          const token = words[i];
          i++;
          if (token.miso !== 0xfe) {
            const flags = ["error", "card controller error", "card ECC failed", "out of range"].filter((_, bit) => token.miso & (1 << bit));
            s.put(token.start, token.end, "errors", `data error token ${hex(token.miso)}${flags.length ? `: ${flags.join(", ")}` : ""}`);
            break;
          }
          const what = !isApp && index === 9 ? "CSD" : !isApp && index === 10 ? "CID" : isApp && index === 51 ? "SCR" : "Data block";
          const values = block("miso", token, length, what);
          if (!values) break;
          if (what === "CSD") s.put(token.start, words[i - 1].end, "commands", csdText(values));
          if (what === "CID") s.put(token.start, words[i - 1].end, "commands", cidText(values));
          s.out(token.start, words[i - 1].end, { block: values, read: true });
          if (!multiple) break;
        }
      } else if (!isApp && (index === 24 || index === 25)) {
        const multiple = index === 25;
        for (;;) {
          while (i < words.length && words[i].mosi === 0xff) i++;
          if (i >= words.length || isCommand(words[i])) break;
          const token = words[i];
          i++;
          if (multiple && token.mosi === 0xfd) {
            s.put(token.start, token.end, "responses", "Stop transmission token");
            skipBusy();
            break;
          }
          if (token.mosi !== (multiple ? 0xfc : 0xfe)) {
            s.put(token.start, token.end, "errors", `${hex(token.mosi)} where a data token, ${multiple ? "0xFC" : "0xFE"}, belongs`);
            break;
          }
          const values = block("mosi", token, blockLength, "Data block written");
          if (!values) break;
          s.out(token.start, words[i - 1].end, { block: values, read: false });
          // The card's data response, xxx0sss1, then busy while it writes.
          let k = i;
          while (k < words.length && k < i + 3 && (words[k].miso & 0x11) !== 0x01) k++;
          if (k < words.length && k < i + 3) {
            const status = (words[k].miso >> 1) & 7;
            const said = { 2: "accepted", 5: "rejected, CRC error", 6: "rejected, write error" }[status] ?? `status ${status}`;
            s.put(words[k].start, words[k].end, "responses", `Data ${said}`);
            if (status !== 2) s.put(words[k].start, words[k].end, "errors", `data ${said}`);
            i = k + 1;
            skipBusy();
            if (status !== 2) break;
          }
          if (!multiple) break;
        }
      }
    }
  },
};
