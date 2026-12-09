# Source ownership

Start with [the glossary](../CONTEXT.md), then find the owner below. Read its
public operations and behavioral tests before following private helpers.
[AGENTS.md](../AGENTS.md) defines product constraints;
[CONTRIBUTING.md](../CONTRIBUTING.md) defines design and review standards.

## Find the behavior to change

| Behavior | Start here | Ownership |
|---|---|---|
| Plugin startup and disposal | `src/main.ts`, `src/core/plugin/` | Composes capabilities and Obsidian commands/views; `LifecycleCoordinator` owns task tracing and failure recording. Services start on use, except recovery for saved work and configured automation. |
| Chat execution | `src/chat/ChatSession.ts`, `src/chat/managed/ChatSession.ts` | Shared session contract and managed conversation synchronization, local tools, approvals, and replay safety. |
| Managed conversation projection | `src/chat/managed/ConversationProjection.ts` | Optimistic display, interrupted responses, exact local-result overlays, and live/durable message conversion. |
| Chat turn coordination | `src/views/chatview/ChatTurnCoordinator.ts` | Local submission admission, cancellation fences, draft restoration, historical edits/retries, durable follow-up FIFO and failed-receipt persistence. Sessions retain execution ownership; receipt retries keep their original transcript across navigation. Storage patches the current existing note atomically, preserves receipts through stale snapshot saves, and never recreates a deleted note. |
| Chat presentation | `src/views/chatview/AgentChatView.ts`, `AgentConversationRenderer.ts` | Composer and session composition, conversation projection, interaction, rendering, and view lifecycle. Settled attachment-prune and catalog calls release their abort ownership; closing aborts only outstanding calls. |
| Saved chats | `src/views/chatview/ChatStorageService.ts`, `storage/`, `persistence/`, `attachments/` | Local transcript and attachment storage, strict parsing, and restore. A saved note is not execution authority. Saved native tool records spell vault paths from their saved working directory and the home folder as `~`, in structured arguments and in native text alike; the live record and the native session keep absolute paths. |
| Native chat lifetime | `src/views/chatview/NativeChatSessions.ts` | Plugin-owned connections keyed by chat id retain their original transcript while views detach and reattach. Explicit deletion and plugin unload cancel and drain them; idle unobserved connections close. Native agents still own execution. |
| Managed operations | `src/services/managed/` | First-party capability admission, job transport, reconnect, and delivery contracts. `ManagedMultipartUpload` owns slice upload, retry and durable part ordering across transcription, documents and Audio Processor, and the ledger-backed create, parts and complete sequence that transcription and documents resume from; `ManagedJobDispatch` persists managed dispatch identity. `ManagedLocalStaging` owns immutable local staging publication and verified reads while capability modules retain historical manifest formats. `ManagedMediaJobContract` owns strict v2 media request/response decoding; `ManagedRecoveryRecordDecoder` owns recovery record and journal admission. Transport and recovery transitions remain in their clients/store. Capability-specific consumers live beside audio, images, video, and embeddings. |
| Native Codex | `src/services/codex/LocalCodexClient.ts`, `CodexChatSession.ts`, `StudioAgentRuns.ts` | Native transport, one-turn execution, chat adaptation, and explicit project run instances. Codex owns the agent loop. |
| On-machine agents | `src/services/codex/LocalAgents.ts`, `LocalAgentChatSession.ts`, `src/services/claude/` | The agent registry and shared native chat adapter project tool activity and pending approval requests without owning execution policy. Claude Code adds its stream-json transport, launch settings and controls. A new agent adds an id, a turn runner and its controls. |
| Chat approvals | `src/views/chatview/AgentApprovalCards.ts`, `NativeToolPresentation.ts`, `ToolCallPreview.ts` | Shared inline cards own keyboard answers and owner-window focus. Native previews reuse vault diffs; raw requests stay behind Details. The session forwards explicit answers to the native agent or hosted protocol, never inferring native grants from a saved transcript. Studio retains its native request modal. |
| Studio project edits | `src/studio/StudioProjectSession.ts`, `StudioProjectSessionManager.ts` | Shared editable project state, save/rebase, and retained session lifetime. |
| Studio persistence | `src/studio/StudioProjectStore.ts`, `document/`, `persistence/` | One readable `.systemsculpt` document per project: validated import, three-way merged UI and agent edits, stamped field merges of copies from other devices by the merge record each file carries, atomic publication, and independent support-file reconciliation. |
| Studio legacy history | `src/studio/StudioLegacyGenerations.ts` | The one-time offer to delete pre-6.10 per-save snapshots in `.systemsculpt/studio/projects/` for projects that pass the same open gate as an import; the answer is recorded beside them. |
| Studio execution | `src/studio/StudioService.ts`, `StudioRuntime.ts`, `StudioGraphCompiler.ts`, `nodes/` | User-requested scopes, typed dependency plans, immutable run snapshots, execution gates, and node results. |
| Studio interaction | `src/views/studio/SystemSculptStudioView.ts`, `PendingStudioView.ts`, `canvas/`, `connections/` | Obsidian leaf, canvas cards, visual connections, editors, and pointer/keyboard interaction. The view's code is evaluated when Studio first opens (`ViewManager.loadStudioView`); until then `PendingStudioView` holds a tab Obsidian opens and hands it to the real view. The source editor's language packs load with the first source card. |
| Studio edit history | `src/views/studio/StudioGraphHistory.ts` | Each view's local edit transactions capture the session's accepted before/after transition, with unchanged snapshot branches shared. Continuous config input groups by field until blur or a discrete action; undo/redo rebases onto the shared canvas, preserving unrelated peer edits and the accepted disk baseline. |
| Vault operations | `src/tools/FirstPartyToolService.ts`, `src/tools/vault/` | Advertised local actions, validated vault paths, execution, and typed results. `VaultMutationPreparation.ts` owns read-only target resolution, reads, document admission and batch preflight shared with hosted approval previews. Execution retains authorization and commit-time conflict checks. |
| Audio Processor | `src/features/audio-processor/AudioProcessorService.ts`, `AudioProcessorDelivery.ts` | Input/job workflow and durable local output delivery respectively. |
| Choosing audio | `src/components/AudioSourcePicker.ts` | The vault audio list, device dropzone, keyboard navigation and selected-audio preview shared by Transcribe audio and Audio Processor. Each modal keeps only its output options and submit. |
| Inbox automation | `src/features/inbox-transcription/InboxTranscriptionService.ts` | Vault event admission, batching, user confirmation, and cancellation for automatic transcription. |
| Search and Similar notes | `src/services/search/`, `src/services/embeddings/` | Vault indexing/search and managed semantic index integration. |
| Hosted credits | `src/services/credits/HostedCreditsClient.ts` | Credentialed balance/usage requests, strict balance and legacy usage decoding, checkout URL admission, and transport observations. Owns the shared `CreditsBalanceCache`; surfaces read, refresh and subscribe through the client exposed as `aiService.credits`. Settings are read live, and pricing/entitlement authority stays on the server. |
| Account and settings | `src/core/settings/`, `src/settings/`, `src/services/AccountConnectService.ts` | Settings persistence/migration, pending settings navigation/focus, settings presentation, and account connection. Connection starts on use or for a saved pending sign-in. |
| Credential hygiene | `src/core/security/` | Keeps plain-text credential files that retired features left in the plugin folder out of Git, and tells the user how to clean them up. |
| Diagnostics | `src/core/diagnostics/` | Content-free incident capture, bounded persistence, session startup, rotation, and teardown. `DiagnosticsFacade` owns the public support projection and explicit local export. |
| Shared data primitives | `src/utils/vaultPathUtils.ts`, `vaultFolders.ts`, `vaultFileName.ts`, `sha256.ts`, `base64.ts`, `jsonRecord.ts`, `FileValidator.ts` | Vault paths and recursive folder creation, generated filenames, content hashing, byte encoding, record guards and file-size values. These are independent of Studio and presentation; browser file-size prompts belong to `src/core/ui/fileSizeValidation.ts`. |
| Desktop and window behavior | `src/platform/`, `src/core/ui/surface/` | Host capabilities, desktop adapters, mobile host chrome, owner-window DOM, and shared surface interaction. |

Vault-relative separator and character normalization belongs to `normalizeVaultRelativePath`.
Its options preserve literal on-disk names, opt tool inputs into URI decoding, and
validate strict relative directories before repairing separators. It does not
resolve dot segments or sanitize generated filenames; those remain separate
validation and `vaultFileName.ts` policies. Callers retain domain errors, root
mapping, project extensions and directory-prefix boundaries. Native filesystem
paths (including Studio's desktop picker) must retain their absolute roots and
must not use a vault-relative normalizer.

`src/tools/vault/VaultMutationSerialization.ts` serializes preparation through
commit for cooperating file-tool instances sharing a vault adapter. Indexed
writes retain `Vault.process` conflict checks. Adapter serialization is not
compare-and-swap against sync, native processes or other adapter writers.

`services/search/SystemSculptSearchEngine.ts` owns the shared vault revision,
index lifetime and authorized candidate preparation. `SearchTextIndex` owns
integer postings and conservative literal candidates. Only complete raw-text
coverage proves a negative; long notes, frontmatter, transformed documents,
unindexed files and general regexes still receive direct confirmation.

Tool
search scans every scoped candidate before ranking and paging, rather than
stopping at the first matching files. `tools/vault/SearchResponsePage.ts` owns
whole-response token/character budgets and cursor progress. Lexical scoring and
semantic refinement live in `services/search/`; identifier, indexed fuzzy and
semantic modes retain their distinct established weights.

`src/utils/SupportDiagnosticEvent.ts` owns the lifecycle scalar inventory and
immutable snapshot provenance. `AgentLifecycle` normalizes once; the logger
reuses that metadata rather than validating another copy. Its frozen support
event passes unchanged through the incident coordinator into the recorder.
Only a failed report projects retained events into the exported timeline and
canonicalizes them. The incident store owns atomic commit and exact-byte
read-back.

Retention reuses validation only when freshly read bytes match a
validated report; timestamps alone never establish validity. Session recording
writes one timestamped metadata file, pruned with automatic archives. Session
and export filename dates share `utils/fileTimestamp.ts`.
During recording, exact scalar-byte arithmetic (no JSON,
key sorting, or UTF-8 allocation) preserves the existing arrival-order byte and
event eviction policy and counters. Arbitrary public events, even frozen ones,
still cross the full admission allowlist; freezing alone is not provenance.

`src/studio/` owns project semantics; `src/views/studio/` owns their presentation.
Execution edges, diagram arrows, and parent links have distinct meanings even
when all three are visible on the canvas. The Studio service is the external
composition point; its store and session objects own their own invariants.

`src/chat/` holds backend-independent conversation contracts and the managed
session implementation. Native Codex adapts to that contract without importing
a view. `src/views/chatview/` owns the Obsidian workspace and readable local
transcripts. Do not add an agent continuation loop to either module.

`ConversationHistoryHydration` owns deferred activity and overflow rendering for
restored history: staging, coalescing, visibility invalidation, disposal and pending
counts. `ActiveConversationRenderer` owns keyed live parts, progress timers and
their one-way settled-row handoff. `AgentConversationRenderer` reconciles durable
rows and supplies shared visual primitives; only explicit settlement can adopt a
live row.

History never coordinates the active owner's mutable part maps.
`ConversationDomState` shares owner-document focus, exact-node selection and
disclosure restoration with `LiveMarkdownRenderer`. Markdown replacement alone
remaps selection by text offset when an exact node cannot survive.

Shared native text projection lives in `services/codex/NativeTurnText.ts`;
backend mode definitions and Codex request codecs stay outside transport and
presentation. Managed bootstrap exchange belongs to `chat/managed/Bootstrap.ts`;
`ClientContinuationDeliveries.ts` owns transport delivery bookkeeping, never
agent continuation policy. `storage/ChatTranscriptLocations.ts` owns transcript-folder
membership, while `attachments/ChatAttachmentDescriptor.ts` owns attachment
metadata admission. Raw attachment reachability remains a separate fail-closed
scan. Shared menu dismissal and focus behavior belongs to `core/ui/surface/SurfaceMenu.ts`.

`StudioCanvasSelection` owns node, shape, arrow and group selection for each
Studio view; controllers and layers project that store rather than synchronize
separate selections. `StudioGraphSelectionController` owns viewport zoom and
mode across render bindings. `canvas/StudioCanvasGeometry` indexes current
project items and caches card sizes and arrow-label boxes in world coordinates.
Render/external edit notifications refresh the index; owner-window ResizeObservers
refresh measured sizes.

Continuous moves report touched IDs without remeasuring
stationary cards or labels. Groups, diagram arrows and smart-guide occlusion
consume the same geometry. Labels flush their positions before guide placement. `StudioPointerGesture`
owns one active captured gesture per owner window and releases listeners on
finish, cancellation, Escape, blur, capture loss and supersession.

Studio imports share `StudioProjectAdmission.ts`; document admission is distinct
from run validation and agent-edit envelope protection. Port compatibility lives
beside port types. `StudioManagedOutputMetadata.ts` owns persisted output identity,
and `services/codex/StudioAgentRunRecord.ts` owns saved native-run presentation
bounds. Editors emit transactions rather than mutating shared project state.

## Interfaces and dependencies

Import the capability that owns the operation directly. There is no repository
wide barrel or generic service layer to forward every call. Private helpers may
be split within an owner, but callers must not assemble its state machine from
those helpers or mutate its backing collections.

The fast gate's `scripts/module-ownership.test.mjs` parses imports, including
type-only, re-exported, and lazy imports. It enforces host independence and
prevents chat and Studio domain code, vault tools, diagnostics, and generic utilities
from depending on presentation. Composition belongs in `src/main.ts` and
`src/core/plugin/`; those modules intentionally know the capabilities they wire.
A feature that most people never open is reached through `import()`, which
esbuild evaluates on first use; `scripts/plugin-build-options.test.mjs` checks
that plugin load evaluates no Studio view code.
Managed-service and native-process seams use deterministic test adapters.

Use a focused dependency type when a module needs only a small capability from
the plugin. Do not introduce another universal plugin interface or a wrapper
that forwards the same calls. Add a new adapter only when a real dependency
variation needs it.

## Verify at the owning interface

Tests live beside the capability under `__tests__/`. A concurrency or recovery
test should drive the same public operation the caller drives and inspect
observable events, results, or persisted bytes. Shared host mocks are in
`src/tests/`; managed wire fixtures are in `testing/fixtures/managed/`.

`testing/integration/` loads the actual production bundle in an Obsidian host
mock. It proves composition and wire compatibility that isolated source tests
cannot. Script tests enforce build, artifact, import, and release contracts;
they should not pin private member names or the order of constructor statements.
See [development.md](development.md) for the exact focused and exhaustive gates.

Durable tradeoffs are recorded in [execution authority](adr/0001-execution-authority.md)
and [project publication](adr/0002-project-publication.md). These explain why
some recovery and compatibility code is necessary even when it is not the
shortest implementation.
