// Nordic's nRF24L01+ 2.4 GHz radio (and the Si24R1 and other clones) on top of
// SPI (mode 0, MSB first, 8-bit words, CS connected): each command, the
// registers written and read with what they say, the payloads sent and
// received, and the STATUS the chip clocks out with every command's first byte.
// Written as any decoder in your decoders folder is.

const REGISTERS = {
  0x00: "CONFIG",
  0x01: "EN_AA",
  0x02: "EN_RXADDR",
  0x03: "SETUP_AW",
  0x04: "SETUP_RETR",
  0x05: "RF_CH",
  0x06: "RF_SETUP",
  0x07: "STATUS",
  0x08: "OBSERVE_TX",
  0x09: "RPD",
  0x0a: "RX_ADDR_P0",
  0x0b: "RX_ADDR_P1",
  0x0c: "RX_ADDR_P2",
  0x0d: "RX_ADDR_P3",
  0x0e: "RX_ADDR_P4",
  0x0f: "RX_ADDR_P5",
  0x10: "TX_ADDR",
  0x11: "RX_PW_P0",
  0x12: "RX_PW_P1",
  0x13: "RX_PW_P2",
  0x14: "RX_PW_P3",
  0x15: "RX_PW_P4",
  0x16: "RX_PW_P5",
  0x17: "FIFO_STATUS",
  0x1c: "DYNPD",
  0x1d: "FEATURE",
};

/** Registers that hold an address: as many bytes as SETUP_AW says, LSB first. */
const ADDRESSES = new Set([0x0a, 0x0b, 0x10]);

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
const pipes = (value) => {
  const on = [];
  for (let pipe = 0; pipe < 6; pipe++) if (value & (1 << pipe)) on.push(pipe);
  return on.length ? `pipes ${on.join(", ")}` : "no pipes";
};

/** What the STATUS byte says. */
function statusText(value) {
  const parts = [];
  if (value & 0x40) parts.push("RX_DR");
  if (value & 0x20) parts.push("TX_DS");
  if (value & 0x10) parts.push("MAX_RT");
  const pipe = (value >> 1) & 7;
  parts.push(pipe === 7 ? "RX empty" : pipe === 6 ? "RX pipe ?" : `RX pipe ${pipe}`);
  if (value & 1) parts.push("TX full");
  return parts.join(", ");
}

/** What a one-byte register's value says. */
function meaning(register, value) {
  switch (register) {
    case 0x00: {
      const parts = [value & 2 ? "power up" : "power down", value & 1 ? "RX" : "TX"];
      parts.push(value & 8 ? `CRC ${value & 4 ? 2 : 1} byte${value & 4 ? "s" : ""}` : "no CRC");
      const masked = [value & 0x40 ? "RX_DR" : "", value & 0x20 ? "TX_DS" : "", value & 0x10 ? "MAX_RT" : ""].filter(Boolean);
      if (masked.length) parts.push(`IRQ masked: ${masked.join(" ")}`);
      return parts.join(", ");
    }
    case 0x01:
      return `auto ACK on ${pipes(value)}`;
    case 0x02:
      return `${pipes(value)} on`;
    case 0x03: {
      const bytes = [0, 3, 4, 5][value & 3];
      return bytes ? `${bytes}-byte addresses` : "address width 0, which is not allowed";
    }
    case 0x04:
      return `retransmit up to ${value & 15} times, ${(((value >> 4) & 15) + 1) * 250} µs apart`;
    case 0x05:
      return `channel ${value & 0x7f}, ${2400 + (value & 0x7f)} MHz`;
    case 0x06: {
      const rate = value & 0x20 ? "250 kbps" : value & 0x08 ? "2 Mbps" : "1 Mbps";
      const power = [-18, -12, -6, 0][(value >> 1) & 3];
      return `${rate}, ${power} dBm${value & 0x80 ? ", continuous carrier" : ""}`;
    }
    case 0x07:
      return statusText(value);
    case 0x08:
      return `${value >> 4} packets lost, ${value & 15} retransmits`;
    case 0x09:
      return value & 1 ? "signal above -64 dBm" : "no signal above -64 dBm";
    case 0x17: {
      const parts = [value & 0x20 ? "TX full" : value & 0x10 ? "TX empty" : "TX has data", value & 2 ? "RX full" : value & 1 ? "RX empty" : "RX has data"];
      if (value & 0x40) parts.push("TX reuse");
      return parts.join(", ");
    }
    case 0x1c:
      return `dynamic payload on ${pipes(value)}`;
    case 0x1d:
      return [value & 4 ? "dynamic payload" : "", value & 2 ? "ACK payload" : "", value & 1 ? "NOACK command" : ""].filter(Boolean).join(", ") || "all off";
    default:
      if (register >= 0x11 && register <= 0x16) return `${value & 0x3f} bytes`;
      return "";
  }
}

export default {
  id: "nrf24l01",
  name: "nRF24L01+",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Nordic nRF24L01+ radio on SPI: commands, registers, payloads and STATUS",
  on: "spi",
  group: "device",
  options: {
    text: { name: "Payload as text", default: false },
  },
  rows: { commands: "Commands", registers: "Registers", payload: "Payload", status: "Status", errors: "Errors" },

  decode(s) {
    let width = 5;

    const transaction = (words) => {
      const first = words[0];
      const last = words[words.length - 1];
      const command = first.mosi;
      const rest = words.slice(1);
      s.put(first.start, first.end, "status", statusText(first.miso));
      const showPayload = (bytes, line) => {
        for (const byte of bytes) {
          const value = byte[line];
          const printable = value >= 0x20 && value < 0x7f;
          s.put(byte.start, byte.end, "payload", s.options.text && printable ? `'${String.fromCharCode(value)}'` : hex(value));
        }
      };

      if (command < 0x40) {
        const write = command >= 0x20;
        const register = command & 0x1f;
        const name = REGISTERS[register] ?? `register ${hex(register)}`;
        const line = write ? "mosi" : "miso";
        const values = rest.map((word) => word[line]);
        s.put(first.start, last.end, "commands", `${write ? "W_REGISTER" : "R_REGISTER"} ${name}`);
        if (values.length === 0) {
          s.put(first.start, first.end, "errors", `${write ? "W_REGISTER" : "R_REGISTER"} ${name} with no value`);
        } else if (ADDRESSES.has(register)) {
          const address = values.slice(0, width).reverse().map((value) => value.toString(16).toUpperCase().padStart(2, "0")).join("");
          s.put(rest[0].start, last.end, "registers", `${name} ${write ? "←" : "="} 0x${address}`);
        } else {
          const value = values[0];
          const said = meaning(register, value);
          s.put(rest[0].start, rest[0].end, "registers", `${name} ${write ? "←" : "="} ${hex(value)}${said ? `: ${said}` : ""}`);
          if (register === 0x03 && (value & 3)) width = (value & 3) + 2;
        }
        s.out(first.start, last.end, { command: write ? "W_REGISTER" : "R_REGISTER", register, values, status: first.miso });
        return;
      }
      const simple = { 0xe1: "FLUSH_TX", 0xe2: "FLUSH_RX", 0xe3: "REUSE_TX_PL", 0xff: "NOP", 0x50: "ACTIVATE" };
      if (simple[command]) {
        s.put(first.start, last.end, "commands", simple[command]);
        s.out(first.start, last.end, { command: simple[command], status: first.miso });
        return;
      }
      if (command === 0x60) {
        const size = rest[0]?.miso;
        s.put(first.start, last.end, "commands", `R_RX_PL_WID${size === undefined ? "" : `: ${size} bytes`}`);
        if (size > 32) s.put(first.start, last.end, "errors", `a payload of ${size} bytes: more than 32 is wrong, flush RX`);
        s.out(first.start, last.end, { command: "R_RX_PL_WID", width: size, status: first.miso });
        return;
      }
      const payloads = { 0x61: ["R_RX_PAYLOAD", "miso"], 0xa0: ["W_TX_PAYLOAD", "mosi"], 0xb0: ["W_TX_PAYLOAD_NOACK", "mosi"] };
      if (payloads[command] || (command & 0xf8) === 0xa8) {
        const [name, line] = payloads[command] ?? [`W_ACK_PAYLOAD pipe ${command & 7}`, "mosi"];
        s.put(first.start, last.end, "commands", `${name}: ${rest.length} byte${rest.length === 1 ? "" : "s"}`);
        showPayload(rest, line);
        if (rest.length > 32) s.put(first.start, last.end, "errors", `${rest.length} bytes: a payload holds 32`);
        s.out(first.start, last.end, { command: name, payload: rest.map((word) => word[line]), status: first.miso });
        return;
      }
      s.put(first.start, first.end, "commands", `${hex(command)}?`);
      s.put(first.start, first.end, "errors", `${hex(command)} is no nRF24L01+ command`);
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
