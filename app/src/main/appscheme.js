'use strict';
/**
 * tape-app:// (M8 E12): serves the DSP core and the effects-bar modules to the sandboxed editor renderer and
 * its AudioWorklet, read-only, from an allowlist. file:// ES modules / worklets are unreliable in a sandboxed
 * renderer (null origin), so they come from this privileged scheme instead.
 *   tape-app://dsp/shared/dsp/<file>.mjs     -> app/src/shared/dsp/...
 *   tape-app://dsp/renderer/fx/<file>.mjs    -> app/src/renderer/fx/...
 * No Electron import here: main registers the privileges and passes `handle` to protocol.handle.
 */
const fs = require('fs');
const path = require('path');

const SCHEME = 'tape-app';
const PRIVILEGES = { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } };
const SRC = path.join(__dirname, '..');            // app/src
const ROOTS = ['shared/dsp/', 'renderer/fx/'];      // allowlist (URL path prefixes under tape-app://dsp/)
const TYPES = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css' };

/** Resolve a tape-app:// URL to a file inside the allowlist, or null. */
function resolve(url) {
  let u;
  try { u = new URL(url); } catch { return null; }
  if (u.protocol !== `${SCHEME}:` || u.host !== 'dsp') return null;
  const rel = decodeURIComponent(u.pathname).replace(/^\/+/, '');
  if (rel.includes('\\') || rel.split('/').some(p => p === '..' || p === '.' || p === '')) return null;
  if (!ROOTS.some(r => rel.startsWith(r))) return null;
  if (!TYPES[path.extname(rel)]) return null;
  const file = path.join(SRC, ...rel.split('/'));
  return file.startsWith(SRC + path.sep) ? file : null;
}

/** protocol.handle callback. onLog(level, msg) is optional. */
function makeHandler(onLog = () => {}) {
  return async req => {
    const file = resolve(req.url);
    if (!file) { onLog('warn', `tape-app: refused ${req.url}`); return new Response('not allowed', { status: 403 }); }
    let body;
    try { body = await fs.promises.readFile(file); }
    catch (e) { onLog('warn', `tape-app: ${req.url}: ${e.code}`); return new Response('not found', { status: 404 }); }
    onLog('debug', `tape-app: ${req.url} (${body.length} bytes)`);
    return new Response(body, {
      status: 200,
      headers: { 'Content-Type': TYPES[path.extname(file)], 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' },
    });
  };
}

module.exports = { SCHEME, PRIVILEGES, resolve, makeHandler };
