# 📈 sigNIMA

[![CI](https://github.com/nimaltd/sigNIMA/actions/workflows/ci.yml/badge.svg)](https://github.com/nimaltd/sigNIMA/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/nimaltd/sigNIMA?style=social)](https://github.com/nimaltd/sigNIMA)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE.md)

A logic analyzer app for embedded developers, the same on Windows, macOS and Linux.

The name is "sig", for signals, with my name, Nima, in it: sig-NIMA. It is the sister
of terNIMA, netNIMA, bleNIMA and libNIMA: the same look, the same menus and tabs.

---

## ⬇️ Download

sigNIMA for Windows, macOS and Linux is on the [Releases](https://github.com/nimaltd/sigNIMA/releases/latest) page:

| OS | File |
|---|---|
| Windows 10 and 11, x64 | the `-setup.exe` installer, or the `.msi` |
| macOS, Apple Silicon and Intel | the `.dmg` |
| Linux, x64 | the `.AppImage`, or the `.deb` or `.rpm` |

The apps are not signed yet, so the first time:

- **Windows** may say "Windows protected your PC": click **More info**, then **Run anyway**. An FX2 board needs the WinUSB driver, which [Zadig](https://zadig.akeo.ie) installs, as for PulseView.
- **macOS** may say the app is damaged or cannot be checked: move it to Applications, then run `xattr -cr /Applications/sigNIMA.app` in Terminal.
- **Linux**: make the AppImage runnable with `chmod +x`. An FX2 board needs a udev rule, as for PulseView, to be opened without root.

How to use it is in the [help](https://nimaltd.github.io/signima/help/), and what changed in each version in [CHANGELOG.md](CHANGELOG.md).

---

## ✨ What it does

- **Capture** from the logic analyzers people have, with the firmware they already use:
  FX2 boards (the 24 MHz clones and the old Saleae Logic) with sigrok's fx2lafw, which
  ships with sigNIMA; SUMP analyzers over a serial port; the Raspberry Pi Pico and Pico
  2 with gusmanb's LogicAnalyzer firmware; and every analyzer sigrok supports, through
  `sigrok-cli` when it is installed. A capture is drawn as it comes.
- **Triggers:** each channel's edge or level, all at once, and an analog channel
  crossing a level; FX2 boards and sigrok-cli wait for it in software, a SUMP analyzer
  and a Pico in their own hardware. **Again** runs again and again, keeping the last 20
  runs, and can stop where a decoder finds a text.
- **Analog channels** beside the digital ones, from files and sigrok-cli's devices:
  drawn as a scope draws them, measured between the cursors, and made digital at a
  level for the decoders.
- **Open and save** sigrok's `.sr`, VCD and CSV: PulseView opens what sigNIMA saves.
- **Waveforms** from the whole capture down to single samples, quick on a billion:
  cursors, the time and frequency between them, each pulse's width, period and duty
  cycle, a scroll bar through time, signals shown double height or left out of the view,
  and channels named as you wire them: "D1 UART TX".
- **Decode** 55 protocols, devices and chips, stacked one on another, in rows under
  the waveforms and in a list to search and export: UART, SPI, QSPI, I2C, I3C, I2S, CAN
  and CAN FD, LIN, USB, USB Power Delivery, SDIO, MDIO, SWD, JTAG, 1-Wire, PS/2,
  Wiegand, IR remotes, DMX512, DShot, SMBus and PMBus, CANopen, J1939, MIDI, S.BUS, AT
  commands, Modbus RTU and more; and chips such as SPI flash, SD cards, the nRF24L01+,
  SX127x LoRa, MCP2515, TFT and OLED displays, BME280, MPU-6050, DS3231, INA219,
  SHT3x, ADS1115, HX711, the TMC2209, GPS receivers' NMEA and TI's ADS1299.
- **Protocols from [sigNIMA-addon](https://github.com/nimaltd/sigNIMA-addon):**
  installed with sigNIMA, and updated from inside it with no new release.
- **Your own protocols** from a folder: a packet on UART, SPI, I2C or CAN in a few
  lines of YAML or JSON, anything else in JavaScript, picked up with no restart. See
  [docs/DECODERS.md](docs/DECODERS.md).

What comes later is in the [plan](docs/PLAN.md).

---

## 🛠️ Building it

See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## 🔏 Code signing policy

Free code signing provided by [SignPath.io](https://about.signpath.io), certificate by
[SignPath Foundation](https://signpath.org), for the Windows installers. Who builds, reviews
and approves each signing, and what sigNIMA sends over the network, are in
[CODE_SIGNING.md](CODE_SIGNING.md).

---

## 📜 License

Apache 2.0, see [LICENSE.md](LICENSE.md) and [NOTICE](NOTICE).
