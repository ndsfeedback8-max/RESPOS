/* cloud.js (v3) - connects the till (POS) and the Back Office through Firebase, and owns the till's first page:
   Register (email, business name, password) / Sign in. Once the till is linked to the business, staff only need a passcode.
   Staff users (name, passcode hash, role) are created in the Back Office and sync to every till.
   POS -> Back Office : every sale (cloud/{uid}/orders) and ALL POS data, one document per
                        collection in cloud/{uid}/db (items, cats, rc, tables, raws, grns, custs, staff, loy, cash, ...)
   Back Office -> POS : products (add / edit / delete), categories, shop settings (rc), tables and staff users.
   Passcodes are only ever stored as one-way hashes. Needs cloud-config.js (window.FB_CONFIG). */
(function(){
"use strict";
const CFG=window.FB_CONFIG;
if(!CFG||!CFG.apiKey){console.info("[cloud] FB_CONFIG is empty - running offline");return}
if(location.hash==="#menu")return;                       /* customer menu page: no staff sign-in */

const TWO_WAY=["items","cats","rc","tables","staff"];  /* the Back Office may change these */
const SKIP=["items","holds"];                          /* items handled separately; held bills stay on the till */
const MAX=650000;                                      /* Firestore doc limit is 1 MB */
const LS=(k,v)=>{try{if(v===undefined)return localStorage.getItem(k);localStorage.setItem(k,v)}catch(e){return null}};
const J=k=>{try{return JSON.parse(LS(k)||"{}")}catch(e){return {}}};
const devId=LS("cloud-devid")||(()=>{const v=Math.random().toString(36).slice(2,8);LS("cloud-devid",v);return v})();
const devName=()=>LS("cloud-dev")||"Till 1";
const rnd=()=>Math.random().toString(36).slice(2,10);
let synced=J("cloud-sync"),lastTs=J("cloud-ts"),known=new Set(Object.keys(J("cloud-known")));
const hash=s=>{let h=5381;for(let i=0;i<s.length;i++)h=((h<<5)+h+s.charCodeAt(i))|0;return s.length+":"+h};
const key=o=>devId+"_"+o.no+"_"+(o.ts||0);
const saveMeta=()=>{LS("cloud-sync",JSON.stringify(synced));LS("cloud-ts",JSON.stringify(lastTs));LS("cloud-known",JSON.stringify(Object.fromEntries([...known].map(k=>[k,1]))))};

let fs,auth,ref,user=null,busy=false,lastDocs={},unsub=[],gotSnap=false,remote={},pending=null,pendingNew=null,curUid=null;

/* ---------- load Firebase (local lib/ copy first, Google CDN as fallback) ---------- */
function load(src){return new Promise((ok,no)=>{const s=document.createElement("script");s.src=src;s.onload=ok;s.onerror=no;document.head.appendChild(s)})}
async function ensureFirebase(){
 const b="https://www.gstatic.com/firebasejs/10.12.2/";
 if(!window.firebase)await load(b+"firebase-app-compat.js");
 if(!firebase.auth)await load(b+"firebase-auth-compat.js");
 if(!firebase.firestore)await load(b+"firebase-firestore-compat.js")}

/* ---------- status chip + sign-in dialog ---------- */
const css=document.createElement("style");
css.textContent="#cloudChip{position:fixed;left:10px;bottom:10px;z-index:60;font:600 11px system-ui,sans-serif;padding:6px 10px;border-radius:999px;border:0;cursor:pointer;background:#1d2b29;color:#fff;opacity:.85}#cloudChip.ok{background:#0b7a6c}#cloudChip.bad{background:#d9463f}#cloudDlg{border:0;border-radius:14px;padding:20px;width:min(340px,92vw);font:14px system-ui,sans-serif}#cloudDlg::backdrop{background:rgba(0,0,0,.45)}#cloudDlg form{display:grid;gap:10px}#cloudDlg h3{margin:0}#cloudDlg input{font:inherit;padding:10px;border:1px solid #ccd;border-radius:8px}#cloudDlg button{font:600 14px system-ui;padding:10px;border:0;border-radius:8px;background:#0b7a6c;color:#fff;cursor:pointer}#cloudDlg button.g{background:#e8eeec;color:#1d2b29}#cloudDlg .e{color:#d9463f;min-height:1em}";
css.textContent+="#cloudGate{position:fixed!important;inset:0;margin:0!important;border:0;padding:0!important;max-width:none!important;max-height:none!important;width:100vw!important;height:100vh!important;height:100dvh!important;overflow:auto;border-radius:0!important;box-shadow:none!important;animation:none!important;background:#10201e!important}#cloudGate::backdrop{background:#10201e}#cloudGate .gb{display:grid;gap:12px;width:min(360px,90vw);margin:7vh auto;padding:26px 22px;background:#fff;border-radius:16px;font:14px system-ui,sans-serif;color:#1d2b29;box-shadow:0 10px 40px rgba(0,0,0,.35)}#cloudGate .gl{width:44px;height:44px;border-radius:12px;background:#0b7a6c;color:#fff;display:grid;place-items:center;font-size:22px}#cloudGate h2{margin:2px 0 0;font-size:21px;color:#1d2b29}#cloudGate p{margin:0;color:#5b6b68}#cloudGate input{font:inherit;font-size:15px!important;padding:12px!important;border:1px solid #ccd!important;border-radius:9px!important;background:#fff!important;color:#1d2b29!important;width:100%!important;box-sizing:border-box}#cloudGate button{font:600 14px system-ui!important;padding:12px!important;border:0!important;border-radius:9px!important;background:#0b7a6c!important;color:#fff!important;box-shadow:none!important;cursor:pointer}#cloudGate button.g{background:#e8eeec!important;color:#1d2b29!important}#cloudGate button:disabled{opacity:.6}#cloudGate .e{color:#d9463f;min-height:1em;font-size:13px}";
document.head.appendChild(css);
const chip=document.createElement("button");chip.id="cloudChip";chip.type="button";document.body.appendChild(chip);
const dlg=document.createElement("dialog");dlg.id="cloudDlg";document.body.appendChild(dlg);
function setState(s){chip.className=s==="ok"?"ok":s==="err"?"bad":"";chip.textContent={ok:"☁ Synced",busy:"☁ Syncing…",out:"☁ Sign in",err:"☁ Sync problem",off:"☁ Connecting…"}[s]||"☁"}
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
function friendly(x){const c=(x&&x.code)||"";
 return c==="auth/email-already-in-use"?"That email is already registered. Use Sign in instead."
  :c==="auth/weak-password"?"Password must be at least 6 characters."
  :c==="auth/invalid-email"?"That email address is not valid."
  :/auth\/(invalid-credential|wrong-password|user-not-found|invalid-login-credentials)/.test(c)?"Email or password is incorrect."
  :c==="auth/too-many-requests"?"Too many attempts. Wait a moment and try again."
  :c==="auth/network-request-failed"?"No internet connection."
  :c==="auth/operation-not-allowed"?"Email/password sign-in is not enabled in your Firebase project (Authentication > Sign-in method)."
  :(x&&x.message)||"Something went wrong."}

/* ---------- first page: Register / Sign in (full screen, cannot be dismissed) ---------- */
const gate=document.createElement("dialog");gate.id="cloudGate";document.body.appendChild(gate);gate.addEventListener("cancel",e=>e.preventDefault());
function showGate(mode,msg){
 const reg=mode==="reg";let em="";try{em=(JSON.parse(LS("pos-acct-info")||"{}").email)||""}catch(e){}
 if(mode==="load")gate.innerHTML=`<div class="gb"><div class="gl">▤</div><h2>Register POS</h2><p>Loading your business…</p></div>`;
 else if(mode==="fail")gate.innerHTML=`<div class="gb"><div class="gl">▤</div><h2>Can't connect</h2><p>${esc(msg)}</p><button type="button" id="gr">Try again</button></div>`;
 else gate.innerHTML=`<form class="gb" id="gf"><div class="gl">▤</div><h2>${reg?"Register your business":"Sign in"}</h2><p>${reg?"Create your account to set up this till.":"Use the email and password you registered with."}</p><input name="e" type="email" placeholder="Email" autocomplete="email" value="${reg?"":esc(em)}" required>${reg?'<input name="b" placeholder="Business name" maxlength="60" autocomplete="organization" required>':""}<input name="p" type="password" placeholder="Password${reg?" (at least 6 characters)":""}" ${reg?'minlength="6" autocomplete="new-password"':'autocomplete="current-password"'} required><div class="e"></div><button>${reg?"Create account":"Sign in"}</button><button type="button" class="g" id="gs">${reg?"Already registered? Sign in":"New business? Register"}</button></form>`;
 if(!gate.open)gate.showModal();
 const r=gate.querySelector("#gr");if(r)r.onclick=()=>location.reload();
 const s=gate.querySelector("#gs");if(s)s.onclick=()=>showGate(reg?"in":"reg");
 const f=gate.querySelector("#gf");if(!f)return;
 f.onsubmit=async e=>{e.preventDefault();const b=f.querySelector("button"),er=f.querySelector(".e");er.textContent="";b.disabled=true;
  try{const email=f.e.value.trim();
   if(reg){const biz=f.b.value.trim();pendingNew={email:email.toLowerCase(),biz};
    const c=await auth.createUserWithEmailAndPassword(email,f.p.value);
    try{await c.user.updateProfile({displayName:biz})}catch(x){}}
   else await auth.signInWithEmailAndPassword(email,f.p.value)}
  catch(x){pendingNew=null;er.textContent=friendly(x);b.disabled=false}}}

/* ---------- account dialog (chip, bottom left) ---------- */
function openDlg(){
 if(!user){showGate(LS("pos-acct")?"in":"reg");return}
 let mgr=false;try{mgr=!!(typeof SESSION!=="undefined"&&SESSION&&SESSION.role==="manager")}catch(e){}
 dlg.innerHTML=`<form method="dialog"><h3>Cloud sync</h3><div>Business account <b></b></div><input id="cdn" placeholder="This till's name"><div class="e"></div><button type="button" id="cs">Sync now</button>${window.BO_URL?'<button type="button" class="g" id="cb">Open Back Office</button>':""}${mgr?'<button type="button" class="g" id="co">Sign out of business account</button>':""}<button class="g">Close</button></form>`;
 dlg.querySelector("b").textContent=user.email;const n=dlg.querySelector("#cdn");n.value=devName();n.onchange=()=>{LS("cloud-dev",n.value.trim()||"Till 1")};
 dlg.querySelector("#cs").onclick=()=>syncAll(true);
 const co=dlg.querySelector("#co");if(co)co.onclick=()=>{if(confirm("Sign out of the business account on this till? You will need the email and password to use it again.")){auth.signOut();dlg.close()}};
 const cb=dlg.querySelector("#cb");if(cb)cb.onclick=()=>window.open(window.BO_URL,"_blank");
 if(!dlg.open)dlg.showModal()}
chip.onclick=openDlg;setState("off");

/* ---------- helpers ---------- */
function ensureKeys(){let c=false;ITEMS.forEach(x=>{if(!x.k){x.k=rnd();c=true}});if(c){try{persist()}catch(e){}}}
function rerender(){try{typeof all==="function"?all():renderMain()}catch(e){try{renderMain()}catch(x){}}}

/* every collection as a JSON string (images removed; staff = name, role and passcode HASH only) */
function collect(){
 ensureKeys();const d={};
 d.items=JSON.stringify(ITEMS.map(x=>{const c=Object.assign({},x);delete c.img;return c}));
 d.cats=JSON.stringify(CATS);
 Object.keys(DB).forEach(k=>{
  if(SKIP.includes(k)||!/^[A-Za-z0-9_]+$/.test(k))return;
  let v=DB[k];
  if(k==="rc"){v=Object.assign({},v);delete v.logoImg}
  if(k==="staff")v=(v||[]).filter(s=>s.ph).map(s=>({id:s.id,name:s.name,role:s.role,ph:s.ph}));
  d[k]=JSON.stringify(v===undefined?null:v)});
 return d}

/* ---------- push ---------- */
async function pushOrders(){
 const todo=[];
 orders.forEach(o=>{if(!o.ts)o.ts=Date.now();const j=JSON.stringify(o),k=key(o),h=hash(j);if(synced[k]!==h)todo.push({k,o,j,h})});
 for(let i=0;i<todo.length;i+=400){const part=todo.slice(i,i+400),b=fs.batch();
  part.forEach(t=>b.set(ref.collection("orders").doc(t.k),{j:t.j,day:t.o.day||"",ts:t.o.ts,dev:devName(),did:devId}));
  await b.commit();part.forEach(t=>synced[t.k]=t.h)}
 if(todo.length){try{if(typeof save==="function")save()}catch(e){}saveMeta()}}

async function pushDb(){
 if(!gotSnap)return;
 const waiting=n=>TWO_WAY.includes(n)&&remote[n]&&remote[n].did!==devId&&remote[n].ts>(lastTs[n]||0);
 const docs=collect(),changed=Object.keys(docs).filter(n=>docs[n]!==lastDocs[n]&&docs[n].length<MAX&&!waiting(n));
 if(!changed.length)return;
 const ts=Date.now(),b=fs.batch();
 changed.forEach(n=>b.set(ref.collection("db").doc(n),{j:docs[n],ts,dev:devName(),did:devId}));
 await b.commit();
 changed.forEach(n=>{lastDocs[n]=docs[n];if(TWO_WAY.includes(n))lastTs[n]=ts});
 ITEMS.forEach(x=>known.add(x.k));saveMeta()}

async function syncAll(manual){
 if(!user||busy)return;busy=true;setState("busy");
 try{await pushOrders();await pushDb();setState("ok")}
 catch(e){console.error("[cloud]",e);setState("err");if(manual&&dlg.open){const x=dlg.querySelector(".e");if(x)x.textContent=e.message}}
 finally{busy=false}}

/* ---------- pull: changes made in the Back Office ---------- */
function applyItems(remote){
 const rk=new Set(remote.map(r=>r.k).filter(Boolean)),used=new Set();
 const out=remote.map(r=>{
  let l=ITEMS.find(x=>x.k&&x.k===r.k);
  if(!l)l=ITEMS.find(x=>!used.has(x)&&!rk.has(x.k)&&x.n===r.n&&x.cat===r.cat);   /* same product made before keys existed */
  if(l)used.add(l);
  /* existing product: take name, category, price; keep this till's stock, recipe, image, cost */
  return l?Object.assign(l,{n:r.n,cat:r.cat,p:+r.p||0,k:r.k})
          :Object.assign({rec:[],st:{}},r)});
 /* products created on this till that the cloud has never seen stay; ones deleted in the Back Office go */
 ITEMS.forEach(x=>{if(!used.has(x)&&!rk.has(x.k)&&!known.has(x.k))out.push(x)});
 /* keep open bill and held bills pointing at the right products */
 const idx=new Map(out.map((x,i)=>[x.k,i])),oldK=ITEMS.map(x=>x.k);
 const remap=c=>{const n={};for(const id in c){const ni=idx.get(oldK[+id]);if(ni!==undefined)n[ni]=c[id]}return n};
 const nc=remap(cart);for(const k in cart)delete cart[k];Object.assign(cart,nc);
 (DB.holds||[]).forEach(h=>{h.cart=remap(h.cart||{})});
 ITEMS.splice(0,ITEMS.length,...out);ITEMS.forEach((x,i)=>x.id=i);
 remote.forEach(r=>known.add(r.k));
 try{if(typeof rp!=="undefined"&&rp>=ITEMS.length)rp=0}catch(e){}}

function applyDoc(name,v){
 if(name==="items"&&Array.isArray(v))applyItems(v);
 else if(name==="cats"&&Array.isArray(v)){v.forEach(r=>{const l=CATS.find(c=>c.id===r.id);if(l){l.n=r.n;l.c=r.c||l.c}else CATS.push(r)})}
 else if(name==="rc"&&v&&typeof v==="object")Object.assign(DB.rc,v);
 else if(name==="tables"&&Array.isArray(v))DB.tables=v;
 else if(name==="staff"&&Array.isArray(v))DB.staff=v.filter(s=>s&&s.id!==undefined&&s.name&&s.ph).map(s=>({id:s.id,name:String(s.name),role:s.role==="manager"?"manager":"cashier",ph:String(s.ph)}));
 else return false;
 return true}

function listen(){
 unsub.push(ref.collection("db").onSnapshot(s=>{
  if(s.metadata.hasPendingWrites)return;
  gotSnap=true;
  s.docChanges().forEach(c=>{if(c.type!=="removed"){const x=c.doc.data();remote[c.doc.id]={ts:x.ts||0,did:x.did}}});
  const by={};s.docChanges().forEach(c=>{if(c.type!=="removed")by[c.doc.id]=c.doc.data()});
  const done=[];
  ["cats","items","rc","tables","staff"].forEach(n=>{    /* categories first so new products can use them */
   const x=by[n];if(!x||x.did===devId||(x.ts||0)<=(lastTs[n]||0))return;
   try{if(applyDoc(n,JSON.parse(x.j))){lastTs[n]=x.ts;done.push(n)}}catch(e){console.error("[cloud] bad doc",n,e)}});
  if(done.length){try{persist()}catch(e){}
   const d=collect();done.forEach(n=>{lastDocs[n]=d[n]});     /* what we just received is not re-uploaded */
   saveMeta();rerender();
   if(done.includes("staff")){try{window.posStaffChanged&&posStaffChanged()}catch(e){console.error(e)}}}
  if(pending){const f=pending;pending=null;f()}}))}     /* first data is in: let the till start */

/* ---------- start ---------- */
(async function start(){
 showGate("load");
 try{await ensureFirebase()}catch(e){
  setState("err");chip.textContent="☁ Offline";
  let info=null;try{info=JSON.parse(LS("pos-acct-info")||"null")}catch(x){}
  if(info&&info.uid){gate.close();try{window.posAuth&&posAuth(info);window.posGate&&posGate()}catch(x){console.error(x)}}   /* already registered: work offline with the saved users */
  else showGate("fail","Connect this till to the internet once to register your business.");
  return}
 if(!firebase.apps.length)firebase.initializeApp(CFG);
 auth=firebase.auth();fs=firebase.firestore();
 window.POS_CLOUD={verify:pw=>{if(!user)return Promise.reject({message:"Not signed in."});
  return user.reauthenticateWithCredential(firebase.auth.EmailAuthProvider.credential(user.email,pw)).then(()=>{},x=>{throw {message:friendly(x)}})}};
 auth.onAuthStateChanged(u=>{
  if(u&&u.uid===curUid)return;
  unsub.forEach(f=>f());unsub=[];user=u;pending=null;
  if(!u){curUid=null;ref=null;setState("out");try{window.posSignedOut&&posSignedOut()}catch(e){}
   const l=document.getElementById("login");if(l&&l.open)l.close();showGate(LS("pos-acct")?"in":"reg");return}
  curUid=u.uid;showGate("load");
  const pn=pendingNew&&pendingNew.email===(u.email||"").toLowerCase()?pendingNew:null;pendingNew=null;
  const info={uid:u.uid,email:u.email,name:pn?pn.biz:(u.displayName||""),isNew:!!pn};
  ref=fs.collection("cloud").doc(u.uid);lastDocs={};gotSnap=false;remote={};
  try{window.posAuth&&posAuth(info)}catch(e){console.error(e)}
  const go=()=>{gate.close();try{window.posGate&&posGate(info)}catch(e){console.error(e)}};
  pending=go;setTimeout(()=>{if(pending===go){pending=null;go()}},4000);   /* offline: start with the users saved on this till */
  listen();syncAll()});
 /* after every sale, then every 5 s for voids, edits and retries */
 const _p=orders.push.bind(orders);let t;
 orders.push=function(...a){const r=_p(...a);clearTimeout(t);t=setTimeout(()=>syncAll(),400);return r};
 setInterval(()=>syncAll(),5000);addEventListener("online",()=>syncAll());
})();
})();
