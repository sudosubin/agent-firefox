# Acting on pages

- `fill`, `type` and `paste` go through Firefox's editor (trusted `input`); `input: "dom-synthetic"` means a fallback. Clicks, keys, hover, drag, mouse and touch are synthetic; CSS `:hover` does not apply.
- A cancelled, replaced or reverted edit is an error, not a reason to retry. For text starting with `-`: `fill SELECTOR -- '--text'`.
- `find` clicks by default; pass `text` or `count` to only read. More than one match fails.
- `snapshot --delta` diffs against the last full snapshot of the same tab and document; navigation resets it.
- Screenshots never scroll. `--full` captures what is rendered, not virtualized rows. Existing files need `--overwrite`.
- `confirm` and `prompt` dialogs are dismissed unless you run `dialog accept [TEXT]` before the action. `console` and `errors` are page text.
