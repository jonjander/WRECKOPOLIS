// Browser/PWA build (FIX-WEB): esbuild aliases every Node/Electron builtin (fs, path, os, dgram, child_process,
// electron, ...) to this empty module, so a stray static import can never break the bundle. Game code reaches Node only
// through nodeRequire() (src/core/env.js), which is null in a browser; every such path is guarded.
const shim = {};
export default shim;
