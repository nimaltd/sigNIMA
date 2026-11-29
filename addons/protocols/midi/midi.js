// MIDI 1.0 on top of UART at 31250 baud: each message by name, with its
// channel, notes as C4 and the like, velocities, controllers by name, program
// changes, pitch bend from its middle, system exclusive with its maker,
// running status, and real-time messages wherever they come. Written as any
// decoder in your decoders folder is.

const NOTES = ["C", "C#", "D", "D#", "E", "F", "F#", "G", "G#", "A", "A#", "B"];
const note = (value) => `${NOTES[value % 12]}${Math.floor(value / 12) - 1}`;
const CONTROLLERS = {
  0: "bank select", 1: "modulation", 2: "breath", 4: "foot", 5: "portamento time", 7: "volume", 8: "balance", 10: "pan", 11: "expression",
  32: "bank select LSB", 64: "sustain", 65: "portamento", 66: "sostenuto", 67: "soft pedal", 71: "resonance", 74: "cutoff",
  120: "all sound off", 121: "reset all controllers", 122: "local control", 123: "all notes off", 124: "omni off", 125: "omni on", 126: "mono", 127: "poly",
};
const REALTIME = { 0xf8: "Clock", 0xfa: "Start", 0xfb: "Continue", 0xfc: "Stop", 0xfe: "Active sensing", 0xff: "Reset" };
const MAKERS = { 0x01: "Sequential", 0x41: "Roland", 0x42: "Korg", 0x43: "Yamaha", 0x44: "Casio", 0x47: "Akai", 0x7d: "non-commercial", 0x7e: "universal non-real-time", 0x7f: "universal real-time" };
/** How many data bytes a status byte takes. */
const lengthOf = (status) => ([0xc0, 0xd0].includes(status & 0xf0) ? 1 : status < 0xf0 ? 2 : { 0xf1: 1, 0xf2: 2, 0xf3: 1 }[status] ?? 0);

export default {
  id: "midi",
  name: "MIDI",
  version: "1.0.0",
  signima: "1.0.0",
  description: "MIDI 1.0 on UART at 31250 baud: notes, controllers, programs, pitch bend, SysEx and real-time",
  on: "uart",
  options: {},
  rows: { messages: "Messages", errors: "Errors" },

  decode(s) {
    let status = null;
    let data = [];
    let start = 0;
    /** Whether the status byte itself began this message, or running status did. */
    let statusSent = false;
    let sysex = null;

    const message = (status, values, from, to) => {
      const channel = (status & 15) + 1;
      const kind = status & 0xf0;
      let text;
      if (kind === 0x90 && values[1] > 0) text = `Note on ${note(values[0])}, velocity ${values[1]}`;
      else if (kind === 0x80 || kind === 0x90) text = `Note off ${note(values[0])}${kind === 0x80 ? `, velocity ${values[1]}` : ""}`;
      else if (kind === 0xa0) text = `Key pressure ${note(values[0])}, ${values[1]}`;
      else if (kind === 0xb0) text = `Control ${values[0]}${CONTROLLERS[values[0]] ? ` ${CONTROLLERS[values[0]]}` : ""} = ${values[1]}`;
      else if (kind === 0xc0) text = `Program ${values[0] + 1}`;
      else if (kind === 0xd0) text = `Channel pressure ${values[0]}`;
      else if (kind === 0xe0) text = `Pitch bend ${((values[1] << 7) | values[0]) - 8192}`;
      else if (status === 0xf1) text = `Time code quarter frame ${values[0] >> 4}: ${values[0] & 15}`;
      else if (status === 0xf2) text = `Song position ${(values[1] << 7) | values[0]} beats`;
      else if (status === 0xf3) text = `Song select ${values[0]}`;
      else if (status === 0xf6) text = "Tune request";
      else text = `0x${status.toString(16).toUpperCase()}`;
      s.put(from, to, "messages", status < 0xf0 ? `Ch ${channel}: ${text}` : text);
      s.out(from, to, { status, channel: status < 0xf0 ? channel : null, data: values, text });
    };

    for (const item of s.input) {
      const value = item.value;
      if (typeof value !== "number") continue;
      if (value >= 0xf8) {
        // Real-time messages may come between any two bytes, even inside another message.
        s.put(item.start, item.end, "messages", REALTIME[value] ?? `0x${value.toString(16).toUpperCase()}`);
        s.out(item.start, item.end, { status: value, data: [] });
        continue;
      }
      if (value === 0xf0) {
        sysex = { start: item.start, bytes: [] };
        status = null;
        continue;
      }
      if (sysex) {
        if (value === 0xf7 || value & 0x80) {
          const maker = sysex.bytes[0];
          const name = MAKERS[maker] ?? (maker === 0 && sysex.bytes.length >= 3 ? `maker 00 ${sysex.bytes[1].toString(16).padStart(2, "0")} ${sysex.bytes[2].toString(16).padStart(2, "0")}` : `maker 0x${(maker ?? 0).toString(16).toUpperCase()}`);
          s.put(sysex.start, item.end, "messages", `SysEx ${name}: ${sysex.bytes.length} bytes`);
          if (value !== 0xf7) s.put(sysex.start, item.end, "errors", "SysEx with no F7 at its end");
          s.out(sysex.start, item.end, { status: 0xf0, data: sysex.bytes });
          sysex = null;
          if (value === 0xf7) continue;
        } else {
          sysex.bytes.push(value);
          continue;
        }
      }
      if (value & 0x80) {
        if (status !== null && data.length > 0) s.put(start, item.start, "errors", "a message cut short");
        status = value;
        data = [];
        start = item.start;
        statusSent = true;
        if (lengthOf(status) === 0) {
          message(status, [], item.start, item.end);
          status = status < 0xf0 ? status : null;
        }
        continue;
      }
      if (status === null) {
        s.put(item.start, item.end, "errors", `data 0x${value.toString(16).toUpperCase()} with no status before it`);
        continue;
      }
      if (data.length === 0 && !statusSent) start = item.start;
      data.push(value);
      if (data.length === lengthOf(status)) {
        message(status, data, start, item.end);
        data = [];
        // Running status: channel messages keep their status for the next data.
        if (status >= 0xf0) status = null;
        statusSent = false;
      }
    }
  },
};
