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

[Unreleased]: https://github.com/nimaltd/sigNIMA/commits/main
