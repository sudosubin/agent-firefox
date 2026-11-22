# Tabs and containers

- Tab IDs (`N`, `tN`) are Firefox's own and stay stable; they are not list positions. Labels (`tab new --label docs`) belong to the session.
- `--tab N|LABEL` runs one command in that tab without changing the selection.
- A session is bound to one container. Use another session for another account.
- One session at a time may act in a tab (`tab_locked`); others can still read it.
- `tab close [tN]` closes a tab the task opened or borrowed, including a borrowed one. `close` ends the task and keeps tabs it did not open or a human touched.
- `tab return tN` gives a borrowed tab back without closing it.
