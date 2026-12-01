# Contributing

## Setup

Build prerequisites are in the [README](README.md#requirements) and the build commands in [Build](README.md#build). `pnpm install` also installs the Rust toolchain from `rust-toolchain.toml`; run Cargo as `pnpm rust …` so it uses that toolchain.

| Command                   | What it does                                           |
| ------------------------- | ------------------------------------------------------ |
| `pnpm format`             | Oxfmt and rustfmt                                      |
| `pnpm check`              | contracts check, lint and type check, rustfmt, Clippy  |
| `pnpm test`               | Rust tests and extension unit tests                    |
| `pnpm contracts:generate` | regenerate contracts, extension types and command docs |
| `pnpm build`              | release CLI and extension XPI                          |
| `pnpm test:release`       | checks the release binary (stripped, signed, no Nix)   |

The pre-commit hook runs `vp staged` (`staged` in `vite.config.ts`). CI runs `pnpm install --frozen-lockfile`, `check`, `test`, `build` and `test:release` on Ubuntu and macOS.

## Layout

- `packages/cli`: Rust CLI, MCP server and native host. No package.json; its scripts are in the root `package.json`.
- `packages/cli/skill/`: the agent guide built into the CLI (`skills get core`).
- `packages/extension`: Firefox extension (Vite+).
- `contracts/`: generated wire schema and constants.
- `skills/`: the discovery stub that `npx skills add` installs.

[ARCHITECTURE](docs/ARCHITECTURE.md) explains how the parts fit together.

## Contracts

Rust is the source of truth; the extension only reads what it generates.

```text
protocol/dto.rs, constants.rs, commands/spec.rs → contracts/ → extension protocol/generated/
clap definitions, PAGE_LIMITS                    → generated sections of docs/COMMANDS.md
```

After changing DTOs, constants, commands or their help text, run `pnpm contracts:generate` and commit the output. `pnpm check` and the pre-commit hook reject stale output. Command descriptions are edited in the clap doc comments, not in COMMANDS.

## Versions and dependencies

- App version and wire number: `VERSION` and `PROTOCOL` in `contracts/constants.json`. The crate and package.json versions must match `VERSION`.
- Rust crates: `packages/cli/Cargo.toml`. To add one, update `Cargo.lock` with a cargo that can reach crates.io, then vendor it with `pnpm install`.
- Extension packages: `packages/extension/package.json`.
- The CLI has no `unsafe` (`#![forbid(unsafe_code)]`).

## Tests

- `packages/cli/src/**`: Rust unit tests; the parser fixture is `tests/fixtures/parser.json`.
- `packages/cli/tests/`: integration tests that run the CLI and native host; `release.rs` is for `pnpm test:release` only.
- `packages/extension/tests/*.test.ts`: extension unit and contract tests.
- `packages/extension/tests/e2e/`: real Firefox, one file per command group in `groups/`.

Run E2E separately:

```sh
FIREFOX_BINARY=/path/to/firefox pnpm --filter @agent-firefox/extension test:e2e
```

- `E2E_GROUPS=act,network` runs only those groups (plus boot and lifecycle).
- `AGENT_FIREFOX_TEST_TMP=/tmp/afe` sets a short temp directory (Unix socket paths are length-limited).
- `AGENT_FIREFOX_KEEP_ARTIFACTS=1` keeps the temp directory after a passing run; failing runs always keep it.

E2E never touches your own Firefox. It starts a headless Firefox with a fresh temporary profile, registers a uniquely named test native host and removes it afterwards, and uses geckodriver only on that instance. No real user data is used.

## Release build

The release CLI favours size (`opt-level = "z"`, fat LTO) and is stripped. On macOS it keeps the linker's ad-hoc signature and must link with Xcode's `/usr/bin/cc`, not the Nix C toolchain, to avoid `/nix/store` paths. `pnpm test:release` checks all three.

## Releasing

On a clean `main`, run `pnpm release X.Y.Z`: it sets the version, regenerates the contracts, commits and tags `vX.Y.Z`. Then `git push --atomic origin main vX.Y.Z`. [release.yml](.github/workflows/release.yml) publishes the GitHub Release, submits the extension to AMO and updates the [Homebrew tap](https://github.com/sudosubin/homebrew-tap).

- Secrets: `HOMEBREW_TAP_TOKEN` (repository, write access to the tap); `WEB_EXT_API_KEY` and `WEB_EXT_API_SECRET` (`firefox-addons` environment).
- A successful run does not mean AMO has published the version. AMO never accepts a version twice, so fix a rejection in the next patch version.
- If `PROTOCOL` changes, Homebrew publishes before AMO may have; tag only when that mismatch is acceptable.

## Verified platforms

Verified on macOS arm64 with Firefox 159, and Linux arm64 CLI and native host framing in Debian. Not yet verified: Linux Firefox E2E, Linux x64, NixOS, musl, Firefox 153, Windows and production signing.
