# Other commands

- `eval`, `--init-script` and clipboard reading need the human's opt-in in the popup.
- `set media dark|light` applies to the whole profile until cleared.
- `network route` can abort or replace a response body; status and headers cannot change.
- `read` uses Readability, `vitals` web-vitals (CLS is null in Firefox), `a11y` axe-core.
- Flows: start the session with `--capture flow`, then `flow save NAME [--param KEY=VALUE]`, `flow run NAME --param KEY=VALUE`, `flow list`.
- `auth save` and `auth login` keep a login encrypted and never return the password.
- `--confirm-actions LIST` and `--action-policy JSON` fix per-session approval rules (`confirm ID`, `deny ID`).
- React tools need `--enable react-devtools` (or a reload); WebMCP needs `--enable webmcp`.
- MCP: `agent-firefox mcp [--profile UUID]` serves one tool per command group (`af_navigate`, `af_observe`, `af_act`, `af_tab`, …). Each takes `command` and `args` as on the CLI, plus optional `session`, `tab` and `timeout`. Policy flags are fixed when the server starts. Setup commands (`install`, `pair`, `skills`, …), `close --all` and `auth save/delete` are CLI-only.
