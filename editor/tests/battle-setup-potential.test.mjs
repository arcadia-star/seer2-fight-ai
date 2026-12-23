import assert from 'node:assert/strict';
import fs from 'node:fs';
import { JSDOM } from 'jsdom';
import { initFightWasm } from '../../battle-engine/src/wasm-engine.js';
const base=new URL('../../',import.meta.url);
await initFightWasm(fs.readFileSync(new URL('battle-engine/wasm/seer2_fight_wasm.wasm',base)));
const html=fs.readFileSync(new URL('battle-engine/client/index.html',base),'utf8');
globalThis.fetch=async url=>{const p=new URL(url,'http://localhost/').pathname;if(!p.startsWith('/data/'))throw new Error('unexpected fetch: '+p);return new Response(fs.readFileSync(new URL('editor/client'+p,base)),{headers:{'Content-Type':'application/json'}});};
async function setup(storage,rev){
 const dom=new JSDOM(html,{url:'http://localhost:5197/',pretendToBeVisual:true});
 globalThis.window=dom.window;globalThis.document=dom.window.document;globalThis.localStorage=dom.window.localStorage;
 if(storage) localStorage.setItem('seer2-battle-setup-v2',storage);
 await import(new URL('battle-engine/client/app.js?test='+rev,base));
 for(let i=0;i<100;i++){if(document.querySelector('[data-pet-field=potential]'))return dom;await new Promise(r=>setTimeout(r,25));}
 throw new Error('UI failed to render: '+document.getElementById('app').textContent);
}
let dom=await setup(null,1);
const value=()=>document.querySelector('[data-pet-field=potential]').value;
assert.equal(value(),'0');
assert.equal(document.querySelector('[data-iv-num=hp]').value,'120');
function edit(n){const el=document.querySelector('[data-pet-field=potential]');el.value=String(n);el.dispatchEvent(new window.Event('change',{bubbles:true}));}
edit(17);assert.equal(value(),'17');let stored=localStorage.getItem('seer2-battle-setup-v2');assert.equal(JSON.parse(stored).setupTeams[0][0].potential,17);assert.equal(JSON.parse(stored).setupTeams[0][0].iv.hp,120);
dom.window.close();dom=await setup(stored,2);assert.equal(value(),'17');edit(50);assert.equal(value(),'31');assert.equal(document.querySelector('[data-iv-num=hp]').value,'120');dom.window.close();
console.log('✓ Actual setup app module in jsdom: input absent 0, edit and storage reload, clamp 50→31, independent six-IV existing.');
