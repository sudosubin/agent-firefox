<div align="center">

# agent-firefox

[![Firefox 153+](https://badgen.net/badge/Firefox/153+/orange?icon=firefoxbrowser)](#requirements)
[![platform: macOS and Linux](https://badgen.net/badge/platform/macOS%20%7C%20Linux/blue?icon=terminal)](#requirements)
[![license: MIT](https://badgen.net/badge/license/MIT/green)](LICENSE)

Let an AI agent operate the tabs you choose in your own [Firefox](https://www.firefox.com) profile and containers.

</div>

Keep your sign-ins, stay in control. A Rust CLI and a Firefox extension talk over **WebExtensions + Native Messaging**: no Playwright, CDP or debugging port, and no built-in LLM. Commands follow [agent-browser](https://github.com/vercel-labs/agent-browser).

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

