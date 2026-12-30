'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { scan } = require('../index');
const { format } = require('../lib/image');
const { createNet } = require('../lib/net');

// tags: { 'node:14': digest | status }. urls: { url: status | error code }.
function fake({ tags = {}, urls = {}, index = '' } = {}) {
  return {
    manifest: async (image) => {
      const v = tags[format(image, image.digest || image.tag)];
      return typeof v === 'string' ? { status: 200, digest: v } : { status: v ?? 404 };
    },
    head: async (url) => {
      const v = urls[Object.keys(urls).find((k) => url.includes(k))] ?? 200;
      return typeof v === 'string' ? { status: 0, error: v } : { status: v };
    },
    gunzip: async () => (typeof index === 'string' ? { status: 200, text: index } : index),
  };
}
async function run(files, net) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildrot-'));
  try {
    for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), text);
    const r = await scan([dir], { net: fake(net) });
    return { ...r, short: r.findings.map((f) => `${path.basename(f.file)}:${f.line} ${f.level} ${f.rule}`) };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const APT = 'RUN apt-get update && apt-get install -y curl git\n';
const dead = { 'dists/buster/': 404 };

test('dead Debian release with apt is broken, and the fix names a tag that exists', async () => {
  const r = await run({ Dockerfile: `FROM python:3.8-slim-buster\n${APT}` }, { tags: { 'python:3.8-slim-buster': 'a', 'python:3.8-slim-bookworm': 'b' }, urls: dead });
  assert.deepEqual(r.short, ['Dockerfile:2 broken repository-gone']);
  assert.match(r.findings[0].fix, /python:3\.8-slim-bookworm/);
});

test('old image without apt is not reported', async () => {
  const r = await run({ Dockerfile: 'FROM debian:buster\nRUN echo hi\n' }, { tags: { 'debian:buster': 'a' }, urls: dead });
  assert.deepEqual(r.short, []);
});

test('hidden distro is found through the image digest', async () => {
  const r = await run({ Dockerfile: `FROM node:16\n${APT}` }, { tags: { 'node:16': 'x', 'node:16-buster': 'x', 'node:16-bullseye': 'y' }, urls: dead });
  assert.deepEqual(r.short, ['Dockerfile:2 broken repository-gone']);
  assert.match(r.findings[0].image, /node:16 \(Debian buster\)/);
});

test('changed sources, private images and variables are unknown, never broken', async () => {
  const r = await run({
    Dockerfile: `FROM debian:buster\nRUN sed -i s/deb/archive/ /etc/apt/sources.list\n${APT}`,
    'Dockerfile.b': 'FROM me/private:1\n', 'Dockerfile.c': 'ARG V\nFROM node:$V\n', 'Dockerfile.d': 'FROM registry.corp.example/x:1\n',
  }, { tags: { 'debian:buster': 'a', 'me/private:1': 401 }, urls: dead });
  assert.deepEqual(r.short, []);
  assert.equal(r.unknown.length, 4);
});

test('network failure is unknown', async () => {
  const r = await run({ Dockerfile: `FROM debian:buster\n${APT}`, 'Dockerfile.b': 'FROM a:1\n' }, { tags: { 'debian:buster': 'a', 'a:1': 0 }, urls: { 'dists/buster/': 'ETIMEDOUT' } });
  assert.deepEqual(r.short, []);
  assert.equal(r.failed, 2);
});

test('skipped stages and third-party images are only likely', async () => {
  const tags = { 'debian:buster': 'a', 'alpine:3': 'b', 'acme/x:buster': 'c' };
  const r = await run({ Dockerfile: `FROM debian:buster AS dev\n${APT}FROM alpine:3\n`, 'Dockerfile.b': `FROM acme/x:buster\n${APT}` }, { tags, urls: dead });
  assert.deepEqual(r.short, ['Dockerfile:2 likely repository-gone', 'Dockerfile.b:2 likely repository-gone']);
});

test('a failure in a shared parent stage is reported once', async () => {
  const r = await run({ Dockerfile: `FROM debian:buster AS base\n${APT}FROM base AS a\nRUN apt-get install -y wget\nFROM base\nCOPY --from=a /x /x\n` }, { tags: { 'debian:buster': 'a' }, urls: dead });
  assert.deepEqual(r.short, ['Dockerfile:2 broken repository-gone']);
});

test('listed security packages whose files are gone are likely broken', async () => {
  const index = 'Package: curl\nFilename: pool/curl.deb\n\nPackage: git\nFilename: pool/git.deb\n';
  const r = await run({ Dockerfile: `FROM debian:bullseye\n${APT}` }, { tags: { 'debian:bullseye': 'a' }, urls: { 'pool/curl': 404 }, index });
  assert.deepEqual(r.short, ['Dockerfile:2 likely packages-gone']);
  assert.match(r.findings[0].message, /lists curl, but/);
});

test('deleted tags: legacy replacement, COPY --from, and images built by compose', async () => {
  const r = await run({
    'compose.yml': 'services:\n  q:\n    image: bitnami/kafka:3.4\n  a:\n    build: .\n    image: me/base:1\n',
    Dockerfile: 'FROM me/base:1\nCOPY --from=gone:1 /x /x\n',
  }, { tags: { 'bitnamilegacy/kafka:3.4': 'l' } });
  assert.deepEqual(r.short, ['Dockerfile:2 broken image-gone', 'compose.yml:3 broken image-gone']);
  assert.match(r.findings[1].fix, /bitnamilegacy\/kafka:3\.4/);
});

test('CentOS needs a working control host before it is called broken', async () => {
  const files = { Dockerfile: 'FROM centos:7\nRUN yum install -y gcc\n' };
  const tags = { 'centos:7': 'a' };
  assert.deepEqual((await run(files, { tags, urls: { mirrorlist: 'ENOTFOUND' } })).short, ['Dockerfile:2 broken repository-gone']);
  assert.deepEqual((await run(files, { tags, urls: { mirrorlist: 'ENOTFOUND', vault: 'ENOTFOUND' } })).short, []);
});

test('a stage built on another stage has its own packages checked', async () => {
  const index = 'Package: git\nFilename: pool/git.deb\n';
  const r = await run({ Dockerfile: 'FROM debian:bullseye AS base\nRUN apt-get update && apt-get install -y curl\nFROM base\nRUN apt-get update && apt-get install -y git\n' },
    { tags: { 'debian:bullseye': 'a' }, urls: { 'pool/git': 404 }, index });
  assert.deepEqual(r.short, ['Dockerfile:4 likely packages-gone']);
});

test('a lookup that fails half way is unknown, not a pass', async () => {
  const suite = await run({ Dockerfile: `FROM debian:bullseye\n${APT}` }, { tags: { 'debian:bullseye': 'a' }, index: { status: 0, error: 'ETIMEDOUT' } });
  assert.match(suite.unknown[0].reason, /security package/);
  const index = 'Package: curl\nFilename: pool/curl.deb\n';
  const file = await run({ Dockerfile: `FROM debian:bullseye\n${APT}` }, { tags: { 'debian:bullseye': 'a' }, urls: { 'pool/curl': 'ETIMEDOUT' }, index });
  assert.match(file.unknown[0].reason, /security package/);
  const distro = await run({ Dockerfile: `FROM node:16\n${APT}` }, { tags: { 'node:16': 'x', 'node:16-buster': 429 } });
  assert.match(distro.unknown[0].reason, /distro/);
  const none = await run({ Dockerfile: `FROM debian:bullseye\n${APT}` }, { tags: { 'debian:bullseye': 'a' }, index: { status: 404 } });
  assert.deepEqual(none.unknown, []);
});

test('an unreadable compose file is unknown', async () => {
  const r = await run({ 'compose.yml': 'services:\n  a:\n    image: gone:1\n  a:\n    image: gone:2\n' });
  assert.equal(r.unknown.length, 1);
  assert.match(r.unknown[0].reason, /cannot read this file/);
});

test('a deleted digest gets a usable replacement', async () => {
  const r = await run({ Dockerfile: 'FROM bitnami/kafka@sha256:abc\n', 'Dockerfile.b': 'FROM openjdk:17@sha256:abc\n' },
    { tags: { 'bitnamilegacy/kafka:sha256:abc': 'l', 'eclipse-temurin:17-jdk': 't' } });
  assert.match(r.findings[0].fix, /^use bitnamilegacy\/kafka@sha256:abc /);
  assert.equal(r.findings[1].fix, 'use eclipse-temurin:17-jdk');
});

test('one path can be a string, and wrong options are refused', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildrot-'));
  fs.writeFileSync(path.join(dir, 'Dockerfile'), 'FROM scratch\n');
  assert.equal((await scan(dir)).files, 1);
  assert.equal((await scan([dir], { ignore: path.join(dir, 'Dockerfile') })).files, 0);
  fs.rmSync(dir, { recursive: true, force: true });
  await assert.rejects(scan(null), /paths must be/);
  await assert.rejects(scan([1]), /paths must be/);
  await assert.rejects(scan([], { ignore: [1] }), /ignore must be/);
  await assert.rejects(scan([], { concurrency: 0 }), /concurrency must be/);
  await assert.rejects(scan([], { timeout: 'x' }), /timeout must be/);
  assert.equal((await scan([], null)).files, 0);
});

test('net: token flow, retry and caching', async () => {
  const calls = [];
  let flaky = 0;
  const res = (status, headers = {}, body = '') => new Response(status === 200 ? body : null, { status, headers });
  const net = createNet({ fetch: async (url, o = {}) => {
    calls.push(url);
    if (url.includes('flaky')) return res(flaky++ ? 200 : 503);
    if (url.startsWith('https://auth')) return res(200, {}, '{"token":"t"}');
    if (o.headers?.authorization === 'Bearer t') return res(404);
    return res(401, { 'www-authenticate': 'Bearer realm="https://auth/x",service="s"' });
  } });
  const image = { host: 'docker.io', repo: 'library/a', tag: '1' };
  assert.equal((await net.manifest(image)).status, 404);
  await net.manifest(image);
  assert.equal(calls.length, 3);
  await net.manifest({ ...image, tag: '2' });
  assert.equal(calls.length, 4, 'the challenge and token are reused');
  assert.equal((await net.head('http://flaky/')).status, 200);
});

test('CLI: usage errors exit 2, an empty folder exits 0', () => {
  const cli = path.join(__dirname, '../bin/buildrot.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'buildrot-'));
  const at = (...a) => spawnSync(process.execPath, [cli, ...a], { encoding: 'utf8' });
  assert.equal(at(path.join(dir, 'missing')).status, 2);
  assert.equal(at('--nope').status, 2);
  const empty = at(dir);
  assert.equal(empty.status, 0);
  assert.match(empty.stdout, /No Dockerfiles/);
  fs.rmSync(dir, { recursive: true, force: true });
});
