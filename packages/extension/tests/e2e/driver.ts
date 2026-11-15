import fs from "node:fs/promises";
import fsSync from "node:fs";
import path from "node:path";
import net from "node:net";
import assert from "node:assert/strict";
import {spawn} from "node:child_process";

export const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until<T>(
  probe: () => Promise<T>,
  condition: (value: T) => boolean,
  timeout = 15000,
): Promise<T> {
  let last: unknown;
  const deadline = Date.now() + timeout;
  do {
    try {
      const result = await probe();
      if (condition(result)) return result;
      last = result;
    } catch (cause) {
      last = cause;
    }
    await pause(100);
  } while (Date.now() < deadline);
  throw new Error("Condition timed out: " + String(last));
}
interface DriverOptions {
  root: string;
  env: NodeJS.ProcessEnv;
  firefox: string;
  driverBinary: string;
  originalProcesses: number[];
  prepareProfile?: (profile: string) => Promise<void>;
}
/** The W3C WebDriver key of an element reference. */
const ELEMENT = "element-6066-11e4-a52e-4f735466cecf";
async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as net.AddressInfo).port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}
export class Driver {
  base = "";
  id = "";
  pid = 0;
  browserProfile = "";
  child?: ReturnType<typeof spawn>;
  constructor(
    public label: string,
    private options: DriverOptions,
  ) {}
  async api(endpoint: string, method = "GET", body?: unknown): Promise<any> {
    const response = await fetch(this.base + endpoint, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: {"content-type": "application/json"},
      signal: AbortSignal.timeout(45000),
    });
    const data = (await response.json()) as {value: any};
    if (!response.ok || data.value?.error)
      throw new Error("WebDriver " + endpoint + ": " + JSON.stringify(data));
    return data.value;
  }
  command(endpoint: string, method = "GET", body?: unknown) {
    return this.api(`/session/${this.id}/${endpoint}`, method, body);
  }
  async page(url: string): Promise<void> {
    await this.command("url", "POST", {url});
  }
  async extensionUI(url: string): Promise<void> {
    // Only the isolated test instance uses privileged access to its extension UI.
    await this.chrome(
      "const w=Services.wm.getMostRecentWindow('navigator:browser');w.gBrowser.selectedTab=w.gBrowser.addTab(arguments[0],{triggeringPrincipal:Services.scriptSecurityManager.getSystemPrincipal()});",
      [url],
    );
    for (const handle of await this.command("window/handles")) {
      await this.command("window", "POST", {handle});
      if ((await this.command("url")) === url) return;
    }
    throw new Error("Extension popup did not open");
  }
  /** Runs `script` in the chrome context, where WebDriver plays the human on browser UI. */
  async chrome<T = any>(script: string, args: unknown[] = []): Promise<T> {
    await this.command("moz/context", "POST", {context: "chrome"});
    try {
      return await this.command("execute/sync", "POST", {script, args});
    } finally {
      await this.command("moz/context", "POST", {context: "content"});
    }
  }
  async element(selector: string, using = "css selector"): Promise<string> {
    const data = await this.command("element", "POST", {using, value: selector});
    return data[ELEMENT];
  }
  /** Waits until `selector` matches (e.g. a control the popup renders late); returns its element id. */
  async waitFor(selector: string, using = "css selector"): Promise<string> {
    const found = await until(
      async () =>
        (await this.command("elements", "POST", {using, value: selector}))[0] as Record<
          string,
          string
        >,
      Boolean,
    );
    return found[ELEMENT];
  }
  async click(selector: string, using = "css selector"): Promise<void> {
    await this.command(`element/${await this.element(selector, using)}/click`, "POST", {});
  }
  async stop(): Promise<void> {
    if (this.id) {
      try {
        await this.api("/session/" + this.id, "DELETE");
      } catch {}
      this.id = "";
    }
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    child.kill("SIGTERM");
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 3000);
      child.once("exit", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
