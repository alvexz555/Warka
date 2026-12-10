import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const source=readFileSync(new URL('../warka-buffer-compose.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-intent.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit-lock.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit.js',import.meta.url),'utf8')+'\n'+readFileSync(new URL('../warka-buffer-submit-ui.js',import.meta.url),'utf8');
class Element{
  constructor(id=''){this.id=id;this.children=[];this.listeners={};this.textContent='';this.value=id==='buffer-compose-mode'?'addToQueue':id==='buffer-compose-scheduling'?'automatic':'';this.disabled=false;this._checked=false;this.style={};}
  get checked(){return this._checked;}
  set checked(value){const changed=this._checked!==!!value;this._checked=!!value;if(changed&&this._checked&&this.listeners.change)for(const fn of this.listeners.change)fn({target:this,isTrusted:true});}
  addEventListener(name,fn){(this.listeners[name]||=[]).push(fn);}
  replaceChildren(...children){this.children=children;if(this.id==='buffer-compose-channel')this.value='';}
  appendChild(child){this.children.push(child);return child;}
}
const channels={channels:[{id:'ch-1',name:'Main',displayName:'Main',service:'twitter',type:'profile',hasActiveMemberDevice:true,organizationId:'org-1'}]};
function createLockManager(){let held=false;return {request(name,options,callback){if(held)return Promise.resolve(callback(null));held=true;return Promise.resolve().then(()=>callback({name})).finally(()=>{held=false;});}};}
const sharedLocks=createLockManager();
function page(storage,request){
  const ids=['buffer-compose-status','buffer-compose-load-channels','buffer-compose-channel','buffer-compose-text','buffer-compose-mode','buffer-compose-scheduling','buffer-compose-datetime','buffer-compose-datetime-wrap','buffer-compose-timezone','buffer-compose-delivery-note','buffer-compose-confirm','buffer-compose-submit'];
  const elements=Object.fromEntries(ids.map(id=>[id,new Element(id)]));const calls=[];let idCounter=0;
  const context=vm.createContext({document:{getElementById:id=>elements[id]||null,createElement:()=>new Element()},Date,Intl,Number,String,Array,Object,RegExp,JSON,Promise,Error,AbortController,
    localStorage:storage,navigator:{locks:sharedLocks},crypto:{randomUUID:()=>`unique-client-intent-${++idCounter}`},setTimeout:()=>1,clearTimeout(){},bufferConnectionState:'connected',
    bufferRequest:async(path,options)=>{calls.push({path,options});if(path==='/api/buffer/channels')return channels;return request(path,options);},setBufferState(){},updateBufferControls(){}});
  vm.runInContext(source+'\nglobalThis.submit=submitBufferCompose;globalThis.load=loadBufferChannels;',context);
  return {elements,calls,context};
}
function storage(){const values=new Map();return {getItem:k=>values.get(k)||null,setItem:(k,v)=>values.set(k,String(v)),removeItem:k=>values.delete(k)};}

 test('client sends a unique header and persists an uncertain intent to block reload resends',async()=>{
  const saved=storage();
  const first=page(saved,async()=>{const e=new Error('socket lost');throw e;});
  await first.context.load();
  first.elements['buffer-compose-channel'].value='0';first.elements['buffer-compose-text'].value='hello';first.elements['buffer-compose-confirm'].checked=true;
  const result=await first.context.submit();
  assert.equal(result.uncertain,true);
  const post=first.calls.find(c=>c.path==='/api/buffer/posts');
  const key=post.options.headers['Idempotency-Key'];
  assert.equal(typeof key,'string');assert.ok(key.length>=16);
  const sentPayload=JSON.parse(post.options.body);
  assert.equal(sentPayload.confirmed,true,'the request must carry the explicit confirmation signal');
  const persistedIntent=JSON.parse(saved.getItem('warka-buffer-uncertain-intent-v1'));
  assert.equal(persistedIntent.intentId,key);
  assert.equal(Object.hasOwn(persistedIntent,'confirmed'),false,'confirmation must not be persisted for reuse');
  assert.equal(saved.getItem('warka-buffer-uncertain-intent-v1').includes(key),true);
  const reloaded=page(saved,async()=>({post:{id:'should-not-send',text:'hello',dueAt:null}}));
  assert.equal(reloaded.elements['buffer-compose-submit'].disabled,true);
  const blocked=await reloaded.context.submit();
  assert.equal(blocked.uncertain,true);
  assert.equal(reloaded.calls.filter(c=>c.path==='/api/buffer/posts').length,0);
 });
