// I2C: a clock and a data line, both pulled up; a start, an address with read
// or write, bytes each with an ACK, and a stop. Written as any decoder in your
// decoders folder is.

export default {
  id: "i2c",
  name: "I2C",
  version: "1.0.1",
  signima: "0.0.1",
  description: "Two-wire bus: SCL and SDA, 7-bit addresses",
  channels: [
    { id: "scl", name: "SCL" },
    { id: "sda", name: "SDA" },
  ],
  options: {},
  rows: { control: "Start and stop", address: "Address", data: "Data", ack: "ACK", errors: "Errors" },

  *decode(s) {
    const hex = (value) => `0x${value.toString(16).toUpperCase().padStart(2, "0")}`;
    // A start: SDA falls while SCL is high. A stop: SDA rises while SCL is high.
    const START = { sda: "fall", scl: "high" };
    const STOP = { sda: "rise", scl: "high" };

    let { at } = yield START;
    let again = false;
    for (;;) {
      s.put(at, at + 1, "control", again ? "Repeated start" : "Start");
      s.out(at, at, { kind: "start" });
      let byte = 0;
      let count = 0;
      let first = 0;
      let address = true;
      let read = false;
      for (;;) {
        const { at: now, pins, matched } = yield [{ scl: "rise" }, START, STOP];
        if (matched[1] || matched[2]) {
          // A stop or a repeated start comes with a clock of its own: SCL rises, then SDA changes.
          if (count > 1) s.put(first, now, "errors", `${count - 1} bits, then a ${matched[1] ? "start" : "stop"}`);
          at = now;
          again = matched[1];
          if (matched[2]) {
            s.put(now, now + 1, "control", "Stop");
            s.out(now, now, { kind: "stop" });
            ({ at } = yield START);
          }
          break;
        }
        if (count === 0) first = now;
        if (count < 8) {
          byte = (byte << 1) | pins.sda;
          count++;
          continue;
        }
        // The ninth clock: the receiver's ACK, low, or NACK, high.
        const ack = pins.sda === 0;
        s.put(now, now + 1, "ack", ack ? "ACK" : "NACK");
        if (address) {
          read = (byte & 1) === 1;
          s.put(first, now, "address", `${read ? "Read" : "Write"} ${hex(byte >> 1)}`);
          s.out(first, now, { kind: "address", address: byte >> 1, read, ack });
          address = false;
        } else {
          s.put(first, now, "data", hex(byte));
          s.out(first, now, { kind: "data", value: byte, read, ack });
        }
        byte = 0;
        count = 0;
      }
    }
  },
};
