# Writing a decoder

Most protocols are bytes on a UART, SPI, I2C or CAN: for those, a few lines of YAML
or JSON say what a packet looks like, with no code. See
[Packets in YAML or JSON](#packets-in-yaml-or-json). For anything else, a
decoder is one JavaScript file.

A decoder is one JavaScript file in the decoders folder, in your Documents:

- Windows: `Documents\sigNIMA\decoders`, in your user folder
- macOS: `~/Documents/sigNIMA/decoders`
- Linux: `~/Documents/sigNIMA/decoders`, or the Documents folder your desktop
  names, as `xdg-user-dir DOCUMENTS` says

It is yours: installing, updating or taking sigNIMA out never touches it, so
your decoders stay from one version to the next. sigNIMA reads the folder
again each time a file in it changes: save the file, and the tabs that use the decoder decode again,
with no restart. Decode > New decoder writes one to start from, and Decode >
Open decoders folder opens the folder.

## The protocols from sigNIMA-addon

UART, SPI, I2C and Modbus RTU are written the same way, in their own
repository, [sigNIMA-addon](https://github.com/nimaltd/sigNIMA-addon), and are
not built into sigNIMA:

- Installed with it. The installer holds a copy of them, which sigNIMA installs
  on its first start into `Documents/sigNIMA/addons`, beside the decoders folder.
- Updated from inside it. Decode > Protocols lists each with the version
  installed and the newest on sigNIMA-addon's main branch, to install, update or
  take out; the status bar says when there are updates. Each file is checked
  against the SHA-256 that sigNIMA-addon's `index.json` lists before it is
  installed.
- Never too new. Each says the lowest sigNIMA it works with: one that needs a
  newer sigNIMA is not installed, and the one there stays.

Copy one into your decoders folder to change it: a file there with the same `id`
takes its place, and an update never touches it. To share a protocol with
everyone, add it to sigNIMA-addon, as its README says: with a `version` of its
own and the lowest `signima` it works with.

## The file

```js
export default {
  id: "my-sensor",              // a word: letters, digits, - and _
  name: "My sensor",
  description: "What it reads",
  channels: [{ id: "data", name: "DATA" }],        // the pins it needs
  optional: [{ id: "cs", name: "CS" }],            // pins it can do without
  options: {
    speed: { name: "Bit time (µs)", default: 50 },
    mode: { name: "Mode", default: "a", values: ["a", "b"] },
  },
  rows: { bits: "Bits", bytes: "Bytes", errors: "Errors" },
  group: "device",              // left out for a protocol

  *decode(s) {
    for (;;) {
      const { at } = yield { data: "fall" };
      // ...
      s.put(at, at + 100, "bytes", "0x5A");
    }
  },
};
```

Add decoder lists the protocols first, such as UART, SPI or 1-Wire, then the
devices with signals of their own, such as a DHT22, then the components read on
top of a protocol, such as an ADS1299 on SPI. `group: "device"` puts a decoder
with the devices, or, with `on`, with the components on a bus. A packet
description takes `group: device` too.

## Waiting

`decode` is a generator. Each `yield` waits, and gives back where it stopped:

- `yield { clk: "rise" }`: the next rising edge on `clk`.
- `yield { clk: "rise", cs: "low" }`: the next sample where every condition holds
  at once: here, a rise on `clk` while `cs` is low.
- `yield [{ clk: "rise" }, { cs: "rise" }]`: whichever comes first; `matched`
  says which.
- `yield { skip: 100 }`: 100 samples on.

The conditions are `rise`, `fall`, `edge`, `high` and `low`, or sigrok's `r`,
`f`, `e`, `h` and `l`. A wait looks only after the sample the last one stopped
at, so a decoder never goes back. When no sample matches, the decoder is done.

What a wait gives back: `{ at, pins, matched }`: the sample, every pin's level
there (0 or 1), and, for a list of conditions, which of them held.

## The session, `s`

- `s.samplerate`, `s.samples`: the capture's.
- `s.options`: the options, as chosen or by their defaults.
- `s.has(pin)`: whether an optional pin is connected.
- `s.level(pin, at)`: a pin's level at any sample, 0 or 1, without waiting.
- `s.seek(at)`: go on to a later sample; the next wait looks after it.
- `s.put(start, end, row, text)`: show text under the waveforms, in one of
  `rows`.
- `s.out(start, end, value)`: hand a value to a decoder on top of this one.

## A decoder on top of another

A decoder can read what another one found, rather than the channels: it says
`on: "uart"` instead of `channels`, and reads `s.input`, a list of
`{ start, end, value }` from that decoder's `s.out`.

```js
export default {
  id: "my-protocol",
  name: "My protocol",
  on: "uart",
  rows: { packets: "Packets" },
  decode(s) {
    for (const byte of s.input) {
      // ...
    }
  },
};
```

## Packets in YAML or JSON

A `.yaml`, `.yml` or `.json` file in the folder describes a packet, and sits on
the decoder named by `on`. Decode > New packet description writes one to start
from. Modbus RTU is written this way: see its
[modbus-rtu.yaml](https://github.com/nimaltd/sigNIMA-addon/blob/main/protocols/modbus-rtu/modbus-rtu.yaml).

```yaml
name: My sensor packet
on: uart                 # uart, spi, i2c or can
gap: 3.5 chars           # a pause this long ends a packet
frame:
  - sync: 0xAA
  - len: u8
  - cmd: { type: u8, names: { 1: READ, 2: WRITE } }
  - flags: { type: u8, bits: { 7: busy, 3-0: channel } }
  - data: { bytes: len }
  - crc: { type: crc16-modbus, over: [len, cmd, data] }
```

Five lines are enough for a line of text on a UART:

```yaml
name: Lines
on: uart
end: [0x0D, 0x0A]
frame:
  - line: text
```

At the top:

- `name`, and `id`, a word, which is the file's name when it is left out.
- `on`: `uart`, `spi`, `i2c` or `can`. On SPI, `line: mosi` (the default) or
  `line: miso` picks the bytes; a released chip select ends a packet. On I2C,
  each transaction is a packet, and the address is not one of its bytes. On CAN,
  each frame's data is a packet, and `ids: 0x120` or `ids: [0x120, 0x121]` takes
  only the frames with those IDs.
- `gap`: a pause that ends a packet: `3.5 chars`, in the bytes' own length, or
  `2 ms`, `500 us`.
- `end`: bytes that end a packet, such as `[0x0D, 0x0A]`. They are not part of
  its fields.
- `endian`: `little`, the default, or `big`, for numbers of more than one byte.

Each item of `frame` is a name and what it is:

- A byte or a list of bytes, `0xAA` or `[0x55, 0xAA]`: fixed bytes. When the
  packet starts with them, what comes before them is skipped.
- `u8`, `i8`, `u16`, `i16`, `u24`, `i24`, `u32`, `i32`, each with `le` or `be`
  to say its byte order, and `f32`, `f64`. With `names:` a value shows by its
  name, with `bits:` as bit fields, `7: busy` or `3-0: channel`, and with
  `show: hex` in hex. With `scale:`, `offset:` and `unit:` it shows what it is
  worth, value × scale + offset, such as an ADC's codes in µV, and a decoder on
  top gets that.
- `bytes` and `text`: `{ bytes: 4 }`, `{ bytes: len }` from a field before it,
  or `{ bytes: rest }`, the rest of the packet but the fields after it, which
  must have fixed sizes. `{ type: text, until: 0x00 }` ends at a byte.
- A CRC: `crc8`, `crc8-maxim`, `crc16-modbus`, `crc16-ccitt`, `crc16-xmodem`,
  `crc32`, `sum8` or `xor8`, over the fields in `over`, or over every field
  before it. Each reads its value in its usual byte order, which `endian`
  changes. A wrong one shows in the Errors row.

What a packet holds shows in its Packets row, each field in Fields, and what
went wrong in Errors. A decoder on top of it gets `{ packet, values }`.

### A chip on SPI: the ADS1299

An SPI chip's data is a packet too. The ADS1299's data frame, read in SPI mode 1
while it reads continuously, is a status of 24 bits and a signed 24-bit number a
channel; each is worth 2 × VREF / gain / 2^24 volts, 0.0223517 µV at 4.5 V and a
gain of 24:

```yaml
name: ADS1299 samples
on: spi
line: miso
endian: big
frame:
  - status: { type: u24, bits: { 19-12: lead_off_p, 11-4: lead_off_n, 3-0: gpio } }
  - ch1: { type: i24, scale: 0.0223517, unit: µV }
  - ch2: { type: i24, scale: 0.0223517, unit: µV }
  # and so on, to ch8
```

For more than a packet, such as its commands and registers, a decoder in
JavaScript reads both lines: `on: "spi"` and `s.input`, each word's
`{ mosi, miso }`, and `{ release: true }` where the chip select let go.
sigNIMA-addon's [ADS1299](https://github.com/nimaltd/sigNIMA-addon/blob/main/protocols/ads1299/ads1299.js)
is written so, with each channel's gain read from its CHnSET register.

## When something goes wrong

A file that is not a decoder is listed in the Add decoder dialog with why: for
a packet description, with the line YAML found a mistake on. A
decoder that throws stops, and its message shows on its chip above the
waveforms. A tab's decoders run in a Worker of their own, away from the
window, and are stopped after 30 seconds. They cannot reach your files or the
app.
