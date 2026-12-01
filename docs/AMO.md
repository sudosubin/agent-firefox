# Building the add-on from source

For [Firefox Add-ons](https://addons.mozilla.org/firefox/addon/agent-firefox/) reviewers. Needs Node 26 (`.node-version`) and pnpm (`packageManager` in `package.json`).

```sh
pnpm install --frozen-lockfile
pnpm build-for-amo
```

The add-on is written to `packages/extension/dist/`, and packed as `packages/extension/dist/agent-firefox.xpi`.
