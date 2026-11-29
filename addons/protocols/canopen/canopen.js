// CANopen (CiA 301) on top of CAN: each frame by its COB-ID's function and
// node: NMT commands, SYNC, TIME, emergencies with their error codes, PDOs,
// heartbeats and boot-up with the node's state, and SDOs, expedited and
// segmented, with the object's index and sub-index, the name of the common
// ones, the value, and abort codes in words. Written as any decoder in your
// decoders folder is.

const hex = (value, digits = 2) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;

const NMT = { 0x01: "Start", 0x02: "Stop", 0x80: "Enter pre-operational", 0x81: "Reset node", 0x82: "Reset communication" };
const STATES = { 0x00: "boot-up", 0x04: "stopped", 0x05: "operational", 0x7f: "pre-operational" };
const OBJECTS = {
  0x1000: "Device type", 0x1001: "Error register", 0x1003: "Pre-defined error field", 0x1005: "COB-ID SYNC", 0x1008: "Device name",
  0x1009: "Hardware version", 0x100a: "Software version", 0x100c: "Guard time", 0x1010: "Store parameters", 0x1011: "Restore defaults",
  0x1014: "COB-ID EMCY", 0x1016: "Consumer heartbeat time", 0x1017: "Producer heartbeat time", 0x1018: "Identity",
  0x6040: "Controlword", 0x6041: "Statusword", 0x6060: "Modes of operation", 0x6061: "Modes of operation display", 0x6064: "Position actual value",
  0x606c: "Velocity actual value", 0x6071: "Target torque", 0x6077: "Torque actual value", 0x607a: "Target position", 0x6081: "Profile velocity",
  0x6083: "Profile acceleration", 0x6084: "Profile deceleration", 0x60ff: "Target velocity",
};
const ABORTS = {
  0x05030000: "toggle bit not alternated", 0x05040000: "SDO protocol timed out", 0x05040001: "command specifier not valid",
  0x05040005: "out of memory", 0x06010000: "unsupported access", 0x06010001: "read of a write-only object", 0x06010002: "write to a read-only object",
  0x06020000: "object does not exist", 0x06040041: "object cannot be mapped to a PDO", 0x06040042: "PDO length exceeded",
  0x06060000: "access failed: hardware error", 0x06070010: "data type does not match", 0x06070012: "data type too long", 0x06070013: "data type too short",
  0x06090011: "sub-index does not exist", 0x06090030: "value range exceeded", 0x06090031: "value too high", 0x06090032: "value too low",
  0x08000000: "general error", 0x08000020: "data cannot be stored", 0x08000021: "data cannot be stored: local control", 0x08000022: "data cannot be stored: device state",
};

function objectName(index) {
  if (OBJECTS[index]) return OBJECTS[index];
  if (index >= 0x1400 && index <= 0x15ff) return `RPDO${index - 0x1400 + 1} communication`;
  if (index >= 0x1600 && index <= 0x17ff) return `RPDO${index - 0x1600 + 1} mapping`;
  if (index >= 0x1800 && index <= 0x19ff) return `TPDO${index - 0x1800 + 1} communication`;
  if (index >= 0x1a00 && index <= 0x1bff) return `TPDO${index - 0x1a00 + 1} mapping`;
  if (index >= 0x2000 && index <= 0x5fff) return "manufacturer";
  return "";
}

const le = (bytes) => bytes.reduce((sum, byte, index) => sum + byte * 2 ** (8 * index), 0);

export default {
  id: "canopen",
  name: "CANopen",
  version: "1.0.0",
  signima: "1.0.0",
  description: "CANopen on CAN: NMT, SYNC, EMCY, PDOs, heartbeats, and SDOs with objects and abort codes",
  on: "can",
  options: {},
  rows: { messages: "Messages", sdo: "SDO", errors: "Errors" },

  decode(s) {
    for (const item of s.input) {
      const frame = item.value;
      if (!frame || typeof frame !== "object" || frame.kind !== "frame" || frame.ext) continue;
      const { id, data = [], rtr } = frame;
      const node = id & 0x7f;
      const code = id >> 7;
      const say = (text) => s.put(item.start, item.end, "messages", text);
      const bytes = data.map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join(" ");
      if (id === 0x000) {
        const target = data[1] === 0 ? "all nodes" : `node ${data[1]}`;
        say(`NMT ${NMT[data[0]] ?? hex(data[0] ?? 0)}, ${target}`);
      } else if (id === 0x080) say(`SYNC${data.length ? ` ${data[0]}` : ""}`);
      else if (code === 1) {
        const error = le(data.slice(0, 2));
        say(`EMCY node ${node}: ${error === 0 ? "error reset" : `error ${hex(error, 4)}`}, register ${hex(data[2] ?? 0)}`);
        if (error !== 0) s.put(item.start, item.end, "errors", `node ${node}: emergency ${hex(error, 4)}`);
      } else if (id === 0x100) say("TIME");
      else if (code >= 3 && code <= 10) {
        const number = Math.floor((code - 3) / 2) + 1;
        say(`${code % 2 === 1 ? "TPDO" : "RPDO"}${number} node ${node}${rtr ? ", remote request" : `: ${bytes || "no data"}`}`);
      } else if (code === 11 || code === 12) {
        const request = code === 12;
        const command = data[0] ?? 0;
        const specifier = command >> 5;
        const index = le(data.slice(1, 3));
        const sub = data[3] ?? 0;
        const name = objectName(index);
        const object = `${hex(index, 4)}:${sub}${name ? ` ${name}` : ""}`;
        let text;
        if (specifier === 4) {
          const abort = le(data.slice(4, 8));
          text = `abort ${object}: ${ABORTS[abort] ?? hex(abort, 8)}`;
          s.put(item.start, item.end, "errors", `SDO node ${node}: ${ABORTS[abort] ?? hex(abort, 8)}`);
        } else if (request && specifier === 1) {
          const expedited = (command & 2) !== 0;
          const size = command & 1 ? 4 - ((command >> 2) & 3) : 4;
          text = expedited ? `write ${object} ← ${hex(le(data.slice(4, 4 + size)), size * 2)}` : `write ${object}: ${le(data.slice(4, 8))} bytes to come`;
        } else if (request && specifier === 2) text = `read ${object}`;
        else if (!request && specifier === 3) text = `written ${object}`;
        else if (!request && specifier === 2) {
          const expedited = (command & 2) !== 0;
          const size = command & 1 ? 4 - ((command >> 2) & 3) : 4;
          if (expedited) {
            const value = le(data.slice(4, 4 + size));
            const text4 = data.slice(4, 4 + size);
            const printable = text4.length > 1 && text4.every((byte) => byte >= 0x20 && byte < 0x7f);
            text = `${object} = ${hex(value, size * 2)}${printable ? ` '${String.fromCharCode(...text4)}'` : ""}`;
          } else text = `${object}: ${le(data.slice(4, 8))} bytes to come`;
        } else if (request && specifier === 0) text = `segment${command & 1 ? ", last" : ""}: ${bytes.slice(3)}`;
        else if (!request && specifier === 0) text = `segment${command & 1 ? ", last" : ""}: ${bytes.slice(3)}`;
        else if (request && specifier === 3) text = "next segment, please";
        else if (!request && specifier === 1) text = "segment taken";
        else text = `command ${hex(command)}`;
        say(`SDO ${request ? "request to" : "response from"} node ${node}`);
        s.put(item.start, item.end, "sdo", text);
        s.out(item.start, item.end, { sdo: true, node, request, index, sub, data });
        continue;
      } else if (code === 14) {
        const state = data[0] & 0x7f;
        say(state === 0 ? `Boot-up node ${node}` : `Heartbeat node ${node}: ${STATES[state] ?? hex(state)}`);
      } else if (id === 0x7e4 || id === 0x7e5) say(`LSS ${id === 0x7e5 ? "request" : "response"}: ${bytes}`);
      else say(`COB-ID ${hex(id, 3)}: ${bytes}`);
      s.out(item.start, item.end, { id, node, data });
    }
  },
};
