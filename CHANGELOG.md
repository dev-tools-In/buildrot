# Changelog

## 0.1.0

First release.

- Finds image tags that no longer exist in Dockerfiles and compose files.
- Finds stages that install packages from a Debian, Ubuntu or CentOS repository that is gone.
- Warns when a suite still lists security packages whose files have been deleted.
- Recognises the distro of official images such as `node:16` that do not name it.
- GitHub Action, JSON output and a JavaScript API.
