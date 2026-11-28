'use strict';
// electron-builder afterPack hook (wired by scripts/release.ps1 with -c.afterPack=scripts/afterpack-sign.cjs).
// Runs after app.asar is written and BEFORE the portable exe is built from the unpacked dir, so the signed manifest
// (resources/update-manifest.json) ends up inside Wreckopolis.exe. The manifest is computed from the packed asar —
// exactly the bytes peers will serve at runtime (electron-builder rewrites package.json, so the source tree would differ).
const path = require('path');
const { signAsar } = require('./update-sign.cjs');

exports.default = async function afterPack(context) {
  const key = process.env.WRECK_UPDATE_KEY;
  if (!key) {
    console.log('  • [afterPack] WRECK_UPDATE_KEY not set: UNSIGNED build (it can download updates, but never serves itself to peers)');
    return;
  }
  const res = path.join(context.appOutDir, 'resources');
  signAsar({ asarPath: path.join(res, 'app.asar'), outPath: path.join(res, 'update-manifest.json'), keyPath: key });
};
