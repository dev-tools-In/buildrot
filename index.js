'use strict';
const fs = require('node:fs');
const { findFiles } = require('./lib/files');
const { parseDockerfile, reachable } = require('./lib/dockerfile');
const { parseCompose } = require('./lib/compose');
const { parseImage, format } = require('./lib/image');
const { distroFromTag, distroFromDigest, variants } = require('./lib/distro');
const { repositoryUse, missingSecurityPackages } = require('./lib/packages');
const { createNet } = require('./lib/net');

const SUITE = {
  debian: (c) => `http://deb.debian.org/debian/dists/${c}/Release`,
  ubuntu: (c) => `http://archive.ubuntu.com/ubuntu/dists/${c}/Release`,
};
// Only suggested when the tag exists in the registry.
const NEWER = ['bookworm', 'trixie'];

const exists = async (image, net) => (await net.manifest(image)).status === 200;

async function replacementForTag(image, net) {
  if (image.host === 'docker.io' && image.repo.startsWith('bitnami/')) {
    const legacy = { ...image, repo: image.repo.replace(/^bitnami\//, 'bitnamilegacy/') };
    if (await exists(legacy, net)) return `use ${format(legacy)} (frozen, gets no updates) or move to another image`;
  }
  if (image.host === 'docker.io' && image.repo === 'library/openjdk') {
    const major = (/^(\d+)/.exec(image.tag) || [])[1];
    const base = major + (/jre/.test(image.tag) ? '-jre' : '-jdk');
    for (const tag of major ? (/alpine/.test(image.tag) ? [`${base}-alpine`, base] : [base]) : []) {
      const next = { ...image, repo: 'library/eclipse-temurin', tag, digest: null };
      if (await exists(next, net)) return `use ${format(next)}`;
    }
  }
  return 'choose a tag that still exists';
}

async function replacementForDistro(image, distro, net) {
  if (distro.family === 'centos') return 'move to a supported image such as almalinux or rockylinux, or point yum at vault.centos.org';
  if (distro.family === 'ubuntu') return 'use an Ubuntu LTS release, or point apt at old-releases.ubuntu.com';
  const current = image.tag || '';
  for (const codename of NEWER) {
    const tags = distro.hidden ? variants(current, codename)
      : current.toLowerCase().includes(distro.codename) ? [current.toLowerCase().replace(distro.codename, codename)] : [];
    for (const tag of tags) {
      if (await exists({ ...image, tag, digest: null }, net)) return `use ${format(image, tag)}, or point apt at archive.debian.org`;
    }
  }
  return 'move to a supported Debian release, or point apt at archive.debian.org';
}

// Is the package repository of this distro release gone? true, false, or null when that cannot be told.
async function repositoryGone(distro, net) {
  if (distro.family === 'centos') {
    const [mirror, control] = await Promise.all([net.head('http://mirrorlist.centos.org/'), net.head('http://vault.centos.org/')]);
    if (mirror.status) return false;
    return mirror.error === 'ENOTFOUND' && control.status ? true : null;
  }
  const { status } = await net.head(SUITE[distro.family](distro.codename));
  return status === 404 ? true : status === 200 ? false : null;
}

async function checkImage(ref, at, context) {
  const { net, report, unknown, built, state } = context;
  if (!ref.image) return unknown(at, ref.raw, 'depends on a variable without a default');
  if (ref.image === 'scratch' || built.has(ref.image)) return null;
  const image = parseImage(ref.image);
  if (!image) return unknown(at, ref.raw, 'cannot read this image reference');
  if (!image.public) return unknown(at, ref.image, 'not a well-known public registry');
  const result = await net.manifest(image);
  state.checked++;
  if (result.status === 404) {
    report(at, 'image-gone', ref.image, 'this image tag does not exist any more', await replacementForTag(image, net));
    return null;
  }
  if (result.status !== 200) {
    if (!result.status || result.status === 429 || result.status >= 500) state.failed++;
    unknown(at, ref.image, result.status === 401 || result.status === 403 ? 'private, or does not exist'
      : `registry gave no answer (${result.error || result.status})`);
    return null;
  }
  return image;
}

async function checkStage(stage, stages, image, at, context) {
  const { net, report, unknown, state } = context;
  const chain = [];
  for (let s = stage; s; s = s.parent === null ? null : stages[s.parent]) chain.unshift(s);
  const steps = chain.flatMap((s) => s.steps);
  // Cheap test first: hidden distros cost a dozen registry lookups.
  let distro = distroFromTag(image);
  if (!repositoryUse(steps, distro ? distro.family : 'debian')) return;
  distro = distro || await distroFromDigest(image, net);
  if (!distro) return;
  const own = new Set(stage.steps.map((s) => s.line));
  if (distro.failed) {
    const { line } = repositoryUse(steps, 'debian');
    if (!own.has(line)) return;
    state.checked++;
    state.failed++;
    return unknown({ ...at, line }, chain[0].image, 'could not find out which distro this image uses');
  }
  const use = repositoryUse(steps, distro.family);
  // A failure in a parent stage is reported there. Only the packages can differ here.
  const inherited = !own.has(use.line);
  const packages = use.packages.filter((p) => own.has(p.line));
  if (inherited && (use.changed || !packages.length)) return;
  const where = { ...at, line: use.line };
  const label = distro.family === 'centos' ? `CentOS ${distro.codename}` : `${distro.family === 'debian' ? 'Debian' : 'Ubuntu'} ${distro.codename}`;
  const name = `${chain[0].image}${distro.hidden ? ` (${label})` : ''}`;
  if (use.changed) return unknown(where, name, 'package sources are changed in this stage');
  const gone = await repositoryGone(distro, net);
  if (inherited && gone !== false) return;
  state.checked++;
  if (gone === null) { state.failed++; return unknown(where, name, `could not reach the ${label} package repository`); }
  const official = image.host === 'mcr.microsoft.com' || (image.host === 'docker.io' && image.repo.startsWith('library/'));
  if (gone) {
    const command = distro.family === 'centos' ? 'yum' : 'apt-get update';
    report(official ? where : { ...where, likely: 'if this image kept the default package sources' }, 'repository-gone', name,
      `the ${label} package repository is gone, so ${command} fails`, await replacementForDistro(image, distro, net));
    return;
  }
  if (distro.family !== 'debian') return;
  const { missing, failed } = await missingSecurityPackages(distro.codename, packages, net);
  if (failed) {
    state.checked++;
    state.failed++;
    unknown({ ...at, line: packages.length ? packages[0].line : use.line }, name, `could not check every ${label} security package`);
  }
  if (!missing.length) return;
  const names = missing.map((p) => p.name);
  report({ ...at, line: missing[0].line, likely: at.likely || 'unless the image already has the newest version' }, 'packages-gone', name,
    `${label} still lists ${names.slice(0, 5).join(', ')}${names.length > 5 ? ` and ${names.length - 5} more` : ''}, but the files are gone (404)`,
    await replacementForDistro(image, distro, net));
}

// A single path may be given as a string. Read as a list, it would be split into letters.
function list(value, name) {
  const items = typeof value === 'string' ? [value] : value;
  if (!Array.isArray(items) || items.some((p) => typeof p !== 'string')) throw new TypeError(`${name} must be a path or an array of paths`);
  return items;
}

async function scan(paths = ['.'], options) {
  options = options || {};
  const net = options.net || createNet(options);
  const files = findFiles(list(paths, 'paths'), list(options.ignore || [], 'ignore'));
  const findings = [];
  const unknowns = [];
  const state = { checked: 0, failed: 0 };
  const parsed = files.map(({ file, kind }) => {
    const source = fs.readFileSync(file, 'utf8');
    return { file, kind, data: kind === 'compose' ? parseCompose(source) : parseDockerfile(source) };
  });
  const built = new Set(parsed.filter((p) => p.kind === 'compose').flatMap((p) => p.data.built));
  const context = {
    net, built, state,
    report: (at, rule, image, message, fix) => findings.push({
      file: at.file, line: at.line, level: at.likely ? 'likely' : 'broken', rule, image,
      message: at.likely ? `${message} (${at.likely})` : message, fix,
    }),
    unknown: (at, image, reason) => { unknowns.push({ file: at.file, line: at.line, image, reason }); return null; },
  };

  await Promise.all(parsed.map(async ({ file, kind, data }) => {
    if (kind === 'compose') {
      if (data.error) context.unknown({ file, line: data.line }, 'compose file', `cannot read this file (${data.error})`);
      await Promise.all(data.images.map((ref) => checkImage(ref, { file, line: ref.line }, context)));
      return;
    }
    const runs = reachable(data);
    const at = (stage, line) => ({
      file, line, likely: runs.has(stage.index) ? undefined : 'only when this stage is built, a default build skips it',
    });
    const bases = await Promise.all(data.map((stage) => (
      stage.parent === null ? checkImage(stage, at(stage, stage.line), context) : null)));
    await Promise.all(data.map(async (stage) => {
      await Promise.all(stage.uses.filter((u) => u.stage === undefined).map((u) => checkImage(u, at(stage, u.line), context)));
      let root = stage;
      while (root.parent !== null) root = data[root.parent];
      if (bases[root.index]) await checkStage(stage, data, bases[root.index], at(stage, stage.line), context);
    }));
  }));

  const order = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line);
  return { files: files.length, checked: state.checked, failed: state.failed, findings: findings.sort(order), unknown: unknowns.sort(order) };
}

module.exports = { scan };
