import {rewriteQuery, type MediaFeatures} from "@extension/content/media-query";

/** Rewrites readable sheets' media lists (restored on clear); opaque sheets count as skipped. */
export class MediaEmulation {
  private original = new WeakMap<MediaList, string>();
  /** Lists rewritten away from their original text, which clearing restores. */
  private touched = new Set<MediaList>();
  private features: MediaFeatures = {};
  private applied = "{}";
  private observer?: MutationObserver;
  private queued = false;
  report = {lists: 0, skipped: 0};

  apply(features: MediaFeatures): void {
    // Hook syncs repeat on every navigation commit; the same features need no new walk.
    const applied = JSON.stringify(features);
    if (applied === this.applied) return;
    this.applied = applied;
    this.features = features;
    const active = Object.keys(features).length > 0;
    if (active) this.rewriteAll();
    else this.restore();
    if (active && !this.observer) {
      this.observer = new MutationObserver(() => this.schedule());
      this.observer.observe(document, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["media"],
      });
      document.addEventListener("load", this.onLoad, true);
    } else if (!active && this.observer) {
      this.observer.disconnect();
      this.observer = undefined;
      document.removeEventListener("load", this.onLoad, true);
    }
  }
  private onLoad = (event: Event) => {
    if ((event.target as Element)?.localName === "link") this.schedule();
  };
  private schedule(): void {
    if (this.queued) return;
    this.queued = true;
    setTimeout(() => {
      this.queued = false;
      this.rewriteAll();
    }, 0);
  }
  private restore(): void {
    for (const list of this.touched) list.mediaText = this.original.get(list)!;
    this.touched.clear();
    this.report = {lists: 0, skipped: 0};
  }
  private rewrite(list: MediaList): void {
    if (!this.original.has(list)) this.original.set(list, list.mediaText);
    const original = this.original.get(list)!;
    const next = rewriteQuery(original, this.features);
    if (list.mediaText !== next) list.mediaText = next;
    if (next !== original) this.touched.add(list);
    this.report.lists++;
  }
  private walk(rules: CSSRuleList): void {
    for (const rule of rules) {
      if (rule instanceof CSSImportRule) {
        this.rewrite(rule.media);
        if (rule.styleSheet) this.sheet(rule.styleSheet);
      } else if (rule instanceof CSSMediaRule) {
        this.rewrite(rule.media);
        this.walk(rule.cssRules);
      } else if ("cssRules" in rule) this.walk((rule as CSSGroupingRule).cssRules);
    }
  }
  private sheet(sheet: CSSStyleSheet): void {
    this.rewrite(sheet.media);
    try {
      this.walk(sheet.cssRules);
    } catch {
      this.report.skipped++;
    }
  }
  private rewriteAll(): void {
    this.report = {lists: 0, skipped: 0};
    for (const sheet of [...document.styleSheets, ...document.adoptedStyleSheets])
      this.sheet(sheet);
  }
}
