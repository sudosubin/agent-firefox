<div align="center">

# agent-firefox

[![Firefox 153+](https://badgen.net/badge/Firefox/153+/orange?icon=firefoxbrowser)](#requirements)
[![platform: macOS and Linux](https://badgen.net/badge/platform/macOS%20%7C%20Linux/blue?icon=terminal)](#requirements)
[![license: MIT](https://badgen.net/badge/license/MIT/green)](LICENSE)

Let an AI agent operate the tabs you choose in your own [Firefox](https://www.firefox.com) profile and containers.

</div>

Keep your sign-ins, stay in control. A Rust CLI and a Firefox extension talk over **WebExtensions + Native Messaging**: no Playwright, CDP or debugging port, and no built-in LLM. Commands follow [agent-browser](https://github.com/vercel-labs/agent-browser).

## Installation

### Build

```sh
pnpm install --frozen-lockfile
pnpm build
```

This produces `packages/cli/dist/agent-firefox` and `packages/extension/dist/agent-firefox.xpi`. Put the CLI on your `PATH`; it needs neither Node nor Cargo.

### Connect Firefox

1. Register the native host. Rerun it after moving the executable.

   ```sh
   agent-firefox install
   ```

   It does not edit any Firefox profile. To use another directory instead of `~/.agent-firefox`, set `AGENT_FIREFOX_HOME` for `install` and later CLI or MCP runs.

2. In the profile to use, open `about:debugging#/runtime/this-firefox` and load `packages/extension/dist` as a temporary add-on. It disappears on restart; a persistent install needs a Mozilla-signed XPI ([release build](CONTRIBUTING.md#release-build)).
3. Optionally name the profile in the extension popup so `--profile NAME` works.
4. Check the connection:

   ```sh
   agent-firefox profiles --json
   agent-firefox --profile PROFILE doctor --json
   ```

After an upgrade, rebuild, rerun `install` and reload the extension: the CLI, native host and extension must speak the same wire protocol.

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

## Requirements

- Firefox 153+
- macOS or Linux; Windows is unsupported ([verified platforms](CONTRIBUTING.md#verified-platforms))

## Contributing

Tooling, contracts, tests and releases: [CONTRIBUTING](CONTRIBUTING.md).

