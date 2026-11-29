// Semtech's SX1276, SX1277, SX1278 and SX1279 LoRa radios (HopeRF's RFM95 to
// RFM98 too) on top of SPI (mode 0, MSB first, 8-bit words, CS connected):
// each register read or written, its top bit 1 for a write, with names and
// what the value says, in LoRa or FSK mode as RegOpMode sets it; the carrier
// frequency from RegFrf; and the payload going through the FIFO. Written as
// any decoder in your decoders folder is.

const COMMON = {
  0x00: "RegFifo",
  0x01: "RegOpMode",
  0x06: "RegFrfMsb",
  0x07: "RegFrfMid",
  0x08: "RegFrfLsb",
  0x09: "RegPaConfig",
  0x0a: "RegPaRamp",
  0x0b: "RegOcp",
  0x0c: "RegLna",
  0x40: "RegDioMapping1",
  0x41: "RegDioMapping2",
  0x42: "RegVersion",
  0x44: "RegPllHop",
  0x4b: "RegTcxo",
  0x4d: "RegPaDac",
  0x5b: "RegFormerTemp",
  0x5d: "RegBitRateFrac",
  0x61: "RegAgcRef",
  0x62: "RegAgcThresh1",
  0x63: "RegAgcThresh2",
  0x64: "RegAgcThresh3",
  0x70: "RegPll",
};

const LORA = {
  0x0d: "RegFifoAddrPtr",
  0x0e: "RegFifoTxBaseAddr",
  0x0f: "RegFifoRxBaseAddr",
  0x10: "RegFifoRxCurrentAddr",
  0x11: "RegIrqFlagsMask",
  0x12: "RegIrqFlags",
  0x13: "RegRxNbBytes",
  0x14: "RegRxHeaderCntValueMsb",
  0x15: "RegRxHeaderCntValueLsb",
  0x16: "RegRxPacketCntValueMsb",
  0x17: "RegRxPacketCntValueLsb",
  0x18: "RegModemStat",
  0x19: "RegPktSnrValue",
  0x1a: "RegPktRssiValue",
  0x1b: "RegRssiValue",
  0x1c: "RegHopChannel",
  0x1d: "RegModemConfig1",
  0x1e: "RegModemConfig2",
  0x1f: "RegSymbTimeoutLsb",
  0x20: "RegPreambleMsb",
  0x21: "RegPreambleLsb",
  0x22: "RegPayloadLength",
  0x23: "RegMaxPayloadLength",
  0x24: "RegHopPeriod",
  0x25: "RegFifoRxByteAddr",
  0x26: "RegModemConfig3",
  0x28: "RegFeiMsb",
  0x29: "RegFeiMid",
  0x2a: "RegFeiLsb",
  0x2c: "RegRssiWideband",
  0x31: "RegDetectOptimize",
  0x33: "RegInvertIQ",
  0x37: "RegDetectionThreshold",
  0x39: "RegSyncWord",
};

const FSK = {
  0x02: "RegBitrateMsb",
  0x03: "RegBitrateLsb",
  0x04: "RegFdevMsb",
  0x05: "RegFdevLsb",
  0x0d: "RegRxConfig",
  0x0e: "RegRssiConfig",
  0x0f: "RegRssiCollision",
  0x10: "RegRssiThresh",
  0x11: "RegRssiValue",
  0x12: "RegRxBw",
  0x13: "RegAfcBw",
  0x1f: "RegPreambleDetect",
  0x25: "RegPreambleMsb",
  0x26: "RegPreambleLsb",
  0x27: "RegSyncConfig",
  0x28: "RegSyncValue1",
  0x29: "RegSyncValue2",
  0x2a: "RegSyncValue3",
  0x2b: "RegSyncValue4",
  0x30: "RegPacketConfig1",
  0x31: "RegPacketConfig2",
  0x32: "RegPayloadLength",
  0x33: "RegNodeAdrs",
  0x34: "RegBroadcastAdrs",
  0x35: "RegFifoThresh",
  0x3e: "RegIrqFlags1",
  0x3f: "RegIrqFlags2",
};

const MODES = ["SLEEP", "STDBY", "FSTX", "TX", "FSRX", "RXCONTINUOUS", "RXSINGLE", "CAD"];
const BANDWIDTHS = ["7.8", "10.4", "15.6", "20.8", "31.25", "41.7", "62.5", "125", "250", "500"];
const IRQS = ["CadDetected", "FhssChangeChannel", "CadDone", "TxDone", "ValidHeader", "PayloadCrcError", "RxDone", "RxTimeout"];

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

export default {
  id: "sx127x",
  name: "SX127x LoRa (SX1276, RFM95)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "Semtech SX1276/77/78/79 radios on SPI: registers, frequency, modes and the FIFO",
  on: "spi",
  group: "device",
  options: {
    crystal: { name: "Crystal (MHz)", default: 32 },
    text: { name: "FIFO as text", default: false },
  },
  rows: { registers: "Registers", radio: "Radio", fifo: "FIFO", errors: "Errors" },

  decode(s) {
    const crystal = (Number(s.options.crystal) || 32) * 1e6;
    let lora = true;
    const frf = [null, null, null];

    const nameOf = (address) => COMMON[address] ?? (lora ? LORA : FSK)[address] ?? `Reg ${hex(address)}`;

    const meaning = (address, value) => {
      if (address === 0x01) {
        const parts = [value & 0x80 ? "LoRa" : `FSK${(value & 0x60) === 0x20 ? "/OOK" : ""}`, MODES[value & 7]];
        if (!(value & 8)) parts.push("HF");
        else parts.push("LF");
        return parts.join(", ");
      }
      if (address === 0x09) {
        const boost = (value & 0x80) !== 0;
        const power = value & 15;
        const max = 10.8 + 0.6 * ((value >> 4) & 7);
        return boost ? `PA_BOOST, ${2 + power} dBm` : `RFO, ${(max - 15 + power).toFixed(1)} dBm`;
      }
      if (address === 0x42) return value === 0x12 ? "SX1276/77/78/79" : "";
      if (!lora) return "";
      if (address === 0x12 || address === 0x11) {
        const set = IRQS.filter((_, bit) => value & (1 << bit));
        return set.length ? set.join(" ") : "none";
      }
      if (address === 0x1d) {
        const bandwidth = BANDWIDTHS[value >> 4];
        return `BW ${bandwidth ?? "?"} kHz, CR 4/${((value >> 1) & 7) + 4}, ${value & 1 ? "implicit" : "explicit"} header`;
      }
      if (address === 0x1e) return `SF ${value >> 4}${value & 4 ? ", CRC on" : ""}${value & 8 ? ", TX continuous" : ""}`;
      if (address === 0x26) return [value & 8 ? "low data rate optimize" : "", value & 4 ? "AGC auto" : ""].filter(Boolean).join(", ");
      if (address === 0x39) return value === 0x34 ? "LoRaWAN public" : value === 0x12 ? "private" : "";
      if (address === 0x22 || address === 0x13) return `${value} bytes`;
      if (address === 0x19) return `SNR ${((value << 24) >> 24) / 4} dB`;
      return "";
    };

    const transaction = (words) => {
      const first = words[0];
      const write = (first.mosi & 0x80) !== 0;
      const address = first.mosi & 0x7f;
      const values = words.slice(1);
      if (values.length === 0) {
        s.put(first.start, first.end, "errors", `${write ? "a write" : "a read"} of ${nameOf(address)} with no value`);
        return;
      }
      if (address === 0x00) {
        const line = write ? "mosi" : "miso";
        const bytes = values.map((word) => word[line]);
        values.forEach((word) => {
          const value = word[line];
          const printable = value >= 0x20 && value < 0x7f;
          s.put(word.start, word.end, "fifo", s.options.text && printable ? `'${String.fromCharCode(value)}'` : hex(value));
        });
        s.put(first.start, values[values.length - 1].end, "registers", `${write ? "FIFO write" : "FIFO read"}: ${bytes.length} byte${bytes.length === 1 ? "" : "s"}`);
        s.out(first.start, values[values.length - 1].end, { fifo: bytes, write });
        return;
      }
      values.forEach((word, index) => {
        const register = (address + index) & 0x7f;
        const value = write ? word.mosi : word.miso;
        if (register === 0x01) lora = (value & 0x80) !== 0;
        const said = meaning(register, value);
        s.put(word.start, word.end, "registers", `${nameOf(register)} ${write ? "←" : "="} ${hex(value)}${said ? `: ${said}` : ""}`);
        if (register === 0x01) s.put(word.start, word.end, "radio", MODES[value & 7]);
        if (register >= 0x06 && register <= 0x08) {
          frf[register - 6] = value;
          if (register === 0x08 && frf.every((part) => part !== null)) {
            const steps = frf[0] * 65536 + frf[1] * 256 + frf[2];
            s.put(word.start, word.end, "radio", `${((steps * crystal) / 2 ** 19 / 1e6).toFixed(3)} MHz`);
          }
        }
        if (register === 0x12 && lora && !write) {
          if (value & 0x20) s.put(word.start, word.end, "errors", "payload CRC error");
          if (value & 0x08) s.put(word.start, word.end, "radio", "TX done");
          if (value & 0x40) s.put(word.start, word.end, "radio", "RX done");
        }
      });
      s.out(first.start, values[values.length - 1].end, { register: address, write, values: values.map((word) => (write ? word.mosi : word.miso)) });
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
