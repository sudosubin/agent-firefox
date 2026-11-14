import {defineConfig} from "vite-plus";

/** Committed generated code that lint and format skip. */
const GENERATED = ["packages/extension/src/protocol/generated/**"];

/** Files that change the Rust CLI. */
const RUST = "packages/cli/**/*.rs,packages/cli/Cargo.toml,Cargo.toml,Cargo.lock";

export default defineConfig({
  resolve: {tsconfigPaths: true},
  lint: {
    // Type-aware rules and the type check run through the tsrs that vite-plus bundles.
    options: {typeAware: true, typeCheck: true},
    ignorePatterns: GENERATED,
    env: {node: true, browser: true},
    globals: {browser: "readonly"},
    rules: {"no-unused-vars": ["error", {ignoreRestSiblings: true}]},
  },
  fmt: {
    printWidth: 100,
    bracketSpacing: false,
    ignorePatterns: [...GENERATED, "contracts/**", "pnpm-lock.yaml"],
  },
  test: {
    restoreMocks: true,
    clearMocks: true,
    unstubGlobals: true,
    unstubEnvs: true,
    // CLI tests are Rust (cargo test); vitest runs only the extension's unit tests.
    include: ["packages/extension/tests/*.test.ts"],
  },
  // Pre-commit (.vite-hooks/pre-commit). Function tasks ignore the file list and run once.
  staged: {
    "*": "vp check --fix --deny-warnings",
    // Contracts are generated from the Rust DTOs, so a change on either side must keep them in sync.
    [`{contracts/**,packages/extension/scripts/contracts.ts,packages/extension/src/protocol/generated/**,${RUST}}`]:
      () => "pnpm contracts:check",
    [`{${RUST}}`]: () => "pnpm check:rust",
  },
});
