# Managed chat execution

Architecture requirement adopted: **2026-07-29**.

This page describes the SystemSculpt API backend. The server owns its agent,
history, model execution, and continuation; the plugin presents activity and
performs approved Obsidian operations. On-machine agents (Codex, Claude Code) instead adapt their native
threads through `src/services/codex/LocalAgentChatSession.ts`. Both backends implement
`src/chat/ChatSession.ts` for the same chat workspace.

## Client structure

Each loaded conversation owns one `AgentChatSession` instance. A view replaces that local instance when it loads another conversation. It does not cancel server work during the replacement.

The managed client lives under `src/chat/managed/` and uses:

- `StreamingTransport` for bootstrap, snapshot reads, and streaming HTTP commands;
- `AuthoritativeSession` for ordered server state and idempotent command delivery;
- `ChatSession` for Obsidian tools, lifecycle coordination, and final persistence;
- `VaultActionAuthorization` for immutable action identity and local approval decisions;
- `ConversationProjection` for optimistic display, interrupted responses,
  local-result overlays, and live/durable message conversion;
- `MutationJournal` for crash-safe vault mutation receipts.

`WireConversation` is shared implementation code for interpreting validated
wire messages; execution and projection use the same identity rules. It is not
a second execution or authorization owner. Projection outputs cannot grant
permission to perform a vault action or become authoritative server history.

The plugin does not run a model harness. It does not select a provider, build model context, compact history, or choose continuation limits.

## Authority boundary

The server owns:

- one durable session for each conversation ID;
- ordered authoritative conversation history;
- model and provider selection;
- retries and provider rate-limit handling;
- server tools such as web search;
- memory, context construction, compaction, and prompt caching;
- usage, cost, credit reservation, and settlement;
- terminal run outcomes and incident diagnostics.

The plugin owns:

- ChatView input and rendering;
- file parts from the user message;
- selected vault context source records;
- the implementation of `obsidian.vault@1`;
- local approval UI and policy;
- durable local mutation receipts;
- a non-authoritative conversation routing pointer in each chat note.

A blank new chat creates only local state. The first user submission starts server work.

## Turn flow

1. The plugin sends one bootstrap request with the conversation ID, client ID, loaded `main.js` SHA-256, and `obsidian.vault@1`.
2. The bootstrap returns a durable session ID and short-lived access token.
3. The plugin reads one authoritative session snapshot before it sends a command.
4. The plugin stages selected vault sources and receives one opaque `context_ref`.
5. The plugin sends one idempotent submit command through streaming HTTP.
6. The server runs all model and server-tool steps.
7. A vault tool arrives as an authoritative client-tool part.
8. The plugin obtains approval when required and executes the requested vault operation.
9. The plugin sends the approval or tool result with the same request and tool-call IDs.
10. The server continues from durable state and streams authoritative updates.
11. One `data-systemsculpt-run-terminal` part identifies success, cancellation, or correlated failure.
12. On success, the plugin writes the reconciled turn to the saved chat once and refreshes credits. The saved chat keeps a bounded summary of each tool result; the server holds the full result.

The transport reuses a valid bootstrap for identity, context staging, synchronization, and turns. Token expiry causes a new bootstrap. Durable history remains the recovery source. Concurrent server commands keep separate response streams, and each stream receives events for only its request.

## Uncertain HTTP delivery

An HTTP request can fail after the server accepts its command. The plugin must not guess whether delivery succeeded.

When command delivery becomes uncertain, the transport marks the session unsynchronized. The session then:

1. obtains a fresh authoritative snapshot;
2. reconciles the pending command against server history and run state;
3. removes work that the server already accepted;
4. replays only unresolved commands with their original idempotency IDs;
5. never repeats a local vault mutation to recover delivery.

This rule applies to submits, regenerations, approvals, tool results, and cancellations. The plugin shows `Stopping` until a terminal, snapshot, or durable queued-cancel acknowledgement confirms cancellation. A clean snapshot can also show that a run completed while the view was absent.

## Context and files

The plugin stages selected context after bootstrap:

```ts
{
  contract_version: "thin-agent-v1";
  root_message_id: string;
  context_sources: Array<
    | { kind: "text"; path: string; content: string }
    | { kind: "image"; path: string; data_url: string }
    | { kind: "document_ref"; path: string; document_id: string }
  >;
}
```

The plugin measures each source once while reading it. After bootstrap, it checks those sizes against the negotiated `client_input_limits` before uploading. If the server negotiated lower limits and the context no longer fits, the turn fails with `context_too_large` and nothing is uploaded. The server validates the staged request again.

The server returns one opaque, expiring `context_ref`. The turn command contains that reference, not raw vault context.

Web search is server policy and a server-side tool. It is not a plugin capability.

## Resume and historical edit

Opening a saved chat reuses its persisted conversation ID. The server snapshot replaces stale local cache state. The note is rewritten only when the server history differs from what the note reads back as, with tool results compared in their bounded form.

Opening an unchanged chat, including one saved before tool results were bounded, leaves the note untouched. A note that this version would write differently, such as one with attachments or one written by an older version, can still be rewritten when it is opened. An older chat stores bounded results on its next save.

Editing an earlier user turn creates a new conversation ID and sends:

```json
{
  "fork": {
    "source_conversation_id": "conversation_<32 lowercase hex>",
    "before_message_id": "<message ID>"
  }
}
```

The server copies the authoritative prefix before that boundary. The destination session stays isolated. It retains the source cache-affinity lineage so matching provider prefixes can reuse cache entries.

## Mutation replay safety

Before a vault mutation runs, the plugin records this tuple:

`conversation_id`, tool-call ID, tool name, and input fingerprint.

Journal instances share one adapter-and-path state. Concurrent views serialize claims and writes to the common receipt file.

A completed receipt returns its recorded result. A started receipt has an unknown outcome and never runs automatically again. A reused call ID with different input fails closed.

If receipt persistence fails after a mutation returns, the plugin reports `TOOL_MUTATION_OUTCOME_UNKNOWN`. It does not repeat the mutation.

A receipt only matters while the server may still replay its tool call. The first time a conversation goes idle in a session, the journal removes receipts older than 30 days in the background, then the oldest completed receipts beyond 5,000, but never one from the last day. Each receipt is re-read immediately before removal, inside the same serialized step as claims and completions, so a receipt rewritten in the meantime is kept. A replayed call whose receipt was removed fails closed as unapproved.

## Diagnostics

Client lifecycle records stay local. They contain safe identities and status fields. They do not contain prompts, paths, file content, arguments, results, credentials, access tokens, or stack traces.

## Compatibility proof

The deterministic streaming HTTP endurance test runs 40 ordered rounds with 44 vault calls. It covers parallel calls, web search, approval recovery, tool-result recovery, and exactly-once mutation replay.

Focused tests also cover:

- snapshot-first synchronization;
- uncertain submit recovery without a duplicate user message;
- approval and result acknowledgement;
- repeated synchronization after request failure;
- completed, started, conflicting, and write-failed receipts;
- receipt retention beyond the removed 256-entry cap, and the 30-day idle cleanup;
- concurrent journal instances without lost receipts;
- independent overlapping conversations and historical forks;
- descendant-fork cache affinity and full-input fallback after cache expiry.
