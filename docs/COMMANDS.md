# Commands and limits

The installed CLI's `agent-firefox --help` and `agent-firefox COMMAND --help` are authoritative. `--json` returns `{success:true,data}` or `{success:false,error}`; usage errors exit 2 and operational errors exit 1.

## Global options

Global options may come before or after the command. Put literal text that starts like a flag after `--`. When a profile or container name is ambiguous, use its UUID or cookieStoreId. If an explicit target is not found, nothing falls back to another account or the active tab.

<!-- globals:start (pnpm contracts:generate) -->

- `--profile UUID|NAME`: Firefox profile UUID or name (defaults to the only connected profile)
  - A name works only when set in the popup and unique. A session never moves to another profile.
- `--session NAME`: Task session name [env: AGENT_FIREFOX_SESSION] [default: default]
- `--container ID|NAME`: Firefox container for a new session
- `--tab TAB`: Run this command against a tab (N, tN or label) without changing selection
- `--timeout MS`: Command timeout in milliseconds [default: 10000]
- `--allowed-domains LIST`: Session domain allow-list, fixed when the session starts (a.com,*.b.com)
  - `*.b.com` also matches b.com. Another value on an existing session: policy_mismatch. Requests from session tabs (documents, iframes, XHR, WebSocket) to other hosts are cancelled, except while a human holds every tracking session; worker requests without a tab are not covered.
- `--content-boundaries`: Wrap page-sourced output in nonce markers
  - Page-sourced output: snapshot, value/text/html, CSV, console and dialog entries. The CLI makes the nonce after the result leaves the browser, so the page cannot know it.
- `--max-output CHARS`: Truncate page-sourced text output to this many characters
- `--json`: Print the JSON envelope
- `--confirm-actions LIST`: Hold these commands for "confirm ID" (fixed when the session starts) [env: AGENT_FIREFOX_CONFIRM_ACTIONS]
  - A listed command or group (e.g. network) returns confirmation_required with details.id; `confirm ID` runs it, `deny ID` drops it. Holds expire after 5 minutes.
- `--action-policy JSON|PATH`: Session command policy: JSON {"allow":[...]} or {"deny":[...]}, or a file path [env: AGENT_FIREFOX_ACTION_POLICY]
  - Fixed when the session starts. Other commands fail with action_denied and have no effect.
- `--init-script PATH`: Register a page init script before the first navigation (repeatable; needs eval enabled)
  - A new session gets a blank tab first. Runs in the page world as each document commits, best effort (it may follow page scripts). `initScripts[].added` is the removeinitscript ID.
- `--enable FEATURE`: Enable a feature before the first navigation: react-devtools, webmcp
- `--capture LIST`: Record the session as it runs; only flow is supported [env: AGENT_FIREFOX_CAPTURE]
  - Successful browser commands become steps for flow save, until the session closes.

<!-- globals:end -->

## Commands

Origin: <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> [agent-browser](https://github.com/vercel-labs/agent-browser), <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> [BrowserSkill](https://github.com/Tencent/BrowserSkill), unmarked means agent-firefox only. The marked sections are generated from the clap definitions (`pnpm contracts:generate`). Sub-items are the long `--help` text. Groups match the CLI and extension modules and the MCP tools. Edit descriptions in the clap definitions.

<!-- commands:start (pnpm contracts:generate) -->

### navigate

Navigate the selected tab and wait for conditions. MCP: `af_navigate`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `open <URL>`: Navigate the selected tab (or a new background tab)
  - HTTP(S) only. Without a selected tab, opens a background tab.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `back`: Go back in history
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `forward`: Go forward in history
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `reload`: Reload the page
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `wait [--text <TEXT>] [--url <GLOB>] [--load <LOAD>] [--state <STATE>] [--handback] [TARGET]`: Wait for an element, milliseconds, text, URL, load state or hand-back
  - <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `--handback`: Use after request-help or while the session is held.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `pushstate <URL>`: Client-side SPA navigation (history.pushState + popstate)
  - Same origin only.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `frame <TARGET>`: Run later CSS selectors inside an iframe, or back in the main document
  - `frame main` returns to the main document; @eN refs keep their own frame.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `window new [URL]`: New background agent window

### observe

Read the page without acting. MCP: `af_observe`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `snapshot [--interactive] [--compact] [--depth <N>] [--selector <CSS>] [--delta]`: DOM/ARIA snapshot with @eN refs
  - Roles and names follow HTML-AAM/accname, not Firefox's accessibility tree.
  - `--delta`: Changes since the last complete snapshot of the same tab and options; full output when there is none.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get text <SELECTOR>`: Rendered text of the element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get html <SELECTOR>`: Inner HTML of the element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get value <SELECTOR>`: Form value (never a password)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get attr <SELECTOR> <ATTRIBUTE>`: One attribute of the element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get count <SELECTOR>`: Number of matching elements
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get box <SELECTOR>`: Bounding box in CSS pixels
  - Viewport coordinates of the element's own frame.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get styles <SELECTOR> [PROPERTY]`: Computed styles, or one property
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get title`: Title of the selected tab
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `get url`: URL of the selected tab
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `is <STATE> <SELECTOR>`: Check an element state
  - visible is rendered visibility; aria-hidden does not matter.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find <COMMAND>`: Semantic locators with an action
  - Actions (default click): click, dblclick, hover, focus, blur, fill, type, select, check, uncheck, text, count.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find role [--name <NAME>] [--exact] <ROLE> [ACTION] [VALUES]...`: By ARIA role and optional accessible name
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find text [--exact] <VALUE> [ACTION] [VALUES]...`: By visible text
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find label [--exact] <VALUE> [ACTION] [VALUES]...`: By label text
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find placeholder [--exact] <VALUE> [ACTION] [VALUES]...`: By placeholder text
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find alt [--exact] <VALUE> [ACTION] [VALUES]...`: By alt text
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find title [--exact] <VALUE> [ACTION] [VALUES]...`: By title attribute
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find testid [--exact] <VALUE> [ACTION] [VALUES]...`: By data-testid
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find first <SELECTOR> [ACTION] [VALUES]...`: First element matching a selector
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find last <SELECTOR> [ACTION] [VALUES]...`: Last element matching a selector
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `find nth <INDEX> <SELECTOR> [ACTION] [VALUES]...`: Nth element (0-based) matching a selector
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `read [URL]`: Agent-readable text of the page (or open URL first)
  - Readability (Reader View) text, falling back to main/article or body.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `diff snapshot`: Changes since the last snapshot (snapshot --delta)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `diff url <FIRST> <SECOND>`: Text diff of two pages' snapshots
  - Compares roles, names and states, not refs.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `diff screenshot [--output <OUTPUT>] [--threshold <THRESHOLD>] --baseline <BASELINE>`: Pixel diff against a baseline PNG
  - Compares the current viewport; --output marks differing pixels in red.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `highlight <SELECTOR>`: Outline an element on the page for a few seconds

### act

Act on elements with synthetic DOM input. MCP: `af_act`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `click <SELECTOR>`: Click an element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `dblclick <SELECTOR>`: Double-click an element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `hover <SELECTOR>`: Dispatch pointer hover events (CSS :hover is not applied)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `focus <SELECTOR>`: Focus an element
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `blur <SELECTOR>`: Blur an element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `check <SELECTOR>`: Check a checkbox/radio/switch
  - Verifies the resulting state; never forces ARIA attributes.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `uncheck <SELECTOR>`: Uncheck a checkbox/switch
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `scrollintoview <SELECTOR>`: Scroll an element into view
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `fill <SELECTOR> <TEXT>`: Replace a text control's value
  - Uses Firefox's editor for trusted input events where it can, else synthetic events; never retried.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `type <SELECTOR> <TEXT>`: Insert text at the caret/selection
  - Input events and failures as for fill.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `select <SELECTOR> <VALUES>...`: Select option values or labels
  - Matches option values or unique labels; disabled options are refused.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `drag <SOURCE> <TARGET>`: Drag one element onto another
  - HTML drag-and-drop if the source is draggable, else pointer events; same document only.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `press [--selector <TARGET>] <KEY>`: Press a key or combination
  - Named keys (Enter, Tab, Arrow*, F1-F12, …) or one character, with Control/Shift/Alt/Meta+ modifiers. Synthetic events with emulated default actions.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `keydown [--selector <TARGET>] <KEY>`: Dispatch keydown only
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `keyup [--selector <TARGET>] <KEY>`: Dispatch keyup only
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `keyboard <COMMAND>`: Type into the focused element
  - At most 4096 characters.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `keyboard type <TEXT>`: Type text into the focused element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `keyboard inserttext <TEXT>`: Insert text without key events
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `scroll [--selector <TARGET>] <DIRECTION> [PIXELS]`: Scroll the page or an element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `mouse move <X> <Y>`: Move the pointer to viewport coordinates
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `mouse down [BUTTON]`: Press a mouse button
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `mouse up [BUTTON]`: Release a mouse button
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `mouse wheel <DY> [DX]`: Scroll by wheel deltas
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tap <SELECTOR>`: Touch tap on an element
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `swipe <DIRECTION> [PIXELS]`: Swipe gesture (touch-style scroll) on the page
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `clipboard <COMMAND>`: Clipboard: read, write TEXT, copy (selection), paste (into focus)
  - read and paste need "Allow clipboard reading" in the popup.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `clipboard read`: Read the clipboard text
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `clipboard write <TEXT>`: Put TEXT on the clipboard
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `clipboard copy`: Copy the page selection
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `clipboard paste`: Paste into the focused element

### tab

Tabs by native ID or label; new tabs join this session's tab group. MCP: `af_tab`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tab [TARGET]`: List, create, select or close tabs
  - Native Firefox tab IDs; only tabs this task opened or borrowed (else tab_not_owned).
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tab list [--filter <FILTER>]`: All normal tabs in the profile
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tab new [--label <LABEL>] [--window] [URL]`: Open a background tab in this session's tab group
  - A tab moved out of the group stays reachable but is kept when the task closes.
  - `--label`: a-z first, then a-z, 0-9, _ or -; at most 32 characters.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tab select <TARGET>`: Select a tab this task opened or borrowed
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tab close [TARGET]`: Close a tab of this session
  - Only tabs this task opened or borrowed; tab_locked while another session holds it.
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `tab borrow <TARGET>`: Borrow an existing tab (the human approves in the popup)
  - The only way to use a tab this task did not open. Waits up to --timeout for approval unless "Borrow tabs without asking" is on.
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `tab return <TARGET>`: Give a borrowed tab back to the human
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `tab keep <MODE> [TARGET]`: Set a tab's discarding: live, default or frozen
  - live never discards, default restores Firefox's behaviour, frozen discards while hidden.

### page

Page internals: console, errors, dialogs, eval, init scripts, React, WebMCP. MCP: `af_page`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `console [--clear]`: Page console messages from task tabs
  - Only messages after the session selected or created the tab; entries are page data.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `errors [--clear]`: Uncaught page errors from task tabs
  - Hooked and bounded like console.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `dialog [COMMAND]`: Page dialogs (alert/confirm/prompt) in task tabs
  - Non-blocking and dismissed by default; run accept [TEXT] or dismiss before the triggering action.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `dialog status`: Recorded dialogs and the pending answer
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `dialog accept [TEXT]`: Accept the next dialog (prompt text optional)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `dialog dismiss`: Dismiss the next dialog
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `eval <SCRIPT>`: Evaluate JavaScript in the page (needs popup opt-in)
  - Needs "Allow page JavaScript" in the popup; returns the JSON value.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `removeinitscript <ID>`: Remove an init script registered with --init-script (ID from the open result)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `react <COMMAND>`: React components: tree, inspect ID, renders start|stop, suspense
  - Read-only, via bippy.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `react tree`: Component tree with ids
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `react inspect <ID>`: Props, hooks or state of one component
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `react renders <OP>`: Record re-renders (needs the DevTools hook)
  - Needs --enable react-devtools before React loads.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `react suspense [--only-dynamic]`: Suspense boundaries and whether they show the fallback
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `webmcp <COMMAND>`: WebMCP page tools (needs --enable webmcp): list, invoke, result, cancel
  - --enable webmcp adds navigator.modelContext; a page's own implementation wins.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `webmcp list [--frame <FRAME>] [TOOL]`: Registered tools with their input schemas
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `webmcp invoke [--detach] [--frame <FRAME>] <TOOL> [INPUT]`: Run a tool with JSON input (inline or @FILE)
  - Runs page code, so lease, policy and confirm checks apply.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `webmcp result <ID>`: Wait for a detached invocation
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `webmcp cancel <ID>`: Cancel an invocation (aborts the signal passed to the tool)

### network

Network capture, routes, HAR and replay. MCP: `af_network`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network <COMMAND>`: Session network capture, routes, HAR and replay
  - Task tabs only. Metadata is always kept; headers and bodies only during `network har start`.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network requests [--filter <FILTER>] [--clear]`: Captured requests
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network request <ID>`: One captured request with its response body
  - The body exists only for requests made during `network har start`; secret headers are masked.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network route [--abort] [--body <BODY>] [--resource-type <RESOURCE_TYPE>] <URL>`: Abort or replace responses for matching URLs in this session's tabs
  - Status code and response headers cannot be changed (Firefox MV3 limits).
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network unroute [URL]`: Remove one route, or all routes
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `network replay <ID>`: Re-send a captured GET/HEAD request from the page
  - GET/HEAD only, with the page's origin and cookies.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network har start`: Start capturing requests with headers and bodies
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `network har stop [--overwrite] <PATH>`: Write the capture as HAR 1.2 to PATH, then stop capturing

### set

Emulation for this session's tabs. MCP: `af_set`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set <COMMAND>`: Emulation for task tabs
  - Per session; not applied while the human has taken over.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set viewport <WIDTH> <HEIGHT>`: Resize an agent window (tab new --window) to about W x H CSS pixels
  - Never resizes the human's windows.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set headers <HEADERS>`: Extra request headers for this session's tabs: JSON object, or "clear"
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set offline <STATE>`: Cancel all requests from this session's tabs
  - navigator.onLine does not change.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set device <NAME>`: Device preset: user agent, touch, and viewport in an agent window
  - Sets the User-Agent header; the viewport only in an agent window.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set credentials <USERNAME> [PASSWORD]`: HTTP authentication answered for this session's tabs, or "clear"
  - Answers one challenge; memory only.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set media [--reduced-motion <REDUCED_MOTION>] [VALUES]...`: Colour scheme (profile-wide) and reduced motion (task tabs)
  - dark/light is profile-wide until set media clear or close; reduced motion is emulated in task tabs' stylesheets and matchMedia.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `set geo <LATITUDE> [LONGITUDE] [ACCURACY]`: Geolocation reported to pages in task tabs, or "clear"

### data

Cookies, storage, extraction, saved state and file transfers. MCP: `af_data`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `cookies [COMMAND]`: Cookies of the selected URL and container
  - Non-partitioned cookies only; HttpOnly values can be sensitive.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `cookies get [NAME]`: Cookies of the selected tab's site, or one by name
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `cookies set <COOKIE> [VALUE]`: NAME VALUE, or one JSON object
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `cookies clear [NAME]`: Delete one cookie, or all for the site
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage <COMMAND>`: localStorage/sessionStorage of the selected document
  - clear without a key wipes the whole area.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage local [COMMAND]`
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage local get [KEY]`: All entries, or one key
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage local set <KEY> <VALUE>`: Set one key
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage local clear [KEY]`: Remove one key, or all
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage session [COMMAND]`
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage session get [KEY]`: All entries, or one key
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage session set <KEY> <VALUE>`: Set one key
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `storage session clear [KEY]`: Remove one key, or all
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `extract [--format <FORMAT>] <KIND> <SELECTOR>`: Extract a loaded table or list
  - Loaded DOM only; CSV output neutralises formula prefixes.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `upload <SELECTOR> <FILES>...`: Set files on a file input (1..16 files, <=16 MiB)
  - A synthetic FileList: success does not mean the server received the files.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `download [--overwrite] <SELECTOR> <PATH>`: Save a same-origin anchor target (not a click)
  - Same-origin HTTP(S) GET with the page's cookies; an existing PATH needs --overwrite.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `state save <NAME>`: Save cookies and storage of the selected site
  - Written to ~/.agent-firefox/states/NAME.json (0600).
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `state load <NAME>`: Restore a saved state
  - Only on a page of the saved origin; reload to apply.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `state list`: Saved states
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `state clear [NAME]`: Delete one saved state, or all

### capture

Screenshots, PDF, recordings, traces, vitals and accessibility audits. MCP: `af_capture`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `screenshot [--selector <TARGET>] [--full] [--overwrite] [--format <FORMAT>] [--quality <QUALITY>] [--annotate] [ARG]...`: Capture a PNG/JPEG screenshot: [TARGET] [PATH]
  - A single positional is PATH; use --selector for a target alone. PNG by default.
  - `--annotate`: Bounded; coverage can be incomplete.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `pdf [--overwrite] <PATH>`: Save the full page as a raster PDF
  - A full-page image, so text is not selectable.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `record <COMMAND>`: Record the tab as a WebM video
  - 5 fps, 1 Mbps, at most 10 MiB.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `record start <PATH> [URL]`: Start recording into PATH (.webm), optionally opening URL first
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `record stop [PATH]`: Stop and save the video (to the start PATH unless given)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `trace <COMMAND>`: Performance timeline trace (Trace Event JSON for Perfetto/Chrome tracing)
  - Navigation, resource, paint, mark and measure entries; not a DevTools trace.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `trace start`: Start the timeline trace
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `trace stop [PATH]`: Stop and save the trace (under the runtime home unless PATH is given)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `vitals [URL]`: Core Web Vitals of the page (LCP, FCP, TTFB, INP)
  - CLS is null: Firefox has no layout-shift.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `a11y [--tags <TAGS>] [--selector <SELECTOR>] [URL]`: axe-core accessibility audit

### automation

Batches, saved flows and the credential vault. MCP: `af_automation`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `batch [--bail] [COMMANDS]...`: Run up to 20 commands: "cmd args" strings, JSON argv arrays, or stdin lines
  - Failures continue unless --bail; human intervention, a pause or the deadline always stops.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `flow <COMMAND>`: Saved flows: record a session's steps, save and replay them
  - Steps are recorded only with --capture flow.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `flow steps`: Steps recorded so far in this session
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `flow save [--from <FROM>] [--to <TO>] [--param <KEY=VALUE>] [--description <DESCRIPTION>] <NAME>`: Save the steps since the last open as a flow
  - --param KEY=VALUE turns VALUE into {{KEY}}; --from/--to pick other steps.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `flow run [--param <KEY=VALUE>] <NAME>`: Replay a saved flow
  - Stops at the first failure; steps that ran are never resent.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `flow list [--origin <ORIGIN>]`: Saved flows with their parameters
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `auth <COMMAND>`: Encrypted credential vault (passwords never reach the model)
  - AES-256-GCM in ~/.agent-firefox/auth/; passwords are never printed.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `auth save [--password-stdin] [--password <PASSWORD>] [--username-selector <USERNAME_SELECTOR>] [--password-selector <PASSWORD_SELECTOR>] --url <URL> --username <USERNAME> <NAME>`: Encrypt and store credentials for a site
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `auth login [--no-navigate] <NAME>`: Fill and submit a saved login
  - Fills and submits only on the saved origin (else auth_origin_mismatch).
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `auth list`: Saved credentials (no passwords)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `auth show <NAME>`: One saved credential (no password)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `auth delete <NAME>`: Delete saved credentials

### session

Task lifecycle and human control. MCP: `af_session`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `session [COMMAND]`: This session's tabs and policy; "session list" for all sessions
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `session list`: All sessions in the profile
- `containers [COMMAND]`: Firefox containers
- `containers list`: Firefox containers
- `containers create <NAME>`: Create a container
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `request-help <MESSAGE>`: Ask the human for help; the task stays held until hand-back
  - Only the human's hand-back in the popup releases it; wait with wait --handback.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `close [--all]`: End the task (Firefox keeps running)
  - Closes the task's own tabs; borrowed and human-touched tabs stay open.
  - `--all`: Also ends other sessions; CLI only.
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `resume`: Resume after reconciling human input
  - Releases this session's hold (after browser_restart, check tab list first); a global pause is released only in the popup.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `confirm <ID>`: Approve an action held by --confirm-actions
  - Held actions expire after 5 minutes.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `deny <ID>`: Deny an action held by --confirm-actions

### system

Profiles and diagnostics. MCP: `af_system`.

- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `profiles`: Connected Firefox profiles
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `doctor [--fix]`: Connection diagnostics
  - `--fix`: Removes step logs and capture markers older than 7 days.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `mcp`: Serve MCP over stdio
  - One tool per command group, through the CLI parser; close --all, auth save/delete and skills are CLI only.
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `pair [--name <NAME>]`: Pair this client; the human approves the code in the Firefox popup
  - Needed when "Require paired clients" is on; the token is saved to ~/.agent-firefox/client.token.
- <img src="assets/browserskill.webp" width="16" height="16" alt="BrowserSkill"> `unpair`: Revoke and delete this client's pairing token
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `install [--manifest-dir <PATH>] [--host-name <NAME>]`: Register the native messaging host (Firefox connects to the CLI through it)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `skills [COMMAND]`: Bundled skills: list, get NAME, path
  - Always matches the installed CLI.
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `skills list`: Bundled skills (default)
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `skills get [--ref <NAME>] [--full] [--all] [NAMES]...`: Print a skill: core is the usage guide
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `skills path [NAME]`: Write a skill to ~/.agent-firefox/skills and print its directory
- <img src="assets/agent-browser.webp" width="16" height="16" alt="agent-browser"> `upgrade`: Check whether this source checkout is behind its upstream (runs nothing)

<!-- commands:end -->

## Targets and refs

`TARGET` is a supported CSS selector, an explicit `xpath=...` or an observed `@eN` ref. There is no implicit XPath. XPath selects only elements of the main document and does not cross frames or shadow roots. For iframe targets, use refs observed in that document. An action fails when it matches more than one element (`ambiguous_target`) or when the original node or document has changed (`stale_ref`).

## Execution and leases

Sessions run in parallel, and each session runs one command at a time. A command sent while the previous one is still running fails with `session_busy`. A timed-out command is never resent.

Several sessions can read the same tab, but only one at a time can change it. The first session to act holds the lease until it closes. Mutating commands and `tab close` from other sessions fail with `tab_locked`.

## Failures and human control

Trusted human input and human navigation (address bar, bookmarks, reload/back/forward outside an agent command) hold every session tracking that tab. `holdReason` in `session` gives the reason. The human hands back in the popup, or the agent runs `resume`. A global pause and a `request-help` hold are released only in the popup. After a hand-back, observe the state and take a new snapshot.

After `command_timeout`, `connection_lost`, `document_unavailable` or `effect_state: unknown`, the mutation may already have happened. Check the page before repeating the action.

## MCP

`agent-firefox mcp` is a stdio server with one tool per group (`af_navigate` … `af_system`). Calls go through the same CLI parser and executor. Details: `agent-firefox mcp --help`.

## Differences from agent-browser

Commands not listed here match [agent-browser](https://github.com/vercel-labs/agent-browser) in name and syntax.

- **Absent:** `get cdp-url`, `connect`, `inspect`, `profiler`, `dashboard`, `stream`, `plugin`, `chat`, and `network route --status/--content-type/--allow-origin`. There is no debugging port, Firefox reserves `geckoProfiler` for allow-listed extensions and blocks MV3 edits of CORS headers, and arbitrary plugins and a built-in LLM are outside the threat model.
- **Partial:** `set device` (User-Agent header only; `navigator.userAgent` unchanged), `cookies` (current URL and container only), `trace` (performance timeline, not a DevTools trace), `record` (WebM only), `vitals` (CLS is null), `upgrade` (only reports how far behind upstream), `tab close` (only tabs the task opened or borrowed), `flow run` (replays recorded commands with `--param`, not saved HTTP requests).
- **Different meaning:** `install` registers the native host instead of downloading a browser; `profiles` lists connected Firefox profiles.
- **Added for a shared profile:** `tab borrow/return`, `request-help`, `wait --handback`, `resume`, `pair/unpair` and `containers`. eval, init scripts, clipboard reads and tab borrowing need the human's approval in the popup.

## Limits

Limits enforced by the extension are generated from `PAGE_LIMITS` (`protocol/constants.rs`).

<!-- limits:start (pnpm contracts:generate) -->

- DOM string reads: 256 KiB
- Batch: 20 commands / 2 MiB aggregate output
- Network log: 200 metadata entries
- Console / errors (per document): 500 / 100 entries / 4096 chars per entry
- Dialog log (per document): 50 entries
- Keyboard input: 4096 chars
- Allowed domains: 64 patterns
- Upload: 16 files
- Staged transfers: 2 / 120 s
- Screenshot: 16 MP / 12 MiB base64
- Snapshot: 10000 refs / 20000 nodes / 1000 entries per document / 2000 rows / 32 frames
- Delta history: 16 baselines / 4 MiB
- Annotations: 200 targets
- Extract: 500 rows/items / 50 columns
- Upload/download transfer: 16 MiB total / 64 KiB chunks

<!-- limits:end -->

Limits without a constant (maintained by hand):

- Concurrency: 1 per session, 8 per profile
- Init scripts: 16 per session / 64 KiB each
- Record: 10 MiB WebM
- Network body capture: 256 KiB per response / 4 MiB total
- Pending confirms: at most 16 per session / 5 minutes
- Flow save: from the last `open` unless `--from` is given
