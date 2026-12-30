# Changelog

## 0.2.0

This version is stricter: it finds problems that 0.1.0 passed without a word, so a check that was green can turn red.

- `RUN ["apt-get", "update"]` is now read like the plain form.
- `centos:6` is checked like `centos:7`. Its image uses the same mirror list, `mirrorlist.centos.org`, which is gone.
- A stage built on another stage now has its own packages checked. Before, only the first stage that ran `apt-get update` was.
- When the security package list, a package file or a lookup for the distro gets no answer, the result is `UNKNOWN`. Before, it counted as a pass.
- A compose file with invalid YAML, such as a repeated key, is `UNKNOWN`. Before, it was skipped in silence.
- `RUN echo $((1<<n))` no longer hides the rest of the Dockerfile, and `# escape` is found after a `# syntax` line.
- `apt-get update` in a comment inside a heredoc is no longer reported.
- A long list of `apt-get` options, or a very long command, no longer freezes the check.
- The suggested image for a deleted digest is no longer `bitnamilegacy/kafka:null`.
- References that Docker refuses, such as `node:` and `node:16:1`, are `UNKNOWN`. Before, they were checked as another tag.
- API: `scan('app')` reads one path. Before, it was split into letters. Wrong types give a clear error, and `concurrency: 0` no longer waits for ever.

## 0.1.0

First release.

- Finds image tags that no longer exist in Dockerfiles and compose files.
- Finds stages that install packages from a Debian, Ubuntu or CentOS repository that is gone.
- Warns when a suite still lists security packages whose files have been deleted.
- Recognises the distro of official images such as `node:16` that do not name it.
- GitHub Action, JSON output and a JavaScript API.
