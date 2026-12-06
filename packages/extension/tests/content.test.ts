/** Content-script units: DOM control, keyboard chords, media queries. */
import {test} from "vite-plus/test";
import assert from "node:assert/strict";
import {DomControl, asAgent, changesPage} from "@extension/content/control";
import {characterChord, parseChord} from "@extension/content/keyboard";
import {rewriteQuery} from "@extension/content/media-query";
import {throwsCode} from "@extension-tests/helpers";
import {encodedSize, utf8Prefix} from "@extension/protocol/index";

test("DOM control generations cannot be revived by a later grant", () => {
  const control = new DomControl(),
    generation = control.capture();
  control.revoke();
  throwsCode(() => control.capture(), "human_intervention");
  control.grant();
  throwsCode(() => control.assert(generation), "human_intervention");
  control.assert(control.capture());
});

test("trusted default-action events are suppressed only inside an agent click", () => {
  const control = new DomControl(),
    event = {isTrusted: true};
  assert(control.isHuman(event));
  assert.throws(() =>
    control.click({
      click: () => {
        assert(!control.isHuman(event));
        throw new Error("page handler");
      },
    }),
  );
  assert(control.isHuman(event));
  assert(!control.isHuman({isTrusted: false}));
});

test("trusted editor input stays agent input only while the agent edits", () => {
  const control = new DomControl(),
    event = {isTrusted: true};
  assert.equal(
    asAgent(() => asAgent(() => control.isHuman(event))),
    false,
  );
  assert(control.isHuman(event));
});

test("looking around is not human intervention, editing and acting on controls are", () => {
  const page = {closest: () => null},
    control = {closest: () => ({})};
  const key = (key: string, target: unknown, extra = {}) =>
    changesPage({type: "keydown", key, target: target as EventTarget, ...extra});
  const click = (target: unknown) =>
    changesPage({type: "pointerdown", target: target as EventTarget});
  for (const reading of ["ArrowDown", "PageDown", "End", "Home", " ", "Shift", "Meta", "Tab"])
    assert(!key(reading, page), reading);
  assert(!key("c", page, {metaKey: true}) && !key("F", page, {ctrlKey: true}));
  assert(!click(page) && !click(null));
  // The same keys act on a focused control, and typing or unknown input always counts.
  for (const acting of ["ArrowDown", " "]) assert(key(acting, control), acting);
  for (const typing of ["x", "Enter", "Backspace", "Delete", "Escape"]) assert(key(typing, page));
  assert(key("v", page, {metaKey: true}) && key("x", page, {ctrlKey: true}));
  assert(click(control));
  assert(click({closest: () => null, composedPath: () => []}) === false);
  assert(
    changesPage({
      type: "pointerdown",
      target: page as unknown as EventTarget,
      composedPath: () => [control as unknown as EventTarget],
    }),
  );
  assert(changesPage({type: "input", target: page as unknown as EventTarget}));
});

test("media query rewriting forces emulated reduced motion only", () => {
  const rm = {"prefers-reduced-motion": "reduce"};
  assert.equal(rewriteQuery("(prefers-reduced-motion: reduce)", rm), "(min-width: 0px)");
  assert.equal(rewriteQuery("(prefers-reduced-motion:no-preference)", rm), "(max-width: 0px)");
  assert.equal(rewriteQuery("not (prefers-reduced-motion)", rm), "not (min-width: 0px)");
  assert.equal(
    rewriteQuery("screen and (prefers-reduced-motion: reduce) and (min-width: 600px)", rm),
    "screen and (min-width: 0px) and (min-width: 600px)",
  );
  assert.equal(rewriteQuery("(prefers-color-scheme: dark)", rm), "(prefers-color-scheme: dark)");
  assert.equal(rewriteQuery("print", {}), "print");
});

test("key chords parse modifiers, aliases and single characters, rejecting unknown keys", () => {
  assert.deepEqual(parseChord("Control+Shift+a"), {
    key: "a",
    code: "KeyA",
    keyCode: 65,
    ctrlKey: true,
    shiftKey: true,
    altKey: false,
    metaKey: false,
    printable: false,
  });
  assert.equal(parseChord("Esc").key, "Escape");
  assert.equal(parseChord("Space").code, "Space");
  assert.equal(parseChord("Control++").key, "+");
  assert.equal(parseChord("F12").keyCode, 123);
  assert(parseChord("한").printable);
  assert(parseChord("👍🏽").printable);
  assert(!parseChord("Meta+v").printable);
  throwsCode(() => parseChord("NotAKey"), "unsupported_key");
  throwsCode(() => parseChord("Hyper+a"), "unsupported_key");
  // Typed text is literal: no aliases or modifiers.
  assert.equal(characterChord("+").key, "+");
  assert(characterChord("+").printable);
  assert.equal(characterChord("\n").key, "Enter");
});

test("read output is cut by UTF-8 bytes on a character boundary", () => {
  for (const unit of ["a", "é", "한", "👍"]) {
    const kept = utf8Prefix(unit.repeat(1000), 1001);
    assert(encodedSize(kept) <= 1001, unit);
    assert(encodedSize(kept) > 1001 - 4, unit);
    assert.equal(kept, unit.repeat(kept.length / unit.length), unit);
  }
  assert.equal(utf8Prefix("short", 10), "short");
});
