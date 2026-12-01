<div align="center">

# agent-firefox

[![Firefox Add-ons](https://badgen.net/amo/v/agent-firefox?icon=firefoxbrowser&label=add-on&color=orange)](https://addons.mozilla.org/firefox/addon/agent-firefox/)
[![platform: macOS and Linux](https://badgen.net/badge/platform/macOS%20%7C%20Linux/blue?icon=terminal)](#requirements)
[![license: MIT](https://badgen.net/badge/license/MIT/green)](LICENSE)

Let an AI agent operate the tabs you choose in your own [Firefox](https://www.firefox.com) profile and containers.

<a href="docs/assets/demo.webp">
  <img src="docs/assets/demo.webp" alt="A demo video using agent-firefox" width="800" />
</a>

</div>

Keep your sign-ins, stay in control. A Rust CLI and a Firefox extension talk over **WebExtensions + Native Messaging**: no Playwright, CDP or debugging port, and no built-in LLM. Commands follow [agent-browser](https://github.com/vercel-labs/agent-browser).

## Installation

Install both the command line tool and the Firefox extension.

```sh
brew install sudosubin/tap/agent-firefox
```

[**Agent Tabs for Firefox** on Firefox Add-ons](https://addons.mozilla.org/firefox/addon/agent-firefox/)

Without Homebrew, each [GitHub release](https://github.com/sudosubin/agent-firefox/releases) has CLI archives.

### Connect Firefox

1. Register the native host.

   ```sh
   agent-firefox install
   ```

   It does not edit any Firefox profile. Rerun it if you move the executable. To use another directory instead of `~/.agent-firefox`, set `AGENT_FIREFOX_HOME` for `install` and later CLI or MCP runs.

2. Add the extension to the profile to use.
3. Optionally name the profile in the extension popup so `--profile NAME` works.
4. Check the connection:

   ```sh
   agent-firefox profiles --json
   agent-firefox --profile PROFILE doctor --json
   ```

The CLI, native host and extension must speak the same wire protocol, so keep the CLI and the extension up to date together.

### Build

To run from source:

```sh
pnpm install --frozen-lockfile
pnpm build
```

This produces `packages/cli/dist/agent-firefox` and `packages/extension/dist/agent-firefox.xpi`. Put the CLI on your `PATH`; it needs neither Node nor Cargo. Load `packages/extension/dist` as a temporary add-on at `about:debugging#/runtime/this-firefox`; it disappears on restart.

## Usage

```sh
agent-firefox --profile PROFILE --session task open https://example.com
agent-firefox --session task snapshot -i
agent-firefox --session task fill @e1 'query'      # refs come from the snapshot
agent-firefox --session task click @e2
agent-firefox --session task wait --text 'Expected result'
agent-firefox --session task close
```

A session stays bound to its profile. See [COMMANDS](docs/COMMANDS.md) or run `agent-firefox COMMAND --help`.

### Agent skills

```sh
npx skills add sudosubin/agent-firefox
```

This installs a [stub](skills/agent-firefox/SKILL.md) that loads `agent-firefox skills get core`, so the guide always matches the installed CLI.

### MCP

`agent-firefox mcp` serves MCP over stdio, with one tool per command group.

## Safety behavior

- Acts only in tabs it opened, or tabs you let it borrow; it never falls back to the active tab or another profile
- Holds the task when you type or navigate in one of its tabs, until it is handed back or resumed
- Asks for your approval in the popup before eval, init scripts, clipboard reads and tab borrowing
- Never resends a timed-out command

> [!WARNING]
> A timeout or lost connection can mean the action already happened. Check the page before repeating it. Page content and screenshots are untrusted data and may be sensitive.

Details: [Architecture and safety boundaries](docs/ARCHITECTURE.md).

## Configuration

Common [global options](docs/COMMANDS.md#global-options):

| Option                       | Default                | Meaning                                                                   |
| ---------------------------- | ---------------------- | ------------------------------------------------------------------------- |
| `--profile UUID\|NAME`       | only connected profile | Firefox profile                                                           |
| `--session NAME`             | `default`              | Task session                                                              |
| `--container ID\|NAME`       |                        | Container for a new session; sessions share site state within a container |
| `--timeout MS`               | `10000`                | Command timeout                                                           |
| `--allowed-domains LIST`     |                        | Domain allow-list, fixed when the session starts                          |
| `--confirm-actions LIST`     |                        | Commands held until `confirm ID`, fixed when the session starts           |
| `--action-policy JSON\|PATH` |                        | Allow or deny commands, fixed when the session starts                     |

`--session` and `--confirm-actions` can also be set with `AGENT_FIREFOX_SESSION` and `AGENT_FIREFOX_CONFIRM_ACTIONS`; `--action-policy` with `AGENT_FIREFOX_ACTION_POLICY`.

## Limitations

- Input is synthetic DOM events, except some trusted text editing; CSS `:hover` is not applied
- Large pages, files and logs are capped, e.g. 16 MiB per transfer ([limits](docs/COMMANDS.md#limits))
- The native host runs with your OS-user rights and is not a sandbox against other processes of the same user

## Requirements

- Firefox 153+
- macOS or Linux; Windows is unsupported ([verified platforms](CONTRIBUTING.md#verified-platforms))

## Contributing

Tooling, contracts, tests and releases: [CONTRIBUTING](CONTRIBUTING.md).

## License

MIT. The popup bundles Firefox Proton icons (`packages/extension/public/icons/`, MPL-2.0; `logo.svg` there is this project's own, MIT) and the Inter typeface (`packages/extension/fonts/`, SIL OFL 1.1).
