'use strict';
const { unanswered } = require('./packages');

const DEBIAN = { 7: 'wheezy', 8: 'jessie', 9: 'stretch', 10: 'buster', 11: 'bullseye', 12: 'bookworm', 13: 'trixie' };
const UBUNTU = {
  '14.04': 'trusty', '16.04': 'xenial', '16.10': 'yakkety', '17.04': 'zesty', '17.10': 'artful', '18.04': 'bionic', '18.10': 'cosmic',
  '19.04': 'disco', '19.10': 'eoan', '20.04': 'focal', '20.10': 'groovy', '21.04': 'hirsute', '21.10': 'impish', '22.04': 'jammy',
  '22.10': 'kinetic', '23.04': 'lunar', '23.10': 'mantic', '24.04': 'noble', '24.10': 'oracular', '25.04': 'plucky', '25.10': 'questing',
};
const FAMILY = new Map([
  ...Object.values(DEBIAN).map((c) => [c, 'debian']),
  ...Object.values(UBUNTU).map((c) => [c, 'ubuntu']),
]);

// Distro named by the image reference itself, or null.
function distroFromTag(image) {
  const tag = image.tag || '';
  const official = image.host === 'docker.io' && image.repo.startsWith('library/');
  if (official && image.repo === 'library/centos') {
    const m = /^(?:centos)?([678])(?:\.|$)/.exec(tag);
    return m ? { family: 'centos', codename: m[1] } : null;
  }
  for (const token of tag.toLowerCase().split(/[-._]/)) {
    if (FAMILY.has(token)) return { family: FAMILY.get(token), codename: token };
  }
  if (official && image.repo === 'library/debian') {
    const codename = DEBIAN[(/^(\d+)/.exec(tag) || [])[1]];
    if (codename) return { family: 'debian', codename };
  }
  if (official && image.repo === 'library/ubuntu') {
    const codename = UBUNTU[(/^(\d+\.\d+)/.exec(tag) || [])[1]];
    if (codename) return { family: 'ubuntu', codename };
  }
  return null;
}

// Tags that official images use for a codename variant of `tag`.
function variants(tag, codename) {
  if (tag === 'latest') return [codename];
  const slim = /^(.*)-slim$/.exec(tag);
  if (slim) return [`${slim[1]}-${codename}-slim`, `${slim[1]}-slim-${codename}`];
  return tag === 'slim' ? [`${codename}-slim`, `slim-${codename}`] : [`${tag}-${codename}`];
}

// Official images such as node:16 hide their distro. Find the codename variant with the same digest.
// Returns { failed: true } when none matched and a lookup got no answer.
async function distroFromDigest(image, net) {
  if (image.host !== 'docker.io' || !image.repo.startsWith('library/') || !image.tag) return null;
  if (/alpine|windows|nanoserver/.test(image.tag)) return null;
  const own = await net.manifest(image);
  if (!own.digest) return null;
  let failed = false;
  const found = await Promise.all(['jessie', 'stretch', 'buster', 'bullseye', 'bookworm', 'trixie'].map(async (codename) => {
    const hits = await Promise.all(variants(image.tag, codename).map((tag) => net.manifest({ ...image, tag })));
    if (hits.some(unanswered)) failed = true;
    return hits.some((h) => h.digest === own.digest) ? { family: 'debian', codename, hidden: true } : null;
  }));
  return found.find(Boolean) || (failed ? { failed } : null);
}

module.exports = { distroFromTag, distroFromDigest, variants };
