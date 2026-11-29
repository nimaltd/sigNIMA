// NMEA 0183 sentences from GPS and GNSS receivers (u-blox, Quectel, MediaTek
// and the rest), on top of UART (9600 baud by default): each sentence with its
// checksum checked, and what GGA, RMC, GLL, GSA, GSV, VTG, ZDA and TXT say:
// time, position, fix, satellites, speed and course. Written as any decoder
// in your decoders folder is.

const SENTENCES = {
  GGA: "fix data", RMC: "recommended minimum", GLL: "position", GSA: "DOP and active satellites", GSV: "satellites in view",
  VTG: "course and speed", ZDA: "time and date", TXT: "text", GNS: "fix data", GST: "position error",
};
const TALKERS = { GP: "GPS", GL: "GLONASS", GA: "Galileo", GB: "BeiDou", BD: "BeiDou", GN: "GNSS", GQ: "QZSS", PQ: "QZSS" };
const QUALITY = ["no fix", "GPS fix", "DGPS fix", "PPS fix", "RTK fixed", "RTK float", "dead reckoning", "manual", "simulated"];

/** ddmm.mmmm and a hemisphere, as degrees. */
function degrees(text, hemisphere) {
  if (!text) return null;
  const dot = text.indexOf(".");
  const whole = dot < 0 ? text.length : dot;
  const value = Number(text.slice(0, whole - 2)) + Number(text.slice(whole - 2)) / 60;
  return `${value.toFixed(5)}° ${hemisphere || "?"}`;
}
const time = (text) => (text && text.length >= 6 ? `${text.slice(0, 2)}:${text.slice(2, 4)}:${text.slice(4)} UTC` : null);

/** What a sentence's fields say, for the sentences this decoder knows. */
function meaning(type, f) {
  const join = (...parts) => parts.filter((part) => part !== null && part !== undefined && part !== "").join(", ");
  switch (type) {
    case "GGA":
      return join(time(f[1]), degrees(f[2], f[3]), degrees(f[4], f[5]), QUALITY[Number(f[6])] ?? `quality ${f[6]}`, f[7] ? `${Number(f[7])} satellites` : null, f[9] ? `${f[9]} m` : null);
    case "RMC":
      return join(time(f[1]), f[2] === "A" ? "valid" : "no fix", degrees(f[3], f[4]), degrees(f[5], f[6]), f[7] ? `${(Number(f[7]) * 1.852).toFixed(1)} km/h` : null, f[8] ? `course ${f[8]}°` : null, f[9] ? `${Number(f[9].slice(4, 6)) >= 80 ? 19 : 20}${f[9].slice(4, 6)}-${f[9].slice(2, 4)}-${f[9].slice(0, 2)}` : null);
    case "GLL":
      return join(degrees(f[1], f[2]), degrees(f[3], f[4]), time(f[5]), f[6] === "A" ? "valid" : "no fix");
    case "GSA":
      return join(["", "no fix", "2D fix", "3D fix"][Number(f[2])] ?? null, `${f.slice(3, 15).filter(Boolean).length} satellites used`, f[15] ? `PDOP ${f[15]}` : null, f[16] ? `HDOP ${f[16]}` : null, f[17] ? `VDOP ${f[17]}` : null);
    case "GSV":
      return join(`message ${f[2]} of ${f[1]}`, `${Number(f[3])} satellites in view`);
    case "VTG":
      return join(f[1] ? `course ${f[1]}°` : null, f[7] ? `${f[7]} km/h` : null);
    case "ZDA":
      return join(time(f[1]), f[4] && f[3] && f[2] ? `${f[4]}-${f[3]}-${f[2]}` : null);
    case "TXT":
      return f[4] ?? "";
    default:
      return "";
  }
}

export default {
  id: "nmea0183",
  name: "NMEA 0183 (GPS)",
  version: "1.0.0",
  signima: "1.0.0",
  description: "GPS and GNSS sentences on UART: checksums, and time, position, fix, satellites and speed",
  on: "uart",
  group: "device",
  options: {},
  rows: { sentences: "Sentences", meaning: "Meaning", errors: "Errors" },

  decode(s) {
    let line = null;
    for (const item of s.input) {
      const value = item.value;
      if (typeof value !== "number") continue;
      const character = String.fromCharCode(value);
      if (character === "$" || character === "!") {
        if (line) s.put(line.start, line.end, "errors", `"${line.text.slice(0, 20)}..." with no end`);
        line = { text: character, start: item.start, end: item.end };
        continue;
      }
      if (!line) continue;
      if (character === "\r" || character === "\n") {
        const text = line.text;
        const star = text.lastIndexOf("*");
        const body = star >= 0 ? text.slice(1, star) : text.slice(1);
        const fields = body.split(",");
        const address = fields[0];
        const proprietary = address.startsWith("P");
        const type = proprietary ? address : address.slice(2);
        const talker = proprietary ? "proprietary" : TALKERS[address.slice(0, 2)] ?? address.slice(0, 2);
        s.put(line.start, line.end, "sentences", `${address}: ${SENTENCES[type] ?? type}${proprietary ? "" : `, ${talker}`}`);
        if (star >= 0) {
          let sum = 0;
          for (const ch of body) sum ^= ch.charCodeAt(0);
          const sent = parseInt(text.slice(star + 1, star + 3), 16);
          if (sent !== sum) s.put(line.start, line.end, "errors", `checksum ${text.slice(star + 1, star + 3)}, not ${sum.toString(16).toUpperCase().padStart(2, "0")}`);
        }
        const said = proprietary ? "" : meaning(type, fields);
        if (said) s.put(line.start, line.end, "meaning", said);
        s.out(line.start, line.end, { sentence: text, type: address, fields: fields.slice(1) });
        line = null;
        continue;
      }
      line.text += character;
      line.end = item.end;
      if (line.text.length > 100) {
        s.put(line.start, line.end, "errors", "a sentence longer than 82 characters");
        line = null;
      }
    }
  },
};
