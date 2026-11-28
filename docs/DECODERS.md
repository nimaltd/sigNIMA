# Writing a decoder

A decoder is one JavaScript file in the decoders folder,
`Documents/sigNIMA/decoders`. sigNIMA reads the folder again each time a file
in it changes: save the file, and the tabs that use the decoder decode again,
with no restart. Decode > New decoder writes one to start from, and Decode >
Open decoders folder opens the folder.

The built-in UART, SPI and I2C decoders are written the same way, in
[ui/src/decoders](../ui/src/decoders). Copy one into the folder to change it: a
file with the same `id` as a built-in decoder takes its place.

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

  *decode(s) {
    for (;;) {
      const { at } = yield { data: "fall" };
      // ...
      s.put(at, at + 100, "bytes", "0x5A");
    }
  },
};
```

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

## When something goes wrong

A file that is not a decoder is listed in the Add decoder dialog with why. A
decoder that throws stops, and its message shows on its chip above the
waveforms. A tab's decoders run in a Worker of their own, away from the
window, and are stopped after 30 seconds. They cannot reach your files or the
app.
