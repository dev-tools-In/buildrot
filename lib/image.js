'use strict';

// Registries that answer 404 to anonymous clients only when the tag does not exist.
const PUBLIC = new Set([
  'docker.io', 'ghcr.io', 'quay.io', 'gcr.io', 'k8s.gcr.io', 'registry.k8s.io', 'mcr.microsoft.com', 'public.ecr.aws', 'docker.elastic.co',
]);

function parseImage(ref) {
  const [, name, digest] = /^([^@]+)(?:@(.+))?$/.exec(ref) || [];
  if (!name || !/^[\w.\-/:]+$/.test(name)) return null;
  const parts = name.split('/');
  let host = 'docker.io';
  if (parts.length > 1 && (/[.:]/.test(parts[0]) || parts[0] === 'localhost')) host = parts.shift();
  if (host === 'index.docker.io' || host === 'registry-1.docker.io') host = 'docker.io';
  const last = parts.pop();
  const [base, tag, extra] = last.split(':');
  parts.push(base);
  if (host === 'docker.io' && parts.length === 1) parts.unshift('library');
  const repo = parts.join('/');
  if (!base || tag === '' || extra !== undefined || repo !== repo.toLowerCase()) return null;
  return { host, repo, tag: tag || (digest ? null : 'latest'), digest: digest || null, public: PUBLIC.has(host) };
}

function format(image, tag = image.tag) {
  const repo = image.host === 'docker.io' ? image.repo.replace(/^library\//, '') : `${image.host}/${image.repo}`;
  return tag === null && image.digest ? `${repo}@${image.digest}` : `${repo}:${tag}`;
}

module.exports = { parseImage, format };
