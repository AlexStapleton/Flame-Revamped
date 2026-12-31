# Publishing the image to Docker Hub

This repo includes a GitHub Actions workflow
([`.github/workflows/docker-publish.yml`](../.github/workflows/docker-publish.yml))
that builds the `linux/amd64` and `linux/arm64` images from
[`.docker/Dockerfile.multiarch`](../.docker/Dockerfile.multiarch) and pushes them
to Docker Hub. Do the one-time setup below, then publishing is just
pushing a git tag.

The published image will be: `docker.io/<your-username>/flame-revamped`. This
repo's own releases are published as
[`alexstapo/flame-revamped`](https://hub.docker.com/r/alexstapo/flame-revamped).

---

## One-time setup

### 1. Create the Docker Hub repository
1. Sign in at https://hub.docker.com.
2. **Repositories → Create repository.**
3. Name it **`flame-revamped`** (must match `IMAGE_NAME` in the workflow — change
   one to match the other if you prefer a different name).
4. Set visibility to **Public** so anyone can `docker pull` it. (Private also works,
   but pullers must `docker login`.)

### 2. Create a Docker Hub access token
1. **Account Settings → Security → Personal access tokens → Generate new token.**
2. Description: `github-actions`, permissions: **Read, Write, Delete**.
3. Copy the token now — you can't see it again.

### 3. Add the credentials as GitHub repository secrets
In the GitHub repo: **Settings → Secrets and variables → Actions → New repository secret.**
Add both:

| Secret name | Value |
|-------------|-------|
| `DOCKERHUB_USERNAME` | your Docker Hub username |
| `DOCKERHUB_TOKEN` | the access token from step 2 |

---

## Publishing a release

1. Merge a pull request that sets the new version in `package.json` and
   `client/package.json` and adds a `### vX.Y.Z (date)` section to `CHANGELOG.md`.
2. The [Release workflow](../.github/workflows/release.yml) runs the tests and then
   waits. Open the run under **Actions → Release**, click **Review deployments**,
   tick `release` and click **Approve and deploy**.
3. It publishes the image, then creates the `vX.Y.Z` tag and a GitHub Release with
   the changelog section as its notes.

If the version already has a tag, nothing happens. Nothing is published either when
the two versions differ, the changelog section is missing, or the approval below isn't
set up. **Actions → Release → Run workflow** (branch `main`) tries again.

### One-time setup of the approval

1. Go to **Settings → Environments → New environment** and name it `release`.
2. Tick **Required reviewers**, add yourself, and leave **Prevent self-review** off
   (otherwise you can't approve a release you merged yourself).
3. Click **Save protection rules**.

### By hand

Pushing a tag, or publishing a release on GitHub with a new tag, still works and does
**not** ask for approval. Update the version numbers first, or the image reports the
old one:

```sh
git tag v1.0.0
git push origin v1.0.0
```

That publishes three tags to Docker Hub:
- `<username>/flame-revamped:1.0.0`
- `<username>/flame-revamped:1.0`
- `<username>/flame-revamped:latest`

You can also trigger it by hand: **Actions → "Build and publish Docker image" →
Run workflow** (lets you type the tag, default `latest`).

---

## Pulling and running

```sh
docker pull <username>/flame-revamped:latest

docker run -d \
  --name flame \
  -p 5005:5005 \
  -v /path/to/host/data:/app/data \
  -e PASSWORD='choose-a-strong-password' \
  --restart unless-stopped \
  <username>/flame-revamped:latest
```

Or with compose — see [`.docker/docker-compose.yml`](../.docker/docker-compose.yml)
and set `image:` to `<username>/flame-revamped:latest`.

> **Set a strong `PASSWORD`.** The app refuses to start with no password and warns
> on the old default `flame_password`. The `data` volume must be persistent so the
> auto-generated `data/secret.key` (JWT signing key) survives restarts.

---

## Manual build & push (no GitHub Actions)

If you'd rather build locally (needs Docker with buildx, logged in via
`docker login`):

```sh
docker buildx build \
  --platform linux/amd64,linux/arm64 \
  -f .docker/Dockerfile.multiarch \
  -t <username>/flame-revamped:latest \
  --push .
```

Building `linux/arm64` on an amd64 machine needs QEMU emulation and is slow.
For a quick single-arch build, `.docker/Dockerfile` works too.

---

## Notes
- The build context excludes `node_modules`, `data`, `.env`, and build output via
  [`.dockerignore`](../.dockerignore), so no secrets or local state are baked in.
- The image is based on `node:24-alpine`, runs as the non-root `node` user
  (uid 1000) and sets `NODE_ENV=production`. See
  [IMAGE_CVE_REVIEW.md](IMAGE_CVE_REVIEW.md) for why it moved from Debian to Alpine.
