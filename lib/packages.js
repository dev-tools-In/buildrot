'use strict';

// Each word can match only one way, or a long list of options would take exponential time.
const OPTIONS = String.raw`(?:\s+(?:-\S+|[^\s=-][^\s=]*=\S+))*`;
const UPDATE = new RegExp(String.raw`\b(?:apt|apt-get|aptitude)${OPTIONS}\s+update\b([^;&|\n]*)(\|\|)?`, 'g');
const INSTALL = new RegExp(String.raw`\b(?:apt|apt-get|aptitude)${OPTIONS}\s+install\b([^;&|\n]*)`, 'g');
const YUM = new RegExp(String.raw`\b(?:yum|dnf)${OPTIONS}\s+(?:install|update|upgrade|makecache|groupinstall)\b([^;&|\n]*)(\|\|)?`, 'g');

const APT_CHANGED = /archive\.debian\.org|old-releases\.ubuntu\.com|snapshot\.debian\.org|sources\.list(?!\.d)|sources\.list\.d\/debian\.sources/;
const YUM_CHANGED = /vault\.centos\.org|yum\.repos\.d|yum-config-manager|mirrorlist/;

// `sed` with a later /etc/apt in the same command.
const sedOnApt = (text) => text.split(/[\n;]/).some((part) => {
  const at = part.search(/\bsed\b/);
  return at >= 0 && part.includes('/etc/apt', at);
});

// The shell text of a RUN step: the exec form as plain words, and no comment lines of a heredoc.
function command(text) {
  if (/^\s*\[/.test(text)) {
    try { return JSON.parse(text).join(' '); } catch { /* not the exec form */ }
  }
  return text.replace(/^[ \t]*#.*$/gm, '');
}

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
    const text = command(step.text);
    if (yum ? YUM_CHANGED.test(text) : APT_CHANGED.test(text) || sedOnApt(text)) changed = true;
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

const unanswered = ({ status }) => !status || status === 429 || status >= 500;

// Find the packages whose files are listed in a suite's security index but no longer exist.
// `failed` means that a server gave no answer, so the list may be incomplete.
async function missingSecurityPackages(codename, packages, net) {
  if (!packages.length) return { missing: [], failed: false };
  const root = 'http://deb.debian.org/debian-security';
  const index = await net.gunzip(`${root}/dists/${codename}-security/main/binary-amd64/Packages.gz`);
  if (!index.text) return { missing: [], failed: unanswered(index) };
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
  let failed = false;
  const checked = await Promise.all(wanted.map(async (p) => {
    const answers = await Promise.all(files.get(p.name).map((f) => net.head(`${root}/${f}`)));
    if (answers.some(unanswered)) failed = true;
    return answers.every((a) => a.status === 404) ? p : null;
  }));
  return { missing: checked.filter(Boolean), failed };
}

module.exports = { repositoryUse, missingSecurityPackages, unanswered };
