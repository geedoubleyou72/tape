'use strict';
/**
 * App icon: bundled default (assets/icon.png/.ico) or a user-chosen one, stored BY COPY in
 * %LOCALAPPDATA%\TAPE\icon\custom.png (+ custom.ico with 16-256 px PNG frames for the M6 shortcut).
 * Missing/unreadable custom icon -> bundled default + WARNING; never a broken image.
 */
const fs = require('fs');
const path = require('path');
const { nativeImage } = require('electron');
const log = require('./logger');

const SIZES = [16, 24, 32, 48, 64, 128, 256];

/** Where the custom icon copies live inside the app-data folder. */
function paths(dataDir) {
  const dir = path.join(dataDir, 'icon');
  return { dir, png: path.join(dir, 'custom.png'), ico: path.join(dir, 'custom.ico') };
}

/** The bundled TAPE icon as a nativeImage. */
function defaultImage() {
  return nativeImage.createFromPath(path.join(__dirname, '..', '..', 'assets', 'icon.png'));
}

/** Build a Vista+ ICO containing PNG frames. */
function buildIco(img) {
  const frames = SIZES.map(s => img.resize({ width: s, height: s, quality: 'best' }).toPNG());
  const header = Buffer.alloc(6 + 16 * frames.length);
  header.writeUInt16LE(0, 0); header.writeUInt16LE(1, 2); header.writeUInt16LE(frames.length, 4);
  let offset = header.length;
  frames.forEach((buf, i) => {
    const s = SIZES[i], o = 6 + 16 * i;
    header.writeUInt8(s >= 256 ? 0 : s, o); header.writeUInt8(s >= 256 ? 0 : s, o + 1);
    header.writeUInt8(0, o + 2); header.writeUInt8(0, o + 3);
    header.writeUInt16LE(1, o + 4); header.writeUInt16LE(32, o + 6);
    header.writeUInt32LE(buf.length, o + 8); header.writeUInt32LE(offset, o + 12);
    offset += buf.length;
  });
  return Buffer.concat([header, ...frames]);
}

/** Store an image (any size) as the custom icon. Returns {ok, error?}. */
function storeCustom(dataDir, img, source) {
  if (!img || img.isEmpty()) {
    log.warn(`icon: ${source} could not be read as an image`);
    return { ok: false, error: 'TAPE couldn\'t read that image. Use a .png, .ico or .svg file.' };
  }
  const p = paths(dataDir);
  fs.mkdirSync(p.dir, { recursive: true });
  const sq = img.resize({ width: 256, height: 256, quality: 'best' });
  fs.writeFileSync(p.png, sq.toPNG());
  fs.writeFileSync(p.ico, buildIco(sq));
  log.info(`icon: custom icon stored from ${source} -> ${p.png} (+ ${p.ico}, ${SIZES.length} sizes)`);
  return { ok: true };
}

/** The icon to use now. custom=true but file missing/bad -> default + WARNING. */
function current(dataDir, custom) {
  if (custom) {
    const p = paths(dataDir);
    if (fs.existsSync(p.png)) {
      const img = nativeImage.createFromPath(p.png);
      if (!img.isEmpty()) return { img, custom: true };
      log.warn(`icon: ${p.png} is unreadable; using the bundled icon`);
    } else {
      log.warn(`icon: custom icon ${p.png} is missing; using the bundled icon`);
    }
  }
  return { img: defaultImage(), custom: false };
}

module.exports = { storeCustom, current, paths };
