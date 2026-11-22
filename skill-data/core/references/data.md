# Data and stored state

These move or expose the user's data: use them only within the authorized task.

- `network requests` covers this session's tabs only; headers and bodies are kept only during `network har start` (`network request ID` shows one).
- `upload` sets the file input; it does not prove the server got the file. Upload only files the user named.
- `download` is a same-origin GET of a link: no click handlers, no redirects.
- `extract` returns rows already in the DOM; virtualized rows are missing.
- `batch` runs every command even after a failure (`--bail` stops at the first) and never rolls back. Do not rerun it whole.
- `cookies` and `storage` change the user's real site state for that origin. Read secrets only when authorized.
