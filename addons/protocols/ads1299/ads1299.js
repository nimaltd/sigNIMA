// TI's ADS1299, the 4, 6 and 8 channel EEG and biopotential front end, on top
// of SPI (mode 1, MSB first, 8-bit words): its commands, the registers read and
// written with what they say, and each data frame's status and channels in µV.
//
// The gain of each channel is read from its CHnSET register, when the capture
// has it written or read, and the number of channels from the ID register.
// Several chips daisy-chained show one frame after another. Written as any
// decoder in your decoders folder is.

const COMMANDS = {
  0x02: "WAKEUP",
  0x04: "STANDBY",
  0x06: "RESET",
  0x08: "START",
  0x0a: "STOP",
  0x10: "RDATAC",
  0x11: "SDATAC",
  0x12: "RDATA",
};

const REGISTERS = [
  "ID",
  "CONFIG1",
  "CONFIG2",
  "CONFIG3",
  "LOFF",
  "CH1SET",
  "CH2SET",
  "CH3SET",
  "CH4SET",
  "CH5SET",
  "CH6SET",
  "CH7SET",
  "CH8SET",
  "BIAS_SENSP",
  "BIAS_SENSN",
  "LOFF_SENSP",
  "LOFF_SENSN",
  "LOFF_FLIP",
  "LOFF_STATP",
  "LOFF_STATN",
  "GPIO",
  "MISC1",
  "MISC2",
  "CONFIG4",
];

/** CHnSET's GAIN bits, 6 to 4; 7 is reserved. */
const GAINS = [1, 2, 4, 6, 8, 12, 24];
/** CONFIG1's DR bits, 2 to 0, in samples a second. */
const RATES = [16000, 8000, 4000, 2000, 1000, 500, 250];
/** CHnSET's MUX bits, 2 to 0. */
const INPUTS = ["normal", "shorted", "bias measure", "supply", "temperature", "test signal", "bias drive P", "bias drive N"];

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;
const nameOf = (register) => REGISTERS[register] ?? `register ${hex(register)}`;

/** What a register's value says, where there is more to say than its bits. */
function meaning(register, value) {
  if (register === 0) {
    const channels = [4, 6, 8][value & 3];
    const device = (value >> 2) & 3;
    return device === 3 && channels ? `ADS1299, ${channels} channels` : `device ${device}, channels ${value & 3}`;
  }
  if (register === 1) {
    const rate = RATES[value & 7];
    return [
      rate ? `${rate} SPS` : "rate 7",
      value & 0x40 ? "multiple readback" : "daisy chain",
      value & 0x20 ? "clock out" : "",
    ]
      .filter(Boolean)
      .join(", ");
  }
  if (register >= 5 && register <= 12) {
    const gain = GAINS[(value >> 4) & 7];
    return [
      value & 0x80 ? "off" : "on",
      gain ? `gain ${gain}` : "gain 7",
      value & 0x08 ? "SRB2" : "",
      INPUTS[value & 7],
    ]
      .filter(Boolean)
      .join(", ");
  }
  return "";
}

/** A voltage in the unit that reads best. */
function volts(microvolts) {
  return Math.abs(microvolts) >= 1000 ? `${(microvolts / 1000).toFixed(3)} mV` : `${microvolts.toFixed(2)} µV`;
}

export default {
  id: "ads1299",
  name: "ADS1299",
  version: "1.0.0",
  signima: "0.0.1",
  description: "TI ADS1299 EEG front end on SPI: commands, registers, and each channel in µV",
  on: "spi",
  group: "device",
  options: {
    channels: { name: "Channels", default: "auto", values: ["auto", "4", "6", "8"] },
    gain: { name: "Gain (auto: from CHnSET)", default: "auto", values: ["auto", "1", "2", "4", "6", "8", "12", "24"] },
    vref: { name: "VREF (V)", default: 4.5 },
  },
  rows: {
    commands: "Commands",
    registers: "Registers",
    status: "Status",
    ch1: "CH1",
    ch2: "CH2",
    ch3: "CH3",
    ch4: "CH4",
    ch5: "CH5",
    ch6: "CH6",
    ch7: "CH7",
    ch8: "CH8",
    errors: "Errors",
  },

  decode(s) {
    const vref = Number(s.options.vref) || 4.5;
    // Each channel's gain: as chosen, or as its CHnSET says once it is seen; 24 after a reset.
    const fixedGain = s.options.gain === "auto" ? null : Number(s.options.gain);
    const gains = Array.from({ length: 8 }, () => fixedGain ?? 24);
    let channels = s.options.channels === "auto" ? 8 : Number(s.options.channels);
    // It powers up reading continuously: a frame of zeros on MOSI is data until SDATAC.
    let continuous = true;
    let readOnce = false;

    /** What a register now holds, as written or read. */
    const learn = (register, value) => {
      if (register >= 5 && register <= 12 && fixedGain === null) gains[register - 5] = GAINS[(value >> 4) & 7] ?? gains[register - 5];
      if (register === 0 && s.options.channels === "auto") channels = [4, 6, 8][value & 3] ?? channels;
    };

    /** A data frame from `at`: the status, then each channel's 24 bits. Gives the bytes it took, or 0. */
    const frame = (bytes, at) => {
      const size = 3 + 3 * channels;
      if (bytes.length - at < size) {
        s.put(bytes[at].start, bytes[bytes.length - 1].end, "errors", `a data frame of ${bytes.length - at} bytes, not ${size}`);
        return 0;
      }
      const word = (place) => (bytes[place].miso << 16) | (bytes[place + 1].miso << 8) | bytes[place + 2].miso;
      const status = word(at);
      const statusEnd = bytes[at + 2].end;
      if (status >> 20 !== 0xc) {
        s.put(bytes[at].start, statusEnd, "errors", `status ${hex(status, 6)}: it starts 1100 in a frame`);
      }
      const loffP = (status >> 12) & 0xff;
      const loffN = (status >> 4) & 0xff;
      const off = [];
      for (let channel = 0; channel < 8; channel++) {
        if ((loffP | loffN) & (1 << channel)) off.push(channel + 1);
      }
      s.put(
        bytes[at].start,
        statusEnd,
        "status",
        `${off.length ? `lead off: ${off.map((channel) => `CH${channel}`).join(" ")}` : "leads on"}, GPIO ${hex(status & 0xf, 1)}`,
      );
      const codes = [];
      const microvolts = [];
      for (let channel = 0; channel < channels; channel++) {
        const place = at + 3 + channel * 3;
        let code = word(place);
        if (code & 0x800000) code -= 0x1000000;
        const value = (code * 2 * vref) / gains[channel] / 2 ** 24 * 1e6;
        codes.push(code);
        microvolts.push(value);
        s.put(bytes[place].start, bytes[place + 2].end, `ch${channel + 1}`, volts(value));
      }
      s.out(bytes[at].start, bytes[at + size - 1].end, { status, leadOff: off, codes, microvolts });
      return size;
    };

    /** The words of one selection of the chip, MOSI and MISO, read command by command. */
    const transaction = (bytes) => {
      let at = 0;
      while (at < bytes.length) {
        const byte = bytes[at];
        const command = byte.mosi;
        const isCommand = COMMANDS[command] !== undefined || (command & 0xe0) === 0x20 || (command & 0xe0) === 0x40;
        if (!isCommand && (continuous || readOnce)) {
          readOnce = false;
          const took = frame(bytes, at);
          if (took === 0) return;
          at += took;
          continue;
        }
        if (COMMANDS[command]) {
          s.put(byte.start, byte.end, "commands", COMMANDS[command]);
          if (command === 0x10) continuous = true;
          if (command === 0x11) continuous = false;
          if (command === 0x12) readOnce = true;
          if (command === 0x06 && fixedGain === null) gains.fill(24);
          at += 1;
          continue;
        }
        if ((command & 0xe0) === 0x20 || (command & 0xe0) === 0x40) {
          const write = (command & 0xe0) === 0x40;
          const first = command & 0x1f;
          if (at + 1 >= bytes.length) {
            s.put(byte.start, byte.end, "errors", `${write ? "WREG" : "RREG"} with no count after it`);
            return;
          }
          const count = (bytes[at + 1].mosi & 0x1f) + 1;
          const values = bytes.slice(at + 2, at + 2 + count);
          const last = bytes[Math.min(bytes.length - 1, at + 1 + count)];
          const span = count === 1 ? nameOf(first) : `${nameOf(first)} to ${nameOf(first + count - 1)}`;
          s.put(byte.start, last.end, "commands", `${write ? "WREG" : "RREG"} ${span}`);
          values.forEach((item, index) => {
            const register = first + index;
            const value = write ? item.mosi : item.miso;
            const said = meaning(register, value);
            s.put(item.start, item.end, "registers", `${nameOf(register)} ${write ? "←" : "="} ${hex(value)}${said ? `: ${said}` : ""}`);
            learn(register, value);
          });
          if (values.length < count) {
            s.put(byte.start, last.end, "errors", `${count} registers asked for, and ${values.length} came`);
          }
          s.out(byte.start, last.end, {
            command: write ? "WREG" : "RREG",
            register: first,
            values: values.map((item) => (write ? item.mosi : item.miso)),
          });
          at += 2 + count;
          continue;
        }
        // A word that is no command, outside a data frame: a zero is a pause, anything else is wrong.
        if (command !== 0) s.put(byte.start, byte.end, "errors", `${hex(command)} is no command`);
        at += 1;
      }
    };

    let words = [];
    for (const item of s.input) {
      const value = item.value;
      if (!value || typeof value !== "object") continue;
      if (value.release) {
        if (words.length > 0) transaction(words);
        words = [];
      } else if (typeof value.mosi === "number" || typeof value.miso === "number") {
        words.push({ start: item.start, end: item.end, mosi: value.mosi ?? 0, miso: value.miso ?? 0 });
      }
    }
    if (words.length > 0) transaction(words);
  },
};
