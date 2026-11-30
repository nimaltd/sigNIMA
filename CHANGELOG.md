# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.1.0] - 2026-11-30

### Added

- A scroll bar through time under the waveforms: its thumb is the part in view; drag
  it, click beside it to move a page, or turn the wheel over it.
- Channels, over the waveforms: a tick for each channel, digital and analog, to show
  it or leave it out of the view, with All and None. Decoders still read every one,
  and the tab keeps the choice.
- Install all in Decode > Protocols: every protocol not installed, and every update,
  at once. The status bar counts new protocols on sigNIMA-addon as well as updates.
- 39 more protocols, devices and chips from sigNIMA-addon, installed with the
  others: I3C, LIN, USB Power Delivery, SDIO and SD in native mode, MDIO, PS/2,
  Wiegand, IR remotes, DMX512, DShot, quadrature encoders and STEP/DIR; SMBus and
  PMBus, AT commands, MIDI, S.BUS, CANopen and J1939 on top of a protocol; HD44780
  LCDs and the HX711; and chips on SPI (SPI flash, nRF24L01+, SD cards, MCP2515,
  SX127x, TFT displays, MAX7219, ENC28J60), on I2C (24Cxx EEPROMs, SSD1306, BME280,
  MPU-6050, DS3231, INA219, SHT3x, ADS1115, I/O expanders) and on UART (NMEA 0183,
  TMC2209).

### Fixed

- I2C no longer shows an error at each stop and repeated start: the clock each one
  has of its own was taken for a bit.

## [1.0.0] - 2026-11-29

The first release.

### Added

- The plan, in `docs/PLAN.md`.
- The window, from bleNIMA's: the menus, tabs, status bar, command palette, themes, the
  two text sizes, settings and the update check.
- The Welcome tab, first and always there: the logo, the phase, what sigNIMA will
  capture and decode, and the Donate card.
- New tab: Capture and Open capture file. Until its phase is built, a tab says what it
  will do and when it comes.
- `settings.toml` and `workspace.toml`, saved on every change.
- Capture files open in tabs: sigrok's `.sr`, as PulseView and sigrok-cli write it, VCD
  and CSV, from File > Open capture file, the Welcome tab, or dropped on the window. A
  file tab opens its file again next time.
- File > Save capture as writes `.sr`, VCD or CSV. A VCD says its sample rate as sigrok
  does, so it comes back exact; a CSV takes a row a change, with a `Sample` column.
- Waveforms: a row a channel, in the wires' resistor-code colors, zoomed with the wheel
  at the pointer, moved by dragging, Shift and the wheel, or the arrow keys, and the
  whole capture with Home. A ruler of times with the digits the zoom needs.
- Cursor A with a click and B with Shift and a click: the time between them, its
  frequency, and the edges between them on the channel under the pointer. Esc takes
  them away.
- The pulse under the pointer is measured: its width, the period, frequency and duty
  cycle.
- The samples stay in Rust, as each channel's edges; the window only gets what each
  pixel shows. A 100-million-sample `.sr` with 9 million edges reads in under a second.
- Decoders: UART, SPI and I2C built in, and any written in JavaScript in
  `Documents/sigNIMA/decoders`, read again as soon as a file there is saved, so a tab
  decodes with a new decoder at once. A decoder waits as sigrok's do, `yield { clk:
  "rise", cs: "low" }`, and stacks on another with `on`. How to write one is in
  `docs/DECODERS.md`.
- Add decoder: pick one, the channel each of its pins reads, guessed from the
  channels' names, and its options. A file in the folder that is not a decoder is
  listed with why. A tab's decoders show as chips over the waveforms, with a problem
  in red, and are saved with the tab.
- What the decoders found shows in rows under the waveforms, and in the decoded
  list, searched, clicked to show it in the waveforms, and exported as CSV.
- Decode > New decoder writes a decoder to start from in the folder, and Decode >
  Open decoders folder opens it.
- Decoders run in a Worker of their own, stopped after 30 seconds.
- Packets in YAML or JSON: a `.yaml`, `.yml` or `.json` file in the decoders folder
  says what a packet on a UART, SPI or I2C looks like, with no code: fixed bytes to
  find it by, numbers of 1 to 4 bytes in either order, floats, bytes and text of a
  fixed length, a length from another field, or the rest, names for values, bit
  fields, and a CRC-8, CRC-16 (Modbus, CCITT, XMODEM), CRC-32, sum or XOR. A packet
  ends with a pause, end bytes, a released chip select or an I2C stop. Five lines
  of YAML turn a UART's text into lines.
- Modbus RTU, built in, as such a description.
- Decode > New packet description writes one to start from.
- Captures from FX2 logic analyzers: the cheap 24 MHz 8-channel boards, the old
  Saleae Logic, USBee clones and FX2 boards with no EEPROM. sigrok's fx2lafw firmware,
  which ships with sigNIMA, is loaded into the board each time it is plugged in, as
  PulseView does. A capture tab picks the analyzer, a rate from 20 kHz to 24 MHz and a
  length, or runs until stopped, with Capture > Run (F5) and Stop (Shift+F5), and says
  how it goes. Its waveforms and decoders then work as a file's do.
- Samples the board took that never came are said, worked out from the time that
  passed. A board Windows has no WinUSB driver for says to install it with Zadig.
- The Welcome tab names the FX2 boards plugged in.
- Captures from SUMP analyzers over a serial port: the Open Bench Logic Sniffer, SUMP
  cores on FPGA boards, and microcontroller boards running SUMP firmware. Every serial
  port is offered, and nothing is sent to one until Run, when the analyzer must say
  what it is first. A capture tab on one takes the baud rate, a rate up to 100 MHz, a
  count of samples, as many as the analyzer's memory holds at most, and a trigger: a
  channel at a level, with a tenth of the capture from before it.
- The decoders folder is in Documents on Windows, macOS and Linux, outside the app, so
  installing, updating or taking sigNIMA out never touches it.
- Captures through sigrok-cli, when it is installed: DSLogic, Saleae's Logic16 and Logic
  Pro, ASIX SIGMA and every other analyzer sigrok supports, Kingst LA and the Raspberry
  Pi Pico too with its newer builds, and its demo device, to try
  sigNIMA with no analyzer at all. sigNIMA finds it in PATH, where its installer puts
  it, or where `SIGROK_CLI` says. Its devices are listed with the others, with their
  own logic channels and rates, and a capture tab runs them for a length or until
  stopped.
- The Welcome tab says whether sigrok-cli was found, and which version, or what it
  brings and where to get it.
- Protocols from [sigNIMA-addon](https://github.com/nimaltd/sigNIMA-addon): UART,
  SPI, I2C and Modbus RTU are no longer built in. The installer holds a copy, which
  sigNIMA installs on its first start into `Documents/sigNIMA/addons`, and Decode >
  Protocols installs, updates and takes them out from sigNIMA-addon's main branch,
  each file checked against its SHA-256. Each protocol has a version of its own and
  says the lowest sigNIMA it works with: one too new is not installed. The status bar
  says when there are updates. A file in the decoders folder with the same id comes
  first, and an update never touches it.
- A capture from an FX2 board or through sigrok-cli is drawn as it comes: its
  waveforms show from the run's start, four times a second, and go on showing the
  whole capture as it grows, unless zoomed in. Stopped, what came is kept where it
  is, and the decoders read it once it is done. A SUMP analyzer's samples come all
  at the end, as its memory is read.
- Triggers: each channel rises, falls, either, is high or is low, and all at once start
  the capture: a pattern, with an edge to say the very sample. Set from the Trigger
  button over the waveforms, or Capture > Trigger, a channel's button going round what
  it waits for. A tenth of the capture comes from before it. A SUMP analyzer takes the
  levels in its own trigger stage; for FX2 boards and sigrok-cli the trigger is found
  in the samples as they come, and what comes before it is let go of while it waits.
- Run again and again, from Again or the Capture menu: each run follows the last, and
  the last 20 are kept, picked from a list. With a text to stop on, running again stops
  at the first run whose decoders find it, and shows it.
- Find in the decoders' row: each decoded value with the text in it, one after another,
  with Enter and Shift+Enter, shown close enough to read.

- Eleven more protocols from sigNIMA-addon, installed with the others: CAN and CAN FD,
  QSPI, USB low and full speed, SWD, JTAG, I2S, 1-Wire, DHT11 / DHT22, WS2812, PWM and
  servo, and Manchester.
- Packets on CAN: a description with `on: can` reads each frame's data, and `ids`
  takes only the frames with those IDs.

- Double-height signals: a click on a signal's name shows it twice as high, and View >
  Double-height signals all of them. Saved with the tab.
- Channels named: a right-click on a channel's name gives it one, kept with the tab and
  written in the files it is saved to. Each channel shows its number and its name,
  "D1 UART TX", a file's names too, and the names' column grows to fit them.
- The rows scroll when there are more than fit, under the ruler, with the scroll bar or
  the wheel over the names.
- While a capture runs, the view can show the newest 1 ms to 10 s as they come, chosen
  over the waveforms and kept with the tab. A look further back stays where it is, and
  End goes back to the newest.
- Add decoder has a search, by name, protocol, description or file: the arrows choose,
  and Enter adds the one chosen. The options line up in their rows, however their names
  wrap.
- The line under the waveforms keeps room for each value, so moving the pointer moves
  no text.
- Packets: `i24`, and `scale`, `offset` and `unit` on a number, to show what it is
  worth, such as an ADC's codes in µV.
- ADS1299 from sigNIMA-addon: TI's EEG front end on SPI, its commands, registers and
  each channel in µV.
- Add decoder and Decode > Protocols list protocols, devices with signals of their own,
  and components on a bus apart. A decoder says `group: "device"` to be one of the
  last two.
- Analog channels, beside the digital ones: read and written in `.sr` files as PulseView
  does, VCD's real variables and CSV columns of decimals. Each is drawn three rows
  high, the lowest to highest a pixel holds far out and a line through its samples
  close in, its highest, lowest and zero marked. The pointer reads its value, and
  between the cursors its lowest, highest, mean, RMS and frequency.
- An analog channel made digital at a level: right-click its name. The new channel,
  "A0 at 1.65 V", is read by decoders, and is made again in every capture of the tab.
- sigrok-cli's analog channels, with Analog ticked in a capture tab: its demo device's
  waves, and every device sigrok-cli takes them from at a rate it sets.
- A trigger on an analog channel's level, beside the logic channels' in the trigger
  bar: rising or falling through it, either, or above or below it. sigNIMA looks for
  it, running sigrok-cli again until it comes, as a scope waits for its trigger.
- The Raspberry Pi Pico and Pico 2 with gusmanb's LogicAnalyzer firmware, 6.0 and
  later, found by themselves: their first 8, 16 or 24 channels at up to 100 MHz, into
  their own memory, with a trigger on one channel's level or on a pattern of levels.

### Changed

- Every digit is as wide as the others, so numbers that change, as a capture grows, do
  not move what is beside them.

### Fixed

- Zooming out with the wheel is quick on a long capture: the waveforms are drawn once a
  frame at most, and only what is in view, where each turn of the wheel drew all of
  them, an older view's columns far off screen too.
- An FX2 capture no longer says samples were lost when it was too short to tell, with
  the USB transfers still on their way when it ended.

[Unreleased]: https://github.com/nimaltd/sigNIMA/compare/v1.1.0...HEAD
[1.1.0]: https://github.com/nimaltd/sigNIMA/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/nimaltd/sigNIMA/releases/tag/v1.0.0
