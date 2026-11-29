// SD cards, SDIO cards and eMMC in native mode, on CLK, CMD and DAT0 to DAT3,
// read as CLK rises: each command with its argument, each response (R1, R2,
// R3, R4, R5, R6, R7) with what it says and its CRC7 checked, the CID and CSD,
// SDIO's direct and extended register accesses, and data blocks on one or four
// lines with each line's CRC16 checked, and the card's CRC status after a
// write. Written as any decoder in your decoders folder is.

const hex = (value, digits = 8) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;

const CMD = {
  0: "GO_IDLE_STATE", 1: "SEND_OP_COND", 2: "ALL_SEND_CID", 3: "SEND_RELATIVE_ADDR", 5: "IO_SEND_OP_COND", 6: "SWITCH_FUNC",
  7: "SELECT_CARD", 8: "SEND_IF_COND", 9: "SEND_CSD", 10: "SEND_CID", 11: "VOLTAGE_SWITCH", 12: "STOP_TRANSMISSION",
  13: "SEND_STATUS", 15: "GO_INACTIVE_STATE", 16: "SET_BLOCKLEN", 17: "READ_SINGLE_BLOCK", 18: "READ_MULTIPLE_BLOCK",
  19: "SEND_TUNING_BLOCK", 23: "SET_BLOCK_COUNT", 24: "WRITE_BLOCK", 25: "WRITE_MULTIPLE_BLOCK", 32: "ERASE_WR_BLK_START",
  33: "ERASE_WR_BLK_END", 38: "ERASE", 52: "IO_RW_DIRECT", 53: "IO_RW_EXTENDED", 55: "APP_CMD", 56: "GEN_CMD",
};
const ACMD = { 6: "SET_BUS_WIDTH", 13: "SD_STATUS", 22: "SEND_NUM_WR_BLOCKS", 23: "SET_WR_BLK_ERASE_COUNT", 41: "SD_SEND_OP_COND", 42: "SET_CLR_CARD_DETECT", 51: "SEND_SCR" };
const STATES = ["idle", "ready", "ident", "stby", "tran", "data", "rcv", "prg", "dis"];

function crc7(bits) {
  let crc = 0;
  for (const bit of bits) {
    const top = ((crc >> 6) & 1) ^ bit;
    crc = (crc << 1) & 0x7f;
    if (top) crc ^= 0x09;
  }
  return crc;
}

function crc16(bits) {
  let crc = 0;
  for (const bit of bits) {
    const top = ((crc >> 15) & 1) ^ bit;
    crc = (crc << 1) & 0xffff;
    if (top) crc ^= 0x1021;
  }
  return crc;
}

/** What an R1's card status says: its state and any error. */
function statusText(value) {
  const errors = [[31, "out of range"], [30, "address error"], [29, "block length error"], [28, "erase sequence error"], [27, "erase parameter"], [26, "WP violation"], [25, "card locked"], [23, "CRC error"], [22, "illegal command"], [21, "card ECC failed"], [20, "card controller error"], [19, "error"]]
    .filter(([bit]) => value & 2 ** bit)
    .map(([, name]) => name);
  const state = STATES[(value >> 9) & 15] ?? `state ${(value >> 9) & 15}`;
  return [state, value & 0x100 ? "ready for data" : "", value & 0x20 ? "app command" : "", ...errors].filter(Boolean).join(", ");
}

function bytesText(bytes) {
  const gb = bytes / 1e9;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1e6).toFixed(0)} MB`;
}

export default {
  id: "sdio",
  name: "SDIO / SD (native mode)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SD, SDIO and eMMC in native mode on CLK, CMD and DAT0-3: commands, responses, CRCs and data blocks",
  channels: [
    { id: "clk", name: "CLK" },
    { id: "cmd", name: "CMD" },
  ],
  optional: [
    { id: "dat0", name: "DAT0" },
    { id: "dat1", name: "DAT1" },
    { id: "dat2", name: "DAT2" },
    { id: "dat3", name: "DAT3" },
  ],
  options: {
    block: { name: "Block size (bytes)", default: 512 },
  },
  rows: { commands: "Commands", responses: "Responses", data: "Data", errors: "Errors" },

  *decode(s) {
    const hasData = s.has("dat0");
    const wide = hasData && s.has("dat1") && s.has("dat2") && s.has("dat3");
    let blockSize = Number(s.options.block) || 512;
    let token = null;
    let app = false;
    /** The last command, for the response it gets and the data after it. */
    let last = null;
    /** What data the DAT lines carry next: { read, blocks, size } or null. */
    let expectData = null;
    let block = null;
    let statusToken = null;
    /** Where the card started being busy, or 0. */
    let busy = 0;

    const handleCommand = (bits, times) => {
      const value = (from, count) => bits.slice(from, from + count).reduce((sum, bit) => sum * 2 + bit, 0);
      const index = value(2, 6);
      const argument = value(8, 32);
      const isApp = app;
      app = false;
      const name = isApp ? `ACMD${index} ${ACMD[index] ?? ""}`.trim() : `CMD${index} ${CMD[index] ?? ""}`.trim();
      const crcOk = crc7(bits.slice(0, 40)) === value(40, 7);
      let detail = argument ? ` ${hex(argument)}` : "";
      if (!isApp && index === 52) {
        const write = argument & 0x80000000;
        detail = `: ${write ? "write" : "read"} function ${(argument >>> 28) & 7}, register ${hex((argument >>> 9) & 0x1ffff, 5)}${write ? `, ${hex(argument & 0xff, 2)}` : ""}`;
      } else if (!isApp && index === 53) {
        const count = argument & 0x1ff;
        const blockMode = argument & 0x08000000;
        detail = `: ${argument & 0x80000000 ? "write" : "read"} function ${(argument >>> 28) & 7}, register ${hex((argument >>> 9) & 0x1ffff, 5)}, ${blockMode ? `${count} blocks` : `${count || 512} bytes`}`;
      } else if (isApp && index === 6) detail = `: ${argument & 2 ? "4-bit" : "1-bit"} bus`;
      else if (!isApp && (index === 3 || index === 7 || index === 9 || index === 10 || index === 13)) detail = argument >>> 16 ? `: RCA ${hex(argument >>> 16, 4)}` : "";
      s.put(times[0], times[47], "commands", `${name}${detail}`);
      if (!crcOk) s.put(times[40], times[47], "errors", `CRC7 ${hex(value(40, 7), 2)}, not ${hex(crc7(bits.slice(0, 40)), 2)}`);
      last = { index, argument, app: isApp };
      if (!isApp && index === 55) app = true;
      if (!isApp && index === 16) blockSize = argument;
      // The data this command brings.
      if (!isApp && (index === 17 || index === 18 || index === 6 || index === 19)) expectData = { read: true, blocks: index === 18 ? Infinity : 1, size: index === 6 ? 64 : index === 19 ? 64 : blockSize };
      else if (!isApp && (index === 24 || index === 25)) expectData = { read: false, blocks: index === 25 ? Infinity : 1, size: blockSize };
      else if (isApp && (index === 13 || index === 51 || index === 22)) expectData = { read: true, blocks: 1, size: index === 13 ? 64 : index === 51 ? 8 : 4 };
      else if (!isApp && index === 53) {
        const count = argument & 0x1ff;
        const blockMode = (argument & 0x08000000) !== 0;
        expectData = { read: !(argument & 0x80000000), blocks: blockMode ? count || Infinity : 1, size: blockMode ? blockSize : count || 512 };
      } else if (!isApp && index === 12) expectData = null;
      s.out(times[0], times[47], { command: isApp ? `ACMD${index}` : `CMD${index}`, argument });
    };

    const handleResponse = (bits, times) => {
      const value = (from, count) => bits.slice(from, from + count).reduce((sum, bit) => sum * 2 + bit, 0);
      const end = times[times.length - 1];
      if (bits.length === 136) {
        const bytes = [];
        for (let at = 8; at < 136; at += 8) bytes.push(value(at, 8));
        const which = last && !last.app && last.index === 9 ? "CSD" : "CID";
        let text;
        if (which === "CSD") {
          const version = bytes[0] >> 6;
          if (version === 1) text = `CSD 2.0: ${bytesText((((bytes[7] & 0x3f) << 16 | (bytes[8] << 8) | bytes[9]) + 1) * 512 * 1024)}`;
          else text = `CSD version ${version + 1}.0`;
        } else {
          const name = String.fromCharCode(...bytes.slice(3, 8)).replace(/[^\x20-\x7e]/g, "?");
          text = `CID: maker ${hex(bytes[0], 2)}, product '${name}', serial ${hex(((bytes[9] << 24) | (bytes[10] << 16) | (bytes[11] << 8) | bytes[12]) >>> 0)}`;
        }
        s.put(times[0], end, "responses", `R2 ${text}`);
        s.out(times[0], end, { response: "R2", bytes });
        return;
      }
      const index = value(2, 6);
      const payload = value(8, 32);
      const crc = value(40, 7);
      const command = last && !last.app ? last.index : null;
      const appCommand = last && last.app ? last.index : null;
      let text;
      let checksCrc = true;
      if (appCommand === 41 || command === 1) {
        text = `R3 OCR ${hex(payload)}: ${payload & 0x80000000 ? `powered up${payload & 0x40000000 ? ", SDHC/SDXC" : ""}` : "busy"}`;
        checksCrc = false;
      } else if (command === 5) {
        text = `R4: ${payload & 0x80000000 ? "ready" : "busy"}, ${(payload >>> 28) & 7} functions${payload & 0x08000000 ? ", memory too" : ""}, OCR ${hex(payload & 0xffffff, 6)}`;
        checksCrc = false;
      } else if (command === 3) {
        text = `R6: RCA ${hex(payload >>> 16, 4)}, ${STATES[(payload >> 9) & 15] ?? "state ?"}`;
      } else if (command === 8) {
        text = `R7: ${(payload >> 8) & 15 ? "2.7-3.6 V accepted" : "voltage not accepted"}, check ${hex(payload & 0xff, 2)}`;
      } else if (command === 52 || command === 53) {
        const flags = [[15, "CRC error"], [14, "illegal command"], [11, "error"], [9, "function number"], [8, "out of range"]].filter(([bit]) => payload & (1 << bit)).map(([, name]) => name);
        text = `R5: ${["dis", "cmd", "trn", "rfu"][(payload >> 12) & 3]}${flags.length ? `, ${flags.join(", ")}` : ""}${command === 52 ? `, data ${hex(payload & 0xff, 2)}` : ""}`;
      } else {
        text = `R1 ${hex(payload)}: ${statusText(payload)}`;
      }
      s.put(times[0], end, "responses", text);
      if (checksCrc && crc7(bits.slice(0, 40)) !== crc) s.put(times[40], end, "errors", `response CRC7 ${hex(crc, 2)}, not ${hex(crc7(bits.slice(0, 40)), 2)}`);
      if (checksCrc && command !== null && index !== command) s.put(times[0], end, "errors", `a response to CMD${index}, after CMD${command}`);
      s.out(times[0], end, { response: text.slice(0, 2), payload });
    };

    for (;;) {
      const { at, pins } = yield { clk: "rise" };

      // CMD: a token starts with a 0; its second bit says whether the host or the card sent it.
      if (!token) {
        if (pins.cmd === 0) token = { bits: [0], times: [at], length: 48 };
      } else {
        token.bits.push(pins.cmd);
        token.times.push(at);
        if (token.bits.length === 2 && token.bits[1] === 0 && last && !last.app && (last.index === 2 || last.index === 9 || last.index === 10)) token.length = 136;
        if (token.bits.length === token.length) {
          if (token.bits[1] === 1) handleCommand(token.bits, token.times);
          else handleResponse(token.bits, token.times);
          token = null;
        }
      }

      if (!hasData) continue;
      const lines = wide ? [pins.dat0, pins.dat1, pins.dat2, pins.dat3] : [pins.dat0];
      // The card holds DAT0 low while it writes: no block starts then.
      if (busy) {
        if (pins.dat0 === 1) {
          s.put(busy, at, "responses", "Busy");
          busy = 0;
        }
        continue;
      }
      if (statusToken) {
        // After a block written: a start bit on DAT0, three bits of status, and an end bit.
        if (statusToken.bits.length === 0) {
          if (pins.dat0 === 0) {
            statusToken.bits.push(0);
            statusToken.at = at;
          } else if (++statusToken.waited > 32) {
            s.put(at, at, "errors", "no CRC status from the card after the block written");
            statusToken = null;
          }
          continue;
        }
        statusToken.bits.push(pins.dat0);
        if (statusToken.bits.length === 5) {
          const status = statusToken.bits.slice(1, 4).reduce((sum, bit) => sum * 2 + bit, 0);
          const said = { 2: "data accepted", 5: "CRC error", 6: "write error" }[status] ?? `status ${status}`;
          s.put(statusToken.at, at, "responses", `CRC status: ${said}`);
          if (status !== 2) s.put(statusToken.at, at, "errors", `the card says: ${said}`);
          statusToken = null;
          busy = at;
        }
        continue;
      }
      if (block) {
        block.times.push(at);
        lines.forEach((bit, line) => block.lines[line].push(bit));
        const dataClocks = (block.size * 8) / lines.length;
        if (block.times.length === dataClocks + 16 + 1) {
          // Data, each line's CRC16, then the end bit.
          const bytes = [];
          for (let clock = 0; clock < dataClocks; clock += 8 / lines.length) {
            let byte = 0;
            for (let step = 0; step < 8 / lines.length; step++) {
              for (let line = lines.length - 1; line >= 0; line--) byte = (byte << 1) | block.lines[line][clock + step];
            }
            bytes.push(byte);
          }
          const crcOk = block.lines.every((stream) => crc16(stream.slice(0, dataClocks)) === stream.slice(dataClocks, dataClocks + 16).reduce((sum, bit) => sum * 2 + bit, 0));
          s.put(block.start, at, "data", `${block.read ? "Read" : "Written"}: ${bytes.length} bytes, CRC ${crcOk ? "right" : "wrong"}`);
          if (!crcOk) s.put(block.start, at, "errors", "data CRC16 wrong");
          s.out(block.start, at, { data: bytes, read: block.read });
          const wasWrite = !block.read;
          block = null;
          if (expectData) {
            expectData.blocks -= 1;
            if (expectData.blocks <= 0) expectData = null;
          }
          if (wasWrite) statusToken = { bits: [], at: 0, waited: 0 };
        }
        continue;
      }
      if (expectData && lines.every((bit) => bit === 0)) {
        block = { start: at, read: expectData.read, size: expectData.size, times: [], lines: lines.map(() => []) };
      }
    }
  },
};
