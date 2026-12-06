'use strict';
/**
 * Rotating app log: %LOCALAPPDATA%\TAPE\logs\app.log, 5 MB x 5.
 * Line: TIMESTAMP | LEVEL | module.function:LINE | session_id | message  (same as capture.log)
 * Console output only with --debug.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const LEVELS = { debug: 0, info: 1, warning: 2, error: 3, critical: 4 };
const MAX_BYTES = 5 * 1024 * 1024;
const KEEP = 5;

const state = {
  dir: null,
  file: null,
  level: 1,
  session: crypto.randomBytes(3).toString('hex'),
  console: process.argv.includes('--debug'),
  writes: 0,
};

/** Zero-pad n to width w. */
function pad(n, w = 2) { return String(n).padStart(w, '0'); }
/** Local timestamp YYYY-MM-DD HH:MM:SS.mmm for log lines. */
function stamp(d = new Date()) {
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** Caller as module.function:LINE, from the stack (skips logger frames). */
function caller() {
  const lines = (new Error().stack || '').split('\n').slice(1);
  for (const l of lines) {
    if (l.includes('logger.js')) continue;
    // Named frame: "at fn (path:L:C)". Anonymous frame: "at path:L:C" -- path may contain spaces
    // (MY AI APPS), so never treat the first word of a bare path as a function name.
    const m = l.match(/at (\S+) \((.+?):(\d+):\d+\)$/) || l.match(/at ()(.+?):(\d+):\d+$/);
    if (!m) continue;
    const mod = path.basename(m[2]).replace(/\.js$/, '');
    const fn = (m[1] || 'anon').replace(/^Object\.|^Timeout\.|^EventEmitter\./, '');
    return `${mod}.${fn}:${m[3]}`;
  }
  return 'main.?:0';
}

/** Roll app.log to app.log.1..4 once it passes 5 MB. */
function rotate() {
  try {
    if (!fs.existsSync(state.file) || fs.statSync(state.file).size < MAX_BYTES) return;
    for (let i = KEEP - 1; i >= 1; i--) {
      const src = i === 1 ? state.file : `${state.file}.${i - 1}`;
      if (fs.existsSync(src)) fs.renameSync(src, `${state.file}.${i}`);
    }
  } catch { /* best effort */ }
}

function write(levelName, msg, where) {
  if (LEVELS[levelName] < state.level) return;
  const line = `${stamp()} | ${levelName.toUpperCase()} | ${where || caller()} | ${state.session} | ${msg}\n`;
  if (state.console) process.stdout.write(line);
  if (!state.file) return;
  try {
    fs.appendFileSync(state.file, line);
    if (++state.writes >= 200) { state.writes = 0; rotate(); }
  } catch { /* never let logging crash the app */ }
}

const log = {
  init(dir) {
    state.dir = dir;
    fs.mkdirSync(dir, { recursive: true });
    state.file = path.join(dir, 'app.log');
    rotate();
  },
  setLevel(name) { state.level = LEVELS[name] ?? 1; },
  get session() { return state.session; },
  get file() { return state.file; },
  get dir() { return state.dir; },
  debug: (m, w) => write('debug', m, w),
  info: (m, w) => write('info', m, w),
  warn: (m, w) => write('warning', m, w),
  error: (m, w) => write('error', m, w),
  critical: (m, w) => write('critical', m, w),
  /** Last n lines of a log file (shared read; safe while the helper is writing). */
  tail(file, n) {
    try {
      const txt = fs.readFileSync(file, 'utf8');
      const lines = txt.split(/\r?\n/).filter(Boolean);
      return lines.slice(-n).join('\n');
    } catch { return ''; }
  },
};

module.exports = log;
