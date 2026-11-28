# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project follows [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
- Captures through sigrok-cli, when it is installed: DSLogic, Kingst LA, the Raspberry
  Pi Pico and every other analyzer sigrok supports, and its demo device, to try
  sigNIMA with no analyzer at all. sigNIMA finds it in PATH, where its installer puts
  it, or where `SIGROK_CLI` says. Its devices are listed with the others, with their
  own logic channels and rates, and a capture tab runs them for a length or until
  stopped.
- The Welcome tab says whether sigrok-cli was found, and which version, or what it
  brings and where to get it.

[Unreleased]: https://github.com/nimaltd/sigNIMA/commits/main
