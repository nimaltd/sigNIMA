// DHT11 and DHT22 (AM2302): the host pulls the line low to ask, the sensor
// answers low then high for 80 µs each, and sends 40 bits, each 50 µs low then
// high for about 27 µs for a 0 or 70 µs for a 1: humidity, temperature and a
// checksum. Written as any decoder in your decoders folder is.

export default {
  id: "dht",
  name: "DHT11 / DHT22",
  version: "1.0.0",
  signima: "0.0.1",
  description: "Humidity and temperature sensors on one wire: DHT11, DHT22, AM2302",
  group: "device",
  channels: [{ id: "data", name: "DATA" }],
  options: {
    model: { name: "Sensor", default: "DHT22", values: ["DHT11", "DHT22"] },
  },
  rows: { readings: "Readings", phases: "Phases", bits: "Bits", errors: "Errors" },

  *decode(s) {
    const { model } = s.options;
    const us = (samples) => (samples / s.samplerate) * 1e6;
    for (;;) {
      // The host's start: low for a millisecond or more.
      const { at: asked } = yield { data: "fall" };
      const { at: released } = yield { data: "rise" };
      if (us(released - asked) < 500) continue;
      s.put(asked, released, "phases", "Start");
      // The sensor's answer: low, then high, about 80 µs each.
      const { at: answer } = yield { data: "fall" };
      const { at: answerHigh } = yield { data: "rise" };
      const { at: first } = yield { data: "fall" };
      const low = us(answerHigh - answer);
      if (us(answer - released) > 200 || low < 40 || low > 120) {
        s.put(released, first, "errors", "No answer from the sensor");
        continue;
      }
      s.put(answer, first, "phases", "Answer");
      // 40 bits, each from one fall to the next: the high part's length says it.
      const bits = [];
      let fall = first;
      for (let index = 0; index < 40; index++) {
        const { at: rise } = yield { data: "rise" };
        // A bit's low part is about 50 µs: one far longer is no bit, but the line left low.
        if (us(rise - fall) > 200) break;
        const { at: next } = yield { data: "fall" };
        const bit = us(next - rise) > 50 ? 1 : 0;
        s.put(fall, next, "bits", String(bit));
        bits.push(bit);
        fall = next;
      }
      if (bits.length < 40) {
        s.put(first, fall, "errors", `${bits.length} of 40 bits`);
        continue;
      }
      const bytes = [0, 1, 2, 3, 4].map((index) => bits.slice(index * 8, index * 8 + 8).reduce((byte, bit) => (byte << 1) | bit, 0));
      const sum = (bytes[0] + bytes[1] + bytes[2] + bytes[3]) & 0xff;
      let humidity;
      let temperature;
      if (model === "DHT11") {
        humidity = bytes[0] + bytes[1] / 10;
        temperature = (bytes[2] & 0x7f) + bytes[3] / 10;
        if (bytes[2] & 0x80) temperature = -temperature;
      } else {
        humidity = ((bytes[0] << 8) | bytes[1]) / 10;
        temperature = (((bytes[2] & 0x7f) << 8) | bytes[3]) / 10;
        if (bytes[2] & 0x80) temperature = -temperature;
      }
      const ok = sum === bytes[4];
      s.put(first, fall, "readings", `${humidity.toFixed(1)} %RH, ${temperature.toFixed(1)} °C${ok ? "" : " (checksum wrong)"}`);
      if (!ok) s.put(first, fall, "errors", `Checksum 0x${bytes[4].toString(16)}, not 0x${sum.toString(16)}`);
      s.out(first, fall, { humidity, temperature, ok });
    }
  },
};
