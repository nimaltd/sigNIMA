// InvenSense's MPU-6050, MPU-6500, MPU-9250 and ICM-20602 motion sensors on
// top of I2C: the registers read and written with what they set, and each
// burst of samples as acceleration in g, rotation in °/s and temperature in
// °C, at the full scales GYRO_CONFIG and ACCEL_CONFIG set. Written as any
// decoder in your decoders folder is.

const hex = (value, digits = 2) => `0x${value.toString(16).toUpperCase().padStart(digits, "0")}`;

const NAMES = {
  0x0d: "SELF_TEST_X", 0x0e: "SELF_TEST_Y", 0x0f: "SELF_TEST_Z", 0x10: "SELF_TEST_A",
  0x19: "SMPLRT_DIV", 0x1a: "CONFIG", 0x1b: "GYRO_CONFIG", 0x1c: "ACCEL_CONFIG", 0x1d: "ACCEL_CONFIG2", 0x1e: "LP_ACCEL_ODR", 0x1f: "WOM_THR",
  0x23: "FIFO_EN", 0x24: "I2C_MST_CTRL", 0x37: "INT_PIN_CFG", 0x38: "INT_ENABLE", 0x3a: "INT_STATUS",
  0x3b: "ACCEL_XOUT_H", 0x3c: "ACCEL_XOUT_L", 0x3d: "ACCEL_YOUT_H", 0x3e: "ACCEL_YOUT_L", 0x3f: "ACCEL_ZOUT_H", 0x40: "ACCEL_ZOUT_L",
  0x41: "TEMP_OUT_H", 0x42: "TEMP_OUT_L", 0x43: "GYRO_XOUT_H", 0x44: "GYRO_XOUT_L", 0x45: "GYRO_YOUT_H", 0x46: "GYRO_YOUT_L", 0x47: "GYRO_ZOUT_H", 0x48: "GYRO_ZOUT_L",
  0x67: "I2C_MST_DELAY_CTRL", 0x68: "SIGNAL_PATH_RESET", 0x69: "MOT_DETECT_CTRL", 0x6a: "USER_CTRL", 0x6b: "PWR_MGMT_1", 0x6c: "PWR_MGMT_2",
  0x72: "FIFO_COUNTH", 0x73: "FIFO_COUNTL", 0x74: "FIFO_R_W", 0x75: "WHO_AM_I",
};

const CHIPS = { 0x68: "MPU-6050", 0x70: "MPU-6500", 0x71: "MPU-9250", 0x73: "MPU-9255", 0x12: "ICM-20602", 0x98: "ICM-20689", 0x11: "ICM-20600" };

function transfers(input) {
  const out = [];
  let parts = [];
  let part = null;
  for (const item of input) {
    const value = item.value;
    if (!value || typeof value !== "object") continue;
    if (value.kind === "address") {
      part = { address: value.address, read: value.read, ack: value.ack, start: item.start, end: item.end, bytes: [] };
      parts.push(part);
    } else if (value.kind === "data" && part) {
      part.bytes.push({ start: item.start, end: item.end, value: value.value, ack: value.ack });
      part.end = item.end;
    } else if (value.kind === "stop") {
      if (parts.length) out.push(parts);
      parts = [];
      part = null;
    }
  }
  if (parts.length) out.push(parts);
  return out;
}

export default {
  id: "mpu6050",
  name: "MPU-6050 / MPU-6500 / MPU-9250",
  version: "1.0.0",
  signima: "1.0.0",
  description: "InvenSense motion sensors on I2C: registers, and acceleration, rotation and temperature at the full scale set",
  on: "i2c",
  group: "device",
  options: {
    address: { name: "I2C address", default: "auto", values: ["auto", "0x68", "0x69"] },
  },
  rows: { registers: "Registers", motion: "Motion", errors: "Errors" },

  decode(s) {
    const wanted = s.options.address === "auto" ? null : Number(s.options.address);
    const memory = new Array(128).fill(null);
    let pointer = null;
    let gyroRange = 250;
    let accelRange = 2;
    let chip = 0x68;

    const meaning = (register, value) => {
      if (register === 0x75) return CHIPS[value] ?? "";
      if (register === 0x1b) return `gyro ±${[250, 500, 1000, 2000][(value >> 3) & 3]} °/s`;
      if (register === 0x1c) return `accel ±${[2, 4, 8, 16][(value >> 3) & 3]} g`;
      if (register === 0x1a) return `DLPF ${value & 7}`;
      if (register === 0x19) return `divide by ${value + 1}`;
      if (register === 0x6b) {
        const parts = [value & 0x80 ? "reset" : "", value & 0x40 ? "sleep" : "awake", value & 0x20 ? "cycle" : "", value & 8 ? "no temperature" : ""].filter(Boolean);
        parts.push((value & 7) === 0 ? "internal clock" : (value & 7) === 7 ? "clock stopped" : "PLL clock");
        return parts.join(", ");
      }
      if (register === 0x3a || register === 0x38) {
        const set = [value & 1 ? "DATA_RDY" : "", value & 0x10 ? "FIFO_OFLOW" : "", value & 0x40 ? "WOM" : ""].filter(Boolean);
        return set.join(" ") || "none";
      }
      return "";
    };

    const learn = (register, value) => {
      if (register === 0x1b) gyroRange = [250, 500, 1000, 2000][(value >> 3) & 3];
      if (register === 0x1c) accelRange = [2, 4, 8, 16][(value >> 3) & 3];
      if (register === 0x75 && CHIPS[value]) chip = value;
    };

    const word = (at) => ((memory[at] << 24) >> 16) | memory[at + 1];

    for (const parts of transfers(s.input)) {
      const first = parts[0];
      const mine = wanted === null ? first.address === 0x68 || first.address === 0x69 : first.address === wanted;
      if (!mine) continue;
      for (const part of parts) {
        if (!part.read) {
          if (part.bytes.length === 0) continue;
          pointer = part.bytes[0].value;
          part.bytes.slice(1).forEach((byte, index) => {
            const register = (pointer + index) & 0x7f;
            memory[register] = byte.value;
            learn(register, byte.value);
            const said = meaning(register, byte.value);
            s.put(byte.start, byte.end, "registers", `${NAMES[register] ?? `register ${hex(register)}`} ← ${hex(byte.value)}${said ? `: ${said}` : ""}`);
          });
          continue;
        }
        if (pointer === null) {
          s.put(part.start, part.end, "errors", "a read with no register written before it");
          continue;
        }
        const from = pointer;
        part.bytes.forEach((byte, index) => (memory[(from + index) & 0x7f] = byte.value));
        const to = from + part.bytes.length - 1;
        pointer = (from + part.bytes.length) & 0x7f;
        if (from <= 0x48 && to >= 0x3b && part.bytes.length > 1) {
          s.put(part.bytes[0].start, part.end, "registers", `${NAMES[from] ?? hex(from)} to ${NAMES[to] ?? hex(to)}: ${part.bytes.length} bytes`);
          const values = [];
          if (from <= 0x3b && to >= 0x40) {
            values.push(`accel ${[0x3b, 0x3d, 0x3f].map((at) => ((word(at) * accelRange) / 32768).toFixed(3)).join(", ")} g`);
          }
          if (from <= 0x41 && to >= 0x42) {
            const raw = word(0x41);
            const celsius = chip === 0x68 ? raw / 340 + 36.53 : raw / 333.87 + 21;
            values.push(`${celsius.toFixed(1)} °C`);
          }
          if (from <= 0x43 && to >= 0x48) {
            values.push(`gyro ${[0x43, 0x45, 0x47].map((at) => ((word(at) * gyroRange) / 32768).toFixed(1)).join(", ")} °/s`);
          }
          if (values.length) s.put(part.bytes[0].start, part.end, "motion", values.join(", "));
          s.out(part.bytes[0].start, part.end, { from, values: part.bytes.map((byte) => byte.value) });
          continue;
        }
        part.bytes.forEach((byte, index) => {
          const register = (from + index) & 0x7f;
          learn(register, byte.value);
          const said = meaning(register, byte.value);
          s.put(byte.start, byte.end, "registers", `${NAMES[register] ?? `register ${hex(register)}`} = ${hex(byte.value)}${said ? `: ${said}` : ""}`);
        });
        s.out(part.bytes[0]?.start ?? part.start, part.end, { from, values: part.bytes.map((byte) => byte.value) });
      }
    }
  },
};
