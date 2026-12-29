'use strict';
const fs = require('node:fs');
const path = require('node:path');

const SKIP = new Set(['node_modules', '.git', 'vendor', '.venv', 'venv']);

function kindOf(file) {
  const name = path.basename(file).toLowerCase();
  if (/\.(dockerignore|md|markdown|txt|sh|ps1|py|js|ts|json|ya?ml|html|bak)$/.test(name) && !/compose/.test(name)) return null;
  if (/^(dockerfile|containerfile)([._-].*)?$|\.(dockerfile|containerfile)$/.test(name)) return 'dockerfile';
  if (/^(docker-)?compose([._-].*)?\.ya?ml$/.test(name)) return 'compose';
  return null;
}

function findFiles(paths, ignore = []) {
  const skip = new Set(ignore.map((p) => path.resolve(p)));
  const found = new Map();
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (skip.has(path.resolve(full))) continue;
      if (entry.isDirectory()) {
        if (!SKIP.has(entry.name)) walk(full);
      } else if (entry.isFile() && kindOf(full)) found.set(path.resolve(full), { file: full, kind: kindOf(full) });
    }
  };
  for (const p of paths) {
    if (fs.statSync(p).isDirectory()) walk(p);
    else found.set(path.resolve(p), { file: p, kind: kindOf(p) || (/\.ya?ml$/i.test(p) ? 'compose' : 'dockerfile') });
  }
  return [...found.values()].sort((a, b) => (a.file < b.file ? -1 : 1));
}

module.exports = { findFiles, kindOf };
