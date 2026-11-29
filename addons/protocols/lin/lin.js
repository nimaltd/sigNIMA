// LIN, the Local Interconnect Network of cars, from a transceiver's RX: each
// frame's break, sync and protected ID with its parity checked, the response's
// data bytes, and the checksum, classic or enhanced, worked out to tell which.
// The bit rate is measured from each sync byte, as a LIN slave does, so the
// rate option only helps find breaks. A header no slave answered shows alone.
// Written as any decoder in your decoders folder is.

const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;

/** The protected ID: the ID with its two parity bits. */
function protect(id) {
  const bit = (n) => (id >> n) & 1;
  const p0 = bit(0) ^ bit(1) ^ bit(2) ^ bit(4);
  const p1 = 1 ^ bit(1) ^ bit(3) ^ bit(4) ^ bit(5);
  return id | (p0 << 6) | (p1 << 7);
}

/** LIN's checksum: the sum with carries added back, inverted. */
function checksum(bytes) {
  let sum = 0;
  for (const byte of bytes) {
    sum += byte;
    if (sum > 0xff) sum -= 0xff;
  }
  return ~sum & 0xff;
}

export default {
  id: "lin",
  name: "LIN",
  version: "1.0.0",
  signima: "1.0.0",
  description: "LIN bus frames from a transceiver's RX: break, sync, protected ID, data and checksum",
  channels: [{ id: "rx", name: "RX" }],
  options: {
    baud: { name: "Bit rate (bit/s, for breaks)", default: 19200, values: [2400, 4800, 9600, 10417, 19200, 20000] },
    checksum: { name: "Checksum", default: "auto", values: ["auto", "enhanced", "classic"] },
  },
  rows: { frames: "Frames", fields: "Fields", errors: "Errors" },

  *decode(s) {
    const nominal = s.samplerate / Number(s.options.baud);
    if (!(nominal >= 4)) throw new Error(`${s.options.baud} bit/s is too fast to read at ${s.samplerate} samples a second`);
    let pending = null;

    for (;;) {
      const fall = pending ?? (yield { rx: "fall" }).at;
      pending = null;
      const rise = (yield { rx: "rise" }).at;
      // A break: low for 13 bits, 11 at the least.
      if (rise - fall < 11 * nominal * 0.9) continue;

      // The sync byte, 0x55: its five falls are eight bits apart, which is the bit rate.
      const syncStart = (yield { rx: "fall" }).at;
      let last = syncStart;
      for (let count = 0; count < 4; count++) last = (yield { rx: "fall" }).at;
      const bit = (last - syncStart) / 8;
      if (Math.abs(bit - nominal) > nominal * 0.25 || rise - fall < 10.5 * bit) {
        s.put(fall, last, "errors", "a long low, then no sync byte at the bit rate");
        continue;
      }
      s.put(fall, rise, "fields", `Break ${((rise - fall) / bit).toFixed(1)} bits`);
      s.put(syncStart, Math.round(syncStart + 10 * bit), "fields", "Sync");
      const baud = s.samplerate / bit;
      s.seek(syncStart + 9.5 * bit);

      /** A byte from its start bit's fall, LSB first; null when its stop bit is low, as a break's is. */
      const byteAt = (start) => {
        let value = 0;
        for (let index = 0; index < 8; index++) value |= s.level("rx", Math.round(start + bit * (index + 1.5))) << index;
        return s.level("rx", Math.round(start + bit * 9.5)) === 1 ? value : null;
      };
      /** Whether a start bit comes within `bits` bits of `from`, looked for every half bit. */
      const comes = (from, bits) => {
        for (let at = from; at < from + bits * bit && at < s.samples; at += bit / 2) if (s.level("rx", Math.round(at)) === 0) return true;
        return false;
      };

      const pidStart = (yield { rx: "fall" }).at;
      const pid = byteAt(pidStart);
      if (pid === null) {
        s.put(pidStart, Math.round(pidStart + 10 * bit), "errors", "no stop bit after the protected ID");
        pending = pidStart;
        continue;
      }
      const id = pid & 0x3f;
      const parityOk = protect(id) === pid;
      s.put(pidStart, Math.round(pidStart + 10 * bit), "fields", `PID ${hex(pid)}: ID ${hex(id)}${parityOk ? "" : ", parity wrong"}`);
      if (!parityOk) s.put(pidStart, Math.round(pidStart + 10 * bit), "errors", `PID ${hex(pid)}: its parity should make it ${hex(protect(id))}`);
      s.seek(pidStart + 9.5 * bit);

      // The response: bytes until the line stays idle, or a break comes.
      const bytes = [];
      let end = Math.round(pidStart + 10 * bit);
      while (bytes.length < 9 && comes(end, bytes.length === 0 ? 30 : 14)) {
        const start = (yield { rx: "fall" }).at;
        const value = byteAt(start);
        if (value === null) {
          pending = start;
          break;
        }
        bytes.push({ start, end: Math.round(start + 10 * bit), value });
        end = Math.round(start + 10 * bit);
        s.seek(start + 9.5 * bit);
      }
      const header = `ID ${hex(id)}`;
      if (bytes.length === 0) {
        s.put(fall, end, "frames", `${header}: header, no response`);
        s.out(fall, end, { id, pid, data: null, baud });
        continue;
      }
      if (bytes.length === 1) {
        s.put(bytes[0].start, bytes[0].end, "errors", "a response of one byte: no room for data and a checksum");
        s.put(fall, end, "frames", header);
        continue;
      }
      const data = bytes.slice(0, -1).map((byte) => byte.value);
      const sent = bytes[bytes.length - 1].value;
      for (const byte of bytes.slice(0, -1)) s.put(byte.start, byte.end, "fields", hex(byte.value));
      const enhanced = checksum([pid, ...data]);
      const classic = checksum(data);
      const diagnostic = id === 0x3c || id === 0x3d;
      let kind = null;
      if (s.options.checksum !== "classic" && !diagnostic && sent === enhanced) kind = "enhanced";
      else if (s.options.checksum !== "enhanced" && sent === classic) kind = "classic";
      const checksumByte = bytes[bytes.length - 1];
      s.put(checksumByte.start, checksumByte.end, "fields", `Checksum ${hex(sent)}${kind ? ` (${kind})` : ""}`);
      if (!kind) {
        const want = s.options.checksum === "classic" || diagnostic ? classic : enhanced;
        s.put(checksumByte.start, checksumByte.end, "errors", `checksum ${hex(sent)}, not ${hex(want)}${s.options.checksum === "auto" && !diagnostic ? ` (or ${hex(classic)}, classic)` : ""}`);
      }
      const shown = data.map((value) => value.toString(16).toUpperCase().padStart(2, "0")).join(" ");
      s.put(fall, end, "frames", `${header}: ${shown}`);
      s.out(fall, end, { id, pid, data, checksum: kind, baud });
    }
  },
};
