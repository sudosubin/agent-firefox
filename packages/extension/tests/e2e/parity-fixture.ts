/** The fixture on another origin (localhost instead of 127.0.0.1): cross-origin frames and links. */
export const crossOrigin = (origin: string) => origin.replace("127.0.0.1", "localhost");
export function parityFixture(origin: string, url: string): string {
  if (url.startsWith("/parity-frame"))
    return `<button id="frame-target" style="margin:10px;width:160px;height:36px">${url.includes("rotated") ? "Rotated frame" : "Frame crop"}</button><button style="position:absolute;top:1200px">Offscreen frame</button>`;
  return `<main><h1>Parity fixture</h1>
  <span id="hidden-name" hidden aria-label="Hidden   accessible name">Ignored fallback</span><input id="named" aria-labelledby="hidden-name">
  <button id="image-name"><img alt="Save icon"> Document<span hidden>excluded</span></button>
  <div id="switch" role="unknown switch" tabindex="0" aria-checked="false" onclick="this.setAttribute('aria-checked',String(this.getAttribute('aria-checked')!=='true'))" style="width:220px;height:32px;border:2px solid blue">Power switch</div>
  <div id="mixed" role="checkbox" tabindex="0" aria-checked="mixed" onclick="this.setAttribute('aria-checked','true')">Mixed checkbox</div>
  <label id="decorated-label" for="decorated"><span>Decorated native</span></label><input id="decorated" type="checkbox" hidden>
  <label id="disabled-label" for="disabled-native">Disabled native</label><input id="disabled-native" type="checkbox" disabled hidden>
  <div aria-disabled="true"><button id="inherited-disabled">Inherited disabled</button></div>
  <div aria-hidden="true"><button id="semantic-hidden">Semantic hidden</button></div>
  <select id="choice"><option value="initial">Initial</option><option value="spaced"> Spaced&nbsp; label </option><optgroup label="Unavailable" disabled><option value="forbidden">Forbidden</option></optgroup></select>
  <label>Edit input<input id="edit" value="abcdef"></label><button id="select-input">Select input range</button>
  <div id="rich" contenteditable="true" aria-label="Rich editor" style="border:1px solid;width:300px;min-height:32px"><strong id="strong">abc</strong><em>def</em></div><button id="select-rich">Select rich range</button>
  <input id="cancel" value="original"><input id="revert" value="original"><input id="replace-edit" value="original"><input id="move-edit" value="abcdef">
  <button id="delta-change">Original delta name</button><button id="delta-add">Add delta</button><button id="delta-remove">Remove delta</button><div id="delta-items"></div>
  <iframe title="Frame capture" src="${crossOrigin(origin)}/parity-frame" style="display:block;border:6px solid green;padding:4px;width:480px;height:110px;transform:scale(.85);transform-origin:top left"></iframe>
  <iframe title="Rotated frame" src="${crossOrigin(origin)}/parity-frame?rotated" style="display:block;width:400px;height:110px;transform:rotate(5deg)"></iframe>
  <div style="height:1000px"></div><button id="below">Below viewport</button></main>
  <script>const $=id=>document.getElementById(id);
  $('select-input').onclick=()=>{$('edit').focus();$('edit').setSelectionRange(2,4)};
  $('select-rich').onclick=()=>{$('rich').focus();const r=document.createRange();r.setStart($('strong').firstChild,1);r.setEnd($('strong').firstChild,2);const s=getSelection();s.removeAllRanges();s.addRange(r)};
  $('edit').oninput=e=>{document.body.dataset.inputTrusted=String(e.isTrusted);document.body.dataset.caret=String(e.target.selectionStart)};
  $('cancel').onbeforeinput=e=>e.preventDefault();
  let reverted=0;$('revert').oninput=e=>{e.target.value='original';document.body.dataset.reverted=String(++reverted)};
  $('replace-edit').onbeforeinput=e=>{e.target.outerHTML='<input id="replace-edit" value="replacement">'};
  $('move-edit').onbeforeinput=e=>{const p=e.target.selectionStart===0?e.target.value.length:0;e.target.setSelectionRange(p,p)};
  $('delta-change').onclick=e=>e.target.textContent='Updated delta name';
  $('delta-add').onclick=()=>{$('delta-items').innerHTML='<button id="added">Added delta item</button>'};
  $('delta-remove').onclick=()=>$('added')?.remove();
  </script>`;
}
