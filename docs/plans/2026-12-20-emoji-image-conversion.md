# Emoji image conversion (`!emoji add` shrinking)

Status: **not deployed.** Memory limits validated off-VM on the VM's runtime (Node 20.20.0,
glibc 2.35); see "Node 20 validation". Limits stay provisional until confirmed on the VM, CPU
time especially.

## What it does

`!emoji add <key>` (and `/emoji add`) takes its image from an attachment, the replied-to message,
or a custom emoji picked as the key. Permissions and source rules are unchanged.

- A still PNG, JPEG or GIF within 256 KB goes to Discord unchanged.
- Everything else is converted: anything over 256 KB, any WebP or AVIF, any animated WebP.
  - Stills become a PNG whose longest side is ≤128 px, keeping aspect ratio and alpha (EXIF rotation applied).
  - Animations become a GIF ≤128 px. Size, then colours (256→128→64), then frames (every 2nd…8th)
    are reduced only as far as needed to fit 256 KB. A dropped frame's delay goes to the frame
    before it, so the total time is unchanged. The reply says what was reduced.
- Refused with a reason:
  - animated PNG (its animation would be lost);
  - SVG and other unknown types (sniffed from bytes, never from file names);
  - damaged or truncated files;
  - over the pixel or frame limits;
  - output still over 256 KB;
  - "busy" while another image is in progress.

## How it is contained

- **Separate process.** Tusky never loads `sharp`; `emojiImage.ts` starts `emojiWorker.js` for each image:
  `prlimit --data=<cap> --cpu=15:20 --fsize=0:0 --core=1:1 --nofile=64:64 -- nice -n 19 node --max-old-space-size=48 --v8-pool-size=1`.
- **Minimal worker environment.** No tokens; libvips and libuv on one thread; disc threshold
  1 GB, so libvips never writes temp files; worker `oom_score_adj` set to 1000.
- **The worker fails closed.** Before loading sharp it re-reads `/proc/self/limits` and its nice
  value, and refuses (`limits_not_applied`) when:
  - `EMOJI_LIMITS` is missing or malformed;
  - the data cap is looser than requested;
  - the CPU, file-size or core limit is missing;
  - it isn't running at nice 19.
- **Tusky fails closed too.** It refuses without starting anything when:
  - `prlimit` is missing, or this isn't Linux;
  - the limits are malformed;
  - `MemAvailable` is under the gate.
- **The worker is killed** on its wall timeout (30 s), on the CPU limit, or when it prints more than 1 MB.
  Its result is used only after it has exited.
- **Production limits are fixed.** The production `convertForEmoji(input)` takes no limits.
  `convertForEmojiWithLimits` (tests only) refuses malformed limits, and refuses limits looser than
  production unless the caller passes `allowLooser`.
- **One slot, end to end.** Taken before the download and released after the worker has exited,
  on every path. Other requests get "busy" without downloading anything.
- **Download:**
  - HTTPS from `cdn.discordapp.com` / `media.discordapp.net` only, including the final URL after redirects.
  - A `Content-Length` must be one plain integer (otherwise refused) and ≤ 10 MB (otherwise
    refused before reading), even when the body is compressed.
  - An uncompressed body must match its declared length exactly: a longer body is cut off at the
    declared size, a shorter one is refused.
  - A missing length, or a compressed body, gets one fixed 10 MB buffer, and the decoded bytes are
    capped at 10 MB.
  - Never more than 10 MB is read or held.

What RLIMIT_DATA does **not** bound: file-backed pages (worker binary and the libvips `.so`,
about 50 MB of RSS), page cache, shared mappings, kernel memory, and Tusky's own memory.

## Limits (all provisional; `src/services/emojiLimits.ts`)

| Limit | Value | Status |
|---|---|---|
| Source file | 10 MB | provisional |
| Still image | 24 MP | provisional |
| Animation | 16 MP total, 400 frames | provisional |
| Worker data cap (RLIMIT_DATA) | 224 MB | **unvalidated**: Node 20 reserves less address space than Node 26, so this must be set from Node 20 measurements |
| Free-memory gate (MemAvailable) | 320 MB | **unvalidated**, same reason |
| Worker CPU | 15 s soft / 20 s hard | provisional; the local worst case was 4.8 s, and the VM's vCPUs are slower |
| Wall timeout | 30 s | provisional |
| Worker output | 1 MB | provisional |
| Concurrent images | 1 | provisional |

## Measurements so far (local only, not VM evidence)

Desktop, x86_64, Node v26.12.0, compiled build in a temp directory, 5 simultaneous requests
(4 got "busy"). Node 26 can't start under the 224 MB cap (it reserves CodeRange address space), so
the worker ran with a loosened cap; the production path on this host correctly fails closed.

| Input | Tusky peak Δ | Worker peak RSS (anon / file) | Combined peak Δ | CPU |
|---|---|---|---|---|
| 12 MP JPEG, 8.8 MB | +18 MB | 88 (38 / 49) MB | +97 MB | 0.10 s |
| 9.8 MB damaged (refused) | +20 MB | 88 (39 / 49) MB | +107 MB | — |
| AVIF still | +2 MB | 112 (62 / 51) MB | +115 MB | 0.14 s |
| Animated WebP 480×270×60, 4.2 MB | +10 MB | 86 (37 / 49) MB | +95 MB | 1.6 s |
| Noise GIF 128²×300, 4 MB (frames dropped) | +8 MB | 136 (84 / 53) MB | +141 MB | 4.8 s |
| GIF 200²×400 (frames dropped) | +3 MB | 151 (99 / 53) MB | +155 MB | 3.3 s |

- Tusky's Δ includes the source buffer and stream chunks not yet garbage-collected; that is real
  transient memory. Upper bound used for planning: **+20 MB** (10 MB buffer plus chunks).
- Worst combined peak measured: **+155 MB**. Planning bound, adding the two worst cases even
  though they never coincided: **≈ 175 MB**, plus about 19 MB of libvips page cache.
- No disk writes and no shared memory in any run.

VM baseline from read-only probes (2026-12): 956 MB RAM, MemAvailable 350–407 MB, Tusky 47–103 MB,
RSSHub ≈ 167 MB, 2 vCPU, no OOM kills in 30 days.

## Node 20 validation (2026-12-20, off-VM)

Disposable `ubuntu:22.04` container (glibc 2.35), official Node 20.20.0 (SHA-256 checked),
`--network none`, 956 MB memory, no extra swap, 2 CPUs. `npm ci --offline --ignore-scripts` from
the local npm cache: nothing else was fetched, and `better-sqlite3` was left unbuilt.

- **Tests:** 490/492 pass. The 2 failures are `askMigrations` database tests that need the unbuilt
  `better-sqlite3`. All emoji tests pass: 41 + 27.
- **Production launcher, compiled build:** the worker runs under the **production** limits
  (224 MB data cap, 15 s CPU), with no test loosening.

| Input | Worker peak data (cap 224 MB) | Worker RSS | CPU | Result |
|---|---|---|---|---|
| Taylor-like 1312×1199 transparent PNG | 77 MB | 74 MB | 0.10 s | 128×117 PNG, 8 KB |
| 12 MP JPEG, 8.8 MB | 85 MB | 82 MB | 0.13 s | 96×128 PNG |
| 24 MP PNG (pixel limit) | 99 MB | 95 MB | 0.19 s | 128×85 PNG |
| AVIF still | 113 MB | 112 MB | 0.18 s | 128×128 PNG |
| Animated WebP 480×270×60 | 90 MB | 85 MB | 1.6 s | 64×36 GIF, 60 frames |
| GIF 1000²×16 (animation pixel limit) | 77 MB | 76 MB | 0.17 s | 128×128 GIF, 16 frames |
| Noise GIF 128²×300 | 143 MB | 131 MB | 4.8 s | 64×64 GIF, 50/300 frames |
| GIF 200²×400 (frame and pixel limits) | **151 MB** | **147 MB** | 3.3 s | 64×64 GIF, 200/400 frames |
| 401 frames / 30000² header / truncated / SVG | ≤ 73 MB | ≤ 70 MB | ≤ 0.08 s | refused with a reason |

- **End to end** (production `convertForEmoji`, 5 simultaneous requests, 4 got "busy"): worst
  combined Tusky + worker peak was **+156 MB**. Tusky's own transient was at most +19 MB at
  8.8 MB, so about +20 MB at the 10 MB cap.
- **No disk writes** by any worker.
- **Not measured here:** CPU speed matching the VM's vCPUs, and its MemAvailable (the container
  sees the host's).

## Before deploying (done above, except on-VM confirmation)

1. Build a matching environment: `ubuntu:22.04` (glibc 2.35) plus the official Node 20.20.0
   tarball, verified against its SHA-256. The container is capped at 956 MB and 2 CPUs.
2. `npm ci --omit=dev` (sharp ships prebuilt `@img/sharp-linux-x64` and `@img/sharp-libvips-linux-x64`; nothing compiles).
3. Run `npm test` there. Then run the worker tests and the measurement harness under the **production** limits (no `allowLooser`).
4. Record the worker's peak VmData (what RLIMIT_DATA counts) for every fixture and limit edge.
   Set `workerMemoryBytes` to the peak plus a margin, and `minAvailableBytes` to cap + Tusky's
   +20 MB + page cache + margin. Show that a cap below the peak fails closed.
5. Measure CPU time with the container limited to 2 CPUs. Set `workerCpuSeconds` so the worst
   allowed input finishes, or lower the frame/pixel limits.
6. Go / no-go: deploy only if the gate leaves the VM's usual MemAvailable with a clear margin.
   If not, lower the limits or don't deploy.

## Deploy (after approval)

1. Locally: `npm run build`. Commit `dist/`, `package.json` and `package-lock.json`. Push.
2. On the VM, first confirm `systemctl is-active pm2-ubuntu`. Then:
   `cd ~/CHHBot && git pull && npm install --omit=dev && pm2 restart tusky`.
3. Check: `pm2 list` shows tusky online; `free -m`; the logs show no `Emoji worker cannot start` errors.
4. Light functional check from Discord only (Taylor's 1312×1199 transparent PNG in Spam Repo).
   No load tests on the VM.

## Operations

- **Logs**, in `~/.pm2/logs/tusky-*.log`:
  - `Emoji worker cannot start under its memory cap`: the cap is too small for this Node;
    conversions are refused and the bot is unaffected.
  - `prlimit not found`: install util-linux; conversions are refused until then.
- **"Short on memory" replies:** the free-memory gate refused the conversion. Expected when RSSHub
  or Tusky grows; nothing to do unless it is constant.
- **Disable conversion without a deploy:** not available. Use the rollback below.

## Rollback

- **Normal:** locally `git revert <conversion commit>`, `npm run build`, commit `dist/`, push. On the
  VM, confirm `systemctl is-active pm2-ubuntu` first, then
  `cd ~/CHHBot && git pull && npm install --omit=dev && pm2 restart tusky`. The install also removes sharp.
- **Emergency, on the VM only:** `cd ~/CHHBot && git checkout 71fef58 && npm install --omit=dev && pm2 restart tusky`.
  `71fef58` is `!emoji add` without conversion. This leaves a detached HEAD: run
  `git checkout main` before the next normal deploy.
- **Check:** `pm2 list` shows tusky online. `!emoji add` works as before: images ≤256 KB only,
  and bigger ones get the old "too big" reply.
- If the pm2 daemon is dead, use `sudo systemctl restart pm2-ubuntu`, never a bare `pm2` command (see CLAUDE.md runbook).
