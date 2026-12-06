import http from "node:http";
import type {AddressInfo} from "node:net";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {build} from "vite-plus/pack";
import {crossOrigin, parityFixture} from "@extension-tests/e2e/parity-fixture";

/** Bundles the real React fixture app once, on first request. */
let reactBundle: Promise<Buffer> | undefined;
function bundleReact(): Promise<Buffer> {
  reactBundle ??= (async () => {
    const outDir = await fs.mkdtemp(path.join(os.tmpdir(), "af-react-"));
    await build({
      config: false,
      entry: [path.join(path.dirname(fileURLToPath(import.meta.url)), "react-app.js")],
      outDir,
      dts: false,
      format: "iife",
      platform: "browser",
      outExtensions: () => ({js: ".js"}),
      outputOptions: {entryFileNames: "react-app.js"},
      define: {"process.env.NODE_ENV": JSON.stringify("development")},
      logLevel: "warn",
    });
    const code = await fs.readFile(path.join(outDir, "react-app.js"));
    await fs.rm(outDir, {recursive: true, force: true});
    return code;
  })();
  return reactBundle;
}

/** Input, dialog and console surfaces. */
const agentPage = `<h1>Agent features</h1>
<button id="dbl" ondblclick="out('dbl')">Double</button>
<style>#hover:hover{color:rgb(0,128,0)}</style><div id="hover" onmouseenter="out('hover')" style="padding:8px">Hover me</div>
<button id="fetch-status" onclick="fetch('/api?route=1').then(async r=>out(r.status+' '+await r.text()),()=>out('failed'))">Status</button>
<ul><li id="drag-a" draggable="true">Drag A</li><li id="drop" style="padding:12px;border:1px dashed">Drop here</li></ul>
<label>Keys <input id="keys"></label><label>Choice <select id="choice"><option>one</option><option>two</option></select></label>
<button id="confirm" onclick="out(confirm('Delete?')?'confirmed':'cancelled')">Delete</button>
<button id="prompt" onclick="out(prompt('Name?','fallback'))">Prompt</button>
<button id="log" onclick="console.log('clicked',{n:1});setTimeout(()=>{throw new Error('boom')})">Log</button>
<button id="fetch" onclick="fetch('/api?route=1').then(r=>r.text()).then(out,()=>out('failed'))">Fetch</button>
<button id="geo" onclick="navigator.geolocation.getCurrentPosition(p=>out(p.coords.latitude+','+p.coords.longitude),e=>out('geo-error'))">Where</button>
<p id="out">idle</p>
<style>#scheme{color:rgb(0,0,0)}@media (prefers-color-scheme: dark){#scheme{color:rgb(255,0,0)}}</style><p id="scheme">Scheme</p>
<style>#motion{color:rgb(0,0,0)}@media (prefers-reduced-motion: reduce){#motion{color:rgb(0,0,255)}}</style><p id="motion">Motion</p>
<button id="mm" onclick="out(String(matchMedia('(prefers-reduced-motion: reduce)').matches))">Motion query</button>
<script>function out(v){document.querySelector('#out').textContent=String(v)}
const drop=document.querySelector('#drop');drop.addEventListener('dragover',e=>e.preventDefault());
drop.addEventListener('drop',e=>{e.preventDefault();out('dropped:'+e.dataTransfer.getData('text/plain'))});
document.querySelector('#drag-a').addEventListener('dragstart',e=>e.dataTransfer.setData('text/plain','A'));
document.querySelector('#keys').addEventListener('keydown',e=>document.body.dataset.lastKey=e.key);</script>`;

/** A news-style page: `read` should return the story, not the navigation or footer. */
const articlePage = `<header><nav><a href="/">Home</a> <a href="/news">News</a> <a href="/sports">Sports</a> Site navigation</nav></header>
<article><h1>Harbor ferry returns</h1><p class="byline">By Dana Reyes</p>
${Array.from({length: 6}, (_, i) => `<p>The harbor ferry resumed its morning crossings today after a winter of repairs, paragraph ${i + 1}. Commuters lined up early on the east pier, and the operator said the refitted engines cut the crossing time by several minutes while running quieter than before.</p>`).join("\n")}
</article><aside>Related: Weather this week</aside><footer>Copyright footer text</footer>`;

const surfacePage = (origin: string) => `<main><h1>Surface main</h1><p>Readable article text.</p>
<button id="mbtn" style="width:120px;height:40px" onclick="out('mouse-click')">Mouse target</button>
<button id="tap" onpointerdown="document.body.dataset.pointer=event.pointerType" onclick="out('tap:'+document.body.dataset.pointer)">Tap target</button>
<input id="paste" aria-label="Paste here"><img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=" width="10" height="10">
<button id="change" onclick="this.textContent='Changed'">Change me</button>
<iframe id="sframe" title="Surface frame" src="${crossOrigin(origin)}/surface-frame" style="width:400px;height:80px"></iframe>
<p id="out">idle</p></main><div style="height:3000px"></div>
<script>function out(v){document.querySelector('#out').textContent=String(v)}
addEventListener('scroll',()=>document.body.dataset.scrolled=String(scrollY));
addEventListener('popstate',()=>out('popstate:'+location.pathname));</script>`;
const loginPage = `<form id="login" onsubmit="event.preventDefault();document.querySelector('#welcome').textContent='Welcome '+this.user.value+(this.pass.value==='s3cret'?' ok':' bad')"><label>User <input name="user" type="email"></label><label>Password <input name="pass" type="password"></label><button>Sign in</button></form><p id="welcome"></p>`;

const surfaceFramePage = `<button id="frame-button" onclick="document.querySelector('#frame-out').textContent='frame clicked'">Frame button</button><p id="frame-out"></p>`;
const framePage = `<label>Frame value <input id="frame-value"></label><button onclick="document.querySelector('#frame-result').textContent='Frame clicked'">Frame action</button><p id="frame-result"></p><label>Frame files <input type="file" id="frame-file"></label>`;
const nextPage = `<h1>Next page</h1><a href="/app">Return</a>`;
const statePage = `<h1>Container state</h1><a id="cookie-download" href="/cookie-file">Cookie echo</a><input id="state-value"><button id="save-state">Save state</button><p id="state-output"></p><p id="cookie-output"></p><script>function show(){document.querySelector('#state-output').textContent=localStorage.getItem('af-test')||'empty';document.querySelector('#cookie-output').textContent=document.cookie||'no-cookie'}show();document.querySelector('#save-state').onclick=()=>{let v=document.querySelector('#state-value').value;localStorage.setItem('af-test',v);document.cookie='af-test='+v+';path=/';show()};</script>`;
/** The default page (/app and any unrouted path): forms, uploads, downloads, network, frames. */
const automationPage = (
  origin: string,
) => `<h1>Automation fixture</h1><form id="form"><label>Query <input id="query" name="q" placeholder="Search query"></label><button id="submit">Submit query</button></form><p id="result">Ready</p>
     <label><input type="checkbox" id="agree">Agree</label><label>Color <select id="color"><option value="r">Red</option><option value="b">Blue</option></select></label>
     <input id="disabled" disabled><input id="readonly" readonly value="fixed"><input id="password" type="password" value="secret"><button class="duplicate">One</button><button class="duplicate">Two</button>
     <button id="replace" onclick="this.outerHTML='<button id=replace>Replacement</button>'">Replace me</button>
     <div style="position:relative;width:240px;height:40px"><button id="covered">Covered</button><div style="position:absolute;inset:0;background:#aaa;z-index:1">Overlay</div></div>
     <button id="semantic" aria-label="Semantic action" title="Special title" data-testid="semantic" onclick="document.querySelector('#result').textContent='Semantic clicked'">Nested <span>special text</span></button>
     <img alt="Test logo" title="Logo title" width="20" height="20" src="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='20' height='20'%3E%3C/svg%3E">
     <label>Upload files <input id="upload" type="file" multiple hidden></label><input id="single-upload" type="file"><input id="disabled-upload" type="file" disabled><fieldset disabled><input id="fieldset-upload" type="file"></fieldset><p id="upload-result"></p>
     <button id="replace-upload" onclick="document.querySelector('#single-upload').outerHTML='<input id=single-upload type=file>'">Replace file input</button>
     <a id="download" href="/file">Download bytes</a><a id="cross-download" href="${crossOrigin(origin)}/file">Cross origin bytes</a>
     <button id="request" onclick="fetch('/api?token=network-secret&plain=ok&seq='+Date.now()).then(r=>r.json()).then(()=>document.querySelector('#network-result').textContent='Network OK')">Request API</button><p id="network-result"></p>
     <table id="data"><thead><tr><th>Name</th><th>Value</th></tr></thead><tbody><tr><td>Alpha</td><td>1</td></tr><tr><td>Beta</td><td>=2+2</td></tr></tbody></table><ul id="items"><li>First</li><li>Second</li></ul>
     <a id="next" href="/next">Next</a><div id="shadow-host"></div><div id="slot-host"><button>Slotted action</button></div><div style="display:contents"><button>Contents action</button></div><iframe title="Cross origin" src="${crossOrigin(origin)}/frame" style="width:500px;height:100px"></iframe>
     <div style="height:1600px">Long page</div><p>Bottom marker</p>
     <script>document.querySelector('#form').onsubmit=e=>{e.preventDefault();document.querySelector('#result').textContent='Submitted: '+document.querySelector('#query').value};
     document.querySelector('#query').addEventListener('input',e=>document.body.setAttribute('data-last-input-trusted',String(e.isTrusted)));
     document.querySelector('#query').addEventListener('blur',()=>document.body.setAttribute('data-blurred','yes'));
     document.querySelector('#upload').addEventListener('change',async e=>{const files=await Promise.all([...e.target.files].map(async f=>({name:f.name,size:f.size,sha:[...new Uint8Array(await crypto.subtle.digest('SHA-256',await f.arrayBuffer()))].map(x=>x.toString(16).padStart(2,'0')).join('')})));document.querySelector('#upload-result').textContent=JSON.stringify(files)});
     const shadow=document.querySelector('#shadow-host').attachShadow({mode:'closed'});shadow.innerHTML='<label>Closed shadow value <input></label><button>Shadow action</button>';shadow.querySelector('button').onclick=function(){this.textContent='Shadow clicked'};document.querySelector('#slot-host').attachShadow({mode:'open'}).innerHTML='<slot></slot>';
     setTimeout(()=>{const p=document.createElement('p');p.id='delayed';p.textContent='Delayed ready';document.body.append(p)},300);</script>`;

/** The HTML body for `url`: exact routes first, then prefix routes, else the automation page. */
function pageBody(url: string, origin: string): string {
  const exact: Record<string, string> = {
    "/login": loginPage,
    "/article": articlePage,
    "/frame": framePage,
    "/next": nextPage,
    "/state": statePage,
  };
  if (Object.hasOwn(exact, url)) return exact[url]!;
  // Ordered: /surface-frame also starts with /surface.
  const prefixed: [string, () => string][] = [
    ["/surface-frame", () => surfaceFramePage],
    ["/surface", () => surfacePage(origin)],
    ["/parity", () => parityFixture(origin, url)],
    ["/agent", () => agentPage],
  ];
  return prefixed.find(([prefix]) => url.startsWith(prefix))?.[1]() ?? automationPage(origin);
}

export function createFixture() {
  let origin = "";
  const fileBytes = Buffer.alloc(190019, 0xab);
  let fileGets = 0;
  const server = http.createServer((request, response) => {
    if (request.url === "/favicon.ico") {
      response.writeHead(204).end();
      return;
    }
    if (request.url?.startsWith("/api?")) {
      response.writeHead(201, {"content-type": "application/json"}).end('{"ok":true}');
      return;
    }
    if (request.url === "/react-app.js") {
      bundleReact().then(
        (code) => response.writeHead(200, {"content-type": "text/javascript"}).end(code),
        (error) => response.writeHead(500).end(String(error)),
      );
      return;
    }
    if (request.url?.startsWith("/react")) {
      response
        .writeHead(200, {"content-type": "text/html"})
        .end(
          "<!doctype html><title>React</title><div id='root'></div><script src='/react-app.js'></script>",
        );
      return;
    }
    if (request.url === "/webmcp") {
      // Feature-detects WebMCP after load, as apps do once their bundle runs.
      response.writeHead(200, {"content-type": "text/html"})
        .end(`<!doctype html><title>WebMCP</title><p>Tools</p><script>
addEventListener("load", () => {
  const mc = navigator.modelContext;
  document.body.dataset.webmcp = mc ? "yes" : "no";
  if (!mc) return;
  mc.registerTool({name: "add", description: "Add two numbers",
    inputSchema: {type: "object", properties: {a: {type: "number"}, b: {type: "number"}}, required: ["a", "b"]},
    async execute({a, b}) { document.body.dataset.sum = String(a + b); return {content: [{type: "text", text: String(a + b)}]}; }});
  mc.registerTool({name: "slow", description: "Answers after a while",
    execute: (_input, client) => new Promise((resolve) => {
      client.signal.addEventListener("abort", () => { document.body.dataset.aborted = "yes"; });
      setTimeout(() => resolve({content: [{type: "text", text: "late"}]}), 1500);
    })});
});
</script>`);
      return;
    }
    if (request.url === "/basic") {
      const ok =
        request.headers.authorization === "Basic " + Buffer.from("agent:s3cret").toString("base64");
      response
        .writeHead(ok ? 200 : 401, {
          "content-type": "text/html",
          ...(ok ? {} : {"www-authenticate": 'Basic realm="fixture"'}),
        })
        .end(ok ? "<!doctype html><title>Basic</title><p id='auth'>authorized</p>" : "denied");
      return;
    }
    if (request.url === "/echo-headers") {
      response
        .writeHead(200, {"content-type": "text/html"})
        .end(
          "<!doctype html><title>Echo</title><pre id='headers'>" +
            JSON.stringify(request.headers) +
            "</pre>",
        );
      return;
    }
    if (request.url === "/file") {
      fileGets++;
      response.writeHead(200, {"content-type": "application/octet-stream"}).end(fileBytes);
      return;
    }
    if (request.url === "/cookie-file") {
      response
        .writeHead(200, {"content-type": "text/plain"})
        .end(request.headers.cookie || "no-cookie");
      return;
    }
    if (request.url === "/large") {
      response.setHeader("content-type", "text/html");
      response.end("<!doctype html><pre id='large'>" + "x".repeat(270000) + "</pre>");
      return;
    }
    response.setHeader("content-type", "text/html; charset=utf-8");
    const body = pageBody(request.url ?? "/", origin);
    response.end(
      `<!doctype html><html><head><title>${request.url === "/next" ? "Next" : "Fixture"}</title><style>body{font:16px sans-serif;padding:20px}input,button,select{margin:6px;padding:6px}#shadow-host{display:block;padding:8px}</style></head><body>${body}</body></html>`,
    );
  });

  return {
    bytes: fileBytes,
    get requests() {
      return fileGets;
    },
    async start(): Promise<string> {
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return origin;
    },
    async close(): Promise<void> {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
