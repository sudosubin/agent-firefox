import {until} from "@extension-tests/e2e/driver";
import {BROWSER, FIND, type Context} from "@extension-tests/e2e/context";

/** A human closing and reopening a task tab gives the task the new tab ID. */
async function verifyReopen(context: Context): Promise<void> {
  const {as, origin, driver, log} = context;
  const page = as("reopen");
  const reopenURL = origin + "/agent?reopen";
  const reopened = await page(["tab", "new", reopenURL, "--label", "again"]);
  await driver.chrome(FIND + "w.gBrowser.removeTab(t);", [reopenURL]);
  await until(
    () => page(["tab", "list", "--filter", "reopen"]),
    (value) => value.tabs.length === 0,
  );
  await driver.chrome(
    BROWSER +
      "const {SessionStore}=ChromeUtils.importESModule('moz-src:///browser/components/sessionstore/SessionStore.sys.mjs');SessionStore.undoCloseTab(w,0);",
  );
  const back = await until(
    () => page(["session"]),
    (value) => value.tabs.some((t: any) => t.label === "again"),
  );
  const record = back.tabs.find((t: any) => t.label === "again");
  assert.notEqual(record.nativeTabId, reopened.nativeTabId);
  assert.equal(record.touched, true);
  assert.equal((await page(["--tab", "again", "get", "url"])).value, reopenURL);
  await page(["close"]);
  log("a reopened task tab is rebound to its new ID by its stamped key");
}

