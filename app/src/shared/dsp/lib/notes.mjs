/** MIDI note numbers <-> Hz (A4 = 69 = 440 Hz). Scales + nearest-note with hysteresis arrive with Hard tune (M14). */
export const mtof = m => 440 * Math.pow(2, (m - 69) / 12);
export const ftom = f => 69 + 12 * Math.log2(f / 440);
