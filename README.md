# 📈 sigNIMA

[![CI](https://github.com/nimaltd/sigNIMA/actions/workflows/ci.yml/badge.svg)](https://github.com/nimaltd/sigNIMA/actions/workflows/ci.yml)
[![Stars](https://img.shields.io/github/stars/nimaltd/sigNIMA?style=social)](https://github.com/nimaltd/sigNIMA)
[![License](https://img.shields.io/badge/license-Apache--2.0-blue)](LICENSE.md)

A logic analyzer app for embedded developers, the same on Windows, macOS and Linux.

The name is "sig", for signals, with my name, Nima, in it: sig-NIMA. It is the sister
of terNIMA, netNIMA, bleNIMA and libNIMA: the same look, the same menus and tabs.

---

## 🚧 Where it is

sigNIMA is at Phase 8 of the [plan](docs/PLAN.md): it opens and saves capture files
(sigrok's `.sr`, VCD and CSV), shows them as waveforms with cursors and measurements,
and decodes UART, SPI, QSPI, I2C, I2S, CAN, USB, SWD, JTAG, 1-Wire, DHT11/DHT22,
WS2812, PWM, Manchester, Modbus RTU, from
[sigNIMA-addon](https://github.com/nimaltd/sigNIMA-addon), and any protocol in its
decoders folder: a packet described in a few lines of YAML, or a decoder in JavaScript. See
[docs/DECODERS.md](docs/DECODERS.md). It captures from FX2 logic analyzers, with sigrok's fx2lafw firmware, at up to 24 MHz,
from SUMP analyzers over a serial port, and from every analyzer sigrok supports through
`sigrok-cli`, when it is installed, with triggers and runs again and again. What changed is in
[CHANGELOG.md](CHANGELOG.md).

---

## ✨ What it will do

- **Capture** from the logic analyzers people have, with the firmware they already use:
  FX2 boards with fx2lafw, SUMP devices over serial, and every analyzer sigrok-cli
  supports
- **Open** sigrok's `.sr`, VCD, CSV and Saleae's binary export, and save `.sr`, so
  PulseView opens what sigNIMA saves
- **Waveforms** from the whole capture down to single samples, with cursors and
  measurements
- **Decode** UART, SPI, I2C, CAN and more, built in, stacked one on another
- **Your own protocols** from a folder: a packet on a known bus in a short YAML or JSON
  file, anything else in JavaScript, picked up with no restart

---

## 🛠️ Building it

See [CONTRIBUTING.md](CONTRIBUTING.md).

---

## 📜 License

Apache 2.0, see [LICENSE.md](LICENSE.md) and [NOTICE](NOTICE).
