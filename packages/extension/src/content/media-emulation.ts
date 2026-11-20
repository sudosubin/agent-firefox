import {rewriteQuery, type MediaFeatures} from "@extension/content/media-query";

/** Rewrites readable sheets' media lists (restored on clear); opaque sheets count as skipped. */
export class MediaEmulation {
  private original = new WeakMap<MediaList, string>();
  private touched = new Set<MediaList>();
  private features: MediaFeatures = {};
  private observer?: MutationObserver;
  private queued = false;
  report = {lists: 0, skipped: 0};

  constructor(private target: Document = document) {}
  apply(features: MediaFeatures): void {
    this.features = features;
    const active = Object.keys(features).length > 0;
    this.rewriteAll();
    if (active && !this.observer) {
      this.observer = new MutationObserver(() => this.schedule());
      this.observer.observe(this.target, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ["media"],
      });
      this.target.addEventListener("load", this.onLoad, true);
    } else if (!active && this.observer) {
      this.observer.disconnect();
      this.observer = undefined;
      this.target.removeEventListener("load", this.onLoad, true);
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
  private rewrite(list: MediaList | null | undefined): void {
    if (!list) return;
    if (!this.original.has(list)) this.original.set(list, list.mediaText);
    const next = rewriteQuery(this.original.get(list)!, this.features);
    if (list.mediaText !== next) list.mediaText = next;
    this.touched.add(list);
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
    const sheets = [...this.target.styleSheets, ...(this.target.adoptedStyleSheets || [])];
    for (const sheet of sheets) this.sheet(sheet as CSSStyleSheet);
  }
}
