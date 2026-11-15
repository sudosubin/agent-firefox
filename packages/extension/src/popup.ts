import type {PopupSession, PopupStatus as Status, UiMessage} from "@extension/runtime/ui";
type Panel = "main" | "task" | "end" | "settings";
const $ = <T extends HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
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
  const node = element(
    options.onClick ? "button" : "div",
    ("menu-item " + (options.className ?? "")).trim(),
  );
  if (node instanceof HTMLButtonElement) {
    node.type = "button";
    node.addEventListener("click", options.onClick!);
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
function closeSoon(): void {
  setTimeout(() => window.close(), 100);
}
function go(next: Panel, task?: string): void {
  panel = next;
  if (task !== undefined) current = task;
  for (const name of ["main", "task", "end", "settings"] as const)
    $(`#${name}-panel`).hidden = name !== panel;
  shown = "";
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

async function refresh(): Promise<void> {
  state = (await browser.runtime.sendMessage({type: "ui:status"} satisfies UiMessage)) as Status;
  render();
}
function unavailable(): void {
  connection.textContent = "Extension Unavailable";
  connectionDot.className = "dot off";
}

$("#open-settings").addEventListener("click", () => go("settings"));
for (const back of document.querySelectorAll<HTMLElement>(".back"))
  back.addEventListener("click", () => go(panel === "end" ? "task" : "main"));
for (const [input, type] of [
  [allowEval, "ui:eval"],
  [allowClipboard, "ui:clipboard"],
  [autoBorrow, "ui:auto-borrow"],
] as const)
  input.addEventListener("change", () => void send({type, allowed: input.checked}));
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
refresh().catch(unavailable);
setInterval(() => refresh().catch(unavailable), 500);
