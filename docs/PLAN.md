# sigNIMA plan

sigNIMA is a desktop logic analyzer app for embedded developers. It captures digital
signals from the logic analyzers people already have, opens the capture files other
tools write, and decodes the protocols on the wires: the common ones built in, and any
other one from a file the user drops in a folder. It looks and works like terNIMA,
netNIMA, bleNIMA and libNIMA, the same on Windows, Linux and macOS.

The name is "sig", for signals, with my name, Nima, in it: sig-NIMA.

This file is the plan: what we build, what we build it with, and in which order. It
will change as we learn. The open questions come before the roadmap, and the
checklists at the bottom show where we are.

---

## Decisions

| Topic | Decision |
|---|---|
| Kind of app | Desktop GUI app with its own window |
| Platforms | Windows 10/11, Linux x86_64, macOS 11+ (Apple Silicon and Intel) |
| Look | terNIMA's: the same UI on all three, its colors, fonts, menus, tabs, status bar, Welcome tab and Donate card |
| Menus | Our own menu bar inside the window (File, Edit, View, Capture, Decode, Tools, Help), the same on every OS |
| Firmware | No firmware of our own. Only the standard ones each analyzer already uses: fx2lafw, SUMP, and what sigrok loads. Decided in November 2026 |
| Hardware | Many kinds, not one. The FX2 boards first, as there is one here to test with. Decided in November 2026 |
| Protocols | Easy to add: a YAML or JSON file for a packet on a known bus, a JavaScript file for anything else, both from a folder the user owns |
| Decoders | JavaScript, run in a Web Worker of the app's own web view. Nothing to install |
| Language | Rust for the devices, the files and the sample data; TypeScript for the UI |
| App framework | Tauri 2 |
| USB | nusb, as terNIMA uses for its probes |
| Serial | serialport, as terNIMA uses |
| Capture files | sigrok's `.sr` read and written, as our own format too, so PulseView opens what sigNIMA saves. VCD and CSV read and written. Saleae's binary export read |
| License | Apache 2.0, like the other NimaLTD projects |
| Config format | TOML, in the OS's normal config folder |

---

## Why Rust and Tauri

The same reasons as the other four apps: Tauri 2 makes a small, fast app with the same
UI on all three OSes, and Rust is where USB, serial and millions of samples are safe and
fast. The same stack means sigNIMA starts from the other apps' window, menus, tabs,
themes, settings and Welcome tab, and the apps look like one family.

---

## What it does

- Captures from a logic analyzer: pick the device, the channels, the sample rate and
  how long, and press Run. Once, again and again, or until stopped
- Opens captures from files: sigrok `.sr`, VCD, CSV, Saleae's binary export
- Shows the channels as waveforms, zoomed from the whole capture down to single samples
- Measures: time between two cursors, frequency, period, duty cycle, pulse width, the
  number of edges
- Decodes protocols on the channels and shows what they carried under the waveforms, in
  rows, and in a list that can be searched and exported
- Stacks decoders: UART under Modbus RTU, I2C under a 24xx EEPROM, SPI under a flash chip
- Takes new protocols from a folder, with no rebuild and no restart

---

## Hardware

No firmware of our own: sigNIMA talks to each analyzer the way it already works, with
the firmware it already uses. There are three ways in.

### 1. FX2 boards, in Rust: fx2lafw

The cheap "24 MHz, 8 channels" analyzers, the old Saleae Logic, the Lcsoft board, and
most 16-channel FX2LP clones. They have a Cypress FX2 chip with no program of its own:
the host loads one into its RAM each time the board is plugged in.

- sigNIMA loads **fx2lafw**, sigrok's standard open firmware for these boards, the same
  one PulseView loads. The board then comes back as an fx2lafw device and streams its
  samples over USB bulk transfers
- Sample rates from 20 kHz to 24 MHz on 8 channels, 12 MHz on 16, as fx2lafw gives
- Long captures stream straight to disk, as the board has no memory of its own
- fx2lafw is GPL-2.0 or later. Its firmware files are separate programs that are sent to
  the board, not linked into sigNIMA: they can ride along in the installers, with their
  source named in NOTICE (see the open questions)
- Tested on the FX2 board here

### 2. SUMP over serial, in Rust

The open protocol of the Open Bench Logic Sniffer, which many FPGA and microcontroller
analyzers speak over a serial port: OLS, the SUMP cores on FPGA boards, and the
community firmwares for small boards that use it. It is a short command set: reset, ID,
sample rate, channels, trigger, run, and the samples come back.

### 3. Everything else, through sigrok-cli

sigrok supports about 200 analyzers and scopes: DSLogic, Kingst LA1010 and LA2016, the
Raspberry Pi Pico with sigrok-pico, Saleae's older models, ZEROPLUS, and many more.
sigNIMA does not link libsigrok, which is GPL-3.0. It runs `sigrok-cli` as a program of
its own, when the user has it installed:

- `sigrok-cli --scan` lists what is plugged in
- A capture starts `sigrok-cli` with the driver, the channels and the sample rate, and
  reads the samples from its output as they come
- sigNIMA says which devices need it, and where to get it, when it is not found

Saleae's newer analyzers (Logic 8, Logic Pro) speak only to Saleae's own Logic 2.
A later version starts them through Logic 2's automation API, with Logic 2 running,
and reads what they took from its raw export, once there is one to test with.

---

## Protocols: easy to add

Two layers, both read from the same folder.

### Layer 1: a packet on a known bus, in YAML or JSON

Most protocols embedded developers make are bytes on UART, SPI, I2C or CAN. For those,
no code is needed: a file says what the packet looks like, and sigNIMA puts it on top
of the bus decoder.

```yaml
name: My sensor packet
on: uart                       # the decoder it sits on
gap: 3.5 chars                 # a pause this long ends a packet, as in Modbus RTU
frame:
  - sync: 0xAA
  - len: u8
  - cmd: { type: u8, names: { 1: READ, 2: WRITE, 0x80: ERROR } }
  - data: { bytes: len }
  - crc: { type: crc16-modbus, over: [len, cmd, data] }
```

- Types: u8, u16 and u32, little or big endian, signed too, floats, bytes of a fixed or
  counted length, text, bit fields, and names for values
- A packet ends by its length, by a byte such as `0x0D`, or by a pause
- CRCs: CRC-8, the common CRC-16s (Modbus, CCITT, XMODEM), CRC-32 and a plain sum, and
  a packet whose CRC is wrong is shown so
- JSON is read too, the same keys

### Layer 2: anything else, in JavaScript

For protocols of bits and times: 1-Wire, WS2812, Manchester, a sensor's own one-wire
protocol, PWM. A decoder is one `.js` file:

```js
export default {
  id: "my-onewire",
  name: "My one-wire sensor",
  channels: [{ id: "data", name: "DATA" }],
  options: { bitUs: { name: "Bit time (µs)", default: 50 } },
  rows: { bits: "Bits", bytes: "Bytes", errors: "Errors" },

  *decode(s) {
    // Wait for a falling edge on DATA, as sigrok's decoders do.
    let { at } = yield { data: "fall" };
    // ... s.put(start, end, "bytes", "0x5A") shows text under the waveform,
    // and s.out(start, end, value) hands a value to a decoder on top.
  },
};
```

- `decode` waits for edges, levels or a number of samples, and gets back where it is
  and every channel's level. This is how sigrok's decoders are written, so one can be
  ported by hand line by line
- A decoder on top of another takes its values, `on: "uart"`, as Layer 1 does
- The protocols sigNIMA comes with (UART, SPI, I2C, CAN, 1-Wire and the rest) are written
  in this same API. Users read them, copy one and change it, and the API is proven by them
- Decoders run in Web Workers, away from the window, on the channels' edges, not on
  every sample: tens of millions of edges a second
- A decoder can only read samples and show what it found. It cannot reach files, the
  network or the app

JavaScript, not Python: the web view already runs it fast, there is nothing to install,
and nothing big rides along in the installers. sigrok's own decoders are Python under
GPL-3.0, so they cannot ship in sigNIMA, and they are not run through the user's own
install either: protocols are sigNIMA's own, in sigNIMA-addon or in the folder.

### The folder

- `Documents/sigNIMA/decoders/`, made on first start, and opened by Decode > Open
  decoders folder
- A file dropped there shows up at once, with no restart. A file with a mistake is
  listed with its line and what is wrong
- One with the same `id` as an installed protocol takes its place, and the list says so
- Decode > New decoder writes a starting file, YAML or JavaScript, into the folder

### The protocols, in sigNIMA-addon

The protocols sigNIMA comes with are not built into it: they are in a repository of
their own, [sigNIMA-addon](https://github.com/nimaltd/sigNIMA-addon), decided in
November 2026, so a new protocol or a fix reaches everyone with no new sigNIMA.

- Each protocol is a folder there with one file, which says its own `version` and the
  lowest `signima` it works with. CI checks them all and that `index.json`, which lists
  each with its SHA-256, is as they say
- The installer holds a copy (`addons/` here, refreshed with `npm run addons`), which
  sigNIMA installs on its first start into `Documents/sigNIMA/addons`, so it decodes
  with no network
- Decode > Protocols installs, updates and takes them out from sigNIMA-addon's main
  branch, with Update all; the status bar says when there are updates. One that needs
  a newer sigNIMA is not installed, and the one there stays
- The user's own decoders folder comes first, and an update never touches it

---

## The main window

- **Welcome tab**, first and always there: the logo, the version, the devices found,
  recent captures, the decoders folder, and the Donate card
- **One tab per capture**, from a device or a file
- **Toolbar:** device, sample rate, length, channels, trigger, Run, Run again, Stop
- **Waveforms:** a row per channel with its name and color; decoders' rows under the
  channels they read; zoom with the wheel at the pointer, drag to move; cursors A and B
  with the time between them
- **Measurements:** frequency, period, duty cycle and pulse width under the pointer
- **Decoded list:** every packet or byte with its time, searched and filtered, exported
  to CSV; a click goes to it in the waveforms
- Light and dark, the two text sizes, the command palette, as in the other apps

---

## The hard parts

- **Big captures:** 24 MHz for a minute is 1.4 billion samples a channel. Captures are
  kept as edges per channel, in chunks on disk, with a pyramid of summaries so any zoom
  draws only what fits the pixels
- **Drawing:** the UI never gets samples, only what each pixel column shows, from Rust,
  drawn on a canvas
- **fx2lafw at full speed:** USB bulk transfers must never wait for the UI or the disk.
  Many transfers stay queued, as sigrok does, and a lost transfer is said, not hidden
- **Decoders written by users:** a slow or endless one must not hang the app. Each runs
  in its own Worker with a time limit, and can be stopped
- **USB drivers on Windows:** FX2 boards need WinUSB. sigNIMA explains it, and Zadig
  does it, as for PulseView
- **sigrok-cli** is the user's to install, and its versions differ. sigNIMA checks the
  version it finds and says what it needs

---

## How it is built

### Layout

```
sigNIMA/
  Cargo.toml              Rust workspace
  package.json            UI build (Vite)
  crates/
    signima-core/         no UI: devices (fx2lafw, SUMP, sigrok-cli), capture files,
                          the edge store and its summaries, measurements, the YAML
                          packet decoder, settings and workspace. Tested on its own
  src-tauri/              the Tauri app: connects signima-core to the UI
  ui/                     Svelte 5 + TypeScript; the decoder engine and the built-in
                          decoders, in JavaScript
  firmware/               fx2lafw's files, as sigrok publishes them, with their licence
  docs/                   this plan
  .github/workflows/      CI and releases
```

### How data flows

```
device -> USB or serial -> capture task -> edge store on disk (chunks + summaries)
file   -> reader ----------------------^
edge store -> pixel summaries -> UI waveforms
edge store -> edges in chunks -> decoder Workers -> annotations -> rows, list, search
```

---

## Risks

- **Many analyzers:** each one counts as supported only when it was tried. The FX2 here
  is tried on every release; the rest go through sigrok-cli, which tried them
- **GPL around us:** fx2lafw and sigrok are GPL. sigNIMA links neither: fx2lafw is a file
  sent to the board, and sigrok-cli a program it starts
- **Decoders:** sigrok has more than 130. sigNIMA ships the common ones well, and makes
  writing the rest easy
- **WebKitGTK on Linux** is slower than WebView2 and Safari; the waveforms draw only what
  is on screen
- **Five apps with the same window code:** another copy of the window, menus and tabs to
  keep in step by hand

---

## Open questions

1. **Saleae Logic 8 and Pro:** through Logic 2's automation API, in Later, once there is
   one to test with.

Answered in November 2026: no firmware of our own, only the standard ones; many kinds
of analyzer, the FX2 first; protocols easy to add, from a folder; fx2lafw's files ship
in the installers, under their own licence, named in NOTICE.

---

## Roadmap

### Phase 0: skeleton

- [x] Plan
- [x] README, LICENSE.md, NOTICE, CHANGELOG, CONTRIBUTING
- [x] Rust workspace with `signima-core` and the Tauri app
- [x] The other apps' window, menus, tabs, status bar, command palette, themes, fonts
  and the two text sizes, from bleNIMA's copy of them
- [x] The Welcome tab with the logo, the phase, what sigNIMA will capture and decode,
  and the Donate card (the devices found come with Phase 4)
- [x] New tab: Capture and Open capture file; until its phase is built, a tab says
  what it will do and when it comes
- [x] `settings.toml` and `workspace.toml`, saved on every change
- [x] CI on Windows, Linux and macOS, green on the first push; the release workflow
  runs with the first tag
- [x] The name checked: nothing called signima on crates.io, npm or the AUR
  (November 2026)

Done when the installers from CI open the same window on all three OSes.

### Phase 1: files and waveforms

- [x] Open `.sr`, VCD and CSV; save `.sr`, VCD and CSV
- [x] The edge store: each channel's edges, in memory for now, and what a pixel holds
  found by a binary search, which every zoom can ask for (on disk with Phase 4's long
  captures)
- [x] Waveforms: zoom, move, channel names and colors, cursors A and B
- [x] Measurements: frequency, period, duty cycle, pulse width, edges

Done when a 100-million-sample `.sr` from PulseView opens in seconds and zooms smoothly.
One made by `examples/make_capture.rs` in sigrok's layout, 100 million samples at
24 MHz with 9 million edges, reads in 0.2 s and zooms at once. Not yet tried with a
file PulseView wrote itself.

### Phase 2: decoders

- [x] The JavaScript decoder API, its Workers, time limits and stacking
- [x] The decoders folder, read again on every change, with mistakes listed (with their
  line for a decoder that throws; a file that does not parse says why, without a line)
- [x] UART, SPI and I2C, built in
- [x] Rows under the waveforms, the decoded list, search, export to CSV
- [x] Decode > New decoder, and `docs/DECODERS.md`

Done when a decoder written in the folder decodes a capture with no restart. Done: a
decoder saved into the folder while a tab waited for it decoded at once.

### Phase 3: packets in YAML and JSON

- [x] The packet description: types, lengths, ends, names, bit fields, CRCs
- [x] On UART, SPI, I2C and, since Phase 8, CAN: each frame's data, by its IDs
- [x] Modbus RTU as a built-in example in YAML

Done when a new packet on UART takes one short file and no code. Done: five lines of
YAML, saved while the app ran, read the test capture's UART as lines of text.

### Phase 4: FX2 boards

- [x] Find FX2 boards, load fx2lafw into them, find them again
- [x] 8 and 16 channels, 20 kHz to 24 MHz, captures of a set length or until stopped,
  turned into edges as they come; kept in memory, on disk once a capture is too big
  for it. 16 channels not tried: no such board here
- [x] Lost samples said, from the samples that came against the time that passed;
  WinUSB explained on Windows, and udev on Linux
- [x] Tested on the FX2 board here, a Saleae Logic clone (0925:3881), against a
  NUCLEO-H503RB driving a UART on PB8 and a 10 kHz square on PC4

Done when the board here captures a minute at 24 MHz with nothing lost. Done:
1,440,000,000 samples in 59.98 s, none lost, and every pulse of the 10 kHz square
within 1150 to 1234 samples.

### Phase 5: SUMP over serial

- [x] OLS and other SUMP devices: ID, channels, rates, triggers, capture. Every serial
  port is offered as a place a SUMP analyzer may be, and nothing is sent to it until
  Run; the analyzer must then say "1ALS" before anything else. Its metadata gives its
  name, channels, memory and fastest rate; one that has none gets 32 channels and the
  protocol's 256 K samples. A capture is a count of samples at 1 kHz to 100 MHz, with a
  level trigger on any channel, a tenth of it from before
- [x] Tested against a fake analyzer that answers as the protocol says: no SUMP device
  here, so the first real one is still to be tried

Done when a SUMP analyzer's capture opens as a file's does. Done against the fake
analyzer; a real one is still to be tried.

### Phase 6: sigrok-cli

- [x] Find sigrok-cli and its version; scan; capture through it. It is not bundled:
  sigNIMA finds it where `SIGROK_CLI` says, in PATH, or where its installer, Homebrew
  or PulseView put it. A scan runs `--scan`, then `--show` for each device, for its
  logic channels and rates; a device that takes any rate in a range is offered 1, 2
  and 5 steps from 1 kHz. A capture runs it with the rate, the logic channels and
  `--samples`, or `--continuous` until stopped, reads `-O binary` from its output and
  turns the samples into edges as they come
- [x] The devices it brings listed with their names, "through sigrok-cli", and what
  needs it said in the Welcome tab: its version when found, or the analyzers it brings
  and where to get it. Its own fx2lafw boards are left out when sigNIMA's driver found
  them already
- [x] Tested with sigrok-cli 0.7.2, unpacked from its Windows installer: the scan
  found its demo device and the FX2 board here, through fx2lafw, in 1.2 s

Done when a device sigNIMA has no driver for captures through sigrok-cli. Done: a
million samples from sigrok-cli's demo device, every channel's edges, and until
stopped, stopped after a second with what came kept.

### Phase 7: triggers and long captures

- [x] Edge and pattern triggers in the device where it has them, in software where not.
  Each channel rises, falls, either, is high or is low, all at once: a pattern, with an
  edge to say the very sample. A SUMP analyzer takes the levels in its own trigger
  stage; for FX2 boards and sigrok-cli the trigger is found in the samples as they come.
  It is armed once a tenth of the capture has come, which is kept from before it, and
  what came before that is let go of while it waits
- [x] Run again and again, keeping each run: the last 20, picked from a list, the newest
  shown as it comes
- [x] Find a decoded value, and trigger on it in software: Find in the decoders' row
  shows each decoded value with the text, one after another; running again stops at
  the first run whose decoders find a text, and shows it
- Captures stay in memory, as edges: the store on disk waits for one too big for it

Done when a trigger catches the moment it is set for, and running again stops on a
decoded value. Done: on the FX2 board here, a trigger on D0's fall at 24 MHz put the
UART's start bit at sample 24,000 of 240,000, as through sigrok-cli's demo device a
rise at 10,000 of 100,000; running again stopped at the run whose UART decoder found
a 7, the second.

### Phase 8: more decoders

- [x] CAN, 1-Wire, Modbus RTU, SWD, JTAG, I2S, WS2812, DHT11/DHT22, PWM and servo,
  Manchester, USB low and full speed, and QSPI. In sigNIMA-addon, each with a test
  that makes the signal it reads at real timings, run by a copy of sigNIMA's engine
  in that repository's CI. CAN reads 2.0A/B and FD, taking out stuff bits and finding
  the bit timing again at each change, and checks the CRC-15; USB checks the CRC5 and
  CRC16; SWD and DHT their parity and checksum; QSPI reads flash commands in their
  phases, or fixed phases, with QPI and DTR
- [x] Packets on CAN: each frame's data, from the IDs a description asks for

Done when each decoder reads the signal it is for. Done: 23 tests, one or more a
decoder, made at the timings the protocols have; PWM read the 10 kHz square from the
H503 here, through the FX2 board.

### Phase 9: help and the builds

- [x] Builds for Windows, macOS and Linux, not signed yet
- [x] Help pages on the website, linked from the Help menu, the About box and the README

1.0 waits for analog channels and more analyzers: Phases 10 and 11.

### Phase 10: analog channels

- [x] A capture holds analog channels beside the digital ones: each one's samples as
  32-bit floats, at the capture's rate, with its name and unit. The samples stay in
  Rust, as the edges do, and the window gets what each pixel shows: from a summary of
  the lowest and highest of each block of 64 samples, and of 64 blocks, so a pixel
  over a million samples reads a few hundred numbers
- [x] Files: the analog parts of sigrok's `.sr`, read and written as PulseView does;
  VCD's real variables; CSV columns with decimals
- [x] Drawn in a row of its own, three rows high, with its highest, lowest and zero
  marked: the lowest and highest a pixel holds zoomed out, the line zoomed in, a dot a
  sample closer still. Quick on 100 million samples, as the digital rows are
- [x] Measured: the value under the pointer, and between A and B the lowest, highest,
  mean, RMS and frequency
- [x] Made digital at a level, with a twentieth of its swing as hysteresis, from a
  right-click on its name: a digital channel of its own, "A0 at 1.65 V", which
  decoders read, kept with the tab and made again in each capture that comes
- [x] A trigger on an analog channel's level: rising or falling through it, either, or
  above or below it, with the logic channels' conditions. sigrok's soft trigger takes
  no analog level, so sigNIMA looks for it: each run takes twice the length, the level
  is looked for where a tenth comes before it and the rest after, and runs go on until
  it comes, as a scope waits. A twentieth of the channel's swing is its hysteresis.
  Tested with the demo device's sine, and with a level it never reaches
- [x] sigrok-cli's devices with analog channels, ticked in the capture tab: it writes
  a session file, read when it is done, so nothing shows while it runs, and a capture
  takes a length. Its own trigger, `--triggers`, waits for the logic channels' edges
  and levels. Tested with its demo device's four waves

Done when an analog channel from a file, from sigrok-cli's demo device and from an
analyzer is drawn, measured, and decoded at a threshold.

Waiting for a scope to test with, in Later: Hantek's 6022BE and 6022BL directly, and
scopes whose rate sigrok-cli cannot set. Until then a Hantek 6022 comes through
sigrok-cli, whose hantek-6xxx driver takes it, with Analog ticked.

### Phase 11: more analyzers

- [x] The Raspberry Pi Pico and Pico 2 with gusmanb's LogicAnalyzer firmware 6.0 and
  later, flashed from its own releases, found by the USB ID it gives them, 1209:3020:
  its first 8, 16 or 24 channels, its rates to 100 MHz (200 MHz with its turbo build)
  and as many samples as its memory holds for them. Its trigger is a level: one
  channel's, or a pattern on channels next to each other among D0 to D15, which a bare
  Pico reads with GPIO 0 and 1 joined. Its protocol read from its source, which is
  GPL-3.0: sigNIMA speaks to it, and ships none of it. Tested with a Pico in memory
  that answers as its firmware does, and with a real Pico, a bare RP2040 board with
  firmware 6.0: found, captures of 8, 16 and 24 channels to all its memory, a level
  trigger, patterns of 3, 8 and 12 channels with GPIO 0 and 1 joined, Stop while it
  waits and as its samples come. Its inputs were open, so no signal was checked
- [x] Kingst LA and DSLogic need their makers' firmware, which cannot ship in sigNIMA:
  they stay with sigrok-cli, whose newer builds bring the Kingst

Done when a capture comes from a Pico. Saleae's newer analyzers, through Logic 2, wait
in Later for one to test with.

### Phase 12: 1.0

- [x] 1.0.0 for Windows, macOS and Linux, not signed yet, released on GitHub with its
  pages on the website

### Later

- [ ] Hantek's 6022BE and 6022BL USB scopes, two channels, directly: fx2lafw's builds
  for them come in the same package as the ones sigNIMA ships, with the same licence.
  Sainsmart's DDS120 and the YiXingDianZi MDSO, the same. Waits for one to test with
- [ ] Saleae's Logic 8, Logic Pro 8 and Logic Pro 16 through Logic 2's automation API,
  with Logic 2 running: their digital and analog channels, taken there and read from
  its raw export. Waits for one to test with
- [ ] Scopes whose rate sigrok-cli cannot set, as Rigol's, Siglent's and Hameg's: their
  timebase, and a frame at a time. Waits for one to test with
- [ ] A decoded UART sent on to terNIMA
- [ ] winget, Homebrew and Flathub
