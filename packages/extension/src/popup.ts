// Types only: the popup bundle never loads background code.
import type {HoldReason} from "@extension/runtime/session/index";
import type {PopupSession, PopupStatus as Status, UiMessage} from "@extension/runtime/ui";
const PANELS = ["main", "task", "end", "settings"] as const;
type Panel = (typeof PANELS)[number];
type Kind = "help" | "paused" | "working";

const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const connection = $("#connection"),
  connectionDot = $("#connection-dot"),
  banner = $("#banner"),
  toggle = $<HTMLButtonElement>("#toggle"),
  toggleIcon = $("#toggle-icon"),
  toggleLabel = $("#toggle-label"),
  profileButton = $<HTMLButtonElement>("#profile"),
  profileLabel = $("#profile-label"),
  rename = $<HTMLFormElement>("#rename"),
  nameInput = $<HTMLInputElement>("#profile-name"),
  attention = $("#attention"),
  attentionList = $("#attention-list"),
  tasks = $("#tasks"),
  clients = $("#clients"),
  allowEval = $<HTMLInputElement>("#allow-eval"),
  allowClipboard = $<HTMLInputElement>("#allow-clipboard"),
  autoBorrow = $<HTMLInputElement>("#auto-borrow"),
  requirePairing = $<HTMLInputElement>("#require-pairing"),
  taskTitle = $("#task-title"),
  taskIcon = $("#task-icon"),
  taskState = $("#task-state"),
  taskActions = $("#task-actions"),
  taskSites = $("#task-sites"),
  taskAllowed = $("#task-allowed"),
  endTitle = $("#end-title"),
  endMessage = $("#end-message");

const HELD: Record<HoldReason, string> = {
  human_input: "Paused: you used its tab",
  human_navigation: "Paused: you navigated its tab",
  help_requested: "Waiting for your help",
  browser_restart: "Paused: Firefox restarted",
};

let state: Status | undefined;
let shown = "";
let panel: Panel = "main";
/** The task the task and end panels show. */
let current: string | undefined;

function send(message: UiMessage): Promise<unknown> {
  return browser.runtime.sendMessage(message).then(refresh).catch(unavailable);
}
function element<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}
/** A Firefox Proton icon (icons/NAME.svg) in the current text colour. */
function icon(name: string, className = ""): HTMLElement {
  const node = element("span", ("icon " + className).trim());
  node.dataset.icon = name;
  return node;
}
function button(
  text: string,
  message: UiMessage,
  className: string,
  after?: () => void,
): HTMLElement {
  const node = element("button", "button " + className, text);
  node.type = "button";
  node.addEventListener("click", () => {
    void send(message);
    after?.();
  });
  return node;
}
/** A 32px menu row: icon, label, then an optional count and arrow. */
function row(
  lead: HTMLElement,
  text: string,
  options: {count?: string; arrow?: boolean; onClick?: () => void; className?: string} = {},
): HTMLElement {
  const className = ("menu-item " + (options.className ?? "")).trim();
  const node = element(options.onClick ? "button" : "div", className);
  if (options.onClick) {
    (node as HTMLButtonElement).type = "button";
    node.addEventListener("click", options.onClick);
  }
  const slot = element("span", "menu-icon");
  slot.append(lead);
  node.append(slot, element("span", "menu-text", text));
  if (options.count) node.append(element("span", "menu-count", options.count));
  if (options.arrow) node.append(icon("arrow-right", "menu-arrow"));
  return node;
}
function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? "" : "s"}`;
}
function kindOf(session: PopupSession, status: Status): Kind {
  if (session.help) return "help";
  return session.held || status.paused ? "paused" : "working";
}
function stateOf(session: PopupSession, status: Status): string {
  if (session.help) return `Asked for help: ${session.help.message}`;
  if (session.held) return HELD[session.holdReason ?? "human_input"];
  return status.paused ? "Paused with all tasks" : "Working";
}
function closeSoon(): void {
  setTimeout(() => window.close(), 100);
}
function go(next: Panel, task?: string): void {
  panel = next;
  if (task !== undefined) current = task;
  for (const name of PANELS) $(`#${name}-panel`).hidden = name !== panel;
  render();
}

function request(
  kind: string,
  lead: string,
  title: string,
  detail: (string | HTMLElement)[],
  ...buttons: HTMLElement[]
): HTMLElement {
  const node = element("div", "request " + kind);
  const text = element("p", "request-detail");
  text.append(...detail);
  const actions = element("div", "request-actions");
  actions.append(...buttons);
  node.append(row(icon(lead), title), text, actions);
  return node;
}

function renderMain(status: Status): void {
  profileLabel.textContent = status.profile.name;
  profileButton.title = `Rename this profile (used by --profile NAME)\nID ${status.profile.id}`;
  const [label, look] = !status.connected
    ? ["Not Connected", "off"]
    : status.paused
      ? ["All Tasks Paused", "paused"]
      : ["Connected", "working"];
  connection.textContent = label;
  connectionDot.className = "dot " + look;
  toggle.hidden = !status.connected;
  toggleIcon.dataset.icon = status.paused ? "play" : "pause";
  toggleLabel.textContent = status.paused ? "Resume All Tasks" : "Pause All Tasks";
  banner.hidden = status.connected;

  const requests: HTMLElement[] = [];
  for (const pending of status.pairing.pending)
    requests.push(
      request(
        "pairing",
        "key",
        `${pending.name} wants to connect`,
        ["Approve only if your terminal shows", element("span", "code", pending.code)],
        button("Deny", {type: "ui:pairing-decide", id: pending.id, approve: false}, ""),
        button(
          "Approve",
          {type: "ui:pairing-decide", id: pending.id, approve: true},
          "primary approve",
        ),
      ),
    );
  for (const session of status.sessions) {
    if (session.help)
      requests.push(
        request(
          "help",
          "help",
          `${session.name} asked for help`,
          [session.help.message],
          button("Show Tab", {type: "ui:show", session: session.name}, "", closeSoon),
          button("Hand Back", {type: "ui:handback", session: session.name}, "primary handback"),
        ),
      );
    if (session.borrow) {
      const {id, tabId, title} = session.borrow;
      const decide = (approve: boolean): UiMessage => ({
        type: "ui:borrow",
        session: session.name,
        id,
        approve,
      });
      requests.push(
        request(
          "borrow",
          "move-tab",
          `${session.name} wants to borrow a tab`,
          [`${title} (t${tabId})`],
          button("Deny", decide(false), ""),
          button("Allow", decide(true), "primary"),
        ),
      );
    }
  }
  attention.hidden = requests.length === 0;
  attentionList.replaceChildren(...requests);

  const items = status.sessions.map((session) =>
    row(element("span", "dot " + kindOf(session, status)), session.name, {
      count: plural(session.tabs, "tab"),
      arrow: true,
      onClick: () => go("task", session.name),
    }),
  );
  if (!items.length) items.push(element("p", "empty", "No tasks"));
  tasks.replaceChildren(...items);
}

function renderTask(status: Status): void {
  const session = status.sessions.find((item) => item.name === current);
  if (!session) {
    if (panel === "task" || panel === "end") go("main");
    return;
  }
  taskTitle.textContent = session.name;
  endTitle.textContent = session.name;
  taskIcon.className = "dot " + kindOf(session, status);
  taskState.textContent = stateOf(session, status);
  const rows: HTMLElement[] = [];
  if (session.tabs)
    rows.push(
      row(icon("open-in-new"), "Show Tab", {
        onClick: () => {
          void send({type: "ui:show", session: session.name});
          closeSoon();
        },
      }),
    );
  if (session.held)
    rows.push(
      row(icon("play"), "Hand Back to Agent", {
        onClick: () => void send({type: "ui:handback", session: session.name}),
      }),
    );
  else if (!status.paused)
    rows.push(
      row(icon("pause"), "Pause This Task", {
        onClick: () => void send({type: "ui:hold", session: session.name}),
      }),
    );
  rows.push(row(icon("close"), "End Task", {className: "destructive", onClick: () => go("end")}));
  taskActions.replaceChildren(...rows);
  const sites = session.hosts.map((host) => row(icon("globe"), host));
  if (!sites.length) sites.push(element("p", "empty", "No open pages"));
  taskSites.replaceChildren(...sites);
  taskAllowed.textContent = session.allowedDomains?.length
    ? "Allowed sites: " + session.allowedDomains.join(", ")
    : "";
  endMessage.textContent = session.tabs
    ? `This closes the ${plural(session.tabs, "tab")} it opened. Tabs you used or it borrowed stay open.`
    : "The agent can no longer act in this task.";
}

function renderSettings(status: Status): void {
  allowEval.checked = status.allowEval;
  allowClipboard.checked = status.allowClipboard;
  autoBorrow.checked = status.autoBorrow;
  requirePairing.checked = status.pairing.required;
  const items = status.pairing.clients.map((client) => {
    const item = element("div", "client");
    const revoke = element("button", "icon-button");
    revoke.type = "button";
    revoke.title = `Revoke ${client.name}`;
    revoke.append(icon("delete"));
    revoke.addEventListener("click", () => void send({type: "ui:pairing-revoke", id: client.id}));
    item.append(element("span", "menu-text", client.name), revoke);
    return item;
  });
  if (!items.length) items.push(element("p", "empty", "No paired clients"));
  clients.replaceChildren(...items);
}

function render(): void {
  if (!state) return;
  // Re-render only on change, so buttons keep focus and clicks between polls.
  const key = JSON.stringify([state, panel, current]);
  if (key === shown) return;
  shown = key;
  renderMain(state);
  renderTask(state);
  renderSettings(state);
}
/** Polls and action refreshes overlap; only the latest request's status is shown. */
let requested = 0;
async function refresh(): Promise<void> {
  const request = ++requested;
  const status = (await browser.runtime.sendMessage({
    type: "ui:status",
  } satisfies UiMessage)) as Status;
  if (request !== requested) return;
  state = status;
  render();
}
function unavailable(): void {
  connection.textContent = "Extension Unavailable";
  connectionDot.className = "dot off";
}

toggle.addEventListener("click", () => void send({type: "ui:pause", paused: !state?.paused}));
$("#open-settings").addEventListener("click", () => go("settings"));
for (const back of document.querySelectorAll<HTMLElement>(".back"))
  back.addEventListener("click", () => go(panel === "end" ? "task" : "main"));
$("#end-confirm").addEventListener("click", () => {
  if (current !== undefined) void send({type: "ui:end", session: current});
  go("main");
});
for (const [input, type] of [
  [allowEval, "ui:eval"],
  [allowClipboard, "ui:clipboard"],
  [autoBorrow, "ui:auto-borrow"],
] as const)
  input.addEventListener("change", () => void send({type, allowed: input.checked}));
requirePairing.addEventListener(
  "change",
  () => void send({type: "ui:pairing-required", required: requirePairing.checked}),
);
function editing(on: boolean): void {
  rename.hidden = !on;
  profileButton.hidden = on;
  if (on) {
    nameInput.value = state?.profile.name ?? "";
    nameInput.focus();
    nameInput.select();
  }
}
profileButton.addEventListener("click", () => editing(true));
$("#rename-cancel").addEventListener("click", () => editing(false));
rename.addEventListener("submit", (event) => {
  event.preventDefault();
  browser.runtime
    .sendMessage({type: "ui:rename", name: nameInput.value} satisfies UiMessage)
    .then(() => {
      editing(false);
      return refresh();
    })
    .catch(unavailable);
});
// One poll at a time: the next waits for the last status.
const poll = (): void =>
  void refresh()
    .catch(unavailable)
    .finally(() => setTimeout(poll, 500));
poll();
