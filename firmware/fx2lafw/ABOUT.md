# fx2lafw

These are sigrok's fx2lafw firmware files, version 0.1.7, unchanged, from
<https://sigrok.org/download/binary/sigrok-firmware-fx2lafw/sigrok-firmware-fx2lafw-bin-0.1.7.tar.gz>
(SHA-256 `c876fd075549e7783a6d5bfc8d99a695cfc583ddbcea0217d8e3f9351d1723af`).

sigNIMA sends one of them to an FX2 logic analyzer each time the analyzer is
plugged in, as PulseView does: the FX2 has no program of its own. They are
separate programs that run on the analyzer, not part of sigNIMA, and keep
their own licence: the GNU General Public License, version 2 or later, in
[COPYING](COPYING). Their source is at <git://sigrok.org/sigrok-firmware-fx2lafw>
and <https://github.com/sigrokproject/sigrok-firmware-fx2lafw>.

Only the logic analyzers' files are here; the Hantek, SainSmart and
YiXingDianZi oscilloscopes' are left out.
