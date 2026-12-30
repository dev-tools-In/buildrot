'use strict';

const ACCEPT = [
  'application/vnd.oci.image.index.v1+json', 'application/vnd.oci.image.manifest.v1+json',
  'application/vnd.docker.distribution.manifest.list.v2+json', 'application/vnd.docker.distribution.manifest.v2+json',
  'application/vnd.docker.distribution.manifest.v1+prettyjws',
].join(', ');

function limiter(max) {
  let active = 0;
  const queue = [];
  const next = () => {
    if (active >= max || !queue.length) return;
    active++;
    const { fn, resolve, reject } = queue.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  return (fn) => new Promise((resolve, reject) => { queue.push({ fn, resolve, reject }); next(); });
}

// Live lookups. Every result is cached for the run. Network trouble gives { status: 0, error }.
function createNet({ fetch = globalThis.fetch, timeout = 15000, concurrency = 24 } = {}) {
  if (!(timeout > 0 && timeout <= 0xffffffff)) throw new TypeError('timeout must be a positive number of milliseconds');
  if (!(concurrency >= 1)) throw new TypeError('concurrency must be 1 or more');
  const limit = limiter(concurrency);
  const cache = new Map();
  const once = (key, fn) => {
    if (!cache.has(key)) cache.set(key, limit(fn));
    return cache.get(key);
  };

  // Retry once on network errors, rate limits and server errors.
  async function request(url, options = {}) {
    let result;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        result = { response: await fetch(url, { ...options, signal: AbortSignal.timeout(timeout) }) };
        const { status } = result.response;
        if (status !== 429 && status < 500) return result;
      } catch (err) {
        result = { error: (err.cause && err.cause.code) || err.name };
        if (result.error === 'ENOTFOUND') return result;
      }
      if (attempt === 0) await new Promise((r) => setTimeout(r, 500));
    }
    return result;
  }

  async function head(url) {
    const { response, error } = await request(url, { method: 'HEAD' });
    return response ? { status: response.status } : { status: 0, error };
  }

  // One auth challenge per registry and one anonymous token per repository.
  const memo = new Map();
  const remember = (key, fn) => {
    if (!memo.has(key)) memo.set(key, fn());
    return memo.get(key);
  };
  const challenge = (host) => remember(host, async () => {
    const { response, error } = await request(`https://${host}/v2/`);
    if (!response) return { error };
    const header = response.headers.get('www-authenticate') || '';
    const field = (name) => (new RegExp(`${name}="([^"]*)"`).exec(header) || [])[1];
    const realm = /^bearer/i.test(header) ? field('realm') : null;
    return realm && realm.startsWith('https://') ? { realm, service: field('service') } : {};
  });
  const tokenFor = (host, repo) => remember(`${host}/${repo}`, async () => {
    const { realm, service, error } = await challenge(host);
    if (!realm) return { error };
    const query = new URLSearchParams({ scope: `repository:${repo}:pull` });
    if (service) query.set('service', service);
    const answer = await request(`${realm}?${query}`);
    if (!answer.response) return { error: answer.error };
    if (answer.response.status === 429 || answer.response.status >= 500) return { error: `HTTP ${answer.response.status}` };
    const body = await answer.response.json().catch(() => ({}));
    return { token: body.token || body.access_token };
  });

  async function manifest(image) {
    const host = image.host === 'docker.io' ? 'registry-1.docker.io' : image.host;
    const auth = await tokenFor(host, image.repo);
    if (auth.error) return { status: 0, error: auth.error };
    const headers = { accept: ACCEPT };
    if (auth.token) headers.authorization = `Bearer ${auth.token}`;
    const { response, error } = await request(`https://${host}/v2/${image.repo}/manifests/${image.digest || image.tag}`, { method: 'HEAD', headers });
    if (!response) return { status: 0, error };
    return { status: response.status, digest: response.headers.get('docker-content-digest') };
  }

  async function gunzip(url) {
    const { response, error } = await request(url);
    if (!response || !response.ok) return { status: response ? response.status : 0, error };
    try {
      const body = Buffer.from(await response.arrayBuffer());
      return { status: 200, text: require('node:zlib').gunzipSync(body).toString('utf8') };
    } catch (err) {
      return { status: 0, error: err.code || err.name };
    }
  }

  return {
    head: (url) => once(`HEAD ${url}`, () => head(url)),
    gunzip: (url) => once(`GET ${url}`, () => gunzip(url)),
    manifest: (image) => once(`${image.host}/${image.repo}@${image.digest || image.tag}`, () => manifest(image)),
  };
}

module.exports = { createNet };
