# buildrot

Find Dockerfiles and compose files that **no longer build**, before you need them to.

A Dockerfile can break without anyone touching it. The Debian release behind it moves to the archive, so `apt-get update` returns 404. The image tag it pulls gets deleted. `buildrot` checks both against the live servers and tells you which files fail today.

```sh
npx buildrot
```

```text
Dockerfile:2  BROKEN  node:16 (Debian buster)
    the Debian buster package repository is gone, so apt-get update fails
    fix: use node:16-bookworm, or point apt at archive.debian.org
compose.yml:8  BROKEN  bitnami/kafka:3.4
    this image tag does not exist any more
    fix: use bitnamilegacy/kafka:3.4 (frozen, gets no updates) or move to another image
```

It needs Node.js 20 or newer. It does not need Docker.

## What it finds

| Problem | Example | Level |
|---|---|---|
| Image tag deleted | `openjdk:17`, `bitnami/redis:7.2` | `BROKEN` |
| Package repository gone | `apt-get update` on Debian `buster`, `yum install` on CentOS 7 | `BROKEN` |
| Package files deleted, but still listed | `apt-get install curl` on Debian `bullseye` | `LIKELY` |

- **It knows the distro behind the tag.** `node:16` does not say that it is Debian `buster`. `buildrot` compares image digests to find out.
- **It does not report software for being old.** An end-of-life image that still builds is not a finding. For that, use an end-of-life scanner such as [xeol](https://github.com/noqcks/xeol).
- **It does not guess.** Private images, unset variables, edited apt sources, compose files with invalid YAML and network errors are `UNKNOWN`. List them with `--verbose`.
- **`LIKELY` means it depends** on something `buildrot` cannot see, such as a stage that a default build skips.

Suggested image tags are checked in the registry first. Test your app after changing one, because a new base image brings new package versions.

## GitHub Action

Files break while nobody commits, so run it on a schedule too.

```yaml
on:
  push:
  schedule:
    - cron: "0 6 * * 1"
jobs:
  buildrot:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v7
      - uses: dev-tools-In/buildrot@v0.2.0
```

## Options

```text
buildrot [paths...]
  --ignore <path>  Skip a file or folder (repeatable)
  --json           Print the full result as JSON
  --verbose        Also list what could not be checked
```

Exit code `1` means something is broken, `2` means the check could not run. `LIKELY` never fails the run.

## API

```js
const { scan } = require('buildrot');
const { findings, unknown } = await scan(['.']);
```

The first argument is a path or an array of paths. Options: `ignore` (a path or an array of paths), `timeout` (milliseconds for each request, 15000), `concurrency` (requests at the same time, 24) and `fetch` (your own `fetch`).

## Limits

- Helm charts, Kubernetes manifests and `.env` values in compose files are not read.
- If neither the tag nor the digest shows which distro an image uses, only its tag is checked, not its package repository.
- Third-party apt repositories that you add yourself are not checked.
- Package files are checked for `amd64`, and only for packages named in the Dockerfile, not their dependencies.
- It asks the registries named in your files whether a tag exists. It sends no credentials and nothing else.

## License

MIT
