'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { parseDockerfile, reachable, expand } = require('../lib/dockerfile');
const { parseCompose } = require('../lib/compose');
const { parseImage, format } = require('../lib/image');
const { distroFromTag, variants } = require('../lib/distro');
const { repositoryUse } = require('../lib/packages');
const { kindOf } = require('../lib/files');

const steps = (text) => parseDockerfile(text)[0].steps;
const img = (ref) => distroFromTag(parseImage(ref))?.codename ?? null;

test('expands build arguments and leaves unset ones unresolved', () => {
  assert.equal(expand('node:${V}-${O:-buster}', { V: '14' }), 'node:14-buster');
  assert.equal(expand('node:$V', {}), null);
  assert.equal(expand('a${V:+-x}', {}), 'a');
});

test('FROM uses global ARG defaults, not ARGs of a stage', () => {
  const s = parseDockerfile('ARG V=14\nARG T="$V-slim"\nFROM --platform=$BUILDPLATFORM node:${T} AS Build\nARG X=1\nFROM foo:$X\n');
  assert.equal(s[0].image, 'node:14-slim');
  assert.equal(s[0].name, 'build');
  assert.equal(s[1].image, null);
});

test('joins continued lines, skipping comments and blank lines inside them', () => {
  const s = steps('FROM a\nRUN apt-get update && \\\n  # note\n\n  apt-get install -y \\\n  curl\nRUN x\n');
  assert.equal(s.length, 2);
  assert.equal(s[0].line, 2);
  assert.match(s[0].text, /update &&\s+apt-get install -y\s+curl/);
  assert.equal(s[1].line, 7);
});

test('reads heredocs, CRLF files and the backtick escape', () => {
  const s = steps('FROM a\r\nRUN <<EOF\r\napt-get update\r\nFROM fake\r\nEOF\r\nRUN y\r\n');
  assert.equal(s.length, 2);
  assert.match(s[0].text, /apt-get update/);
  assert.equal(steps('# escape=`\nFROM a\nRUN dir C:\\\nRUN b `\n c\n').length, 2);
});

test('links stages by name and number and finds the ones a default build skips', () => {
  const s = parseDockerfile('FROM a AS base\nFROM base AS dev\nFROM b AS bin\nFROM c\nCOPY --chown=1 --from=bin /x /x\nCOPY --from=nginx:1 /y /y\nRUN --mount=type=bind,from=0,target=/z ls\n');
  assert.equal(s[1].parent, 0);
  assert.deepEqual(s[3].uses.map((u) => u.stage ?? u.image), [2, 'nginx:1', 0]);
  assert.deepEqual([...reachable(s)].sort(), [0, 2, 3]);
});

test('compose: skips built images, keeps lines, resolves defaults and merges', () => {
  const r = parseCompose('x-b: &b\n  image: redis:7\nservices:\n  app:\n    build: .\n    image: me/app\n  db:\n    image: "postgres:${PG:-15}"\n  c:\n    <<: *b\n  d:\n    image: x:${NOPE}\n  e:\n    image: y:${NOPE:?set it}\n');
  assert.deepEqual(r.built, ['me/app']);
  assert.deepEqual(r.images.map((i) => [i.line, i.image]), [[8, 'postgres:15'], [9, 'redis:7'], [12, null], [14, null]]);
  assert.deepEqual(parseCompose('services: [').images, []);
  assert.deepEqual(parseCompose('').images, []);
  assert.deepEqual(parseCompose('services:\n  a:\n').images, []);
});

test('parses image references', () => {
  assert.deepEqual(parseImage('node'), { host: 'docker.io', repo: 'library/node', tag: 'latest', digest: null, public: true });
  assert.equal(parseImage('localhost:5000/a/b:1').host, 'localhost:5000');
  assert.equal(parseImage('localhost:5000/a/b:1').public, false);
  assert.equal(parseImage('debian:buster@sha256:abc').digest, 'sha256:abc');
  assert.equal(parseImage('{{ img }}:1'), null);
  assert.equal(format(parseImage('docker.io/library/node:14')), 'node:14');
  assert.equal(format(parseImage('quay.io/a/b')), 'quay.io/a/b:latest');
});

test('reads the distro from a tag', () => {
  assert.equal(img('python:3.8-slim-buster'), 'buster');
  assert.equal(img('debian:10.3-slim'), 'buster');
  assert.equal(img('debian'), null);
  assert.equal(img('ubuntu:23.04'), 'lunar');
  assert.equal(img('hexpm/elixir:1.15-debian-bullseye-2023-slim'), 'bullseye');
  assert.equal(img('centos:7'), '7');
  assert.equal(img('centos:centos7.9.2009'), '7');
  assert.equal(img('node:14'), null);
  assert.deepEqual(variants('14-slim', 'buster'), ['14-buster-slim', '14-slim-buster']);
});

test('finds the step that needs apt, and its packages', () => {
  const use = repositoryUse(steps('FROM a\nRUN echo\nRUN apt-get -qq -o Acquire::Retries=3 update && apt-get install -y --no-install-recommends curl "git" libx=1.2 $PKG && rm -rf /x\n'), 'debian');
  assert.equal(use.line, 3);
  assert.equal(use.changed, false);
  assert.deepEqual(use.packages.map((p) => p.name), ['curl', 'git']);
});

test('ignores apt in words, tolerated failures and stages without apt', () => {
  const none = (t) => assert.equal(repositoryUse(steps(`FROM a\n${t}\n`), 'debian'), null, t);
  none('RUN npm update');
  none('RUN apt-get update || true');
  none('RUN npm run apt-updater');
  none('CMD apt-get update');
});

test('notices changed package sources, but not an added third-party list', () => {
  const changed = (t) => repositoryUse(steps(`FROM a\n${t}\nRUN apt-get update\n`), 'debian').changed;
  assert.equal(changed('RUN sed -i s/deb.debian.org/archive.debian.org/g /etc/apt/sources.list'), true);
  assert.equal(changed('RUN echo "deb http://m buster main" > /etc/apt/sources.list'), true);
  assert.equal(changed('COPY sources.list /etc/apt/'), true);
  assert.equal(changed('RUN echo "deb https://dl.yarnpkg.com/debian stable main" > /etc/apt/sources.list.d/yarn.list'), false);
  assert.equal(changed('COPY app /etc/app'), false);
});

test('recognises file names', () => {
  for (const f of ['Dockerfile', 'Dockerfile.dev', 'api.Dockerfile', 'Containerfile', 'a/dockerfile']) assert.equal(kindOf(f), 'dockerfile', f);
  for (const f of ['docker-compose.yml', 'compose.yaml', 'docker-compose.prod.yml']) assert.equal(kindOf(f), 'compose', f);
  for (const f of ['Dockerfile.dockerignore', 'Dockerfile.md', 'dockerfile.js', 'compose.js', 'dockerfiles.md', 'values.yaml']) assert.equal(kindOf(f), null, f);
});
