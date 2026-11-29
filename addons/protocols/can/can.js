// CAN: frames from a transceiver's RX, dominant low. Each bit is read at its
// sample point, the bit timing found again at each change, and stuff bits taken
// out: after five equal bits comes one the other way. CAN 2.0A and 2.0B, with
// the CRC-15 checked, and CAN FD, its data at its own rate after BRS and its CRC
// field with fixed stuff bits. Written as any decoder in your decoders folder is.

/** CAN FD's data lengths, by DLC. */
const FD_LENGTHS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 16, 20, 24, 32, 48, 64];

/** CAN's CRC-15 over bits, polynomial 0x4599. */
function crc15(bits) {
  let crc = 0;
  for (const bit of bits) {
    const top = ((crc >> 14) & 1) ^ bit;
    crc = (crc << 1) & 0x7fff;
    if (top) crc ^= 0x4599;
  }
  return crc;
}

const hex = (value, digits) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

export default {
  id: "can",
  name: "CAN",
  version: "1.0.0",
  signima: "0.0.1",
  description: "CAN 2.0A/B and CAN FD frames from a transceiver's RX: IDs, data and the CRC",
  channels: [{ id: "rx", name: "RX" }],
  options: {
    rate: {
      name: "Bit rate (bit/s)",
      default: 500000,
      values: [10000, 20000, 50000, 83333, 100000, 125000, 250000, 500000, 800000, 1000000],
    },
    dataRate: { name: "CAN FD data rate (bit/s)", default: 2000000, values: [1000000, 2000000, 4000000, 5000000, 8000000] },
    samplePoint: { name: "Sample point (%)", default: 75 },
  },
  rows: { frames: "Frames", fields: "Fields", errors: "Errors" },

  *decode(s) {
    const { rate, dataRate, samplePoint } = s.options;
    const nominal = s.samplerate / rate;
    const fast = s.samplerate / dataRate;
    const point = Math.min(0.95, Math.max(0.05, samplePoint / 100));
    if (!(nominal >= 3)) throw new Error(`${rate} bit/s is too fast to read at ${s.samplerate} samples a second`);

    for (;;) {
      // A frame starts with a fall: its first bit, SOF.
      const sof = (yield { rx: "fall" }).at;
      let bitStart = sof;
      let length = nominal;
      let last = sof;
      /** The next bit as the line has it, read at its sample point; a change near its start starts it there. */
      const raw = function* () {
        let at = bitStart + point * length;
        // Only where the level changed is there a change to wait for: a wait for one that is not there would end the decoder.
        if (s.level("rx", Math.round(at)) !== s.level("rx", Math.round(last))) {
          s.seek(last);
          const change = (yield { rx: "edge" }).at;
          if (change > bitStart - length / 2 && change <= at) {
            bitStart = change;
            at = bitStart + point * length;
          }
        }
        const bit = s.level("rx", Math.round(at));
        const read = { bit, start: bitStart, end: bitStart + length, at };
        last = at;
        bitStart += length;
        return read;
      };
      /** Changes the bit time from the last sample point on, as BRS and the CRC delimiter do. */
      const switchTo = (next) => {
        bitStart = last + (1 - point) * next;
        length = next;
      };

      // The bits stuffing covers, stuff bits taken out.
      let same = 0;
      let previous = -1;
      let problem = null;
      const covered = [];
      const bit = function* () {
        for (;;) {
          const read = yield* raw();
          if (same === 5) {
            same = 1;
            if (read.bit === previous) {
              problem = { at: read.start, text: "Stuff error: six equal bits" };
              return read;
            }
            previous = read.bit;
            continue;
          }
          same = read.bit === previous ? same + 1 : 1;
          previous = read.bit;
          covered.push(read.bit);
          return read;
        }
      };
      /** A field of `count` bits, MSB first, shown as it is read. */
      const field = function* (count, show, stuffed = true) {
        let value = 0;
        let start = 0;
        let end = 0;
        for (let index = 0; index < count; index++) {
          const read = stuffed ? yield* bit() : yield* raw();
          if (problem) return null;
          if (index === 0) start = read.start;
          end = read.end;
          value = value * 2 + read.bit;
        }
        if (show) s.put(start, end, "fields", show(value));
        return { value, start, end };
      };

      const sofBit = yield* bit();
      s.put(sofBit.start, sofBit.end, "fields", "SOF");
      const frame = function* () {
        const base = yield* field(11, null);
        if (!base) return null;
        const after = yield* field(1, null);
        const ide = yield* field(1, null);
        if (!after || !ide) return null;
        let id = base.value;
        let rtr = after.value === 1;
        let fd = false;
        let idEnd = base.end;
        if (ide.value === 1) {
          const extension = yield* field(18, null);
          const remote = yield* field(1, null);
          const fdf = yield* field(1, null);
          if (!extension || !remote || !fdf) return null;
          id = base.value * 2 ** 18 + extension.value;
          idEnd = extension.end;
          rtr = remote.value === 1;
          fd = fdf.value === 1;
          if (!fd && !(yield* field(1, null))) return null;
        } else {
          const fdf = yield* field(1, null);
          if (!fdf) return null;
          fd = fdf.value === 1;
        }
        s.put(base.start, idEnd, "fields", `ID ${hex(id, ide.value ? 8 : 3)}`);
        let brs = false;
        if (fd) {
          rtr = false;
          if (!(yield* field(1, null))) return null;
          const switched = yield* field(1, (value) => (value ? "BRS" : "No BRS"));
          if (!switched) return null;
          brs = switched.value === 1;
          if (brs) switchTo(fast);
          if (!(yield* field(1, (value) => `ESI ${value}`))) return null;
        } else if (rtr) {
          s.put(after.start, after.end, "fields", "RTR");
        }
        const dlc = yield* field(4, (value) => `DLC ${value}`);
        if (!dlc) return null;
        const size = rtr ? 0 : fd ? FD_LENGTHS[dlc.value] : Math.min(8, dlc.value);
        const data = [];
        for (let index = 0; index < size; index++) {
          const byte = yield* field(8, (value) => hex(value, 2));
          if (!byte) return null;
          data.push(byte.value);
        }
        let crcText;
        let crcOk = true;
        let crcStart;
        let crcEnd;
        if (fd) {
          // Stuffing by count from here: a fixed stuff bit before every four bits, the stuff count's first.
          const crcBits = size > 16 ? 21 : 17;
          let value = 0;
          let read = 0;
          for (let index = 0; index < 4 + crcBits; index++) {
            if (index % 4 === 0) yield* raw();
            const one = yield* raw();
            if (index === 0) crcStart = one.start;
            if (index >= 4) {
              value = value * 2 + one.bit;
              read++;
            }
            crcEnd = one.end;
          }
          crcText = `CRC-${crcBits} ${hex(value, Math.ceil(read / 4))}`;
        } else {
          const expected = crc15(covered);
          const crc = yield* field(15, null);
          if (!crc) return null;
          // Five equal bits at the CRC's end have their stuff bit too, before the delimiter.
          if (same === 5) {
            const stuff = yield* raw();
            if (stuff.bit === previous) s.put(stuff.start, stuff.end, "errors", "Stuff error: six equal bits");
          }
          crcStart = crc.start;
          crcEnd = crc.end;
          crcOk = crc.value === expected;
          crcText = `CRC ${hex(crc.value, 4)}${crcOk ? "" : `, not ${hex(expected, 4)}`}`;
        }
        s.put(crcStart, crcEnd, "fields", crcText);
        if (!crcOk) s.put(crcStart, crcEnd, "errors", "CRC wrong");
        // Stuffing ends with the CRC: the delimiter, the ACK and the end of frame are read as they are.
        const delimiter = yield* raw();
        if (brs) switchTo(nominal);
        if (delimiter.bit !== 1) s.put(delimiter.start, delimiter.end, "errors", "CRC delimiter dominant");
        const ack = yield* raw();
        s.put(ack.start, ack.end, "fields", ack.bit === 0 ? "ACK" : "No ACK");
        // Shown before the rest is read: the end of frame may be the end of the capture.
        const ext = ide.value === 1;
        const kind = `${fd ? "FD " : ""}${rtr ? "remote " : ""}`;
        const bytes = data.map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ");
        s.put(sofBit.start, ack.end, "frames", `${kind}${hex(id, ext ? 8 : 3)} [${rtr ? dlc.value : size}]${bytes ? ` ${bytes}` : ""}`);
        s.out(sofBit.start, ack.end, { kind: "frame", id, ext, rtr, fd, data });
        const ackDelimiter = yield* raw();
        if (ackDelimiter.bit !== 1) s.put(ackDelimiter.start, ackDelimiter.end, "errors", "ACK delimiter dominant");
        let eof = null;
        for (let index = 0; index < 7; index++) {
          const one = yield* raw();
          eof ??= one.start;
          if (one.bit !== 1) {
            s.put(one.start, one.end, "errors", "End of frame dominant");
            return null;
          }
          if (index === 6) s.put(eof, one.end, "fields", "EOF");
        }
        return null;
      };
      yield* frame();
      if (problem) s.put(problem.at, problem.at + length, "errors", problem.text);
    }
  },
};
