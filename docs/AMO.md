# Firefox Add-ons (AMO)

Listed name: **Agent Tabs for Firefox**. Summary, categories, license and reviewer notes: [metadata.json](../packages/extension/amo/metadata.json).

## Build from source

Needs Node 26 (`.node-version`) and pnpm (`packageManager` in `package.json`). `pnpm install` downloads dependencies and the pinned Rust toolchain.

```sh
pnpm install --frozen-lockfile
pnpm build-for-amo
```

The add-on is written to `packages/extension/dist/`, and packed as `packages/extension/dist/agent-firefox.xpi`. Rust is only needed for the command line tool (`pnpm build:cli`).

## Description

Agent Tabs for Firefox lets an AI agent on your computer work in your own Firefox profile and containers.

It needs the `agent-firefox` command line tool (macOS or Linux) and does nothing without it. It includes no AI model.

- The agent acts only in tabs it opened, or tabs you let it borrow
- Typing or navigating in one of those tabs holds the task until you hand it back
- Running page JavaScript and reading the clipboard are off until you turn them on

## Privacy policy

The add-on sends nothing to its developer. When the `agent-firefox` tool on your computer asks, it passes data from task tabs to that tool: page content, screenshots, addresses, cookies, site storage, network details and, if you allow it, clipboard text. The agent you connect to the tool may send that data to its own provider, under that provider's terms. Files the tool saves stay under your control.

## Permissions

| Permission                                                                               | Used for                                                           |
| ---------------------------------------------------------------------------------------- | ------------------------------------------------------------------ |
| `nativeMessaging`                                                                        | Talking to the command line tool                                   |
| `<all_urls>`, `scripting`, `webNavigation`, `tabs`                                       | Reading and operating task tabs on the sites you use               |
| `tabGroups`, `sessions`                                                                  | Grouping task tabs and finding them after a restart                |
| `contextualIdentities`, `cookies`                                                        | Containers and cookie commands                                     |
| `webRequest`, `webRequestBlocking`, `webRequestFilterResponse`, `webRequestAuthProvider` | Network capture and routes, domain allow-list, HTTP authentication |
| `browserSettings`                                                                        | Color scheme emulation                                             |
| `clipboardRead`, `clipboardWrite`                                                        | Clipboard commands                                                 |
| `storage`, `alarms`, `notifications`                                                     | Settings, reconnecting and approval requests                       |
