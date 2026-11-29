// SAE J1939, of trucks, buses and machines, on top of CAN's extended frames:
// each frame's priority, PGN, source and destination; common parameter groups
// in their units (engine speed, coolant temperature, vehicle speed, battery
// voltage, fuel level and the rest); requests, address claims and
// acknowledgements; the transport protocol (BAM and RTS/CTS) put back
// together; and DM1's active trouble codes, SPN and FMI. Written as any
// decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${(value >>> 0).toString(16).toUpperCase().padStart(digits, "0")}`;
const le = (bytes) => bytes.reduce((sum, byte, index) => sum + byte * 2 ** (8 * index), 0);
/** A value, unless its bytes are all 0xFF, which J1939 says is not available. */
const available = (bytes) => bytes.length > 0 && !bytes.every((byte) => byte === 0xff);

const PGNS = {
  59904: "Request", 59392: "Acknowledgment", 60160: "TP.DT", 60416: "TP.CM", 60928: "Address Claimed",
  61443: "EEC2", 61444: "EEC1", 65226: "DM1", 65227: "DM2", 65248: "VD", 65253: "HOURS", 65257: "LFC", 65262: "ET1",
  65263: "EFL/P1", 65265: "CCVS", 65266: "LFE", 65269: "AMB", 65270: "IC1", 65271: "VEP1", 65276: "DD", 65217: "HRVD", 64965: "ECUID",
};
const FMI = [
  "above normal, most severe", "below normal, most severe", "erratic", "voltage high", "voltage low", "current low or open", "current high or short",
  "mechanical system not responding", "abnormal frequency", "abnormal update rate", "abnormal rate of change", "root cause unknown", "bad device",
  "out of calibration", "special instructions", "above normal, least severe", "above normal, moderately severe", "below normal, least severe",
  "below normal, moderately severe", "received network data in error", "data drifted high", "data drifted low",
];

/** What a parameter group's data says, for the groups this decoder knows. */
function meaning(pgn, d) {
  const parts = [];
  const add = (bytes, scale, offset, unit, label) => {
    if (available(bytes)) parts.push(`${label} ${(le(bytes) * scale + offset).toFixed(scale < 1 ? 1 : 0)} ${unit}`);
  };
  switch (pgn) {
    case 61444:
      add(d.slice(3, 5), 0.125, 0, "rpm", "engine");
      add(d.slice(2, 3), 1, -125, "%", "torque");
      break;
    case 61443:
      add(d.slice(1, 2), 0.4, 0, "%", "accelerator");
      add(d.slice(2, 3), 1, 0, "%", "load");
      break;
    case 65262:
      add(d.slice(0, 1), 1, -40, "°C", "coolant");
      add(d.slice(1, 2), 1, -40, "°C", "fuel");
      add(d.slice(2, 4), 0.03125, -273, "°C", "oil");
      break;
    case 65265:
      add(d.slice(1, 3), 1 / 256, 0, "km/h", "speed");
      break;
    case 65271:
      add(d.slice(4, 6), 0.05, 0, "V", "battery");
      break;
    case 65276:
      add(d.slice(1, 2), 0.4, 0, "%", "fuel level");
      break;
    case 65263:
      add(d.slice(3, 4), 4, 0, "kPa", "oil pressure");
      add(d.slice(2, 3), 0.4, 0, "%", "oil level");
      break;
    case 65253:
      add(d.slice(0, 4), 0.05, 0, "h", "engine hours");
      break;
    case 65269:
      add(d.slice(0, 1), 0.5, 0, "kPa", "barometer");
      add(d.slice(3, 5), 0.03125, -273, "°C", "ambient");
      break;
    case 65270:
      add(d.slice(1, 2), 2, 0, "kPa", "boost");
      add(d.slice(2, 3), 1, -40, "°C", "intake");
      break;
    case 65266:
      add(d.slice(0, 2), 0.05, 0, "L/h", "fuel rate");
      break;
    case 65248:
      add(d.slice(4, 8), 0.125, 0, "km", "distance");
      break;
    case 65217:
      add(d.slice(0, 4), 0.005, 0, "km", "distance");
      break;
    default:
      return "";
  }
  return parts.join(", ");
}

/** DM1's lamps and active trouble codes. */
function dm1(d) {
  const lamps = [[6, "MIL"], [4, "red stop"], [2, "amber warning"], [0, "protect"]].filter(([bit]) => ((d[0] ?? 0) >> bit) & 1).map(([, name]) => name);
  const codes = [];
  for (let at = 2; at + 3 < d.length; at += 4) {
    const spn = d[at] | (d[at + 1] << 8) | ((d[at + 2] >> 5) << 16);
    const fmi = d[at + 2] & 0x1f;
    if (spn === 0 && fmi === 0) continue;
    const count = d[at + 3] & 0x7f;
    codes.push(`SPN ${spn} FMI ${fmi} (${FMI[fmi] ?? "?"}), ${count} time${count === 1 ? "" : "s"}`);
  }
  return [lamps.length ? `lamps: ${lamps.join(", ")}` : "no lamps", ...(codes.length ? codes : ["no active codes"])].join("; ");
}

export default {
  id: "j1939",
  name: "J1939",
  version: "1.0.0",
  signima: "1.0.0",
  description: "SAE J1939 on CAN: PGNs, sources and destinations, values in units, transport protocol and DM1 codes",
  on: "can",
  options: {},
  rows: { messages: "Messages", values: "Values", errors: "Errors" },

  decode(s) {
    // Transport sessions being put back together, by source and destination.
    const sessions = new Map();

    const group = (pgn, data, start, end, source, destination) => {
      const name = PGNS[pgn];
      const said = pgn === 65226 || pgn === 65227 ? dm1(data) : meaning(pgn, data);
      if (said) s.put(start, end, "values", said);
      s.out(start, end, { pgn, name: name ?? null, source, destination, data });
    };

    for (const item of s.input) {
      const frame = item.value;
      if (!frame || typeof frame !== "object" || frame.kind !== "frame" || !frame.ext) continue;
      const { id, data = [] } = frame;
      const priority = Math.floor(id / 2 ** 26) & 7;
      const dp = Math.floor(id / 2 ** 24) & 3;
      const pf = Math.floor(id / 2 ** 16) & 0xff;
      const ps = Math.floor(id / 2 ** 8) & 0xff;
      const source = id & 0xff;
      const broadcast = pf >= 240;
      const pgn = (dp << 16) | (pf << 8) | (broadcast ? ps : 0);
      const destination = broadcast ? 0xff : ps;
      const name = PGNS[pgn] ?? (pgn >= 65280 && pgn <= 65535 ? "proprietary B" : pgn === 61184 ? "proprietary A" : "");
      const route = `${hex(source)} → ${destination === 0xff ? "all" : hex(destination)}`;
      s.put(item.start, item.end, "messages", `PGN ${pgn}${name ? ` ${name}` : ""}, ${route}, priority ${priority}`);

      if (pgn === 59904 && data.length >= 3) {
        const asked = le(data.slice(0, 3));
        s.put(item.start, item.end, "values", `asks for PGN ${asked}${PGNS[asked] ? ` ${PGNS[asked]}` : ""}`);
      } else if (pgn === 60928) {
        const identity = data.slice(0, 8);
        const number = le(identity.slice(0, 3)) & 0x1fffff;
        const maker = (le(identity.slice(2, 4)) >> 5) & 0x7ff;
        s.put(item.start, item.end, "values", `claims ${hex(source)}: identity ${number}, maker ${maker}`);
      } else if (pgn === 59392) {
        const control = ["ACK", "NACK", "access denied", "cannot respond"][data[0]] ?? `control ${data[0]}`;
        s.put(item.start, item.end, "values", `${control} for PGN ${le(data.slice(5, 8))}`);
      } else if (pgn === 60416) {
        const control = data[0];
        const carried = le(data.slice(5, 8));
        const key = `${source}>${destination}`;
        if (control === 16 || control === 32) {
          sessions.set(key, { size: le(data.slice(1, 3)), packets: data[3], pgn: carried, bytes: [], start: item.start, bam: control === 32 });
          s.put(item.start, item.end, "values", `${control === 32 ? "BAM" : "RTS"}: PGN ${carried}${PGNS[carried] ? ` ${PGNS[carried]}` : ""}, ${le(data.slice(1, 3))} bytes in ${data[3]} packets`);
        } else if (control === 17) s.put(item.start, item.end, "values", `CTS: ${data[1]} packets from ${data[2]}`);
        else if (control === 19) s.put(item.start, item.end, "values", `end of message ACK: ${le(data.slice(1, 3))} bytes`);
        else if (control === 255) {
          s.put(item.start, item.end, "values", `abort, reason ${data[1]}`);
          s.put(item.start, item.end, "errors", `transport aborted, reason ${data[1]}`);
        }
      } else if (pgn === 60160) {
        const key = `${source}>${destination}`;
        const session = sessions.get(key) ?? sessions.get(`${source}>255`);
        if (!session) {
          s.put(item.start, item.end, "values", `packet ${data[0]} of no session`);
          continue;
        }
        session.bytes.push(...data.slice(1, 8));
        s.put(item.start, item.end, "values", `packet ${data[0]} of ${session.packets}`);
        if (data[0] >= session.packets) {
          const whole = session.bytes.slice(0, session.size);
          s.put(session.start, item.end, "messages", `PGN ${session.pgn}${PGNS[session.pgn] ? ` ${PGNS[session.pgn]}` : ""}: ${whole.length} bytes put back together`);
          group(session.pgn, whole, session.start, item.end, source, destination);
          sessions.delete(key);
          sessions.delete(`${source}>255`);
        }
        continue;
      } else {
        group(pgn, data, item.start, item.end, source, destination);
        continue;
      }
      s.out(item.start, item.end, { pgn, name: name || null, source, destination, data });
    }
  },
};
