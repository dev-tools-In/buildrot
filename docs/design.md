# buildrot design

**Goal:** report Dockerfiles and compose files that no longer build or pull today, and nothing that still works.

**Why:** end-of-life scanners list old software. They do not say which builds already fail because an apt repository or an image tag has gone.

## Rules

- Every fact is checked live: image tags against their registry, distro repositories against their servers. No list of dead images is stored.
- `BROKEN` fails CI. `LIKELY` warns. Anything that cannot be resolved is `UNKNOWN`, never `BROKEN`.
- Private registries, 401/403 answers and network errors are `UNKNOWN`.
- Old images that still build are not reported.

## Checks

1. **Image tag gone:** `FROM`, `COPY --from`, `RUN --mount=from=` and compose `image:`. Only well-known public registries can give `BROKEN`.
2. **Package repository gone:** a stage runs `apt-get update` (or `yum`/`dnf install` on CentOS 7 and 8) and the suite's server answers 404 or no longer exists.
3. **Security pool gone:** the suite still answers, but the `.deb` files of the packages being installed return 404. `LIKELY`, because an already installed package is not downloaded.

The distro comes from the tag (`buster`, `debian:10`, `ubuntu:23.04`). For official images without a codename, the image digest is compared with the `-<codename>` variants, so `node:16` is recognised as `buster`.

Stages that changed their apt sources (archive.debian.org, an edited sources.list) are `UNKNOWN`. Stages that a default build skips give `LIKELY` at most, and so do third-party base images, whose apt sources are not known.

## Approaches considered

- Static list of dead images: rejected, it goes stale, which is the problem being solved.
- Running `docker build`: accurate but slow, and it needs Docker and the build context. Used only for the release gate.
- Live checks on parsed files: chosen.

## Release gate

At least 90% of sampled `BROKEN` results from public repositories must be confirmed by a real `docker build` or `docker pull`. Otherwise the package is not published.

## Not in 0.1

Helm charts, Kubernetes manifests, `.env` values in compose files, third-party apt repositories.
