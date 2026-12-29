# Flame-Revamped v1.7.1: security, performance and feature analysis

Analysed commit `77d1d4d` (v1.7.1) on 2026-10-10.

## Method

- I read the whole server (`api.js`, routes, middleware, controllers, utils, models, migrations), the Dockerfiles, the k8s manifests and CI, plus the client's security- and performance-relevant parts (URL handling, icons, auth/token storage, polling, the WebSocket client, the Vite config).
- I ran `npm test`: 43/43 pass.
- I ran `npm audit --omit=dev` for the server and the client.
- I did a production client build (`vite build`) to measure bundle sizes.
- I reproduced the top finding (S1) in headless Chromium with the exact library version the client ships (`external-svg-loader@1.7.1`).
- **Verified** means I reproduced it or confirmed it by running code. **Code-read** means I concluded it from reading the source without running it.

---

## Remediation status

| ID | Finding | Status |
|---|---|---|
| S1 | SVG icon XSS via `external-svg-loader` | **Fixed** |
| S2 | `javascript://` URLs via search-bar redirect | **Fixed** |
| S3 / P2 | `/health` log scan: spoofable, leaks the log, slow | **Fixed** |
| S4 | Unauthenticated resource exhaustion (WebSocket, JSON bodies) | **Fixed** |
| S5 | No Content-Security-Policy | **Fixed** |
| S6 | Tokens can't be revoked | **Fixed** (password-bound tokens) |
| S7 | Dependency advisories | **Fixed**, except 1 accepted, unreachable item (see below) |
| S8 | Docker integration risk | **Fixed** (code changes plus documentation) |
| S9 | Smaller issues | **Fixed** |
| S10 | **New:** one malformed WebSocket frame crashes the server | **Fixed** (verified) |
| B1 | `/api/changelog` 500 in the single-arch image | **Fixed** |
| P1 | Full MDI icon set loaded on the homescreen | **Fixed**: homescreen JS 759 KB → 131 KB (−83%) |
| P3 | Docker/k8s sync churn, unpins everything, flicker | **Fixed** |
| P4 | Overlapping status runs; GET probe downloads whole bodies | **Fixed** |
| P5 | Home re-renders on any state change; weather socket never reconnects | **Fixed** |
| P6 | Per-request file reads; non-transactional reorders | **Fixed** |
| B2 / B3 / B4 | Imported CSS lost on restart; weather key needs restart; empty public category 404s | **Fixed** |
| B5 | `/settings/*` not wrapped in `ProtectedRoute` | Not changed (intentional; the server enforces auth) |

### Performance fixes: what changed and how it was verified

**P1: icons.**

- **Server.** New `GET /api/icons?names=mdiX,...` endpoint, public. It lazy-loads `@mdi/js` on first use and validates names against `^mdi[A-Z][A-Za-z0-9]*$` (at most 300 names, 8 KB query). Responses carry `Cache-Control: public, max-age=86400`.
- **Client.** `Icon.tsx` batches the names requested in the same tick into one request and caches the results in memory. Unknown names fall back to `mdiCancel`, which is bundled statically.
- **The `mdi-*.js` chunk no longer exists.** I measured in Chromium with brotli and three apps on the homescreen:

| | Before | After |
|---|---|---|
| JavaScript transferred on `/` | 759,316 B | 130,870 B |
| All bytes on page | 839,252 B | 215,010 B |
| `/api/icons` responses | – | ~2 KB each |

- **Icons are unchanged.** On the final integrated build, the Docker and Plex cards render their real MDI paths, not the cancel fallback.

**P3: sync.**

- **New `source` column.** Migration `08_app-source` adds a nullable `apps.source` (`docker` / `kubernetes` / null meaning manual).
- **Diff, then one transaction.** `computeSyncPlan` is a pure, tested function that diffs existing apps against what was discovered. `applySyncPlan` applies the result in one transaction. An unchanged state means 0 writes.
- **"Unpin stopped apps" only touches same-source apps.** Apps you added by hand, or that came from the other source, are never unpinned.
- **Adoption of older apps.** Apps that existed before the migration are adopted by name on their next sync.
- **Scheduled sync is idle-gated** like status checks, with an in-flight guard. The startup sync and `POST /api/apps/sync` always run.

**P4: status checks.**

- **No overlapping runs.** An in-flight guard skips a tick while the previous run is still going.
- **Probes read headers only.** They use `responseType: 'stream'` and destroy the body stream and the request as soon as headers arrive. A test against a local 20 MB server confirms the socket closes early.

**P5: client.**

- **`Home` re-renders less.** It uses six narrow `useSelector`s instead of selecting the whole store.
- **The weather socket reconnects.** It backs off exponentially (1 s up to 60 s), pauses while the tab is hidden, and uses a functional state update (this fixes a stale-closure bug).

**P6: small items.**

- **Cached file reads.** CHANGELOG and version info are cached after the first successful read.
- **Reorders.** Apps, bookmarks and categories reorder sequentially inside one transaction, and a malformed body now returns 400 instead of 500.

**B2–B4: functional bugs.**

- **B2:** imported CSS is written to both `public/` and `data/`.
- **B3:** the weather jobs are always scheduled and read the current key on each run. Setting a key fetches immediately.
- **B4:** the guest category lookup uses a left join (`required: false`).

**Follow-up bundle work (after P1).**

With the icon set gone, a sourcemap breakdown of the entry chunk showed:

| Package | Size (raw) |
|---|---|
| react-dom | 173 KB |
| axios | 51 KB |
| DOMPurify | 29 KB |
| skycons | 12 KB |

Changes:

- **`react-dom` moved into the `vendor-react` chunk.** `manualChunks` is now a function keyed on package name, because the old config missed `react-dom/client`. React now stays cached across app releases.
- **DOMPurify loads lazily** in `SafeSvgIcon`, with the same sanitize config, failing closed. **skycons loads lazily** in `WeatherIcon`.
- **The homescreen grids render without dnd-kit.** The sortable versions, with sensors and the click guard moved over unchanged, are loaded through `React.lazy` only when sorting is enabled: authenticated, ordering by `orderId`, and no active search. Guests never download dnd-kit.
- **Icon requests are batched with a 20 ms debounce** (100 ms cap) instead of `setTimeout(0)`.
- **The admin pages and their child components use narrow `useSelector`s.** None subscribes to the whole store any more.
- **Results:**
  - The entry chunk went from 331 KB to 106 KB raw (106 KB to 36 KB gzip).
  - Guest JS on `/` went from 131 KB to 113 KB brotli.
  - Admin JS went up by 2 KB, because the small lazy sortable chunks are separate requests.
  - Admin drag-reorder still works, including the post-drag click guard, checked in Chromium.
- **Not done: replacing axios with `fetch`** (about 18 KB gzip). Every Redux action uses axios, so it's a larger refactor for a modest gain.

**Load-path work (after the bundle work).**

Measuring `main` after the bundle work showed that JS size was no longer the main cost. The main cost was extra round trips. On a throttled profile (4× CPU slowdown, 150 ms RTT), the `/api/icons` request came last in every load, and admins fetched apps and categories twice.

Changes:

- **Icon paths ride along with the data.** `GET /api/apps` and `GET /api/categories` return an `icons` map (`mdiName → path`) for the icons in that response (`utils/iconPaths.js`, which mirrors the client's `iconParser`).
  - The client seeds its icon cache from it before rendering, so the homescreen no longer calls `/api/icons` at all.
  - Category icons are computed from the guest-filtered output, so guests learn nothing about private bookmarks.
- **Remaining `/api/icons` requests are more cacheable and never duplicated.** Names are sorted, so the same set always produces the same URL and hits the 24 h HTTP cache. Names already in flight share one request.
- **`autoLogin` no longer re-fetches apps and categories.** Every list request already sends the stored token, so the second fetch only duplicated both requests and re-rendered every card. An invalid token still falls back to a guest re-fetch.
- **The sortable grid chunks start downloading at startup when a token is stored,** instead of after `/api/auth/validate` returns. Guests still never download them.
- **`mdiCog`, the homescreen's settings button, is bundled**, like `mdiCancel`, so it no longer costs a request of its own before data arrives.
- **Functional fix: `isUrl` accepts any explicit `http(s)://` URL.** Before, icon URLs on single-label hosts (`http://nas/icon.png`, `http://localhost:8080/icon.svg`) were treated as upload filenames and broke.
- **Results** (time until every card and icon is drawn; median of 7 Chromium runs; 30 apps, 50 bookmarks):

| | Before | After |
|---|---|---|
| Slow profile, guest cold / repeat | 1,803 / 938 ms | 1,480 / 686 ms |
| Slow profile, admin cold / repeat | 2,189 / 1,125 ms | 1,596 / 687 ms |
| Desktop, guest cold / admin cold | 194 / 221 ms | 174 / 200 ms |
| Requests per load, guest / admin | 19 / 26 | 18 / 23 |
| JS on `/`, guest / admin (brotli) | 113.6 / 133.6 KB | 114.0 / 134.0 KB |

- **Trade-off:** the list responses grow by the icon paths. For the test data, `/api/apps` went from 1.7 to 4.4 KB and `/api/categories` from 2.0 to 6.8 KB. That is about the size of the `/api/icons` responses they replace.
- **Tried and dropped:** merging the sortable grids and their shared hook into one chunk with `manualChunks`. Rollup then moved most of the entry code into that chunk, so the change was reverted. Because the three small chunks now download in parallel at startup, the extra requests cost little.

**Test suite after the performance work.** 149/149 pass. The client builds, with no `mdi` chunk. A Chromium end-to-end run on the integrated build re-checked the S1, S2 and S5 regressions: the token isn't stolen, `javascript:` URLs return 400, and there are 0 CSP violations.

**Not covered by automated tests.**

- Weather socket reconnect, B3 and P3 against a live Docker daemon. Check them manually: restart the server with a dashboard open, add a weather key in Settings, and toggle "unpin stopped apps" with Docker discovery on.

### Security fixes: what changed and how it was verified

**S1: SVG icon XSS.**

- `external-svg-loader` is removed. It is replaced by `client/src/components/UI/Icons/SafeSvgIcon/SafeSvgIcon.tsx`, which fetches each SVG once per URL, sanitizes it with DOMPurify (`RETURN_DOM`, so the markup is never re-serialized and re-parsed), and inserts only the sanitized root `<svg>`.
- **Forbidden tags:** `foreignObject`, `script`, `iframe`, `use`, `a`, `style`, `animate*`, `set`.
- **Forbidden attributes:** `href`, `xlink:href`.
- **Kept on purpose:** inline SVG with `fill="var(--color-primary)"`, so icon theming still works.
- **Trade-off:** third-party SVGs that rely on `<use>`, an inner `<style>` or `<a>` lose those parts.
- **Verified end to end in headless Chromium.** I uploaded the PoC SVG as an app icon on a running server.
  - With the v1.7.1 client build, the page title became `PWNED:<real JWT>`.
  - With the patched build, the title is unchanged, there are 0 `iframe` and 0 `foreignObject` elements, and benign SVG icons still render.

**S2: `javascript://` URLs.**

- **The check.** `utils/urlSafety.js` and `client/src/utility/urlSafety.ts` (duplicates of each other) implement `isDangerousUrl`. It normalizes the URL the way browsers do (strips leading C0 controls and spaces, removes tab, CR and LF anywhere, lowercases) and denies the schemes `javascript`, `vbscript`, `data`, `blob` and `file`.
- **Why a denylist.** I chose it over an allowlist so that custom schemes such as `steam://`, `ssh://`, `vnc://` and `mailto:` keep working.
- **Where it is enforced:**
  - App and bookmark create/update return 400.
  - Docker and Kubernetes discovery skip the app and log a warning.
  - `validateBackup` rejects the import.
  - On the client, `urlParser` returns `#` and `redirectUrl` does nothing.
- **Verified end to end.** `javascript://%0a…` and `JaVa<TAB>ScRiPt:…` are both rejected with `400 Invalid URL scheme`. Unit tests are in `test/urlSafety.test.js`.
- **Existing data.** Dangerous URLs already in the database are not migrated. The client guards make them inert.

**S3/P2: `/health`.**

- `/health` now checks only that `data/config.json` exists and that `SELECT 1` succeeds, with a 2 s timeout.
- It never reads `access.log`, `?debug` was removed, it sends `Cache-Control: no-store`, and its error strings are generic.
- **Verified on a live server.** After six requests to `/ERROR`, `/health?debug=true` still returns `200 {"status":"healthy","errors":[]}`. Unit tests are in `test/health.test.js`.

**S7: dependencies.**

- `concurrently` and `@types/express` moved to `devDependencies`.
- I ran `npm audit fix` (without `--force`) on the server and the client, which brought `react-router` to 7.18.4.
- **Server:** advisories went from 19 (3 critical, 8 high) to 4 moderate.
- **Client:** advisories went from 6 (4 high) to 1 low.
- **Still open (each needs a decision):**
  - **Server:** 4 moderate advisories in `sprintf-js`, through `umzug → @rushstack/ts-command-line → argparse`. The only fix npm offers is a major downgrade of umzug, which runs the migrations.
  - **Client:** `esbuild` (low), which only affects the dev server on Windows.

**S4: input limits.**

- The WebSocket server only accepts upgrades on `/socket`, with `maxPayload: 1024`. Oversized frames close with code 1009.
- The global JSON limit is 100 kb. `/api/backup/import` has its own 10 MB parser, mounted before the global one.
- **Tests** in `test/limits.test.js`:
  - a 200 KB body to a public route returns 413;
  - a 2 MB import still reaches auth, so it gets 401, not 413.
- **No Origin check on the socket.** It only broadcasts public weather data, and Origin checks break behind some proxies.

**S10 (new, found while fixing S4): one malformed WebSocket frame crashes the server.**

- **Cause.** v1.7.1 attached no `'error'` listener to WebSocket clients. So a single frame with a reserved opcode, sent *unauthenticated* to any path, threw `RangeError: Invalid WebSocket frame` and killed the Node process.
- **Reproduced** against the v1.7.1 `Socket.js`: the process exited with code 1.
- **Fixed** with a per-client `'error'` listener, which logs a warning and closes only that connection. The patched server survives the same frame.

**S5: Content-Security-Policy.** The policy set through helmet:

```
default-src 'self'; script-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'self'; img-src * data: blob:; style-src 'self' 'unsafe-inline' https:; font-src 'self' data: https:; connect-src 'self' https: http: ws: wss:; worker-src 'self' blob:; manifest-src 'self'
```

- **Escape hatch:** `CSP=off` disables it and logs a warning. It is documented in the README and `.env.example`.
- **Why `connect-src` stays broad:** `SafeSvgIcon` fetches external SVG icon URLs over both http and https.
- **`/uploads`** keeps its stricter sandbox CSP.
- **Verified in Chromium** on the merged branch:
  - 0 CSP violations across the pages, with icons still rendering;
  - an injected inline `<script>` and an `onerror` handler are both blocked.

**S6: revocation on password change.**

- **The binding.** Each JWT carries `pwf`, an HMAC-SHA256 keyed with `SECRET` over the password, truncated to 22 characters. Keying it means the claim doesn't leak a crackable password hash. `utils/verifyToken.js` checks `pwf` in constant time and pins `algorithms: ['HS256']`. Both the auth middleware and `/api/auth/validate` use it.
- **Verified live.** After restarting with a new `PASSWORD`, the old token gets 401 and private apps disappear.
- **Upgrade note.** Tokens issued before this change have no `pwf`, so everyone logs in once after upgrading. This is in the CHANGELOG.

**S7: remaining advisories.**

- **Client: 0 advisories.** The unused direct `esbuild` dependency was removed, vite went to 7.3.7, and an override sets `esbuild` to `^0.28.2`.
- **Server: 4 moderate, accepted.** They are all `sprintf-js` through `umzug → @rushstack/ts-command-line → argparse`.
  - No patched `sprintf-js` exists (affected is ≤ 1.1.3, the latest release).
  - No `umzug` 3.x or `ts-command-line` release drops `argparse` 1.x.
- **Why this is acceptable.** `umzug` loads its CLI module at require time, but Flame never runs the CLI. Wrapping `sprintf` during a full migration run counted 0 calls.

**S8: Docker.**

- `dockerHost` now accepts `https://host:2376`. Client-certificate TLS is not supported; use a TLS-terminating proxy.
- The container query uses a proper `filters=` parameter.
- The implicit global `match` is fixed.
- The README documents a read-only `tecnativa/docker-socket-proxy`, and `group_add` for mounting the socket directly.

**S9: smaller issues.**

- **Guest data leaks.**
  - `GET /api/apps/:id` now hides the status fields from guests.
  - `GET /api/bookmarks` and `/api/bookmarks/:id` require the parent category to be public for guests, using an inner join.
- **Backup import** filters `config` to known keys.
- **Docker images.**
  - The multiarch image is copied in as root and chowns only `data/`, `log/` and `public/`, and gains a HEALTHCHECK.
  - The single-arch image now copies `CHANGELOG.md` (that also fixes B1).
- **k8s `deployment.yaml`.**
  - `runAsNonRoot`, seccomp `RuntimeDefault`, dropped capabilities and no privilege escalation.
  - Resource requests and limits.
  - Liveness and readiness probes on `/health`.
  - `readOnlyRootFilesystem` stays false, because `public/flame.css` is written at runtime.
- **Update check moved to the server.** Viewers' browsers no longer contact GitHub.
  - `GET /api/version/latest` and `/api/version/latest/changelog` cache successes for 6 h and failures for 10 min.
  - They accept only `https:` URLs, cap responses at 256 KB with a 5 s timeout, and allow `?force=1` only when authenticated.

**Test suite.** 106/106 pass (43 existing plus 63 new). The client build succeeds.

---

## Security findings

### S1 HIGH: an SVG icon can run script in the dashboard and steal the admin JWT (verified)

`AppCard`/`BookmarkCard` render `.svg` icons with `<svg data-src=...>`. The `external-svg-loader` library fetches the SVG and **inlines it into the page** with `elem.innerHTML = ...`. Its sanitizer is a blocklist: it removes `<script>`, `on*` attributes and `href="javascript…"`. It does **not** remove `<foreignObject><iframe srcdoc="...">`. A `srcdoc` iframe runs with the dashboard's origin.

Proof of concept (headless Chromium, svg-loader 1.7.1). This SVG:

```xml
<svg xmlns="http://www.w3.org/2000/svg"><foreignObject width="10" height="10">
  <iframe srcdoc="&lt;script&gt;parent.document.title='PWNED:'+parent.localStorage.getItem('token')&lt;/script&gt;"></iframe>
</foreignObject></svg>
```

Result: `title = PWNED:FAKE.JWT.TOKEN`. The script read the token from `localStorage`.

**Who can set an SVG icon URL:**

- **The admin.** That alone is low risk. The real issue is that the content behind an external URL can change after the admin adds it, for example a compromised icon host, or a plain-`http://` URL rewritten in transit.
- **Anyone who can label a Docker container** on the host (`flame.icon=https://evil/x.svg`).
- **Anyone who can create an Ingress in *any* namespace** when Kubernetes discovery is on (`flame.pawelmalak/icon`). The ClusterRole reads ingresses cluster-wide. This is the dangerous case in a shared cluster.
- **A backup file someone imports.**

Discovered apps are auto-pinned and public by default. Once the admin opens the homescreen, the injected script reads the JWT from `localStorage`, and the attacker has full admin.

This also defeats the `/uploads` sandbox CSP added in `api.js`. The CSP only applies when the file is navigated to directly. svg-loader fetches the uploaded SVG and injects it into the main document, where that CSP does not apply.

**Fix options, best first:**

1. Render SVG icons as `<img src>` instead of inlining them. Script never runs inside `<img>`. The cost is that `fill="var(--color-primary)"` theming stops working for external SVGs. You can recolour them with a CSS `mask-image` instead.
2. Keep inlining, but run the fetched markup through DOMPurify (`USE_PROFILES: {svg: true, svgFilters: true}`, `FORBID_TAGS: ['foreignObject']`) and inject it yourself.
3. Defence in depth: add a CSP (see S5).

### S2 MEDIUM: a `javascript://` URL runs through the search bar's open-first-result (code-read, regex verified)

`client/src/utility/urlParser.ts` treats anything matching `/^\w+:\/\//` as already having a protocol. So `javascript://%0aalert(1)` is passed through unchanged (I checked the regex in Node).

- **Card clicks are safe.** React 19 rewrites `javascript:` URLs in `href` (I confirmed this in `react-dom-client.production.js`).
- **The search bar is not.** `redirectUrl()` (`SearchBar.tsx:91-114`) calls `document.location.assign()` / `window.open()`, which React does not guard. Typing a local search and pressing Enter opens the first matching app or bookmark, and its URL executes.
- **Sources** are the same as S1: admin, Docker labels, k8s annotations, imported backups.

**Fix:** use an allowlist of schemes in `urlParser`: `http`, `https`, `steam`, plus any you explicitly support. Validate the same allowlist server-side in create, update, sync and import.

### S3 MEDIUM: an unauthenticated user can make `/health` report unhealthy and read the access log (code-read)

`routes/health.js` reads the last 100 lines of `/app/log/access.log` and reports `unhealthy` if 5 or more contain `ERROR` or `Failed`.

- Morgan logs the request URL, so 5 requests to `/ERROR` flip the container to unhealthy. That matters if you run autoheal, a Kubernetes livenessProbe, or an uptime alert on it.
- `?debug=true` is public and returns those raw log lines: client IPs, paths, user-agents.
- The code comment says the log is only present when bind-mounted. In fact morgan always writes it inside the container.

**Fix:** make `/health` check liveness only (process up, DB `SELECT 1`). Move log scanning behind auth or drop it, and remove `debug` from the public route.

### S4 MEDIUM: unauthenticated resource exhaustion (code-read, defaults verified)

- **WebSocket server.** `new WebSocket.Server({ server })` accepts any path, any Origin, no auth, and keeps the `ws` default `maxPayload` of **100 MiB** (verified in `node_modules/ws`). The client only ever receives messages. Set `maxPayload: 1024` and `path: '/socket'`, and consider checking Origin.
- **JSON bodies.** `express.json({ limit: '10mb' })` applies globally, before auth, so every public POST (for example `/api/auth/validate`) parses up to 10 MB. Use a small global limit (~100 kB) and a 10 MB limit only on `/api/backup/import`.

### S5 MEDIUM: no Content-Security-Policy (code-read)

CSP is turned off in `helmet` because icons come from arbitrary URLs. You can still have a useful CSP that allows any image source:

```
script-src 'self'; object-src 'none'; frame-src 'none'; base-uri 'self'; img-src * data:; style-src 'self' 'unsafe-inline'; connect-src 'self' https:
```

With `frame-src 'none'`, S1's iframe is blocked. Check `connect-src` against svg-loader's fetches and the update check.

### S6 MEDIUM: tokens cannot be revoked; changing the password doesn't log anyone out (code-read)

- The JWT is signed with `SECRET`, which is independent of `PASSWORD`. Tokens last up to 1 year and are stored in `localStorage`, so S1 or S2 can read them.
- There is no logout on the server, and rotating `PASSWORD` leaves old tokens valid.

**Fix:**

- Include a hash of the password, or a `tokenVersion`, in the JWT and check it in `auth.js`.
- Better: move to an `HttpOnly; SameSite=Strict; Secure` cookie, so script can't read it.
- Pin `algorithms: ['HS256']` in `jwt.verify`.

### S7 MEDIUM: dependency advisories (verified via `npm audit`)

**Server: 19 advisories (3 critical, 8 high).**

- **Reachable at runtime:**
  - `axios` (direct; used for status probes against user-supplied URLs and for the Docker API)
  - `compression` (DoS via a memory leak)
  - `multer` (DoS)
  - `morgan` (log forging)
- **Not reachable at runtime but shipped in the image:**
  - `tar`/`undici` come via `sqlite3 → node-gyp` (build-time).
  - `shell-quote` (critical) comes via **`concurrently`**. `concurrently` is a dev tool but listed under `dependencies`, so it ships in the production image. Move it and `@types/express` to `devDependencies`.
- `proxy-addr` (critical) only applies to subnet-based `trust proxy`, and you use a hop count. Bump it anyway.

**Client: 6 advisories.** These come from `react-router` 7.11 (an open redirect through backslashes in `<Link>`/`useNavigate`, among others). Bump to ≥ 7.18.2.

### S8 LOW–MEDIUM: Docker integration risk (code-read)

- **Unencrypted remote Docker API.** A non-`localhost` `dockerHost` is fetched over plain `http://` with no TLS or auth. An exposed Docker TCP API is root on that host.
- **Raw socket mount.** The README recommends mounting `/var/run/docker.sock`, which is also root-equivalent.
- **Socket may be unusable.** The image runs as `node`, which usually can't read the socket (root:docker 660). So the integration may silently fail unless the user adds `group_add`. I have not tested this.

**Fix:** document a read-only docker-socket-proxy (e.g. `tecnativa/docker-socket-proxy` with `CONTAINERS=1`), the same pattern Homepage and Homarr recommend.

### S9 LOW: smaller issues (code-read)

- **`GET /api/apps/:id` leaks status fields to guests.** It skips the guest redaction that `GET /api/apps` applies, so `statusCheckUrl` (often an internal address) and `status` leak for public apps.
- **`GET /api/bookmarks` ignores the parent category's visibility.** A public bookmark inside a private category is returned to guests.
- **Backup import skips `updateConfig`'s known-key filter.** `restoreConfig` merges *any* keys from the backup into `config.json`. This is authenticated, so the impact is low.
- **The multiarch image hands all of `/app` to the `node` user.** That includes server code, so a file-write bug becomes code execution. Only `data/`, `log/` and `public/flame.css` need to be writable.
- **The k8s manifests set no `securityContext` and no resource limits.** Add `runAsNonRoot`, `readOnlyRootFilesystem` (with emptyDirs for `log/` and `public/`), `allowPrivilegeEscalation: false`, and limits.
- **Every browser tab calls `raw.githubusercontent.com` for the update check.** That reveals the dashboard's IP to GitHub. It would be better done once, server-side.

### Already handled well

I checked these and they are fine:

- Constant-time password comparison
- Login rate limiting, with `TRUST_PROXY` documented
- Token TTL allowlist
- Generated JWT secret
- Weather key masked for guests
- Config key allowlist on update
- Upload filename `basename()`, plus MIME and extension checks and a size cap
- `nosniff` and a sandbox CSP on `/uploads`
- Generic 500 messages in production
- `helmet` defaults
- A non-root container user

---

## Performance findings

### P1 HIGH: the full Material Design Icons set loads whenever any MDI icon is on screen (verified by build)

| Chunk | Raw | Brotli |
|---|---|---|
| `mdi-*.js` | **2,735 kB** | **613 kB** |
| `index-*.js` (app) | 292 kB | 82 kB |
| `vendor-react` | 39 kB | 12.6 kB |
| `vendor-dnd` | 44 kB | 13.4 kB |

Moving `@mdi/js` to a dynamic import took it off the critical path. But almost every dashboard shows at least one MDI icon (the default is `docker`/`cancel`), so the 2.7 MB module is still downloaded *and parsed* on the first visit. Parsing that on a Raspberry Pi or a phone costs real time.

**Fix:** serve only the icons the dashboard uses.

- **Option a:** the server resolves names to path strings. Add `GET /api/icons?names=a,b,c`, backed by `@mdi/js` on the server, and cache the result.
- **Option b:** include `iconPath` in the `/api/apps` and `/api/bookmarks` responses.

The icon picker in Settings can still lazy-load the full set. This should cut the homescreen's JavaScript by about 85%.

### P2 MEDIUM: `/health` reads the whole, never-rotated access log synchronously every 60 s (code-read)

`fs.readFileSync(LOG_PATH)` then `.split('\n').reverse()` reads and splits the *entire* file just to look at 100 lines. `access.log` has no rotation and grows forever. Each health check therefore blocks the event loop for longer and longer, and uses more memory.

**Fix:** drop the log scan (see S3). If you keep it, read only the last ~16 kB with `fs.read` at an offset, and add log rotation (for example `rotating-file-stream`) or document logrotate.

### P3 MEDIUM: Docker/Kubernetes sync runs every minute, unpins everything, and causes UI flicker (code-read)

- **Always running.** `syncApps` runs every 60 s forever. Unlike status checks, it does not pause when nobody is viewing.
- **Unpins every app.** With `unpinStoppedApps` on, each run executes `UPDATE apps SET isPinned=false` across **all** apps, including manually created ones, then re-pins the discovered ones one row at a time, outside a transaction. A homescreen fetch that lands between the two steps sees discovered apps missing. Manually pinned apps get unpinned every minute.
- **Docker and Kubernetes clobber each other.** With both on, the k8s pass unpins the Docker apps.
- **Query is malformed.** `containers/json?{"status":["running"]}` should be `?filters=...`. It happens to work only because the default is running containers.
- **Undeclared global.** `match` in `useDocker.js` is never declared, so it leaks onto the global object.

**Fix:**

- Gate the sync on `isActive()`, like status checks.
- Compute the diff in memory and apply it in one transaction.
- Only unpin apps that came from discovery (add a `source` column).

### P4 MEDIUM: status-check ticks can overlap (code-read)

`setInterval(statusTick, intervalMs)` has no in-flight guard. Each probe can take up to 10 s (5 s HEAD, then a 5 s GET). With concurrency 8, 60+ unreachable apps take longer than the 60 s interval, so runs pile up.

The GET fallback also downloads the **whole response body** (no `maxContentLength`, no stream abort). A status URL pointing at a large file is downloaded in full every tick.

**Fix:**

- Add a `running` flag, or use a self-rescheduling `setTimeout`.
- Use `responseType: 'stream'` and destroy the stream on headers, or set `maxContentLength: 64 * 1024`.

### P5 LOW: client re-renders (code-read)

- **`Home.tsx` subscribes to the whole Redux state** (`useSelector((state) => state)`), so any state change re-renders the homescreen tree. Notifications, the theme, and the 1 s clock if it dispatches are examples. Select only the four slices it uses, with `shallowEqual`.
- **The weather WebSocket has no reconnect.** After a server restart or a proxy idle timeout, weather silently stops updating until the page is reloaded.

### P6 LOW: miscellaneous (code-read)

- **Synchronous file reads per request.** `/api/changelog` and `/api/version` re-read files every request, and themes/queries are read and written with `readFileSync`/`writeFileSync`. This only matters at scale; cache them like `loadConfig`.
- **Reorders aren't transactional.** `reorderApps`/`reorderBookmarks` issue N separate `UPDATE`s. Wrap them in one transaction, which is also faster on SQLite.
- **Uncached cards across reloads.** svg-loader caches each external SVG in `localStorage` for 30 days, but the PNG/JPG paths get no client-side caching across reloads. Fine as is.

---

## Functional bugs found along the way (code-read)

- **B1: `/api/changelog` returns 500 in the single-arch image.** `.docker/Dockerfile` never copies `CHANGELOG.md` (the multiarch image does, via `COPY . .`).
- **B2: imported custom CSS is lost on restart.** `restore.js` writes only `public/flame.css`. On startup `initFiles` copies `data/flame.css` over it, reverting to the pre-import CSS. `updateCSS` copies the file to `data/`; import should too.
- **B3: setting a weather API key needs a restart.** `jobs.js` only schedules the weather job if a key exists at startup.
- **B4: categories with no public bookmarks 404 for guests.** `GET /api/categories/:id` uses an inner-join include with `where: visibility`, so a category with no *public* bookmarks returns 404 for guests.
- **B5: `/settings/*` isn't wrapped in `ProtectedRoute`.** Presumably that's intentional so guests can see the About and theme pages. The server enforces auth on writes, so this is UX only.

---

## Optimization review, November 2026 (v2.0.0)

**Scope.** This review covers code added after the v1.8.0 performance pass:

- the Pi-hole, calendar and weather-forecast widgets;
- the dependency modernization;
- the guest-visibility change (weather and Pi-hole for logged-in users only).

**Method.**

- **Server side:** benchmarked with synthetic `.ics` feeds (2–10 MB, recurring series with and without `VTIMEZONE`), a 10 ms event-loop probe and CPU profiles.
- **Client side:** request counts and React render counts measured in headless Chromium against a real server.
- **Release-level numbers:** bundle sizes, page weight, server memory and dependency size.

Unless marked otherwise, times are from a fast x86 host; expect roughly 5–10× longer on a Raspberry Pi.

### Baseline (before fixes)

| Metric | Value |
|---|---|
| Homescreen JS (brotli), guest / admin | 105 KB / 125 KB (v1.8.0: 113 / 132 KB) |
| Whole page, guest / admin | 191 KB / 217 KB |
| Server ready / idle RSS / RSS after two page loads | 2.5 s / 106 MB / 128 MB (no leak found; mostly Node, Sequelize and SQLite) |
| Production `node_modules` | 132 MB, of which `@kubernetes/client-node` is 64 MB (loaded on demand, so no memory cost) |

### Findings and status

| ID | Severity | Finding | Status |
|---|---|---|---|
| SV1 | High | **Calendar parsing was quadratic.** `new ICAL.Event(vevent)` made ical.js rescan every sibling VEVENT, and the parse is synchronous, so the whole server stalled. A 10 MB feed blocked it for about 55 s, every 5 minutes. | **Fixed:** `{ exceptions: [] }`, because exceptions are already linked by Flame |
| SV2 | High/Med | **A date formatter was built for every repeat of a recurring event.** `Intl.DateTimeFormat` was constructed per occurrence when a feed names a TZID without a VTIMEZONE (common with Outlook). One daily series since 2010 took 4.5 s. | **Fixed:** one formatter per zone (bounded), and occurrences far before the window are skipped |
| SV3 | Med (correctness) | **Old hourly and minutely series showed no events.** They hit the 50,000-iteration cap before reaching today (an HOURLY series since 2010, for example). | **Fixed:** fast-forward (details below), plus a warning when a series is still truncated |
| SV4 | Med | **Every feed was re-downloaded and re-parsed every 5 minutes,** even when unchanged. | **Fixed:** `If-None-Match` / `If-Modified-Since`, a sha1 check of the body, a 15-minute cache (5 minutes after an error), and sequential parsing |
| SV5 | Low | **Weather was fetched every 15 minutes, 24/7,** even with no dashboard open. | **Fixed:** idle-gated like sync and status checks; opening a dashboard refreshes stale weather; an unchanged `externalLastUpdate` skips the DB write and the broadcast |
| SV6 | Low | **The 4-hourly weather cleanup job was dead.** | **Fixed:** it now prunes once at startup and keeps the highest-id row |
| SV7 | Low | **The Pi-hole v6 calls were sequential,** and the 30 s cache was shorter than the 60 s poll. | **Fixed:** the calls run with `Promise.all`; the TTL is 55 s (this helps multiple viewers) |
| SV8 | Low | **`@kubernetes/client-node` ships in every image** (64 MB). | **Open:** a packaging decision |
| CL1 | Med (visible) | **The 60 s apps poll set `loading`,** so the grid swapped to a spinner and every card remounted, causing a flicker every minute. | **Fixed:** the spinner only shows on the first load, and unchanged items keep their references |
| CL2 | Low/Med | **With `showTime` on, the header clock re-rendered every widget once a second.** | **Fixed:** separate `Clock` components, memoized widgets, and the timer pauses while the tab is hidden |
| CL3 | Low/Med | **The calendar's 30 s `now` state re-rendered all of Home.** | **Fixed:** `useNow` lives inside the calendar components |
| CL4 | Low | **A race could request `/api/calendar` twice on an admin load.** | **Fixed:** the fetch waits for `auth.checking` |
| CL5 | Low | **The weather widget fetched data and opened the socket with no key set.** | **Fixed:** it only mounts when a key is set |
| CL6 | Low | **`fetch` had no timeout, and polls could stack or reorder.** | **Fixed:** a 15 s default timeout; in-flight skip and stale-response guard |
| CL7/CL8 | Info | **Lazy-loading the widgets would save less than 4 KB; the Skycons animation keeps running.** | Not done (minor) |

### Measured results

**Calendar parse.** Each time is how long one parse blocks the server.

| Feed | Before | After |
|---|---|---|
| 2 MB, 5k events | 1.6–1.9 s | 0.15 s |
| 5 MB, 12k events | 8.1–9.4 s | 0.26–0.30 s |
| 10 MB, 25k events (the body cap) | 46–55 s, +168 MB heap | 0.50 s, +123 MB |
| Daily since 2010, TZID without VTIMEZONE | 4.7 s | 0.17 s |
| Five such series | 6.5 s | 0.25 s |
| HOURLY since 2010 (UTC) | 1.3 s, **0 events** | 0.03 s, 241 events |
| MINUTELY since 2015, TZID without VTIMEZONE | 41 s, **0 events** | 1.7 s, 300 events (the output cap) |

**Client.** Admin, 8 apps, weather, one Pi-hole, one calendar, `showTime` on; counts over 65 s with the tab visible.

| Metric | Before | After |
|---|---|---|
| Card DOM nodes surviving the 60 s apps poll | 0/8 | 8/8 |
| Home / Header / Weather / Pi-hole re-renders | 4 / 69 / 69 / 70 | 0 / 0 / 0 / 0 |
| `/api/calendar` per admin load, slow auth check | 2 | 1 |
| Requests with no weather key | `/api/weather` plus a WebSocket | none |

### Notes on the SV3 fast-forward

- **Which series.** FREQ=SECONDLY, MINUTELY or HOURLY with a single RRULE, no COUNT, no BYSETPOS and no ordinal BYDAY, and only limiting BY-parts. Its DTSTART is advanced by whole multiples of `INTERVAL × unit` in wall-clock time, to just before the window.
- **Why that is safe.** ical.js steps these rules in wall-clock fields and applies the zone afterwards, so the shifted start walks the same lattice.
- **Fallback.** Normal iteration is used for COUNT, BYSETPOS, multiple RRULEs, an ordinal BYDAY, or a DATE start. Old RECURRENCE-ID overrides stop the jump a day before the earliest override, so one moved into the window is still found.
- **Equivalence check.** Fast iteration was compared with full iteration on 780 generated cases:
  - 6 start types: UTC, floating, Berlin and Los Angeles with and without VTIMEZONE, and a Windows zone name;
  - 13 rules;
  - windows across the 2026 EU and US DST changes;
  - each with and without EXDATE/RDATE.

  There were 0 mismatches. Smaller versions of this check are in the test suite.
- **What remains.** A series that still exceeds the cap (for example a huge COUNT) logs one warning per calendar refresh, naming the calendar and event UIDs but never the URL.

### SV4 cache design

- **What is cached.** Not the raw text. After each parse, a compact event list covering `[now−1 day, now+21 days]` is kept, capped at 5,000 events (about 1 MB at most per calendar), with the sha1, ETag and Last-Modified.
- **How the window moves.** Each request cuts its window from that list, so the window keeps moving on a 304. Once the list no longer covers the window (after about 12 days), the feed is downloaded again without validators.
- **What remains.** A single large parse still blocks the event loop (about 0.5 s for 10 MB here). Moving parsing to a worker thread would remove that if it ever matters.

### Verification

- 250/250 server tests pass. The client build and typecheck are clean.
- A Chromium end-to-end run on the final build re-checked the following:
  - **Guest visibility:** guests get no weather or Pi-hole data from the config, the APIs or the socket (closed with 4401), and none in the browser.
  - **Login and logout:** the widgets appear and disappear without a reload.
  - **Earlier security fixes:** the S1 SVG XSS is still blocked, `javascript:` URLs return 400, and there are 0 CSP violations.

## Security review, December 2026 (v2.0.0 + unreleased)

Checked on 2026-12-29 against `main` at 0d6221d.

**Method.** I read the whole server and the client's security-relevant parts. Every locked package version (251 server, 225 client) was checked with `npm audit` and separately against the OSV.dev database, and the main advisories were read online. Suspected problems were then reproduced on an unpatched copy of the app, and the same scripts were run again on the patched copy. "Verified" means reproduced that way.

### Vulnerable packages

All were clean in October; every advisory below was published since. After the updates, `npm audit` and OSV both report 0 on both sides.

| Package | Was → now | Advisory | Could it be used against Flame? |
|---|---|---|---|
| `ws` | 8.22.0 → 8.23.4 | CVE-2026-140009, high | **Yes, without logging in (verified).** One connection to `/socket` that sends pings and never reads took the server from 97 MB to 708 MB in 2 s. Patched: stays at 91 MB. |
| `body-parser` | 2.3.0 → 2.4.0 | CVE-2026-111181, high | **Yes according to the advisory, not reproduced.** It describes a crash from one request without logging in, and Flame parses JSON on every route. 60 payload variants did not crash 2.3.0 on Node 22.24. |
| `multer` | 2.4.0 → 2.5.0 | CVE-2026-113872, high | No. Needs an asynchronous `fileFilter`; Flame's is synchronous and behind login. |
| `dompurify` | 3.4.16 → 3.5.2 | 5 advisories, highest high | No. They need `SAFE_FOR_TEMPLATES`, `IN_PLACE` or XHTML parsing, which Flame doesn't use. |
| `react-router` | 7.18.4 → 7.18.8 | CVE-2026-139995, -139996, high | No. Both are in server-side rendering code. |
| `vite` | 8.3.4 → 8.4.6 | CVE-2026-140097, **critical** | **Developers only.** Remote code execution on a dev server open to the network, which `npm start` (`vite --host`) and the Skaffold setup are. Not in the image. |
| `undici` | 6.29.0, 8.11.2 → 8.14.1 | 8 advisories, highest high | Unlikely. Loaded only for Kubernetes discovery, which talks to the cluster API. |
| `cron-parser` | 4.9.0 → removed | CVE-2026-137058, moderate | No. The schedules were constants. |
| `tar` | 7.5.22 → 8.2.3 | 23 advisories, highest high | No. Only unpacks SQLite's source and Node's headers during the image build. |
| `ip-address`, `qs`, `semver` | patched | moderate | No reachable path found. |

**Decisions**

- **`node-schedule` was replaced, not overridden.** `cron-parser` is only fixed in 5.x, which `node-schedule` can't use. `utils/everyMinutes.js` covers the two intervals Flame has (1 and 15 minutes, on the clock).
- **`tar` and `node-gyp` are overridden together.** `sqlite3` 6.0.1 (the latest) asks for `tar` 7 and `node-gyp` 12, and `tar` is only fixed in 8.x. Overriding `tar` alone breaks the multi-arch image build: `node-gyp` 12 fails with "extract needs input or file". With `node-gyp` 13 the source build works (compiled in the Alpine image for x64 and, emulated, arm64; both ran). Both overrides can go when `sqlite3` updates its own ranges. `node-gyp` 13 asks for Node 22.22.2+ or 24.15+, which only matters when compiling SQLite.
- **`helmet` 9 and `@types/node` 26 were left** as major versions with no security reason to move.

**Outside npm**

- **Node.js:** the 2026-12-09 release (24.24.0, 22.24.0) fixes 17 vulnerabilities. The Dockerfiles use `node:24-alpine`, so a new image build picks it up, but images published before then don't have it. The one headline issue (CVE-2026-143941) is in HTTP/2, which Flame doesn't serve.
- **SQLite:** `sqlite3` 6.0.1 bundles SQLite 3.52.0. The 2026 SQLite CVEs found are in the full-text search and session extensions, which Flame doesn't use, and Flame runs no SQL supplied by users. No newer `sqlite3` exists. Accepted.
- **Flame itself:** three CVEs exist for the original Flame (up to 2.4.0). Login rate limiting (CVE-2026-100501) and tokens surviving a password change (CVE-2026-100502) were already fixed here. The settings leak to visitors (CVE-2026-100418) was mostly fixed; the rest is D1 below.
- **The image:** a Trivy scan of the newly built image (Alpine 3.25.1, Node 24.24.0) finds 0 vulnerabilities in the 28 Alpine packages and the Node packages. As a check on the scanner, an old `ws` added to the image was found.

### Problems in Flame's own code

| ID | Severity | Finding | Status |
|---|---|---|---|
| D1 | Medium | **`/api/config` gave visitors `dockerHost` and `updateUrl`,** and `/api/version/latest` gave them the custom URL (verified). An open Docker API address is a useful target. | **Fixed** |
| D2 | High (reliability) | **Docker secrets alone didn't start Flame** (verified). `PASSWORD` was checked before the secrets were read, so the README's example exited with "PASSWORD is not set". | **Fixed:** secrets are read first |
| D3 | High (data) | **The backup made before migrations was incomplete** (verified). It copied `db.sqlite` without the write-ahead log, which holds up to about 4 MB of recent changes. | **Fixed:** `VACUUM INTO` |
| D4 | Medium | **No SIGTERM handler.** `docker stop` waited 10 s, then killed the process, leaving changes only in the log file from D3. | **Fixed:** exits cleanly, with the log merged into `db.sqlite` (verified) |
| D5 | Medium | **Simultaneous settings saves lost one of the two,** 50 times out of 50 (verified), and `config.json` was rewritten in place. | **Fixed:** one at a time, atomic replace; 0 of 50 |
| D6 | Low | **Wrong 500 errors** for icons over 5 MB and for requests without a body (verified). | **Fixed:** 413 and 400 |
| D7 | Low | **Deleting a category removed its bookmarks in the background,** where a database error would have been an unhandled rejection (code-read; no failure in 15 tries). | **Fixed:** one transaction |
| D8 | Low | **CI jobs used the default token permissions.** | **Fixed:** `contents: read` |

### Open recommendations

1. **Turn on Dependabot security updates** (Settings > Advanced Security; currently off). The weekly update PRs described below cover the packages in `package.json`. Indirect ones, such as `body-parser` and `tar`, only get a PR from this setting.
2. **Rebuild and publish the image regularly.** Node and Alpine fixes only arrive with a new build. This is not automated, because it would publish `latest` without anyone checking it.
3. **Uploaded icons are never deleted** when an app or bookmark is deleted or gets another icon (verified), and they are not in the backup export.
4. **`access.log` grows forever.** Add rotation by size.
5. **Check setting values on save and import.** An unknown `useOrdering` makes `/api/apps` fail for everyone (verified). Only an admin or an imported backup can set it.
6. **Move the login token from `localStorage` to an `HttpOnly` cookie** (the open part of S6).
7. **Pin GitHub Actions to commit hashes,** at least in the workflow that holds the Docker Hub token.

### Follow-up: update PRs and a smaller image

**Dependabot** (`.github/dependabot.yml`) opens weekly PRs for the server, the client and the GitHub Actions. 15 packages had become vulnerable in under three months with nothing reporting it.

- Minor and patch updates are grouped into one PR per side, and each major version gets its own. Nothing merges automatically.
- New releases are taken after 7 days, so a hijacked package has time to be noticed. Security updates don't wait.
- Docker is left out: the images use the moving tag `node:24-alpine`, so Dependabot could only propose a new major version.

**Build tools are removed from both images** by `.docker/prune-node-modules.js`, run after the install step.

- `sqlite3` lists `tar`, `node-gyp`, `prebuild-install` and `node-addon-api` as normal dependencies, so `npm ci --omit=dev` installs them, but the server never loads them (measured).
- The script walks the dependency tree from `package.json`, skips those four, and deletes every package nothing else needs (39 today), plus `sqlite3`'s sources and compiler output. A list of names to delete would have gone stale as dependencies change.
- The build then loads `sqlite3` and the Kubernetes client, so a wrong removal fails the build instead of the running server.

| Multi-arch image, x64 | Before | After |
|---|---|---|
| `node_modules` | 148 MB | 118 MB |
| Image | 439 MB | 396 MB |

`@kubernetes/client-node` is now more than half of `node_modules` and is still included, because Kubernetes discovery needs it (SV8).

### Verification

263/263 server tests (13 new), client build and type check clean. On a patched server that used the compiled SQLite and the unpatched copy's data folder, a Chromium run covered login with a good and a bad password, creating apps, a malicious SVG icon (still sanitized), the settings pages, saving a setting, and the live connection. The same checks pass in containers made from both Dockerfiles, started with only a Docker secret as the password; `docker stop` takes under 0.1 s.

## Feature comparison (researched 2026-10-10)

**How this was researched.** A research agent used web search and fetched project pages. GitHub's API was unreachable from this session, so star counts are approximate. Items marked (u) are unverified.

**Context.**

- **Homarr is now on v2.x.** v2.4.1 shipped on 10 Oct 2026.
- **Upstream Flame was revived.** v2.4.0 shipped on 24 Apr 2026, and a v3 rewrite has been announced.
- **Two 2026 CVEs were reported against upstream Flame.** Both are sourced only from aggregator sites, so check the official records before citing them:
  - **CVE-2026-100501:** no login rate limit. *Revamped already mitigates this* with `express-rate-limit`.
  - **CVE-2026-100502:** long-lived tokens survive a password change. *Revamped still has this* (see S6), although its TTL allowlist caps lifetimes at 1 year.

| Feature | **Flame-Revamped 1.7.1** | Homepage | Homarr v2 | Dashy 4 | Glance | Homer | Heimdall |
|---|---|---|---|---|---|---|---|
| Config model | GUI | YAML + labels | GUI | YAML + in-app editor | YAML | YAML | GUI |
| Auth | Single password, public/private items | Opt-in password/OIDC | Users, groups, OIDC, LDAP | Users, OIDC, Keycloak, header, guest | Users (same dashboard for all) | None | Users (u) |
| Service API widgets | **None** | 100+ (keys proxied) | 80+ | 92 | ~28 types + custom API | 52 cards | "Enhanced apps" |
| Health checks | **Yes (HTTP up/down)** | Yes | Yes (u) | HTTP + ICMP + latency | Monitor widget | Ping | No (u) |
| Docker discovery | Labels, remote host | Labels + container stats | Multi-host Docker/Podman | No | Containers widget | Socket proxy card | No |
| Kubernetes discovery | **Yes (ingress)** | Yes | Helm only | No | No | No | No |
| Drag-and-drop layout | **Yes** | No | Yes | Partial | No | No | Ordering (u) |
| Web search / bangs | 11 providers + custom prefixes | Widget | Integration search | Engines + bangs | Widget + bangs (u) | Local only | Yes |
| Bookmarks | Yes | Yes | Yes (u) | Yes | Yes | No | No |
| Weather | Yes | Yes | Yes | Yes | Yes | Yes | No |
| Calendar / RSS | No / No | Yes (u) / No (u) | Yes (u) / Yes (u) | Yes / Yes | Yes / Yes (+Reddit, HN, YouTube) | No / Yes | No / No |
| System stats (CPU/RAM/disk) | No | Yes (+ Glances) | Yes | 16 widgets | Yes | Glances card | No |
| Multiple pages / tabs | No | Tabs (u) | Multiple boards | Multi-page | Unlimited pages | Hash pages | No |
| i18n | No | 40+ | Crowdin | ~35 | No | No | 22+ |
| Backup / import | **Full JSON export/import** | Copy YAML | Import/export (u) | Cloud backup | Copy YAML | Copy YAML | Pinned-item import/export |
| Footprint | Node + SQLite, ~3 MB JS | Next.js | Redis-backed (heavier) | ~1 GB RAM recommended | <20 MB Go binary | Static | PHP |

### Where Revamped stands

- **Ahead of most:**
  - GUI editing with drag-and-drop *and* Kubernetes ingress discovery. Only Homepage also does Kubernetes, and it is YAML-driven.
  - Built-in HTTP health dots.
  - A real JSON backup/restore.
  - Guest vs. admin visibility per item.
- **Biggest gaps, in rough order of user demand:**
  1. **Service widgets with server-side API key proxying.** This is the defining feature of Homepage, Homarr and Dashy. Start with a generic "custom API" widget (Glance-style JSONPath) plus Pi-hole/AdGuard, *arr, Jellyfin/Plex and Proxmox.
  2. **OIDC / forward-auth header support.** At minimum, trust `Remote-User` from Authelia/Authentik behind a flag. Multiple users can come later.
  3. **System stats.** CPU, RAM and disk for the host, or a Glances passthrough.
  4. **Multiple pages or tabs.**
  5. **Calendar and RSS widgets.**
  6. **i18n.**
- **Fix first:** S1 and S2 become *more* important as integrations are added. Any feature that pulls third-party content (widgets, RSS, icons) widens the same XSS surface. Fixing them before adding widgets is cheaper.

Sources: the GitHub repos and release pages of gethomepage/homepage, homarr-labs/homarr, Lissy93/dashy, glanceapp/glance, bastienwirtz/homer, linuxserver/Heimdall, causefx/Organizr, revenz/Fenrus and pawelmalak/flame. Also NVD CVE-2024-42364, and opencve.io / thehackerwire for the 2026 Flame CVEs.
