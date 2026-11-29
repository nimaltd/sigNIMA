// Packets described in YAML or JSON, rather than written in code: the bytes a
// UART, SPI or I2C decoder found, split into packets, each read field by field
// as the description says, with names for values, bit fields and a CRC.
//
//   name: My sensor packet
//   on: uart
//   gap: 3.5 chars
//   frame:
//     - sync: 0xAA
//     - len: u8
//     - cmd: { type: u8, names: { 1: READ, 2: WRITE } }
//     - data: { bytes: len }
//     - crc: { type: crc16-modbus, over: [len, cmd, data] }

import { parse as parseYaml } from "yaml";
import type { Decoder, Session } from "./engine";

type Endian = "little" | "big";

export type CrcKind = "crc8" | "crc8-maxim" | "crc16-modbus" | "crc16-ccitt" | "crc16-xmodem" | "crc32" | "sum8" | "xor8";

/** One field of a packet, as the description says it. */
export type Field = {
  name: string;
  kind: "int" | "float" | "bytes" | "text" | "fixed" | "crc";
  /** Bytes, for a field of a fixed size. */
  size?: number;
  signed?: boolean;
  endian: Endian;
  /** For bytes and text: how many, a field holding how many, or the rest of the packet. */
  count?: number | string;
  /** For bytes and text: up to this byte, which is part of the field. */
  until?: number;
  /** For fixed bytes: what they must be. */
  fixed?: number[];
  names?: Map<number, string>;
  bits?: { name: string; high: number; low: number }[];
  crc?: CrcKind;
  /** The fields a CRC covers; all before it when not given. */
  over?: string[];
  show: "hex" | "dec";
  /** For numbers: what they are worth, as value × scale + offset, in `unit`, such as an ADC's codes in µV. */
  scale?: number;
  offset?: number;
  unit?: string;
};

/** A packet description, read and checked. */
export type Description = {
  id: string;
  name: string;
  description: string;
  on: string;
  /** For SPI: which line's bytes. */
  line?: "mosi" | "miso";
  /** "device" for a chip's or a device's packets; a protocol's otherwise. */
  group?: "device";
  /** For CAN: the frames whose data is a packet, by ID; all when not given. */
  ids?: number[];
  /** A pause this long ends a packet: in characters of the bytes underneath, or in seconds. */
  gap?: { value: number; unit: "chars" | "s" };
  /** Bytes that end a packet, not part of its fields. */
  end?: number[];
  frame: Field[];
};

const CRCS: Record<CrcKind, { size: number; endian: Endian }> = {
  crc8: { size: 1, endian: "big" },
  "crc8-maxim": { size: 1, endian: "big" },
  "crc16-modbus": { size: 2, endian: "little" },
  "crc16-ccitt": { size: 2, endian: "big" },
  "crc16-xmodem": { size: 2, endian: "big" },
  crc32: { size: 4, endian: "little" },
  sum8: { size: 1, endian: "big" },
  xor8: { size: 1, endian: "big" },
};

/** A CRC or checksum of some bytes. */
export function crc(kind: CrcKind, bytes: number[]): number {
  switch (kind) {
    case "crc8":
    case "crc8-maxim": {
      // CRC-8/SMBUS: poly 0x07; Dallas/Maxim: poly 0x31, reflected.
      const reflected = kind === "crc8-maxim";
      let value = 0;
      for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) {
          value = reflected
            ? value & 1
              ? (value >>> 1) ^ 0x8c
              : value >>> 1
            : value & 0x80
              ? ((value << 1) ^ 0x07) & 0xff
              : (value << 1) & 0xff;
        }
      }
      return value;
    }
    case "crc16-modbus": {
      let value = 0xffff;
      for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xa001 : value >>> 1;
      }
      return value;
    }
    case "crc16-ccitt":
    case "crc16-xmodem": {
      let value = kind === "crc16-ccitt" ? 0xffff : 0;
      for (const byte of bytes) {
        value ^= byte << 8;
        for (let bit = 0; bit < 8; bit++) value = value & 0x8000 ? ((value << 1) ^ 0x1021) & 0xffff : (value << 1) & 0xffff;
      }
      return value;
    }
    case "crc32": {
      let value = 0xffffffff;
      for (const byte of bytes) {
        value ^= byte;
        for (let bit = 0; bit < 8; bit++) value = value & 1 ? (value >>> 1) ^ 0xedb88320 : value >>> 1;
      }
      return (value ^ 0xffffffff) >>> 0;
    }
    case "sum8":
      return bytes.reduce((sum, byte) => (sum + byte) & 0xff, 0);
    case "xor8":
      return bytes.reduce((sum, byte) => sum ^ byte, 0);
  }
}

const INTS: Record<string, [number, boolean]> = {
  u8: [1, false],
  i8: [1, true],
  u16: [2, false],
  i16: [2, true],
  u24: [3, false],
  i24: [3, true],
  u32: [4, false],
  i32: [4, true],
};

/** A number written as 0x2A, 42 or 0b101010. */
function number(value: unknown, what: string): number {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^(0x[0-9a-f]+|0b[01]+|\d+)$/i.test(value.trim())) return Number(value.trim());
  throw new Error(`${what}: ${JSON.stringify(value)} is not a whole number`);
}

function bytesOf(value: unknown, what: string): number[] {
  const list = Array.isArray(value) ? value : [value];
  return list.map((item) => {
    const byte = number(item, what);
    if (byte < 0 || byte > 255) throw new Error(`${what}: ${byte} is not a byte`);
    return byte;
  });
}

/** A field from one item of `frame`: `name: u8`, `name: 0xAA`, or `name: { type: ..., ... }`. */
function field(item: unknown, index: number, endian: Endian): Field {
  if (!item || typeof item !== "object" || Array.isArray(item) || Object.keys(item).length !== 1) {
    throw new Error(`frame item ${index + 1} must be one name and what it is, such as len: u8`);
  }
  const [name, spec] = Object.entries(item as Record<string, unknown>)[0];
  const where = `frame item ${index + 1} (${name})`;
  if (typeof spec === "number" || Array.isArray(spec)) {
    const fixed = bytesOf(spec, where);
    return { name, kind: "fixed", size: fixed.length, fixed, endian, show: "hex" };
  }
  const options: Record<string, unknown> =
    typeof spec === "string" ? { type: spec } : spec && typeof spec === "object" ? (spec as Record<string, unknown>) : {};
  let type = typeof options.type === "string" ? options.type.toLowerCase() : options.bytes !== undefined ? "bytes" : "";
  let own: Endian = options.endian === "big" || options.endian === "little" ? options.endian : endian;
  const suffix = /^(.*?)(le|be)$/.exec(type);
  if (suffix && (INTS[suffix[1]] || suffix[1] === "f32" || suffix[1] === "f64")) {
    type = suffix[1];
    own = suffix[2] === "le" ? "little" : "big";
  }
  const show = options.show === "hex" ? "hex" : "dec";
  const real = (key: "scale" | "offset") => {
    if (options[key] === undefined) return undefined;
    const value = Number(options[key]);
    if (!Number.isFinite(value)) throw new Error(`${where}: a ${key} of ${JSON.stringify(options[key])} is not a number`);
    return value;
  };
  const worth = { scale: real("scale"), offset: real("offset"), unit: options.unit === undefined ? undefined : String(options.unit) };
  const names = options.names
    ? new Map(Object.entries(options.names as Record<string, unknown>).map(([key, value]) => [number(key, where), String(value)]))
    : undefined;

  if (INTS[type]) {
    const [size, signed] = INTS[type];
    let bits: Field["bits"];
    if (options.bits) {
      bits = Object.entries(options.bits as Record<string, unknown>).map(([range, label]) => {
        const match = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(range);
        if (!match) throw new Error(`${where}: bit ${range} must be a bit, such as 7, or a run, such as 6-4`);
        const a = Number(match[1]);
        const b = match[2] === undefined ? a : Number(match[2]);
        return { name: String(label), high: Math.max(a, b), low: Math.min(a, b) };
      });
    }
    return { name, kind: "int", size, signed, endian: own, names, bits, show, ...worth };
  }
  if (type === "f32" || type === "f64") return { name, kind: "float", size: type === "f32" ? 4 : 8, endian: own, show, ...worth };
  if (type in CRCS) {
    const kind = type as CrcKind;
    const over = options.over === undefined ? undefined : (Array.isArray(options.over) ? options.over : [options.over]).map(String);
    return {
      name,
      kind: "crc",
      size: CRCS[kind].size,
      crc: kind,
      over,
      endian: options.endian === "big" || options.endian === "little" ? options.endian : CRCS[kind].endian,
      show: "hex",
    };
  }
  if (type === "bytes" || type === "text") {
    const count = options.bytes ?? (options.until === undefined ? "rest" : undefined);
    return {
      name,
      kind: type,
      count: typeof count === "string" && !/^\d+$/.test(count) ? count : count === undefined ? undefined : number(count, where),
      until: options.until === undefined ? undefined : bytesOf(options.until, where)[0],
      endian: own,
      show: "hex",
    };
  }
  throw new Error(
    `${where}: ${type ? `a type of ${type}` : "no type"}: use u8, i8, u16, i16, u24, i24, u32, i32 (le or be), f32, f64, bytes, text, or a CRC: ${Object.keys(CRCS).join(", ")}`,
  );
}

/** CAN IDs, one or a list: `0x123` or `[0x100, 0x101]`. */
function idsOf(value: unknown): number[] {
  const list = Array.isArray(value) ? value : [value];
  return list.map((item) => number(item, "ids"));
}

/** Reads a packet description from YAML or JSON. `file` names a decoder without an id. */
export function describe(text: string, file: string): Description {
  const data = parseYaml(text) as Record<string, unknown> | null;
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("it is not a packet description: it holds no name, on and frame");
  const id = typeof data.id === "string" ? data.id : file.replace(/\.[^.]*$/, "").replace(/[^a-z0-9_-]+/gi, "-");
  if (!/^[a-z0-9][a-z0-9_-]*$/i.test(id)) throw new Error("its id must be a word, such as my-sensor");
  if (typeof data.name !== "string" || data.name.trim() === "") throw new Error("it has no name");
  if (typeof data.on !== "string") throw new Error("it says no decoder to sit on: on: uart, spi, i2c or can");
  if (!Array.isArray(data.frame) || data.frame.length === 0) throw new Error("its frame lists no fields");
  const endian: Endian = data.endian === "big" ? "big" : "little";
  const frame = data.frame.map((item, index) => field(item, index, endian));
  const names = new Set<string>();
  for (const item of frame) {
    if (names.has(item.name)) throw new Error(`the field ${item.name} is there twice`);
    names.add(item.name);
    if (typeof item.count === "string" && item.count !== "rest" && !names.has(item.count)) {
      throw new Error(`${item.name} takes its length from ${item.count}, which is not a field before it`);
    }
    for (const covered of item.over ?? []) {
      if (!names.has(covered) || covered === item.name) throw new Error(`${item.name} covers ${covered}, which is not a field before it`);
    }
  }
  let gap: Description["gap"];
  if (data.gap !== undefined) {
    const match = /^\s*([\d.]+)\s*(chars?|characters?|s|ms|us|µs|ns)\s*$/i.exec(String(data.gap));
    if (!match) throw new Error(`a gap of ${data.gap}: say it as 3.5 chars, 2 ms or 500 us`);
    const value = Number(match[1]);
    const unit = match[2].toLowerCase();
    const scale: Record<string, number> = { s: 1, ms: 1e-3, us: 1e-6, "µs": 1e-6, ns: 1e-9 };
    gap = unit.startsWith("char") ? { value, unit: "chars" } : { value: value * scale[unit], unit: "s" };
  }
  return {
    id,
    name: data.name,
    description: typeof data.description === "string" ? data.description : "",
    on: data.on.toLowerCase(),
    line: data.line === "miso" ? "miso" : data.on.toLowerCase() === "spi" ? "mosi" : undefined,
    group: data.group === "device" ? "device" : undefined,
    gap,
    end: data.end === undefined ? undefined : bytesOf(data.end, "end"),
    ids: data.ids === undefined ? undefined : idsOf(data.ids),
    frame,
  };
}

type Byte = { start: number; end: number; value: number };

/** The bytes underneath, split into runs a packet cannot cross: a stop, a released chip select, a pause, an end. */
function runsOf(description: Description, s: Session): Byte[][] {
  const runs: Byte[][] = [[]];
  const cut = () => {
    if (runs[runs.length - 1].length > 0) runs.push([]);
  };
  for (const item of s.input) {
    const value = item.value as unknown;
    if (typeof value === "number") {
      runs[runs.length - 1].push({ start: item.start, end: item.end, value });
    } else if (value && typeof value === "object") {
      const fields = value as Record<string, unknown>;
      if (fields.release || fields.kind === "start" || fields.kind === "stop" || fields.kind === "address") cut();
      else if (fields.kind === "frame" && Array.isArray(fields.data)) {
        // A CAN frame's data is a packet of its own, when its ID is one asked for.
        cut();
        if (!description.ids || description.ids.includes(Number(fields.id))) {
          const data = fields.data as number[];
          const step = (item.end - item.start) / Math.max(1, data.length);
          data.forEach((value, index) => {
            runs[runs.length - 1].push({ start: item.start + index * step, end: item.start + (index + 1) * step, value });
          });
        }
        cut();
      } else if (fields.kind === "data" && typeof fields.value === "number") {
        runs[runs.length - 1].push({ start: item.start, end: item.end, value: fields.value });
      } else if (description.line && typeof fields[description.line] === "number") {
        runs[runs.length - 1].push({ start: item.start, end: item.end, value: fields[description.line] as number });
      }
    }
  }
  let out = runs.filter((run) => run.length > 0);

  if (description.gap) {
    const all = out.flat();
    const lengths = all.map((byte) => byte.end - byte.start).sort((a, b) => a - b);
    const char = lengths[Math.floor(lengths.length / 2)] ?? 0;
    const gap = description.gap.unit === "chars" ? description.gap.value * char : description.gap.value * s.samplerate;
    out = out.flatMap((run) => {
      const pieces: Byte[][] = [[]];
      run.forEach((byte, index) => {
        if (index > 0 && byte.start - run[index - 1].end > gap) pieces.push([]);
        pieces[pieces.length - 1].push(byte);
      });
      return pieces;
    });
  }
  if (description.end) {
    const end = description.end;
    out = out.flatMap((run) => {
      const pieces: Byte[][] = [[]];
      for (const byte of run) {
        const piece = pieces[pieces.length - 1];
        piece.push(byte);
        const tail = piece.slice(-end.length).map((item) => item.value);
        if (tail.length === end.length && tail.every((value, index) => value === end[index])) {
          // The end bytes close the packet, and are not read as its fields.
          piece.splice(-end.length);
          pieces.push([]);
        }
      }
      return pieces.filter((piece) => piece.length > 0);
    });
  }
  return out;
}

/** How a field shows, given its value. */
function shown(field: Field, raw: number[], value: number | string): string {
  if (field.kind === "text") return JSON.stringify(value);
  if (field.kind === "bytes" || field.kind === "fixed") {
    const hex = raw.slice(0, 16).map((byte) => byte.toString(16).toUpperCase().padStart(2, "0"));
    return raw.length > 16 ? `${hex.join(" ")} … (${raw.length} bytes)` : hex.join(" ");
  }
  if (typeof value !== "number") return String(value);
  const name = field.names?.get(value);
  if (name !== undefined) return name;
  if (field.bits) {
    return field.bits
      .map((bit) => `${bit.name}=${Math.floor(value / 2 ** bit.low) % 2 ** (bit.high - bit.low + 1)}`)
      .join(" ");
  }
  if (field.scale !== undefined || field.offset !== undefined || field.unit !== undefined) {
    const worth = worthOf(field, value);
    return `${Number(worth.toPrecision(field.scale === undefined && field.offset === undefined ? 15 : 6))}${field.unit ? ` ${field.unit}` : ""}`;
  }
  if (field.kind === "float") return String(Number(value.toPrecision(7)));
  return field.show === "hex" || field.kind === "crc"
    ? `0x${value.toString(16).toUpperCase().padStart((field.size ?? 1) * 2, "0")}`
    : String(value);
}

/** What a number is worth, as its description says: value × scale + offset. */
function worthOf(field: Field, value: number): number {
  return value * (field.scale ?? 1) + (field.offset ?? 0);
}

/** A number from bytes, in the field's byte order. */
function readInt(raw: number[], endian: Endian, signed = false): number {
  const ordered = endian === "little" ? [...raw].reverse() : raw;
  let value = 0;
  for (const byte of ordered) value = value * 256 + byte;
  if (signed && raw.length > 0 && value >= 2 ** (8 * raw.length - 1)) value -= 2 ** (8 * raw.length);
  return value;
}

function readFloat(raw: number[], endian: Endian): number {
  const view = new DataView(new Uint8Array(raw).buffer);
  return raw.length === 4 ? view.getFloat32(0, endian === "little") : view.getFloat64(0, endian === "little");
}

type Read = { field: Field; start: number; end: number; raw: number[]; value: number | string; ok?: boolean; expected?: number };

/** Reads one packet from `run` at `from`, or says why it cannot. */
function readPacket(description: Description, run: Byte[], from: number): { fields: Read[]; next: number } | { problem: string } {
  const fields: Read[] = [];
  const values = new Map<string, number>();
  let at = from;
  const frame = description.frame;
  for (let index = 0; index < frame.length; index++) {
    const field = frame[index];
    let size = field.size ?? 0;
    if (field.kind === "bytes" || field.kind === "text") {
      if (field.until !== undefined) {
        const stop = run.findIndex((byte, place) => place >= at && byte.value === field.until);
        if (stop < 0) return { problem: `${field.name}: no ${field.until} to end it` };
        size = stop - at + 1;
      } else if (field.count === "rest") {
        const after = frame.slice(index + 1).reduce((sum, next) => sum + (next.size ?? 0), 0);
        size = run.length - at - after;
      } else if (typeof field.count === "string") {
        size = values.get(field.count) ?? 0;
      } else {
        size = field.count ?? 0;
      }
      if (size < 0) return { problem: `${field.name}: the packet is too short` };
    }
    if (at + size > run.length) return { problem: `${field.name}: needs ${size} bytes, and ${run.length - at} are left` };
    const raw = run.slice(at, at + size).map((byte) => byte.value);
    const start = size > 0 ? run[at].start : (run[at - 1]?.end ?? run[0].start);
    const end = size > 0 ? run[at + size - 1].end : start;
    let value: number | string = 0;
    let ok: boolean | undefined;
    let expected: number | undefined;
    if (field.kind === "fixed") {
      if (!raw.every((byte, place) => byte === field.fixed?.[place])) {
        return { problem: `${field.name}: ${shown(field, raw, 0)} where ${shown(field, field.fixed ?? [], 0)} should be` };
      }
    } else if (field.kind === "int") {
      value = readInt(raw, field.endian, field.signed);
      values.set(field.name, value);
    } else if (field.kind === "float") {
      value = readFloat(raw, field.endian);
    } else if (field.kind === "text") {
      value = String.fromCharCode(...raw.filter((byte) => byte !== field.until));
    } else if (field.kind === "crc" && field.crc) {
      const covered = field.over
        ? fields.filter((read) => field.over?.includes(read.field.name)).flatMap((read) => read.raw)
        : fields.flatMap((read) => read.raw);
      value = readInt(raw, field.endian);
      expected = crc(field.crc, covered);
      ok = value === expected;
    }
    fields.push({ field, start, end, raw, value, ok, expected });
    at += size;
  }
  return { fields, next: at };
}

/** A packet description as a decoder on top of the one it names. */
export function packetDecoder(description: Description): Decoder {
  const first = description.frame[0];
  return {
    id: description.id,
    name: description.name,
    description: description.description || `Packets on ${description.on}, from a description`,
    on: description.on,
    group: description.group,
    rows: { packets: "Packets", fields: "Fields", errors: "Errors" },
    decode(s: Session) {
      for (const run of runsOf(description, s)) {
        let at = 0;
        while (at < run.length) {
          // A packet starting with fixed bytes is found by them; what comes before is skipped.
          if (first.kind === "fixed" && first.fixed) {
            const sync = first.fixed;
            let found = -1;
            for (let place = at; place + sync.length <= run.length; place++) {
              if (sync.every((byte, offset) => run[place + offset].value === byte)) {
                found = place;
                break;
              }
            }
            if (found < 0) {
              s.put(run[at].start, run[run.length - 1].end, "errors", `${run.length - at} bytes with no ${first.name}`);
              break;
            }
            if (found > at) s.put(run[at].start, run[found - 1].end, "errors", `skipped ${found - at} bytes`);
            at = found;
          }
          const read = readPacket(description, run, at);
          if ("problem" in read) {
            s.put(run[at].start, run[run.length - 1].end, "errors", read.problem);
            break;
          }
          const parts: string[] = [];
          const values: Record<string, number | string> = {};
          for (const item of read.fields) {
            if (item.field.kind === "fixed") continue;
            const text = shown(item.field, item.raw, item.value);
            values[item.field.name] =
              typeof item.value === "number" && (item.field.kind === "int" || item.field.kind === "float") && !item.field.names?.has(item.value)
                ? worthOf(item.field, item.value)
                : item.value;
            if (item.end > item.start) s.put(item.start, item.end, "fields", `${item.field.name}=${text}`);
            if (item.field.kind === "crc") {
              parts.push(item.ok ? "CRC ok" : "CRC bad");
              if (!item.ok) {
                s.put(item.start, item.end, "errors", `${item.field.name} is ${text}, and should be ${shown(item.field, [], item.expected ?? 0)}`);
              }
            } else {
              parts.push(`${item.field.name}=${text}`);
            }
          }
          const start = run[at].start;
          const end = run[Math.max(at, read.next - 1)].end;
          s.put(start, end, "packets", parts.join(" "));
          s.out(start, end, { packet: description.id, values });
          if (read.next <= at) break;
          at = read.next;
        }
      }
    },
  };
}
