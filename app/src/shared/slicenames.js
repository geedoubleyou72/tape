'use strict';
/**
 * Slice file names (PLAN A2): {source}_SLICE_{NN}[_{name}].{ext}
 * NN follows time order, 2 digits (3 when there are more than 99 slices). The optional name is appended.
 * Shared by main (export) and the editor renderer (live preview). No dependencies.
 */
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.TapeNames = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const BAD = /[\\/:*?"<>|\u0000-\u001f]/;
  const MAX = 60;

  /** Plain-language problem with a slice name, or null if it's fine. Empty is fine (the name is optional). */
  function checkLabel(v) {
    v = String(v == null ? '' : v);
    if (BAD.test(v)) return 'Names can\'t use \\ / : * ? " < > |';
    if (v.trim().length > MAX) return `Up to ${MAX} characters.`;
    if (/[. ]$/.test(v.trim()) && v.trim()) return 'Windows doesn\'t allow a name ending in a dot or space.';
    return null;
  }

  const width = total => (total > 99 ? 3 : 2);
  const nn = (index, total) => String(index).padStart(width(total), '0');

  /** "SLICE_02_chorus.wav" (the part the UI shows in bold). */
  function tail(index, total, label, ext) {
    const l = String(label || '').trim();
    return `SLICE_${nn(index, total)}${l ? '_' + l : ''}.${ext}`;
  }

  /** Full file name. base = source file name without its extension. */
  function sliceName(base, index, total, label, ext) {
    return `${base}_${tail(index, total, label, ext)}`;
  }

  /** "x.wav" -> "x-02.wav" (TAPE's collision rule, same as recordings). */
  function withSuffix(name, n) {
    const dot = name.lastIndexOf('.');
    const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
    return `${stem}-${String(n).padStart(2, '0')}${ext}`;
  }

  const baseOf = file => String(file).split(/[\\/]/).pop().replace(/\.[^.]+$/, '');

  return { checkLabel, tail, sliceName, withSuffix, baseOf, MAX };
});
