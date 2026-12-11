# Plugin development

The canonical checkout is ~/gits/systemsculpt/plugin, whose watcher deploys
into a live vault. Do task work in a task-private ordinary clone on a branch
from current origin/main. Leave the canonical checkout and watcher alone and
never install or run the watcher from a task clone.

Use Node 22.18 or newer. Node 22 is the local and CI baseline; version managers
can select it from .nvmrc.

## Setup

~~~bash
npm install
npm run check
~~~

## Fast loop

~~~bash
npm run check
npm run test:related -- <changed source files>
~~~

check runs the canonical Obsidian source, community-directory, and metadata
lint, production bundle, CSS contracts and cheap architecture policy tests.
Run it once alongside the changed area's related tests. It is not a
native-device or provider test.

Useful focused gates:

~~~bash
npm run check:ui
npm run check:mobile
npm run test:chatview:critical
npm run test:integration
npm run test:release-script
~~~

check:ui runs the CSS and UI architecture policy tests, then test:ui:focused:
one Jest `--testPathPatterns` expression over the UI-owned suites (the surface,
modals, progress, audio processor, recorder, history, editor, and Studio test
directories plus the named settings, context-menu, main-initialize,
EmbeddingsPresentation, and chat-workspace tests). test:release-script runs the
build-provenance, build-options, artifact, and release-plugin script contracts
on their own; check:plugin already runs the same files.

check:mobile runs static mobile safety, rebuilds the production artifact, and
runs the focused mobile interaction suite before opening settings, Chat,
Similar Notes, and portable Studio from the artifact with desktop-only
adapters unavailable. It does not launch Android or iOS.

## Production reachability

`npm run check:knip`, also run by `check:ci`, runs `knip --production` from
`src/main.ts`: it fails on unused production files, dependencies and exported
values or types, and on unlisted or unresolved imports. Tests and development
scripts are not entry points, so an export only a test imports is a finding.
Delete it with its tests, or stop exporting it when its own file uses it. Keep a
deliberate test seam (a pure function unit-tested directly, an error class or
limit a test asserts) with a JSDoc `@internal` tag and a one-line reason, for
example `/** @internal Unit-tested directly. */`. knip.jsonc exempts
`src/views/chatview/**` exports until its refactor (#398) lands.

## Checkpoints

~~~bash
npm run check:plugin
npm run check:ci
npm run check:compat
~~~

check:plugin adds TypeScript for sources and tests (tsconfig.test.json, see
testing/README.md), mobile compatibility, sync, artifact, and release guards. test:chatview:critical runs the thin Bridge, session transport,
transcript persistence, approvals, queue and recovery controls, and
restored-history UI with strict console, randomized order, open-handle
detection, adversarial race cases, and a global coverage floor over the
critical ChatView modules (the small identity and tool-execution modules stay
at 100%). check:ci is the exhaustive post-merge contract and adds strict mobile
interaction, unit, embeddings, and already-built integration suites.

Source CI partitions are disjoint: the mobile CI subset excludes suites owned
by the critical coverage gate, and the unit remainder excludes both focused
sets and the embeddings service tree. Embeddings-named UI/tool suites outside
that tree run as ordinary unit tests. Standalone mobile checks retain all their
scenarios. Every Jest config shares the same transform and setup base.
check:compat is the smaller Node and operating-system compatibility contract.

It runs the same critical ChatView suites without repeating coverage collection
or OS-independent ESLint already enforced by check:ci. lint:obsidian runs the
repository's source rules and the community-directory scan in one type-aware
pass over one TypeScript program; lint:community still runs the directory scan
alone. Fast ESLint passes use separate local cache files. Full check:plugin/check:ci
(including release) disable ESLint caches: a changed import's
types can introduce lint errors in an otherwise unchanged caller.

PR CI requires the stable `required` job: check:plugin:fast (lint, build and
policy), check:types and test:changed:ci. The latter diffs origin/main...HEAD
and runs related source tests plus the license/credits money suites on every
PR. Embeddings changes use their dedicated Jest config too; changes to
integration tests, esbuild.config.mjs or manifest.json run the already-built
integration suite. The job logs every always-run money suite.

After merge on main, and on manual dispatch, CI runs check:ci on Ubuntu/Node 22
and check:compat on Node 22.18, Node 24, macOS/Node 22 and Windows/Node 22.
These lanes do not block merges. Fix or revert a red main run at once. There
is no pre-push suite. .npmrc turns install scripts off, so npm install/ci runs
no dependency scripts and no prepare; npm run check installs the pre-commit
staged-secret scan and removes the obsolete installed hook while preserving
custom hooks.

Release publication is independent: `release: published` rebuilds and attests
exact tag bytes. release:plugin does not rerun check:ci: the tagged main
commit already ran it post-merge. No provider
credentials are used. Randomized Jest gates print their seed in the log.
Successful release validation still records SHA-256, size, Git revision and
build environment in `.cache/ci-evidence/release-provenance-<version>.json`;
release provenance is separate from rolling CI build provenance.

Saved chat parsing fails closed. A malformed or truncated history is never
reduced to a surviving prefix and sent as a new request. Direct loads show a
corruption banner, reset to a fresh unsaved chat, and leave the original note
bytes unchanged.

## Mobile QA pyramid

1. Every PR statically rejects desktop-only imports and private Obsidian mobile
   DOM coupling outside the owned host seams.
2. Focused source tests cover mobile host state, PluginSurface container
   behavior, narrow chat and settings contracts, touch gestures, keyboard and
   accessibility behavior, and portable versus blocked Studio nodes.
3. The production main.js is loaded with Node desktop adapters unavailable.
   Its manifest, compiled styles.css, settings, Chat, Similar Notes, and Studio
   surfaces are checked as the exact three-file plugin artifact.
4. Full unit, managed API fixture, embeddings, integration, artifact, and
   release tests run through npm run check:ci after merge on main.
5. When explicitly requested, the exact artifact may also be explored on real
   Obsidian Mobile hardware. Note host OS and Obsidian versions, phone
   and tablet coverage, orientation, software keyboard, themes, enlarged
   interface text, and the exercised surfaces.

The first four layers are the deterministic compatibility and interaction
release gate. They deliberately avoid Android emulators, iOS Simulator,
self-hosted device runners, and browser mobile emulation. This repository does
not own an iOS app target for Simulator or an APK or IPA for a device farm.

Android emulation adds a nonphysical host, boot, storage-sync, and WebView
debugging lane that has not been reproducible in hosted CI. Browser emulation
reproduces viewport and touch inputs, not the installed Obsidian host. These
manual alternatives are supplemental evidence, not release requirements.

## Local API

Use the fixed local-agent build route for local protocol QA:

~~~bash
npm run build:local-agent
npm run sync:local:agent
~~~

The route compiles http://127.0.0.1:8787/api/plugin into development bytes.
Use `npm run build:staging` and `npm run sync:local:staging` for staging.
Production builds reject environment overrides and compile only
https://systemsculpt.com/api/plugin.

## Local Obsidian

Copy systemsculpt-sync.config.json.example to the ignored
systemsculpt-sync.config.json and list local plugin directories under
pluginTargets.

~~~bash
./run.sh --headless
npm run sync:local
~~~

For the normal macOS development machine, install the watcher once:

~~~bash
npm run dev:watch:install
npm run dev:watch:status
~~~

Watcher startup and installation reject linked Git worktrees. A direct restart
hands over only from a recorded process whose start identity still matches.
If an older PID-only lock names a live process, stop that watcher manually
before retrying; startup will not guess whether the PID still belongs to it.

The per-user launch agent starts at login, stays running, rebuilds after source
changes, atomically replaces each local artifact, and reloads the plugin through
the official Obsidian CLI. Re-running the install command deliberately moves
the persistent watcher to the current canonical checkout. The watcher uses
production-shaped artifacts without inline source maps, including for local
and staging API targets, so the artifact safety gate and automatic sync use
the same bytes. Use `npm run
dev:watch:uninstall` to remove it.

The default production watcher usually targets the everyday vault, so it
omits the E2E test driver. Install `npm run dev:watch:install:e2e` (the
production-watch-e2e route) before live CLI QA, and reinstall the default
watcher afterwards. Staging and local-agent watchers always include the
driver.

Production-shaped builds are minified and retain class/function names for
diagnostics. esbuild bundles the CSS entry and minifies `styles.css` for these
builds too, preserving import order and the entry's final cascade invariants.
`npm run dev` keeps readable JavaScript/CSS output and inline JavaScript source
maps for source-level debugging. CSS rebuilds publish atomically before vault
sync; a failed development CSS build keeps the last complete stylesheet.

Obsidian and its host-provided CodeMirror/Lezer modules are build-time
`devDependencies` and remain external in the plugin bundle (some have runtime
imports resolved by Obsidian). Bundled language packs stay in `dependencies`.
The Obsidian API declarations are pinned to the tested version in the lockfile.

Successful development syncs copy main.js, manifest.json, and styles.css. The
synced manifest retains the release version used by server wire contracts and
adds a local-only build identity. Settings renders that identity beside the
version, so a development artifact cannot silently impersonate a release
artifact. Production and release manifests never contain the development
identity.

`main.js` and `styles.css` are exact byte copies of the production build
outputs. The source `manifest.json` remains unchanged. Its target counterpart
is intentionally generated by adding `systemsculptDevBuild`, so the two
manifest files do not have the same bytes or SHA-256.

That generated identity
records the SHA-256 of all three source artifacts. Sync validates the identity
against one source-byte snapshot, atomically replaces each target file, and
reads every target artifact back before requesting a reload. It never replaces
or removes `data.json`.

A successful command must report the configured plugin reload. A failed
Obsidian CLI reload makes `npm run sync:local` fail instead of reporting a
completed installation. At runtime the plugin hashes the installed `main.js`
through the vault adapter when a chat first needs it and, for a development
install, rejects any mismatch with the generated manifest claim.

A release
install's digest is memoized per device by the file's mtime, ctime, and size,
so an unchanged install is not re-read at every launch. A development install
is always re-read and verified. The runtime does not use the manifest claim as
the loaded bundle identity.

Use the official Obsidian CLI or Computer Use to verify real desktop UI.
Mobile release confidence comes from portable architecture, focused
interaction tests, and the exact built-bundle smoke. If manual mobile
exploration is explicitly requested, test the synced artifact in portrait and
landscape, with the keyboard open and closed, light and dark themes, enlarged
interface text, and phone plus tablet or equivalent widths. Verify the synced
artifact hashes. No native-device CI or mandatory manual-device gate is part of
this repository.

## CLI E2E driving

Development, staging, local-agent, and production-watch-e2e builds embed
SystemSculptTestDriver/v1 (src/testing/driver). Release builds and the default
production-watch watcher exclude it via the __SS_TEST_DRIVER__ define, and
artifact inspection enforces both directions for release artifacts. The driver dials out
to a CLI-hosted localhost WebSocket server; the plugin never listens.

With Obsidian running a development build, drive the real GUI from the
terminal — every action is a synthesized user event (pointer, keyboard, input,
file-picker change, drop) on the live DOM, never a service shortcut:

~~~bash
npm run e2e -- status
npm run e2e -- open-chat
npm run e2e -- click chat.header.new
npm run e2e -- type "Draft a note about spaced repetition"
npm run e2e -- attach ./diagram.png
npm run e2e -- snapshot chat
npm run e2e -- wait chat.composer.send enabled
npm run e2e -- settings --tab Chat
npm run e2e -- script testing/e2e/scenarios/chat-composer-journey.mjs --evidence .cache/e2e/run.json
~~~

Targets are canonical `data-testid` identities. Every interactive element the
product renders declares one (UiActionOptions.testId is required, so the
compiler enforces the sweep), dot-namespaced and product-shaped:
`chat.composer.send`, `chat.turn.edit-resubmit`, `settings.tab.chat`,
`studio.node.run`. List the full catalog with `npm run e2e -- targets`
(generated into testing/e2e/testid-catalog.json and freshness-gated), or ask
the live app with `npm run e2e -- targets --live`.

Escape hatches: `css:`,
`chat:`, `label:`, `setting:<row name>` (drives any Obsidian settings row by
its visible name), and `settings.tab:<label>`. A coverage ratchet
(scripts/check/testid-coverage-policy.test.mjs) freezes the remaining
untagged raw elements and only shrinks. Script mode runs a whole journey —
clicks, typing, waits, assertions — in one invocation and reports per-step
results. The CLI resolves the vault from systemsculpt-sync.config.json; use
--vault or --plugin-dir to override.

Script steps name driver actions (`waitFor`, `click`,
`chat.waitForDevelopmentRun`, ...). The shared src/testing/driver/actionCatalog.js
catalog owns supported names, public CLI aliases, and cancellation detachability.
The plugin and CLI import it directly: help and unknown-action/verb errors use
the same catalog. Each area module supplies handlers; actions.ts merges them,
and catalog tests require exact handler coverage. Observation-only waits may
detach on cancellation; waits that can approve UI actions retain queue ownership.

Chat structure uses repeated `chat.turn` and `chat.part` identities, qualified
by `data-role`, `data-active`, `data-kind`, and each tool’s displayed
`data-state`. `data-part-key` keeps a part’s execution identity. Tools expose
`data-tool-name` and a single displayed target as `data-tool-path`; exact write
approvals cross-check it against `chat.diff.file` and its `data-path`, even
when the preview header is hidden. Tool labels,
summaries and status icons use `chat.tool.label`, `chat.tool.summary`, and
`chat.tool.state`; `chat.tail-status` retains `data-status` and exposes
`data-phase`.

While a running tool's own row is visible, that row carries the
turn timer in `chat.tool.elapsed` and the tail status is hidden but keeps its
`data-status`. Settings use `settings.surface`, `settings.tab-bar`, and
`settings.panel.<id>` with the tabs’ existing ARIA selection/visibility state.
Supported actions read these identities, not cosmetic classes. Snapshot part
kinds retain their existing `is-<kind>` values for script compatibility.

The guarded live ChatView lanes drive the visible UI, use synthetic
`SS-DEV-TEST-*` ownership markers, stay in Ask Approval, and trash only the
exact saved chat and marker folder they created:

~~~bash
npm run qa:chatview:live:attachment:first-turn
npm run qa:chatview:live:invalid-client-tools
npm run qa:chatview:live:cancellation
~~~

The invalid-client-tools lane is only valid against the isolated loopback
Worker fixture. It proves deterministic invalid `read {}` and `list_items {}`
corrections never become client tool cards, executions, result deliveries, or
acknowledgements before the exact terminal continuation.

Cancellation also exposes `:phase1`, `:phase2`, and `:cleanup` variants
for deliberate two-session diagnosis. Run those variants sequentially and do
not reload the plugin between them; the exact ownership proof intentionally
survives only in the loaded plugin process.

Worker-restart continuity remains an explicit two-phase gate because the
plugin repository does not own the server lifecycle:

~~~bash
npm run qa:chatview:live:worker-restart:phase1
# Restart only the matching local Worker. Do not reload Obsidian or the plugin.
npm run qa:chatview:live:worker-restart:phase2
~~~

If an operator stops between phases, run the matching `:cleanup` command
before another journey. Cleanup fails closed when the loaded plugin no longer
holds the exact ownership proof; it never treats a skipped cleanup as success.
Do not run either two-phase journey concurrently.

## Release validation

Fixes merge source only. Do not bump a version, create a release tag, or publish
for an individual fix. Michael approved one combined release per Pacific day
on November 7, 2026 (T-5751); the first daily release was 6.19.9 on November 9.
Whatever is on main at release time ships, so merge a change that spans several
PRs only once every part is ready.

The Trellis timer `systemsculpt-daily-release` (no model, no agent) runs at
00:05 America/Los_Angeles on Michael's Mac:

~~~bash
# From the Trellis repository; read-only plan, including the next unused version:
/opt/homebrew/opt/node@22/bin/node extensions/timers/jobs/systemsculpt-daily-release/daily-release.mjs --dry-run
# What the timer runs (or use Run now on the timer's line in Trellis):
/opt/homebrew/opt/node@22/bin/node extensions/timers/jobs/systemsculpt-daily-release/daily-release.mjs
~~~

The script skips when main's tree equals the latest published release's, or
when a stable release already went out that Pacific day. Its persistent private
clone, state and logs belong to the script, not to individual fix tasks. It
bumps all four version files in one commit on the current main, pins an
immutable tag on that commit, and requires the full CI and all four
compatibility lanes green on that exact revision. Tag-dispatched CI avoids
cancellation when unrelated source fixes merge during the release.

It then installs the locked dependencies and builds with Node 22, matching the
release-metadata verifier. It runs the exact production bytes in isolated
real Obsidian: plugin load/reload, Chat, Studio and settings. It stages a draft
with exactly manifest.json, main.js and styles.css, compares SHA-256 before
publication, publishes once, downloads again and compares all three hashes.
No model inference or account sign-in is part of this host smoke.

Only then does the version reach main: the tool opens a metadata-only PR from
the exact published commit and squash-merges it after the required PR check.
Obsidian installs the release files of HEAD manifest.json's version, so main
never names an unpublished version. A failure before publication leaves main
untouched; the next run resumes a failed merge after publication, rerunning a
failed PR check against current main. systemsculpt.com's release metadata
workflow waits until main names the version before it announces the release.

Unpublished tags 6.19.6–6.19.8 (cut per fix on November 7–8, before the daily
release existed) remain immutable and unpublished. They are kept, not deleted,
because they record what was tagged. Their source fixes shipped in the daily
releases, whose versions exceed every existing semantic version tag, so they
are superseded. Never publish those old tags later.

Each run holds a lock, logs each stage to the timer's log, and has a 90-minute
timeout. It exits 0 when it released or had nothing to do, 75 when another run
holds the lock or the Pacific day ended mid-release (the next run resumes), and
1 on failure; a failure tells Trellis's general orchestrator through the
timers' own alerts.

Healthy and no-change runs never wake an agent. State,
per-version evidence and the owned clone are under
`~/.trellis-next/systemsculpt-daily-release/`; the run log is in
`~/.trellis-next/timers/logs/`. An interrupted publication resumes the same
candidate and verifies remote bytes instead of creating another release.
Repair failed source on main, then rerun the timer; never move an existing tag
or publish by hand.

`npm run release:plugin` remains the daily tool's build/validation step, not a
publication command for fix tasks. It does not rerun check:ci: the exact tagged
commit must already have passed CI. It verifies version consistency, rebuilds
production artifacts, and rejects local API bases, retired client AI runtimes,
provider SDKs and inline source maps.

It requires a clean Git worktree, an exact
version tag and matching full-revision provenance. There is no path that binds
stale pre-existing bytes to a newer source revision. Michael's standing
approval covers the daily script only; ad-hoc publication stays blocked.

Publishing a stable GitHub release runs `publish-release-metadata.yml`. Its unprivileged verification job checks out and rebuilds the full tag, downloads `manifest.json`, `main.js`, and `styles.css` from the published release, requires byte-for-byte equality, and creates GitHub build-provenance attestations for those exact published assets. Only then can the environment-protected job write `plugin/releases/latest.json` to the release-metadata R2 bucket, wait through the API's 60-second cache, and verify the public endpoint. Drafts, prereleases, ordinary tags, mismatched assets, and merges to main cannot announce a release.

Configure the `production-release-metadata` GitHub environment with:

- Secrets: `RELEASE_METADATA_R2_ACCESS_KEY_ID` and `RELEASE_METADATA_R2_SECRET_ACCESS_KEY`.
- Variables: `RELEASE_METADATA_R2_BUCKET_NAME` and `RELEASE_METADATA_R2_ENDPOINT`.

Use credentials limited to the dedicated `systemsculpt-plugin-releases` bucket.
The workflow cannot create, edit, or delete GitHub releases and does not deploy
the plugin or API worker.

Managed-chat source changes still need their paired website deployment and
credentialed control-plane checks before source merge. This does not authorize
a per-fix release. Run the website's thin-agent control-plane smoke with an
explicit smoke license and candidate version (it makes no inference requests):

~~~bash
cd ../systemsculpt-website
SYSTEMSCULPT_E2E_PLUGIN_VERSION=6.8.0 npm run test:agent-control-plane:live
# Supply SYSTEMSCULPT_E2E_LICENSE_KEY securely through the environment.
~~~

Verify that source change's production-built candidate in isolated real
Obsidian: one server web-search turn, a follow-up over the settled transcript,
reconnect, and changed approval or vault-tool flows. Include the host version
and artifact hashes in the task proof. These change-specific credentialed
checks do not replace deterministic critical-risk, endurance, integration or
byte-pinned cross-repository fixture gates. The daily release's unattended
host smoke separately verifies the combined artifact without model calls.

## Canonical source references

- API ownership: src/constants/api.ts
- Host capabilities: src/platform/hostCapabilities.ts
- Mobile host layout: src/platform/mobileLayout.ts and
  src/platform/mobileHostLayout.ts
- Settings: src/settings/SettingsTabRegistry.ts
- Commands: src/core/plugin/commands.ts and src/main.ts
- Ribbon actions: src/core/plugin/ribbons.ts
- Built-in tools: src/tools/FirstPartyToolService.ts
- CSS contract: src/css/README.md
- Managed contracts: testing/fixtures/managed
- Release artifacts: scripts/plugin-artifacts.mjs

## Native Codex discovery

On-machine Codex launches the installed `codex app-server` directly and uses
`~/.codex` for its existing native login and configuration, or the inherited
`CODEX_HOME` when set. Codex continues to own credentials, permissions, tools,
and thread history.

For both native agents, the plugin preserves the desktop application's PATH
first, then adds Homebrew, user CLI folders, Volta, asdf, nvm, fnm, bun and pnpm
install locations. Windows includes `%APPDATA%\\npm`. The older
`~/.claude/local` installation is also found automatically. Version-manager
home environment variables are honored.

For nvm, the active `NVM_BIN` or
current symlink (Windows: `NVM_SYMLINK`) wins when present; otherwise the newest
installed version is used. fnm uses its active/default runtime or newest
installed version. These runtime folders stay on the launched process's PATH
so Node-based CLI scripts can find `node`, even when Obsidian starts from the
Dock or Start menu. No shell startup scripts are loaded.

On Windows, standard npm `.cmd` shims are recognized. Node scripts launch with
the adjacent `node.exe`, or Node from that same PATH; npm shims for native
executables (including newer Claude Code installs) launch their target directly.
Detection and both native transports use this shell-free launch: paths and
arguments are not interpreted by `cmd.exe`.

Native executables continue to run
directly. Customized batch wrappers (including added commands,
environment setup or interpreter flags) are not reinterpreted; use a native
executable wrapper or reinstall the standard npm CLI instead. Login checks keep
the existing three-second detection deadline and use the native CLI's login.

After installing an agent while Obsidian is open, use **Detect again** in the
chat's backend menu. Detection remains cached for the Obsidian session.

For a custom installation or provider wrapper, create the machine-local file
`~/.config/systemsculpt/codex.json`, for example:

```json
{ "binary": "~/.local/bin/custom-codex", "home": "~/.codex-custom" }
```

Both fields are optional. `binary` is an executable name or path, not a shell
command; use a wrapper for additional launch arguments. `home` must resolve to
an absolute directory. These preferences stay outside the vault so another
machine does not inherit its paths. No credentials belong in this file.

Changes apply to new connections; use Reconnect Codex or reload the plugin to
refresh the model picker. Codex threads share one app-server; reconnect or changed
launch preferences wait for active native work to finish before replacing it.
Existing threads remain owned by their original
Codex home. Custom providers reporting `requiresOpenaiAuth: false` can connect
without a ChatGPT account.

## Claude Code discovery

On-machine Claude Code launches the installed `claude` CLI in print mode with
JSON streams on standard input and output, in the vault folder. It uses the
same PATH additions as Codex. Claude Code continues to own its login, settings,
permissions, tools, and session history; discovery only lists/stats install
and session paths, never reads file contents under `~/.claude`.

For a custom installation, create the machine-local file
`~/.config/systemsculpt/claude.json`, for example:

```json
{ "binary": "~/.claude-custom/bin/claude" }
```

`binary` is optional and is an executable name or path, not a shell command.
No credentials belong in this file. Sign in with `claude`, then `/login`.
