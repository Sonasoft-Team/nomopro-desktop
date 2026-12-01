// The arduino:avr core version bundled with the installer (build/avr-core) and installed by
// `prebuild:avr`. Pinned: 1.8.7+ ship avrdude 8.0.0-arduino1, with which Uno uploads write the
// flash and then fail verification ("programmer is not responding" while reading back).
// 1.8.6 ships avrdude 6.3.0-arduino17 and the same avr-gcc (7.3.0-atmel3.6.1-arduino7).
// src/main/appdata.js replaces any other installed arduino:avr version with the bundled one.
module.exports = "1.8.6";
