'use strict';

const OPTIONS = String.raw`(?:\s+(?:-\S+|\S+=\S+))*`;
const UPDATE = new RegExp(String.raw`\b(?:apt|apt-get|aptitude)${OPTIONS}\s+update\b([^;&|\n]*)(\|\|)?`, 'g');
const INSTALL = new RegExp(String.raw`\b(?:apt|apt-get|aptitude)${OPTIONS}\s+install\b([^;&|\n]*)`, 'g');
const YUM = new RegExp(String.raw`\b(?:yum|dnf)${OPTIONS}\s+(?:install|update|upgrade|makecache|groupinstall)\b([^;&|\n]*)(\|\|)?`, 'g');

const APT_CHANGED = /archive\.debian\.org|old-releases\.ubuntu\.com|snapshot\.debian\.org|sources\.list(?!\.d)|sources\.list\.d\/debian\.sources|\bsed\b[^\n;]*\/etc\/apt/;
const YUM_CHANGED = /vault\.centos\.org|yum\.repos\.d|yum-config-manager|mirrorlist/;

// What the steps of a stage (with its parents) ask of the distro repositories.
// Returns { line, packages, changed } for the first step that needs them, or null.
function repositoryUse(steps, family) {
  const yum = family === 'centos';
  let changed = false;
  let first = null;
  const packages = [];
  for (const step of steps) {
    const { name } = step;
    if (name === 'COPY' || name === 'ADD') {
      if (yum ? /\/etc\/yum/.test(step.text) : /\/etc\/apt(?:\/?\s*$|\/sources)/.test(step.text)) changed = true;
      continue;
    }
    if (name !== 'RUN') continue;
    const text = step.text;
    if ((yum ? YUM_CHANGED : APT_CHANGED).test(text)) changed = true;
    if (!first) {
      const calls = [...text.matchAll(yum ? YUM : UPDATE)];
      if (calls.some((m) => !m[2])) first = { line: step.line, changed };
    }
    if (first && !yum) {
      for (const m of text.matchAll(INSTALL)) {
        for (const word of m[1].split(/\s+/)) {
          const pkg = word.replace(/^["']|["']$/g, '');
          if (/^[a-z0-9][a-z0-9+.-]+$/.test(pkg)) packages.push({ name: pkg, line: step.line });
        }
      }
    }
  }
  return first && { ...first, changed: first.changed || changed, packages };
}

// Find the packages whose files are listed in a suite's security index but no longer exist.
async function missingSecurityPackages(codename, packages, net) {
  const root = 'http://deb.debian.org/debian-security';
  const index = await net.gunzip(`${root}/dists/${codename}-security/main/binary-amd64/Packages.gz`);
  if (!index.text) return [];
  const files = new Map();
  for (const stanza of index.text.split('\n\n')) {
    const pkg = /^Package: (.+)$/m.exec(stanza);
    const file = /^Filename: (.+)$/m.exec(stanza);
    if (!pkg || !file) continue;
    if (!files.has(pkg[1])) files.set(pkg[1], []);
    files.get(pkg[1]).push(file[1]);
  }
  const seen = new Set();
  const wanted = packages.filter((p) => files.has(p.name) && !seen.has(p.name) && seen.add(p.name));
  const checked = await Promise.all(wanted.map(async (p) => {
    const answers = await Promise.all(files.get(p.name).map((f) => net.head(`${root}/${f}`)));
    return answers.every((a) => a.status === 404) ? p : null;
  }));
  return checked.filter(Boolean);
}

module.exports = { repositoryUse, missingSecurityPackages };
