# Architecture

## Overview

```mermaid
flowchart LR
  AGENT["Agent"] -->|"argv / MCP"| CLI["CLI"]
  CLI -->|"Unix socket"| HOST["Native host"]
  HOST <-->|"Native Messaging"| BG["Extension background"]
  BG <--> CONTENT["Content scripts"]
  HUMAN["Human"] -->|"input, popup"| BG
```

- **CLI** (Rust): parses commands, writes files, formats output. `agent-firefox mcp` is the same process serving MCP over stdio.
- **Native host** (same executable): Firefox starts one per profile when the extension connects. It routes CLI requests to the extension and exits with Firefox. There is no other daemon.
- **Extension** (TypeScript): owns tasks, tabs and safety policy. Content scripts read the DOM and send input.

No debugging port (BiDi/CDP) is used. The CLI never launches Firefox or falls back to the active tab; it acts only on a connected profile and explicitly selected tabs.

## Code boundaries

Each command group has a module of the same name in the CLI and the extension.

```text
packages/cli/src/
  cli.rs                  global options and parsing (clap)
  commands/               one module per command group
  commands/mod.rs         execution pipeline
  commands/spec.rs        command table: where it runs, read-only, batchable, allowed while paused
  host/                   native host: routing, busy sessions, limits, per-profile lock
  ipc.rs                  CLI → host request over the profile socket
  runtime.rs              ~/.agent-firefox files and session bindings
  mcp.rs                  MCP tools
  output.rs               result shaping and display
  protocol/               wire DTOs and constants
  contracts.rs            contract generation (dev only)

packages/extension/src/
  background.ts           background entry point
  content.ts              content script entry point
  popup.ts                popup UI
  commands/               handlers per command group
  commands/index.ts       dispatch pipeline: pairing, pause, policy, lease, hold, domain checks
  runtime/                shared state, task and tab lifetime, native port, request shaping
  content/                DOM, snapshot and input in the page
  protocol/               wire types, generated constants, validation
```

`commands/spec.rs` is the single source of command traits; contract generation ([CONTRIBUTING](../CONTRIBUTING.md#contracts)) exports it to the extension, and tests check that the table, parser and handlers agree. Every safety check runs in the `commands/index.ts` pipeline, so no handler can skip it.

CLI-only features (`state`, `diff url`, `flow run`, `auth login`) send ordinary commands, so they get no extra browser powers. Files go under `~/.agent-firefox` (0700 directories, 0600 files).

## Requests

```mermaid
sequenceDiagram
  participant C as CLI
  participant H as Native host
  participant E as Extension
  E->>H: hello (wire number, profile, sessions)
  C->>H: request
  H->>E: exactly one RPC
  E-->>H: result
  H-->>C: result
  Note over H: on timeout the RPC stays pending and the session busy, never replayed
```

- **Profile:** `--profile`, else the session's saved binding, else the only connected profile. A missing bound profile fails (`profile_not_connected`) instead of switching profiles.
- **Version:** the wire number (`PROTOCOL`) is checked on every hop; a mismatch is rejected before anything is sent.
- **One command per session:** a second command fails with `session_busy`. A timeout or lost connection may leave the effect unknown, and nothing is resent.
- **One host per profile:** a flock on `hosts/<key>.lock` guards the socket (`duplicate_profile`).

## Tabs

```mermaid
flowchart LR
  NEW["tab new / open"] --> TRACK["session tabs"]
  BORROW["tab borrow<br/>(popup approval)"] --> TRACK
  TRACK -->|"close"| END["close untouched created tabs<br/>release the rest"]
```

Tabs are addressed by Firefox tab ID only; list order, the active tab and tab groups never grant access. Created tabs go into a per-session tab group so the human can see them. A persistent key per tab rebinds IDs after a Firefox restart. Leases, borrowing and labels are in [COMMANDS](COMMANDS.md).

## Human first

```mermaid
stateDiagram-v2
  [*] --> Running
  Running --> Held: human input or navigation, popup pause
  Running --> Help: request-help
  Held --> Running: resume or popup hand-back
  Help --> Running: popup hand-back
  Running --> Ended: close
  Held --> Ended: close
  Help --> Ended: close
```

- Human input or navigation in a task tab holds the task. Reload and back/forward also count as human outside agent commands.
- A global pause and `request-help` are released only in the popup.
- While paused, task tabs browse as if every task were held: no domain blocking, routes, offline mode, extra headers, or geolocation and media emulation.
- Refs pin their original node and document; stale targets and uncertain mutations are never retried.
- Only text editing is trusted `input`; other input is synthetic events.
- The native host runs with the OS user's rights and is not a sandbox against other processes of that user.
