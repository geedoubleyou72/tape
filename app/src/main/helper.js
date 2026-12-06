'use strict';
/**
 * Bridge to tape-capture.exe (C# sidecar). JSON lines over stdio — protocol in docs/PROTOCOL.md.
 * Emits 'event' (parsed helper event), 'exit' ({code, expected}). Never shows a console window.
 */
const { spawn } = require('child_process');
const readline = require('readline');
const EventEmitter = require('events');
const fs = require('fs');
const log = require('./logger');

const ALLOWED = new Set(['list_browsers', 'list_sessions', 'monitor', 'monitor_stop', 'start', 'stop', 'cancel_encode',
  'retry_save', 'discard_pending', 'encode', 'decode', 'set_log', 'log_tail', 'quit']);

class Helper extends EventEmitter {
  constructor(exePath) {
    super();
    this.exe = exePath;
    this.proc = null;
    this.ready = null;
    this.quitting = false;
  }

  /** Spawn and resolve with the 'ready' event, or reject with a plain-language Error (err.detail = technical). */
  start(logLevel) {
    if (this.proc) return Promise.resolve(this.ready);
    this.quitting = false;
    return new Promise((resolve, reject) => {
      const t0 = Date.now();
      if (!fs.existsSync(this.exe)) {
        const e = new Error('The audio helper (tape-capture.exe) is missing from TAPE\'s folder. Rebuild or reinstall TAPE.');
        e.detail = `not found: ${this.exe}`;
        log.error(`helper missing: ${this.exe}`);
        return reject(e);
      }
      const args = ['--session', log.session, '--log-level', logLevel === 'error' ? 'error' : logLevel];
      log.info(`spawn ${this.exe} ${args.join(' ')}`);
      let proc;
      try {
        proc = spawn(this.exe, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
      } catch (err) {
        const e = new Error('Windows wouldn\'t start TAPE\'s audio helper. Antivirus may be blocking tape-capture.exe.');
        e.detail = err.stack;
        log.error(`spawn threw: ${err.stack}`);
        return reject(e);
      }
      this.proc = proc;
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        log.error(`helper sent no ready within 8000 ms (pid ${proc.pid})`);
        const e = new Error('TAPE\'s audio helper started but never answered. Antivirus may be holding it.');
        e.detail = 'no ready event in 8 s';
        try { proc.kill(); } catch { /* ignore */ }
        reject(e);
      }, 8000);

      proc.on('error', err => {
        log.error(`helper process error: ${err.stack}`);
        if (!settled) {
          settled = true; clearTimeout(timer);
          const e = new Error(err.code === 'EACCES' || err.code === 'EPERM'
            ? 'Windows blocked tape-capture.exe — usually antivirus. Allow it, then try again.'
            : 'TAPE\'s audio helper couldn\'t start.');
          e.detail = `${err.code}: ${err.message}`;
          reject(e);
        }
      });
      proc.on('exit', (code, signal) => {
        const expected = this.quitting;
        log[expected ? 'info' : 'error'](`helper exited code=${code} signal=${signal} expected=${expected}`);
        this.proc = null;
        this.ready = null;
        if (!settled) {
          settled = true; clearTimeout(timer);
          const e = new Error('TAPE\'s audio helper closed as soon as it started. Its log has the cause.');
          e.detail = `exit code ${code}`;
          reject(e);
        }
        this.emit('exit', { code, expected });
      });
      proc.stderr.on('data', d => log.warn(`helper stderr: ${String(d).trim()}`));

      readline.createInterface({ input: proc.stdout }).on('line', line => {
        let evt;
        try { evt = JSON.parse(line); }
        catch { log.warn(`helper non-JSON stdout: ${line.slice(0, 300)}`); return; }
        if (evt.event === 'ready' && !settled) {
          settled = true; clearTimeout(timer);
          this.ready = evt;
          log.info(`helper ready in ${Date.now() - t0} ms: ${line}`);
          resolve(evt);
        }
        if (evt.event === 'level' || evt.event === 'progress' || evt.event === 'browsers') log.debug(`<- ${line}`);
        else log.info(`<- ${line}`);
        this.emit('event', evt);
      });
    });
  }

  get running() { return !!this.proc; }

  send(cmd) {
    if (!cmd || !ALLOWED.has(cmd.cmd)) { log.warn(`blocked helper cmd ${JSON.stringify(cmd)}`); return false; }
    if (!this.proc) { log.warn(`helper not running, dropped ${JSON.stringify(cmd)}`); return false; }
    const line = JSON.stringify(cmd);
    if (cmd.cmd === 'list_browsers') log.debug(`-> ${line}`); else log.info(`-> ${line}`);
    this.proc.stdin.write(line + '\n');
    return true;
  }

  /** Ask the helper to quit (it saves any recording / finishes an encode first). Resolves on exit or after timeoutMs (then kills). */
  quit(timeoutMs = 60000) {
    if (!this.proc) return Promise.resolve();
    this.quitting = true;
    const proc = this.proc;
    return new Promise(resolve => {
      const t = setTimeout(() => {
        log.error(`helper did not exit within ${timeoutMs} ms; killing pid ${proc.pid}`);
        try { proc.kill(); } catch { /* ignore */ }
        resolve();
      }, timeoutMs);
      proc.once('exit', () => { clearTimeout(t); resolve(); });
      try { proc.stdin.write(JSON.stringify({ cmd: 'quit' }) + '\n'); proc.stdin.end(); }
      catch { /* exit handler resolves */ }
    });
  }
}

module.exports = Helper;
