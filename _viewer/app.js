/* Coco Reader —— 純前端，無外部相依。共用邏輯在 core.js */
'use strict';

const $ = s => document.querySelector(s);

const state = {
  index: [],          // 對話清單
  view: [],           // 目前顯示的清單
  conv: null,         // 開啟中的對話
  path: [],           // 目前路徑（root → leaf）
  defaultPath: [],    // ChatGPT 原本的路徑（依 current_node）
  highlight: '',
  ftShards: 0,
  mode: 'title',      // title | full
  query: '',
  hits: null,         // 全文搜尋結果 Map<id, {snips}>
  latest: '',         // 最新一次匯入的時間戳
  multiImport: false, // 是否匯入過多份備份
  groups: [],         // 專案 / 自訂 GPT
  names: {},          // 專案 id -> 自訂名稱
  settings: {},       // 顯示名稱等設定（存成 _viewer/settings.json）
  treeExpanded: new Set(),  // 分支圖「只看目前路徑」模式下展開的節點
  service: 'chatgpt',  // 單一服務或多來源索引
};

/* 助理的預設顯示名稱，跟著備份來源走 */
const svcName = (svc) => ({gemini:'Gemini', claude:'Claude'}[svc || convSvc()] || 'ChatGPT');

/* 目前這個對話屬於哪一家。混放時看 index 每筆的 svc，否則看整份備份 */
function convSvc(id) {
  const cid = id || (state.conv && state.conv.id);
  const it = cid && state.byId?.get(cid);
  return (it && it.svc) || (state.service === 'both' ? 'chatgpt' : state.service);
}

/* ===================== 顯示名稱 =====================
   把「你 / ChatGPT」換成自訂的名字。只改顯示與匯出，原始文本完全不動。
   設定分兩層：全域預設，加上每個對話各自的覆寫（角色扮演每室不同人）。*/
const SET_URL = 'settings.json';
const SET_API = 'api/settings';

async function initSettings() {
  try {
    const r = await fetch(SET_URL + '?t=' + Date.now());
    if (r.ok) state.settings = await r.json();
  } catch (e) { /* 還沒有設定檔很正常 */ }
  if (!state.settings || typeof state.settings !== 'object' || Array.isArray(state.settings)) state.settings = {};
  state.settings.names = state.settings.names || {};
}

let pending = Promise.resolve();
let staleSettings=false;
function saveSettings(changes) {
  pending = pending.then(()=>writeSettings(changes));
  return pending;
}
function saveProblem(){
  return staleSettings?'其他分頁已更新設定。請重新整理後再試。':'儲存失敗，請確認程式仍在執行且資料夾可寫入。';
}
async function writeSettings(changes) {
  if(staleSettings)return false;
  try {
    // Snapshot at the head of the queue so previous writes are included.
    const revision=state.settings._revision??0;
    const body=JSON.stringify({...state.settings,...changes,_revision:revision});
    const r = await fetch(SET_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body, keepalive: new Blob([body]).size <= 60000,
    });
    if(r.status===409){
      staleSettings=true;
      $('#settings-warning').hidden=false;
    }
    if(!r.ok)return false;
    Object.assign(state.settings,changes,{_revision:revision+1});
    return true;
  } catch (e) { return false; }
}

/* 目前這個對話該用什麼名字：先看該對話的覆寫，再退回全域預設 */
function nameFor(convId) {
  const m = state.settings.names || {};
  const d = m._default || {};
  const own = (convId && m[convId]) || {};
  return { u: own.u || d.u || '', a: own.a || d.a || '' };
}

/* 開關關閉時回傳空物件，core.js 就會用原本的「你 / ChatGPT」 */
function activeNames() {
  if (!state.settings.applyNames) return {};
  return nameFor(state.conv && state.conv.id);
}

/* ===================== 專案 =====================
   匯出檔只有專案 id（conversation_template_id 的 g-p-… 前綴），沒有名稱。
   自己取的名字存成 _viewer/project-names.json（由 serve.py 寫檔），
   鍵由平台、類型與專案 ID 組成。也能讀取舊的純 ID 鍵，
   所以名稱可以一直沿用下去。
   localStorage 只是伺服器寫檔失敗時的備援。*/
const NAMES_KEY = 'chatgpt-viewer.groupNames';
const NAMES_URL = 'project-names.json';
const NAMES_API = 'api/project-names';

function lsNames() {
  try { return JSON.parse(localStorage.getItem(NAMES_KEY) || '{}'); }
  catch (e) { return {}; }
}
async function initNames() {
  let fromFile = {};
  try {
    const r = await fetch(NAMES_URL + '?t=' + Date.now());
    if (r.ok) fromFile = await r.json();
  } catch (e) { /* 檔案還不存在很正常 */ }
  // 檔案優先，localStorage 補上檔案裡沒有的（例如舊版留下來的）
  state.fileNames=fromFile;
  state.names = {...lsNames(),...fromFile};
}
async function saveNames(m) {
  state.namesConflict=false;
  try {
    const r = await fetch(NAMES_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({previous:state.fileNames,names:m}),
    });
    if(r.status===409){state.namesConflict=true;state.pendingNames=null;return false}
    if (!r.ok) throw new Error('HTTP ' + r.status);
    state.names=state.fileNames=m;
    state.pendingNames=null;
    try{localStorage.setItem(NAMES_KEY, JSON.stringify(m))}catch{}
    return true;
  } catch (e) {
    state.pendingNames=m;  // 寫檔失敗，保留供手動下載，不變更現有介面。
    return false;
  }
}
/* 分類由平台、類型與識別碼決定。顯示名稱可重複，只有收藏集可跨平台。 */
const slotsByService={chatgpt:['project','assistant'],claude:['project'],gemini:['assistant']};
const catKey=c=>convSource(c)+'/'+c.id;
const categoryTitle=(svc,kind)=>kind==='collection'?'收藏集':kind==='project'?'專案':svc==='gemini'?'Gem':'自訂 GPT';
const nativeId=g=>(g.svc||'chatgpt')+'/'+(g.kind==='project'?'project':'assistant')+'/'+g.id;
function catInfo(id){return state.categoryIndex.get(id)}
function displayName(t){
  if(!t.g)return t.name;
  const names=state.names,raw=t.g.id;
  return (Object.hasOwn(names,t.id)?names[t.id]:Object.hasOwn(names,raw)?names[raw]:'')||
    t.g.name||categoryTitle(t.svc,t.kind)+' '+t.g.no;
}
function catName(id){
  const t=catInfo(id);
  return t?displayName(t)+(t.svc?' · '+svcName(t.svc):''):'';
}
function legacyOrganizer(native){
  const items=[],links={},legacy=new Map(),byRaw=new Map(),names=new Set();
  for(const t of native.values()){
    if(!byRaw.has(t.g.id))byRaw.set(t.g.id,[]);
    byRaw.get(t.g.id).push(t);
  }
  function collection(key,name){
    if(!legacy.has(key)){
      const id='collection/'+key;
      let title=name;
      for(let i=2;names.has(title);i++)title=name+' '+i;
      items.push({id,svc:'',kind:'collection',name:title});
      legacy.set(key,id);names.add(title);
    }
    return legacy.get(key);
  }
  for(const t of Array.isArray(state.settings.catList)?state.settings.catList:[]){
    if(t&&typeof t.id==='string'&&t.id&&typeof t.name==='string'&&t.name.trim())
      collection('v145/'+t.id,t.name.trim());
  }
  for(const [key,id] of Object.entries(state.settings.cats||{})){
    const svc=key.split('/')[0];
    if(!Object.hasOwn(slotsByService,svc)||typeof id!=='string'||!id)continue;
    if(id==='__none__'){
      links[key]=Object.fromEntries(slotsByService[svc].map(k=>[k,'']));
      continue;
    }
    const own=legacy.get('v145/'+id);
    if(own){links[key]={saved:[own]};continue}
    const matches=byRaw.get(id)||[],same=matches.find(t=>t.svc===svc);
    if(same){links[key]={[same.kind]:same.id};continue}
    // 當年跨平台指派或已不在備份裡的分類改為獨立收藏集，保留原本整理過的對話。
    const src=matches[0];
    const title=src?displayName(src)+'（'+svcName(src.svc)+'）':state.names[id]||id;
    links[key]={saved:[collection('old/'+(src?src.id:id),'舊分類 · '+title)]};
  }
  return {items,links};
}
function indexCategories(){
  const map=new Map();
  for(const g of state.groups){
    if(!g?.id||!['project','gpt','gem'].includes(g.kind))continue;
    const svc=g.svc||'chatgpt',kind=g.kind==='project'?'project':'assistant',id=nativeId(g);
    if(!Object.hasOwn(slotsByService,svc)||!slotsByService[svc].includes(kind))continue;
    map.set(id,{id,kind,svc,g});
  }
  let org=state.settings.organizer;
  if(!org||!Array.isArray(org.items)||!org.links||typeof org.links!=='object'||Array.isArray(org.links))
    org=state.settings.organizer=legacyOrganizer(map);
  for(const t of org.items){
    if(!t||typeof t.id!=='string'||typeof t.name!=='string'||!t.name.trim()||map.has(t.id))continue;
    if(t.kind==='collection'?t.svc!==''||!t.id.startsWith('collection/'):
      !Object.hasOwn(slotsByService,t.svc)||!slotsByService[t.svc].includes(t.kind)||
      !t.id.startsWith(t.svc+'/'+t.kind+'/local/'))continue;
    map.set(t.id,{id:t.id,svc:t.svc,kind:t.kind,name:t.name});
  }
  for(const t of map.values())t.icon=t.kind==='project'?'📁':t.kind==='collection'?'🔖':t.svc==='gemini'?'💎':'🤖';
  state.categoryIndex=map;
  countCategories();
}
function nativeSlot(c,kind){
  const id=kind==='project'?c.pj:c.gz;
  if(!id)return '';
  const key=convSource(c)+'/'+kind+'/'+id;
  return catInfo(key)?.g?key:'';
}
function validSlot(id,svc,kind){
  const t=catInfo(id);
  return !!t&&t.svc===svc&&t.kind===kind;
}
function groupsOf(c){
  const svc=convSource(c),link=state.settings.organizer.links[catKey(c)],ids=[];
  for(const kind of slotsByService[svc]||[]){
    const val=link?.[kind];
    if(val==='')continue;
    const id=validSlot(val,svc,kind)?val:nativeSlot(c,kind);
    if(id)ids.push(id);
  }
  if(Array.isArray(link?.saved))for(const id of new Set(link.saved))
    if(catInfo(id)?.kind==='collection')ids.push(id);
  return ids;
}
// 建立分類索引時一併計數。平台篩選只切換計數表，管理視窗永遠使用跨平台總數。
function countCategories(){
  const counts=new Map();
  for(const key of ['',...Object.keys(slotsByService)])counts.set(key,new Map());
  state.membership=new Map();
  for(const c of state.index){
    const ids=groupsOf(c);
    state.membership.set(c,ids);
    const service=counts.get(convSource(c)),all=counts.get('');
    for(const id of ids.length?ids:['__none__']){
      all.set(id,(all.get(id)||0)+1);
      if(service)service.set(id,(service.get(id)||0)+1);
    }
  }
  state.categoryCounts=counts;
}
function catOption(parent,value,label){
  const o=el('option','',label);o.value=value;parent.append(o);
}
function appendGroups(sel,source,count){
  for(const [kind,label] of [['collection','收藏集 · 跨平台'],['project','專案'],['assistant','自訂 GPT / Gem']]){
    const group=el('optgroup');
    group.label=kind==='assistant'&&source?categoryTitle(source,kind):label;
    for(const t of state.categoryIndex.values()){
      if(t.kind!==kind||t.svc&&source&&source!==t.svc)continue;
      catOption(group,t.id,t.icon+' '+catName(t.id)+'（'+(count.get(t.id)||0)+'）');
    }
    if(group.children.length)sel.append(group);
  }
}
function fillProjects(){
  const sel=$('#proj'),cur=sel.value,t=catInfo(cur);
  const count=state.groupCount=state.categoryCounts.get(state.source)||state.categoryCounts.get('');
  sel.textContent='';
  catOption(sel,'','全部分類');
  catOption(sel,'__none__','未分類（'+(count.get('__none__')||0)+'）');
  appendGroups(sel,state.source,count);
  sel.value=cur==='__none__'||t&&(!state.source||!t.svc||state.source===t.svc)?cur:'';
  $('#proj-name').disabled=changingCats||!state.categoryIndex.size;
}
let changingCats=false;
async function saveCategories(organizer,renamed=null){
  if(changingCats)return false;
  changingCats=true;
  $('#classify').disabled=$('#proj-name').disabled=true;
  try{
    if(!await saveSettings({organizer}))return false;
    const filter=$('#proj').value;
    if(renamed)catInfo(renamed.id).name=renamed.name;
    else indexCategories();
    fillProjects();
    // 純改名或未套用分類篩選時，清單項目不變，保留捲動位置與已載入的批次。
    if(filter&&!renamed)applyFilters(true);
    if(state.conv)renderConversationHeader();
    return true;
  }finally{
    changingCats=false;
    $('#classify').disabled=false;
    $('#proj-name').disabled=!state.categoryIndex.size;
  }
}
function removeLocalGroup(org,t){
  const links={...org.links};
  for(const [key,row] of Object.entries(links)){
    const collection=t.kind==='collection';
    if(collection?(!Array.isArray(row?.saved)||!row.saved.includes(t.id)):row?.[t.kind]!==t.id)continue;
    const next={...row};
    if(collection){
      next.saved=next.saved.filter(id=>id!==t.id);
      if(!next.saved.length)delete next.saved;
    }else delete next[t.kind];
    if(Object.keys(next).length)links[key]=next;else delete links[key];
  }
  return {...org,items:org.items.filter(x=>x?.id!==t.id),links};
}
function nameToken(name){return name.trim().normalize('NFC')}
function sameCategory(t,kind,svc,name){
  return t.kind===kind&&t.svc===svc&&nameToken(displayName(t))===nameToken(name);
}
async function changeGroup(t,name){
  if(t.g){
    const names={...state.names};
    if(name)names[t.id]=name;
    else{
      for(const other of state.categoryIndex.values())
        if(other.g?.id===t.g.id&&other.id!==t.id&&names[t.g.id])names[other.id]??=names[t.g.id];
      delete names[t.id];delete names[t.g.id];
    }
    const ok=await saveNames(names);
    $('#proj-save').hidden=!state.pendingNames;
    if(ok){fillProjects();if(state.conv)renderConversationHeader()}
    return ok;
  }
  const org=state.settings.organizer;
  if(!name)return saveCategories(removeLocalGroup(org,t));
  const items=org.items.map(x=>x?.id===t.id?{...x,name}:x);
  return saveCategories({...org,items},{id:t.id,name});
}
function renameGroup(){
  if(!changingCats&&state.categoryIndex.size)openGroupEditor($('#proj').value);
}
// 從側欄可直接管理空分類。從對話內開啟時只編輯指定的收藏集。
function openGroupEditor(id,remove=false,after=null){
  const dlg=$('#group-dialog'),picker=$('#group-picker'),name=$('#group-name');
  const error=$('#group-error'),apply=$('#group-apply'),other=$('#group-other'),cancel=$('#group-cancel');
  const total=state.categoryCounts.get('');
  let t,busy=false,confirming=false;
  picker.textContent='';
  $('#group-pick-row').hidden=!!after;
  if(!after){
    appendGroups(picker,'',total);
    if(catInfo(id))picker.value=id;
    else picker.value=picker.querySelector('option')?.value||'';
  }
  function show(item,destructive){
    t=item;confirming=destructive;
    const kind=categoryTitle(t.svc,t.kind);
    const count=total.get(t.id)||0;
    const op=t.g?'還原名稱':'刪除'+kind;
    const label=displayName(t);
    $('#group-heading').textContent=confirming?(t.g?'還原'+kind+'名稱？':'刪除'+kind+'？'):after?'修改收藏集名稱':'管理分類';
    $('#group-summary').textContent=(t.svc?svcName(t.svc)+' · '+kind:'跨平台收藏集')+'　共 '+count+' 段對話';
    $('#group-edit').hidden=confirming;
    $('#group-confirm').hidden=!confirming;
    $('#group-confirm').textContent=confirming?(t.g?'「'+label+'」將恢復成備份提供的名稱或預設編號。':
      '將刪除「'+label+'」'+(count?'，並解除所有對話與它的關聯。':'。')+
      (t.kind==='collection'?'對話、星號和其他分類都會保留。':'相關對話會恢復備份歸屬，收藏集會保留。')):'';
    picker.disabled=confirming;
    name.disabled=confirming;name.value=label;
    other.hidden=confirming;other.textContent=op;
    other.className=t.g?'flat':'flat danger-text';
    apply.textContent=confirming?(t.g?'確認還原':'確認刪除'):'儲存名稱';
    apply.className=confirming&&!t.g?'primary danger-fill':'primary';
    $('#group-hint').textContent=t.g?'只更改本機顯示名稱，原始備份會保留。':
      after?'改名會立即套用到所有對話。勾選變更請回上一層儲存。':'改名會套用到所有使用這個分類的對話。';
    error.textContent='';
  }
  const item=catInfo(after?id:picker.value);
  if(!item||changingCats)return;
  show(item,remove);
  picker.onchange=()=>{if(!busy&&!confirming&&catInfo(picker.value))show(catInfo(picker.value),false)};
  other.onclick=()=>{if(!busy){show(t,true);cancel.focus()}};
  cancel.onclick=()=>{if(!busy)dlg.close()};
  dlg.oncancel=e=>{if(busy)e.preventDefault()};
  name.oninput=()=>error.textContent='';
  $('#group-form').onsubmit=async e=>{
    e.preventDefault();if(busy||changingCats)return;
    const value=confirming?'':nameToken(name.value);
    if(!confirming){
      if(value===displayName(t)){dlg.close();return}
      if(!value||value.length>40){
        error.textContent='請輸入 1 至 40 字的名稱。';name.focus();return;
      }
      for(const x of state.categoryIndex.values()){
        if(x.id!==t.id&&sameCategory(x,t.kind,t.svc,value)){
          error.textContent='已有同名的'+categoryTitle(t.svc,t.kind)+'，請換個名稱。';name.focus();return;
        }
      }
    }
    const controls=[name,picker,other,cancel,apply];
    busy=true;controls.forEach(x=>x.disabled=true);
    let ok=false;
    try{ok=await changeGroup(t,value)}
    finally{
      busy=false;controls.forEach(x=>x.disabled=false);
      name.disabled=picker.disabled=confirming;
    }
    if(!ok){
      error.textContent=t.g&&state.namesConflict?'其他分頁已更新名稱。請重新整理後再試。':t.g?'名稱檔寫入失敗。請確認資料夾可寫入，或使用側欄「另存專案名稱」。':saveProblem();
      return;
    }
    dlg.close();
    if(after)after(t.id,confirming);
  };
  dlg.showModal();
  if(confirming)cancel.focus();else{name.focus();name.select?.()}
}

function classify(){
  const c=state.byId.get(state.conv?.id);
  if(!c||changingCats)return;
  const svc=convSource(c),key=catKey(c),now=groupsOf(c);
  const dlg=$('#cat-dialog'),error=$('#cat-error'),save=$('#cat-save'),cancel=$('#cat-cancel'),reset=$('#cat-reset');
  const area=$('#cat-slots'),field=$('#cat-new'),list=$('#cat-list'),inputs=[];
  area.textContent=list.textContent=field.value=error.textContent='';
  $('#cat-service').textContent=svcName(svc);
  for(const kind of slotsByService[svc]){
    const label=categoryTitle(svc,kind),box=el('div','cat-slot'),sel=el('select'),input=el('input');
    const original=nativeSlot(c,kind);
    sel.id='cat-'+kind;
    const cap=el('label','',label);cap.htmlFor=sel.id;
    catOption(sel,'','未指定');
    for(const t of state.categoryIndex.values())if(t.svc===svc&&t.kind===kind)
      catOption(sel,t.id,displayName(t)+(t.id===original?'（備份）':''));
    catOption(sel,'_new','＋ 新增本機'+(label==='Gem'?' ':'')+label);
    sel.value=now.find(id=>validSlot(id,svc,kind))||'';
    input.type='text';input.placeholder='新'+label+'名稱';input.maxLength=40;input.hidden=true;
    input.setAttribute('aria-label',input.placeholder);
    sel.onchange=()=>{input.hidden=sel.value!=='_new';if(!input.hidden)input.focus()};
    inputs.push({kind,sel,input,original});box.append(cap,sel,input);area.append(box);
  }
  $('#cat-original').textContent=inputs.filter(i=>i.original)
    .map(i=>categoryTitle(svc,i.kind)+'「'+displayName(catInfo(i.original))+'」').join('、')||'未指定';
  const search=$('#cat-search'),empty=$('#cat-empty'),total=state.categoryCounts.get('');
  const rows=[];
  search.value='';
  function filterCollections(){
    const query=nameToken(search.value).toLocaleLowerCase();
    let visible=0;
    for(const r of rows){
      r.row.hidden=!!query&&!nameToken(r.title.textContent).toLocaleLowerCase().includes(query);
      if(!r.row.hidden)visible++;
    }
    list.hidden=!rows.length;
    search.hidden=rows.length<=6&&!query;
    empty.hidden=!!visible;
    empty.textContent=rows.length?'沒有符合的收藏集。':'還沒有收藏集，在下方輸入名稱就能建立。';
  }
  search.oninput=filterCollections;
  search.onkeydown=e=>{
    if(e.key==='Enter'&&!e.isComposing)e.preventDefault();
    if(e.key==='Escape'&&search.value){e.preventDefault();search.value='';filterCollections()}
  };
  function updateRow(r){
    const t=catInfo(r.check.value);
    r.title.textContent=t.name;
    r.label.title=t.name;
    r.edit.setAttribute('aria-label','改名「'+t.name+'」');
    r.del.setAttribute('aria-label','刪除「'+t.name+'」');
  }
  function edited(id,deleted){
    // 只更新受影響的列。尚未儲存的勾選、專案、Gem 與新增文字仍留在原處。
    const i=rows.findIndex(r=>r.check.value===id);
    if(i<0)return;
    if(deleted){
      rows[i].row.remove();rows.splice(i,1);
    }else updateRow(rows[i]);
    filterCollections();
    if(deleted||!rows[i]||rows[i].row.hidden){
      const target=rows.slice(i).find(r=>!r.row.hidden)||rows.find(r=>!r.row.hidden);
      (target?.check||(!search.hidden?search:field)).focus();
    }
  }
  for(const t of state.categoryIndex.values())if(t.kind==='collection'){
    const row=el('div','collection-row'),label=el('label','cat-check'),check=el('input');
    const title=el('span','collection-name'),n=total.get(t.id)||0;
    const count=el('small','collection-size',n?n.toLocaleString('zh-TW')+' 段':'空');
    count.title='全部平台的對話數';
    check.type='checkbox';check.value=t.id;check.checked=now.includes(t.id);
    const edit=el('button','flat collection-edit','改名'),del=el('button','flat collection-delete danger-text','刪除');
    edit.type=del.type='button';
    edit.onclick=()=>openGroupEditor(t.id,false,edited);
    del.onclick=()=>openGroupEditor(t.id,true,edited);
    const r={row,label,title,check,edit,del};
    updateRow(r);rows.push(r);
    label.append(check,title,count);row.append(label,edit,del);list.append(row);
  }
  filterCollections();list.scrollTop=0;
  let busy=false;
  reset.onclick=()=>{for(const i of inputs){i.sel.value=i.original;i.sel.onchange()}error.textContent=''};
  cancel.onclick=()=>dlg.close();
  dlg.oncancel=e=>{if(busy)e.preventDefault()};
  $('#cat-form').onsubmit=async e=>{
    e.preventDefault();if(busy)return;
    // 改名與刪除會另行儲存，每次提交都要以最新設定為基礎。
    const org=state.settings.organizer;
    const items=org.items.slice(),links={...org.links},row={};
    function create(kind,scope,name){
      const existing=Array.from(state.categoryIndex.values()).find(t=>sameCategory(t,kind,scope,name));
      if(existing)return existing.id;
      let id=(scope?scope+'/'+kind+'/':'collection/')+'local/'+Date.now().toString(36);
      while(catInfo(id)||items.some(t=>t?.id===id))id+='-1';
      items.push({id,kind,svc:scope,name});return id;
    }
    for(const {kind,sel,input,original} of inputs){
      let id=sel.value;
      if(id==='_new'){
        const name=nameToken(input.value);
        if(!name||name.length>40){error.textContent='請輸入 1 至 40 字的名稱。';input.focus();return}
        id=create(kind,svc,name);
      }else if(id&&!validSlot(id,svc,kind)){
        error.textContent='請選擇同一平台的分類。';return;
      }
      if(id!==original)row[kind]=id;
    }
    const saved=new Set(rows.map(r=>r.check).filter(x=>x.checked&&catInfo(x.value)?.kind==='collection').map(x=>x.value));
    const name=nameToken(field.value);
    if(name.length>40){error.textContent='收藏集名稱最多 40 字。';return}
    if(name)saved.add(create('collection','',name));
    if(saved.size)row.saved=[...saved];
    if(Object.keys(row).length)links[key]=row;else delete links[key];
    const previous=org.links[key]||{};
    if(org.items.length===items.length&&previous.project===row.project&&previous.assistant===row.assistant&&
       (previous.saved||[]).length===saved.size&&[...saved].every(id=>previous.saved.includes(id))){
      dlg.close();return;
    }
    const controls=[save,cancel,reset,field,search,...rows.flatMap(r=>[r.check,r.edit,r.del]),...inputs.flatMap(i=>[i.sel,i.input])];
    busy=true;controls.forEach(x=>x.disabled=true);
    const ok=await saveCategories({...org,items,links});
    busy=false;controls.forEach(x=>x.disabled=false);
    if(ok)dlg.close();else error.textContent=saveProblem();
  };
  dlg.showModal();inputs[0].sel.focus();
}

/* 備援：伺服器寫不了檔時，讓使用者自己下載後放進 _viewer/ */
function exportNames() {
  const names = {...(state.pendingNames||state.names)};
  for (const g of state.groups) if (g.name && !names[nativeId(g)] && !names[g.id]) names[nativeId(g)] = g.name;
  download(new Blob([JSON.stringify(names, null, 2)], { type: 'application/json' }),
    'project-names.json');
}

/* ===================== 側欄清單 ===================== */

function applyFilters(keep) {
  const q = $('#q').value.trim().toLowerCase();
  const onlyBranch = $('#f-branch').checked;
  const onlyStar = $('#f-star').checked;
  const sort = $('#sort').value;
  let v = state.index.filter(c=>!state.source || convSource(c)===state.source);

  if (state.mode === 'full' && state.hits) {
    v = v.filter(c => state.hits.has(c.id));
  } else if (q) {
    // 改過名的對話，用原本的標題也找得到
    v = v.filter(c => c.title.toLowerCase().includes(q) || c.originalTitle?.toLowerCase().includes(q));
  }
  if (onlyBranch) v = v.filter(c => c.br > 1);
  if (onlyStar) v = v.filter(isFavorite);
  const pj = $('#proj').value;
  if (pj === '__none__') v = v.filter(c => !state.membership.get(c).length);
  else if (pj) v = v.filter(c => state.membership.get(c).includes(pj));

  if (sort === 'title') v.sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
  else if (sort === 'n') v.sort((a, b) => b.n - a.n);
  else if (sort === 'br') v.sort((a, b) => (b.br - a.br) || (b.mf - a.mf));
  else if (sort === 'ct') v.sort((a, b) => (b.ct || 0) - (a.ct || 0));
  else v.sort((a, b) => (b.ut || b.ct || 0) - (a.ut || a.ct || 0));

  state.view = v;
  renderList(keep === true);
}

// 清單一次只畫一批，捲到底再補下一批。上萬段對話時不用一次建出上萬個按鈕。
const LIST_CHUNK = 200;
let listObserver = null, listShown = 0;
const listItems = new Map();
let selectedItem = null;

function renderList(keep) {
  const wrap = $('#list');
  const scroll = keep ? wrap.scrollTop : 0;
  const want = keep ? Math.max(listShown, LIST_CHUNK) : LIST_CHUNK;
  wrap.textContent = '';
  listObserver?.disconnect();
  listShown = 0;
  listItems.clear();
  selectedItem = null;
  const hits = state.hits;
  if(!state.conv)$('#library').href='files.html'+({gemini:'#gemini',claude:'#knowledge',chatgpt:'#files'}[state.source]||'');
  $('#counts').textContent = '共 '+state.view.length.toLocaleString()+' 段對話';
  if (!state.view.length) { wrap.append(el('p','tp-note',state.index.length?'沒有符合條件的對話':'還沒有對話，請參考首頁的備份步驟。')); return; }
  const sort = $('#sort').value, byDate = ['ut','ct'].includes(sort);
  const now=new Date(); now.setHours(0,0,0,0);
  const week=new Date(now); week.setDate(now.getDate()-(now.getDay()+6)%7);
  let last='';
  const item = c => {
    const date=new Date(1000*((sort==='ct'?c.ct:c.ut)||c.ct||0));
    const label=!date.getTime()?'未標日期':date>=now?'今天':date>=week?'本週':date.getFullYear()+' 年 '+(date.getMonth()+1)+' 月';
    const out = [];
    if (byDate && last!==label) out.push(el('h4','',last=label));
    const it = el('button', 'item '+convSource(c)+(state.conv?.id===c.id?' on':''));
    it.dataset.id = c.id;
    listItems.set(c.id,it);
    if(state.conv?.id===c.id)selectedItem=it;
    const title=el('div','t',c.title);
    if(titleUnits(c.title)>32)title.classList.add('long-title');
    it.appendChild(title);
    const s = el('div', 's');
    it.title=c.title;
    s.append(el('span','',date.getTime()?(date>=now?fmtTime(+date/1000).slice(-5):fmtDate(+date/1000).slice(5)):''));
    s.append(el('span','',c.n+' 則'));
    if(c.br>1) s.append(el('span','br',c.forks?c.forks+' 個分岔':c.br+' 條路徑'));
    if(isFavorite(c)) s.append(el('span','star','★'));
    // 匯入過多份備份時，標出只存在於舊備份的對話
    if (state.multiImport && c.src && state.latest && c.src !== state.latest) {
      const b = el('span', 'badge old', '舊備份');
      b.title = '這個對話只出現在較舊的備份裡，可能已經在 ChatGPT 上刪除';
      s.appendChild(b);
    }
    it.appendChild(s);
    if(state.settings.compact && c.preview) it.append(el('div','preview',firstLine(plainText(richMessage.separateResidue(stripPlaceholder(c.preview)).text.replace(/\ue200[^\ue201]*(?:\ue201|$)/g,'〔視覺化內容〕')),130)||'〔視覺化內容〕'));
    const h = hits && hits.get(c.id);
    if (h && h.snips.length) {
      const sn = el('div', 'snip');
      sn.innerHTML = h.snips.slice(0, 2).join(' … ');
      it.appendChild(sn);
    }
    it.onclick = () => openConv(c.id, state.mode === 'full' ? state.query : '');
    out.push(it);
    return out;
  };
  const more = el('div', 'list-more');
  const grow = n => {
    const frag = document.createDocumentFragment();
    const stop = Math.min(state.view.length, listShown + n);
    for (; listShown < stop; listShown++) frag.append(...item(state.view[listShown]));
    more.before(frag);
    if (listShown >= state.view.length) { more.remove(); listObserver?.disconnect(); }
  };
  wrap.append(more);
  // 即使目前選取最舊的對話，也不用每次搜尋都建立整份清單。
  grow(typeof IntersectionObserver==='undefined'?state.view.length:want);
  wrap.scrollTop=scroll;
  if (more.isConnected) {
    listObserver = new IntersectionObserver(es => {
      if(more.isConnected && es.some(e => e.isIntersecting)) grow(LIST_CHUNK);
    }, { root: wrap, rootMargin: '600px 0px' });
    listObserver.observe(more);
  }
}

/* ===================== 對話顯示 ===================== */

let openToken=0;
async function openConv(id, highlight) {
  const ticket=++openToken;
  if (innerWidth<900) setSidebar(true,false);
  $('#exports').open=false;
  if (innerWidth<=1250) closeTree(false);
  try {
  const r = await fetch('data/conv/' + encodeURIComponent(id) + '.json');
  if (!r.ok) throw Error('HTTP '+r.status);
  const conv = await r.json();
  if(ticket!==openToken)return;
  if(convSvc(id)==='claude'||conv.service==='claude')cleanClaude(conv);
  conv.title=state.byId.get(id)?.title || conv.title;
  flushNames();
  state.conv = conv;
  document.body.classList.remove('zooming');
  state.focus=null;
  if(!conv.current_node || !Object.hasOwn(conv.nodes,conv.current_node)) conv.current_node=descend(conv,conv.root).at(-1);
  state.defaultPath = pathToRoot(conv, conv.current_node || conv.root);
  state.path = state.defaultPath.slice();
  state.highlight = (highlight || '').trim().toLowerCase();
  state.treeExpanded = new Set();

  // 從全文搜尋點進來時，走到「含有關鍵字」的那個節點（可能在別條分支上）
  if (state.highlight) {
    const hit = state.path.find(k=>conv.nodes[k]?.x?.toLowerCase().includes(state.highlight))||findNode(conv, state.highlight);
    if (hit&&!state.path.includes(hit)) state.path = pathThrough(conv, hit);
  }
  $('#home').hidden = $('#empty').hidden = true;

  $('#conv').hidden = false;
  $('#library').href='files.html?conv='+encodeURIComponent(id)+({gemini:'#gemini',claude:'#knowledge'}[convSvc()]||'#files');
  history.replaceState(null, '', '#conv=' + encodeURIComponent(id));
  renderConv();
  selectedItem?.classList.remove('on');
  selectedItem = listItems.get(id);
  selectedItem?.classList.add('on');
  if (!$('#namebox').hidden) fillNameBox();
  if (!$('#treepanel').hidden) renderTree(true);
  else if(state.settings.pin && innerWidth>1250)openTree();
  $('#main').scrollTop = 0;
  if (state.highlight) {
    const m = $('#thread mark');
    if(m)for(let parent=m.parentElement;parent;parent=parent.parentElement)if(parent.tagName==='DETAILS')parent.open=true;
    if (m) m.scrollIntoView({ block: 'center' });
  }
  }catch(e){if(ticket!==openToken)return;console.error(e);$('#home').hidden=$('#conv').hidden=true;$('#empty').hidden=false;$('#intro').textContent='讀取對話失敗，請確認 Coco Reader 仍在執行。'+e.message;}
}

function findNode(conv, q) {
  for (const k in conv.nodes) {
    const n = conv.nodes[k];
    if (n.x && n.x.toLowerCase().includes(q)) return k;
  }
  return null;
}

function renderConversationHeader() {
  const conv = state.conv;
  setConversationTitle($('#ctitle'),conv.title);
  const meta = $('#cmeta');
  meta.textContent = '';
  const ic=state.byId.get(conv.id);
  showStar(ic);
  const add=(t,k)=>meta.appendChild(el('span',k,t));
  add(svcName()+(conv.model?' · '+conv.model:''),'svc '+convSvc());
  if(convSvc()==='gemini'){
    add(conv.activity?'單筆活動':'同一對話');
    if(!Object.values(conv.nodes).some(n=>n.r==='assistant'))add('備份未含文字回覆','br');
  }
  if(conv.create_time) add(fmtDate(conv.create_time)+' 建立','date');
  add((ic?.n??Object.keys(conv.nodes).length)+' 則訊息');
  if(leafCount(conv)>1)add(ic?.forks?ic.forks+' 個分岔':leafCount(conv)+' 條路徑','br');
  if(conv.archived)add('已封存');
  $('#ctitle').title=conv.title+'　更新 '+fmtTime(conv.update_time);
  const badges=ic?groupsOf(ic):[];
  for (const id of badges.slice(0,4)) {
    const info = catInfo(id);
    const s = el('button', 'in-group flat', info.icon + ' ' + catName(id));
    s.title = catName(id)+' · 點一下只看這個分類的對話';
    s.onclick = () => {
      if(state.source && state.source!==convSource(ic))$('#sources').children[0].click();
      $('#proj').value=id;
      $('#proj').onchange();
    };
    meta.appendChild(s);
  }
  if(badges.length>4){
    const more=el('button','in-group flat','＋'+(badges.length-4));
    more.title='管理所有分類';more.onclick=classify;meta.append(more);
  }
}
function renderConv() {
  const conv=state.conv;
  renderConversationHeader();
  const thread = $('#thread');
  thread.textContent = '';
  thread.appendChild(renderThread(conv, state.path, {
    asset: f => localAsset(f),
    defaultPath: state.defaultPath,
    highlight: state.highlight,
    onSwitch: switchTo,
    names: activeNames(),
    svc: convSvc(),
  }));
}

/* 切換分支後，把「剛剛那一則」留在畫面上原本的位置。

   本來是重繪後去找第一個切換器來對齊，切回主線時沒有橘色標記，
   就退回到整串的第一個切換器 —— 畫面於是跳回頂端。*/
function switchTo(pathIdx, nodeId) {
  const main = $('#main');
  const oldEl = $(`#thread [data-node="${CSS.escape(state.path[pathIdx])}"]`);
  const keepY = oldEl ? oldEl.getBoundingClientRect().top : null;

  state.focus=nodeId;
  state.path = state.defaultPath[pathIdx]===nodeId ? state.defaultPath.slice() : state.path.slice(0, pathIdx).concat(descend(state.conv, nodeId));
  renderConv();
  if (!$('#treepanel').hidden) renderTree();

  const newEl = $(`#thread [data-node="${CSS.escape(nodeId)}"]`);
  if (newEl && keepY !== null) {
    main.scrollTop += newEl.getBoundingClientRect().top - keepY;
  } else if (newEl) {
    newEl.scrollIntoView({ block: 'center' });
  }
}

function renderTree(recenter) {
  const conv = state.conv;
  if (!conv) { $('#tp-body').textContent = ''; $('#tp-info').textContent = ''; return; }
  $('#tp-info').textContent = `${Object.keys(conv.nodes).length} 節點 · ${leafCount(conv)} 條分支`;
  renderTreeInto($('#tp-body'), conv, state.path, id => {
    state.focus=id;
    if(!state.path.includes(id)) {
      state.path=state.defaultPath.includes(id)?state.defaultPath.slice():pathThrough(conv,id);
      renderConv();
    }
    renderTree();
    if(innerWidth<=1250)closeTree(false);
    const m=$('#thread [data-node="'+CSS.escape(id)+'"]');
    if(m)m.scrollIntoView({block:'center'});
  }, {
    focus:state.focus,
    pathOnly: $('#tp-forks').checked,
    expanded: state.treeExpanded,
    onToggle: id => {
      state.treeExpanded.has(id) ? state.treeExpanded.delete(id) : state.treeExpanded.add(id);
      renderTree();
    },
    recenter: !!recenter,
  });
}

/* 樹很大時預設收起直線段，不然 1000 多個節點根本翻不完 */
function openTree() {
  if(!state.conv)return;
  $('#treepanel').hidden = false; state.fitSidebar?.(); $('#btn-tree').classList.add('on');
  if (state.conv && !state.treeTouched) {
    $('#tp-forks').checked = Object.keys(state.conv.nodes).length > 200;
  }
  renderTree(true);
}

/* ===================== 全文搜尋 ===================== */

let ftToken = 0;

async function fullSearch(q) {
  q = q.trim().toLowerCase();
  if (!q) return;
  const token = ++ftToken;          // 新的搜尋會取消掉還在跑的舊搜尋
  state.query = q;
  state.mode = 'full';
  state.hits = new Map();
  $('#btn-full').classList.add('on');
  const counts = $('#counts');
  const hits = state.hits;
  applyFilters();

  try {
    // 逐片載入、掃完就丟，不把 70MB 全文留在記憶體裡。
    // 掃這一片的同時先去抓下一片，讀檔和比對可以重疊進行。
    const get = i => {
      const p = fetch(`data/ft/ft-${String(i).padStart(3, '0')}.json`)
        .then(r => { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); });
      p.catch(() => {});               // 搜尋被取代時，沒人等的那一片失敗也不要報錯
      return p;
    };
    let next = state.ftShards ? get(0) : null;
    for (let i = 0; i < state.ftShards; i++) {
      counts.textContent = `搜尋中… ${i + 1}/${state.ftShards}（已命中 ${hits.size}）`;
      const shard = await next;
      if (token !== ftToken) return;   // 已被新的搜尋取代
      next = i + 1 < state.ftShards ? get(i + 1) : null;
      for (const id in shard) {
        const body = shard[id];
        let pos = body.indexOf(q);
        if (pos < 0) continue;
        const snips = [];
        while (pos >= 0) {
          const a = Math.max(0, pos - 40), b = Math.min(body.length, pos + q.length + 60);
          snips.push((a > 0 ? '…' : '') + esc(body.slice(a, pos)) + '<mark>'
              + esc(body.slice(pos, pos + q.length)) + '</mark>'
              + esc(body.slice(pos + q.length, b)) + (b < body.length ? '…' : ''));
          if(snips.length===2)break;
          pos = body.indexOf(q, pos + q.length);
        }
        hits.set(id, {snips});
      }
      if(i%8===0||i===state.ftShards-1)applyFilters(i>0);
    }
    counts.textContent=`全文命中 ${state.view.length} 段對話`;
  } catch (e) {
    if (token === ftToken) counts.textContent = '搜尋失敗：' + e.message + '（請重試）';
  }
}

/* ===================== 匯出 ===================== */

function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 8000);
}
function safeName(s) {
  const stem=Array.from(s||'conversation').slice(0,60).join('')
    .replace(/[\\/:*?"<>|\x00-\x1f]/g,'_').replace(/[. ]+$/,'')||'conversation';
  return /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(stem)?'_'+stem:stem;
}

function exportMd() {
  const conv = state.conv;
  if (!conv) return;
  const nm = nameFor(conv.id);
  const uName = nm.u || '你';
  const aName = nm.a || svcName();
  const out = [`# ${conv.title}`, '',
    `建立：${fmtTime(conv.create_time)}　更新：${fmtTime(conv.update_time)}`, ''];
  for (let i = 1; i < state.path.length; i++) {
    const n = conv.nodes[state.path[i]];
    if (!n || !n.x || n.k === 'recap') continue;
    out.push(`## ${n.r === 'user' ? uName : aName}${n.m ? '（' + n.m + '）' : ''}　${fmtTime(n.t)}`,
      '', n.x, '');
  }
  download(new Blob([out.join('\n')], { type: 'text/markdown;charset=utf-8' }),
    safeName(conv.title) + '.md');
}

/* 把目前這條路徑攤成 SillyTavern 訊息，並沿路收集 swipes。

   逐則對齊，不是「有分岔就切開」：
   每個位置把還活著的各分支拿出同一則來比，
     - 內容全都一樣 → 只輸出一次、不做 swipes，全部分支繼續往下
       （ChatGPT 重新生成時會連使用者訊息一起複製，這樣才不會出現
        ["問A","問A"] 這種重複的 swipes）
     - 內容有不同 → 收成 swipes（去重），只有和使用中版本相同的分支繼續往下

   這樣巢狀情形才對：改過提問、又在改過的那版重新生成，
   使用者訊息和助理回覆會各自都有自己的 swipes。

   思考節點（thoughts / recap）沒有內文，會直接跨過去，
   所以會思考的模型分岔在思考層也抓得到。*/
const ST_MAX_LIVE = 40;   // 分支爆炸時的保險，避免一個位置比對上百個版本

function isContentNode(n) {
  return !!(n && n.x && n.k !== 'recap' && n.k !== 'thoughts');
}

/* 從 id 的子節點往下找「下一批有內文的節點」，中間的思考節點跨過去 */
function nextContent(conv, id) {
  const out = [];
  const stack = ((conv.nodes[id] || {}).c || []).slice();
  let guard = 0;
  while (stack.length && guard++ < 500) {
    const k = stack.shift();
    const n = conv.nodes[k];
    if (!n) continue;
    if (isContentNode(n)) out.push(k);
    else stack.push(...(n.c || []));
  }
  return out;
}

function rootContent(conv) {
  return nextContent(conv, conv.root);
}

function stMessages(conv, path) {
  const seq = path.filter(id => isContentNode(conv.nodes[id]));   // 使用中的那條
  const out = [];
  let live = rootContent(conv);

  for (const cur of seq) {
    const n = conv.nodes[cur];
    const curText = (n.x || '').trim();
    if (!live.includes(cur)) live = [cur];          // 保險：對不上就只跟著路徑走

    // 只跟同角色的版本比，避免把使用者訊息和助理回覆混成同一則的 swipes
    const same = live.filter(k => (conv.nodes[k] || {}).r === n.r).slice(0, ST_MAX_LIVE);
    const texts = same.map(k => (conv.nodes[k].x || '').trim());
    const distinct = [];
    for (const t of texts) if (!distinct.includes(t)) distinct.push(t);

    const rec = { id: cur, node: n, text: curText };
    if (distinct.length > 1) {
      rec.swipes = distinct;
      rec.swipeId = Math.max(0, distinct.indexOf(curText));
    }
    out.push(rec);

    // 只有和使用中版本內容相同的分支能繼續往下
    const keep = same.filter(k => (conv.nodes[k].x || '').trim() === curText);
    const nxt = [];
    for (const k of (keep.length ? keep : [cur])) {
      for (const c of nextContent(conv, k)) if (!nxt.includes(c)) nxt.push(c);
    }
    live = nxt;
  }
  return out;
}

/* SillyTavern 的 .jsonl：第一行是 metadata 標頭，之後每行一則訊息。
   ChatGPT 的分支剛好對應 SillyTavern 的 swipes（同一則訊息的多個版本），
   所以有分支的回覆會把所有版本一起帶進去，在 ST 裡可以左右滑。*/
function stDate(d) {
  const M = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
    'August', 'September', 'October', 'November', 'December'];
  let h = d.getHours();
  const ap = h >= 12 ? 'PM' : 'AM';
  h = h % 12 || 12;
  return `${M[d.getMonth()]} ${d.getDate()}, ${d.getFullYear()} ${h}:${String(d.getMinutes()).padStart(2, '0')}${ap}`;
}

function exportJsonl() {
  const conv = state.conv;
  if (!conv) return;
  const nm = nameFor(conv.id);
  const uName = nm.u || '你';
  const aName = nm.a || svcName();

  const lines = [JSON.stringify({
    user_name: uName,
    character_name: aName,
    create_date: stDate(new Date((conv.create_time || Date.now() / 1000) * 1000)),
    chat_metadata: { chatgpt_conversation_id: conv.id, title: conv.title },
  })];

  for (const rec of stMessages(conv, state.path)) {
    const n = rec.node;
    const isUser = n.r === 'user';
    const e = {
      name: isUser ? uName : aName,
      is_user: isUser,
      is_system: false,
      send_date: stDate(new Date((n.t || conv.create_time || 0) * 1000)),
      mes: rec.text,
      extra: {},
    };
    if (rec.swipes) {
      e.swipes = rec.swipes;
      e.swipe_id = rec.swipeId;
      e.mes = rec.swipes[rec.swipeId];
    }
    lines.push(JSON.stringify(e));
  }

  download(new Blob([lines.join('\n') + '\n'], { type: 'application/json;charset=utf-8' }),
    safeName(conv.title) + '.jsonl');
}

/* 匯出成一個獨立的 HTML：含整棵分支樹、分支切換器、分支圖，
   圖片與附件直接內嵌成 data URI，檔案本身就能單獨拿去別台電腦開。*/
async function exportHtml(withAssets) {
  const conv = state.conv;
  if (!conv) return;
  const exportPath=state.path.slice();
  const btn = $('#btn-html');
  const label = btn.innerHTML;
  btn.disabled = true;

  try {
    // 收集這個對話用到的圖片（所有分支，不只目前這條）。
    // 只內嵌圖片：zip / 文件內嵌進去會讓單檔暴增到幾十 MB，
    // 而那些檔案在備份資料夾裡本來就拿得到。
    const wanted = new Set();
    for (const k in conv.nodes) {
      const n = conv.nodes[k];
      for (const im of n.img || []) if (im.f) wanted.add(im.f);
      for (const f of n.att || []) if (f.f && (f.mt || '').startsWith('image/')) wanted.add(f.f);
      for (const f of n.out || []) if (f.f && (f.mt || '').startsWith('image/')) wanted.add(f.f);
    }

    const assets = {};
    if (withAssets) {
      let i = 0;
      for (const f of wanted) {
        i++;
        btn.textContent = `內嵌檔案 ${i}/${wanted.size}…`;
        const url = localAsset(f);
        if (!url) continue;
        try {
          const r = await fetch(url);
          if (!r.ok) continue;
          const blob = await r.blob();
          assets[f] = await new Promise((res, rej) => {
            const fr = new FileReader();
            fr.onload = () => res(fr.result);
            fr.onerror = rej;
            fr.readAsDataURL(blob);
          });
        } catch (e) { /* 檔案不在就跳過 */ }
      }
    }

    btn.textContent = '產生 HTML…';
    const textResource=async url=>{const r=await fetch(url);if(!r.ok)throw Error('缺少 '+url);return r.text()};
    // 圖示只內嵌這段對話用得到的幾個，整包 icons.js 有 390 KB
    const rawConv = JSON.stringify({...conv,_memo:undefined});
    const iconMap = await richMessage.iconSubset(rawConv);
    const [css, core, tpl] = await Promise.all([
      textResource('style.css?v=148'),
      Promise.all(['marked.js','visual.js','components.js','core.js'].map(f=>textResource(f+'?v=148')))
        .then(([m,v,c,k])=>[m,v,'globalThis.richIcons='+JSON.stringify(iconMap),c,k].join('\n;\n')),
      textResource('export-template.html?v=148'),
    ]);

    // 對話內容裡可能有 "</script>"，直接塞進 <script> 會把標籤提早關掉，
    // 所以把 < 跳脫掉（JSON 裡的 < 只會出現在字串值中，改成 < 仍然合法）
    const escapeScript = json => json
      .replace(/</g, '\\u003c')
      .replace(/\u2028/g, '\\u2028')
      .replace(/\u2029/g, '\\u2029');

    const forScript = o => escapeScript(JSON.stringify(o));
    const parts={'/*__CSS__*/':css,'/*__CORE__*/':core.replace(/<\/script/gi,'<\\/script'),
      '"__CONV__"':escapeScript(rawConv),'"__ASSETS__"':forScript(assets),
      '"__NAMES__"':forScript(nameFor(conv.id)),'__TITLE__':esc(conv.title),
      '"__READING__"':forScript({theme:state.settings.theme,size:state.settings.size,path:exportPath})};
    const html=tpl.replace(/\/\*__(?:CSS|CORE)__\*\/|"__(?:CONV|ASSETS|NAMES|READING)__"|__TITLE__/g,k=>parts[k]);

    download(new Blob([html], { type: 'text/html;charset=utf-8' }),
      safeName(conv.title) + '.html');
  } catch (e) {
    alert('匯出失敗：' + e.message);
  } finally {
    btn.innerHTML = label;$('#exports').open=false;
    btn.disabled = false;
  }
}

/* ===================== 名稱面板 ===================== */

let nmTimer = null;
function flushNames() {
  if (nmTimer !== null) return saveNameBox();
}
function refreshSpeakers() {
  const nm = activeNames();
  const a = nm.a || svcName();
  for (const box of $('#thread').children) {
    const n = state.conv.nodes[box.dataset.node];
    if (!n) continue;
    const label = box.querySelector('.speaker-name');
    if (label) label.textContent = n.r === 'user' ? nm.u || '你' : n.m ? a + ' · ' + n.m : a;
  }
}
function fillNameBox() {
  const lbl = [...document.querySelectorAll('#namebox label')][1];
  if (lbl) lbl.childNodes[0].nodeValue = svcName() + ' 顯示為';
  const own = ((state.settings.names || {})[state.conv ? state.conv.id : ''] || {});
  const d = (state.settings.names || {})._default || {};
  $('#nm-user').value = own.u || '';
  $('#nm-asst').value = own.a || '';
  $('#nm-user').placeholder = d.u || '你';
  $('#nm-asst').placeholder = d.a || svcName();
  $('#nm-apply').checked = !!state.settings.applyNames;
  updateNameHint();
}
function updateNameHint() {
  const eff = nameFor(state.conv && state.conv.id);
  $('#nm-hint').textContent = (eff.u || eff.a)
    ? `目前會顯示成「${eff.u || '你'} / ${eff.a || svcName()}」`
    : '留白就是用預設值。這裡只改顯示與匯出，原始文本不動。';
}

async function saveNameBox() {
  clearTimeout(nmTimer);
  nmTimer = null;
  if (!state.conv) return;
  const m = state.settings.names || (state.settings.names = {});
  const u = $('#nm-user').value.trim();
  const a = $('#nm-asst').value.trim();
  if (u || a) m[state.conv.id] = { u, a };
  else delete m[state.conv.id];
  state.settings.applyNames = $('#nm-apply').checked;
  updateNameHint();
  refreshSpeakers();
  await saveSettings();
}

async function setAsDefault() {
  if (!state.conv) return;
  clearTimeout(nmTimer);
  nmTimer = null;
  const m = state.settings.names || (state.settings.names = {});
  const u = $('#nm-user').value.trim();
  const a = $('#nm-asst').value.trim();
  m._default = { u, a };
  delete m[state.conv.id];
  state.settings.applyNames = $('#nm-apply').checked;
  fillNameBox();
  refreshSpeakers();
  const ok = await saveSettings();
  $('#nm-hint').textContent = ok ? '已設為所有對話的預設名稱' : '存檔失敗（設定只留在這次瀏覽）';
}

/* ===================== 側欄收合 =====================
   小螢幕上側欄佔掉一大塊，收起來看對話比較舒服。
   狀態存在 settings.json，下次開啟維持原樣。*/
function setSidebar(off, save) {
  document.querySelector('#app').classList.toggle('side-off', off);
  $('#side-show').hidden = !off;
  if (save && innerWidth>=900) {
    state.settings.sidebarOff = off;
    saveSettings();
  }
}

function initSidebar() {
  // 沒設定過時，視窗窄就預設收起來
  const off = innerWidth<900 || !!state.settings.sidebarOff;
  setSidebar(off, false);
  $('#side-hide').onclick = () => setSidebar(true, true);
  $('#side-show').onclick = () => setSidebar(false, true);
  document.addEventListener('keydown', e => {
    if (e.key === 'b' && (e.ctrlKey || e.metaKey) && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      setSidebar(!document.querySelector('#app').classList.contains('side-off'), true);
    }
  });
}

/* ===================== 啟動 ===================== */

function showHome(clearHash = true) {
  ++openToken;
  closeTree(false);
  flushNames();
  state.conv = null;
  state.path = [];
  state.defaultPath = [];
  state.highlight = '';
  state.focus = null;
  selectedItem?.classList.remove('on');
  selectedItem = null;
  document.body.classList.remove('zooming');
  $('#exports').open = false;
  $('#conv').hidden = $('#empty').hidden = true;
  $('#thread').textContent = '';
  $('#ctitle').textContent = '';
  $('#cmeta').textContent = '';
  $('#ctitle').title = '';
  $('#library').href = 'files.html'+({gemini:'#gemini',claude:'#knowledge',chatgpt:'#files'}[state.source]||'');
  $('#home').hidden = false;
  $('#main').scrollTop = 0;
  if (innerWidth < 900) setSidebar(true,false);
  if (clearHash && location.hash) history.replaceState(null, '', location.pathname + location.search);
}

function setupHome(index) {
  if(index.skipped){
    const warning=$('#import-warning');
    warning.hidden=false;
    for(const [svc,kept] of Object.entries(index.skipped)){
      warning.append(el('div','',svcName(svc)+(kept?' 這次未更新，暫時顯示上次的內容。':' 這次沒有可讀取的資料，已略過。')));
    }
    warning.append(el('small','','其他平台仍可閱讀。放入新備份後重新啟動，或用 --rebuild 重新建立索引。'));
  }
  const stats = $('#home-stats');
  for (const id of ['chatgpt','claude','gemini']) {
    const n = state.index.filter(c => convSource(c) === id).length;
    if (!n) continue;
    const label = el('span'), dot = el('i');
    dot.style.background = 'var(--' + (id === 'chatgpt' ? 'gpt' : id) + ')';
    label.append(dot,svcName(id)+' '+n.toLocaleString('zh-TW')+' 筆');
    stats.append(label);
  }
  if (state.index.length && index.built) stats.append(el('span','','索引更新於 '+fmtTime(index.built)));
  if (index.library_only) {
    stats.textContent='已匯入 Claude 檔案。加入對話備份後也能在這裡閱讀。';
    $('#start-label').textContent='開啟檔案庫';
  } else if (!state.index.length) {
    stats.textContent = '尚未匯入備份。放好備份檔後，請關閉程式再重新開啟。';
    $('#start-label').textContent = '查看匯入步驟';
  }
  $('#go-home').onclick = () => showHome();
  $('#home-prefs').onclick = () => $('#settings').click();
  $('#home-start').onclick = () => {
    if (index.library_only) return location.assign('files.html#knowledge');
    if (!state.index.length) return $('#home .steps3').scrollIntoView({block:'start'});
    if (!state.view.length) {
      setSidebar(false,false);
      $('#q').focus();
      return;
    }
    openConv(state.view[0].id,state.mode === 'full' ? state.query : '');
  };
  for (const link of document.querySelectorAll('#home a[href^="#"]')) {
    link.onclick = e => {
      e.preventDefault();
      $(link.getAttribute('href')).scrollIntoView({block:'start'});
    };
  }
}

function initSplitter() {
  const handle = $('#splitter'), app = $('#app'), standard = 328;
  const max = () => Math.min(560, Math.floor(innerWidth * .44),
    innerWidth > 1250 && !$('#treepanel').hidden ? innerWidth - Math.min(540,Math.floor(innerWidth*.31)) - 470 : 560);
  let width, drag;
  function draw(value) {
    const limit = max();
    width = Math.max(272, Math.min(Math.max(272,limit), Math.round(Number(value) || standard)));
    app.style.setProperty('--nav-width', width+'px');
    handle.setAttribute('aria-valuemin','272');
    handle.setAttribute('aria-valuemax',String(Math.max(272,limit)));
    handle.setAttribute('aria-valuenow',String(width));
    handle.setAttribute('aria-valuetext',width+' 像素');
  }
  function save() {
    state.settings.sidebarWidth = width;
    saveSettings();
  }
  function restore() { draw(state.settings.sidebarWidth); }
  state.fitSidebar = restore;
  restore();
  handle.onpointerdown = e => {
    if (innerWidth<900 || drag || e.button!==0) return;
    handle.setPointerCapture(e.pointerId);
    drag = {id:e.pointerId,x:e.clientX,width};
    app.classList.add('sizing');
  };
  handle.onpointermove = e => {
    if (drag && e.pointerId===drag.id) draw(drag.width + e.clientX-drag.x);
  };
  function finish(e) {
    if (!drag || drag.id!==e.pointerId) return;
    drag=null;
    app.classList.remove('sizing');
    if (e.type==='pointerup') save();
    else restore();
  }
  handle.onpointerup = handle.onpointercancel = handle.onlostpointercapture = finish;
  handle.ondblclick = () => {draw(standard);save()};
  handle.onkeydown = e => {
    const step = e.shiftKey ? 32 : 8;
    const next = {ArrowLeft:width-step,ArrowRight:width+step,Home:standard,End:max()}[e.key];
    if (!Number.isFinite(next)) return;
    e.preventDefault(); draw(next); save();
  };
  let mobile = innerWidth<900;
  addEventListener('resize',() => {
    if (mobile !== (innerWidth<900)) {
      mobile = innerWidth<900;
      setSidebar(mobile || !!state.settings.sidebarOff,false);
    }
    if (!drag) restore();
  });
}

async function init() {
  const [d, groups] = await Promise.all([
    fetch('data/index.json').then(r => r.json()),
    fetch('data/groups.json').then(r => r.ok ? r.json() : []).catch(() => []),
    initNames(),
    initSettings(),
  ]);
  state.index = d.convs;
  state.byId = new Map(state.index.map(c => [c.id,c]));
  state.ftShards = d.ft_shards;
  state.service = d.service || 'chatgpt';
  loadTitles();
  $('#rename-title').onclick=editTitle;
  $('#classify').onclick=classify;
  $('#refresh-reader').onclick=()=>location.reload();
  state.latest = d.latest || '';
  state.multiImport = (d.imports || []).filter(Boolean).length > 1;
  state.groups = groups;
  indexCategories();
  state.source='';
  for(const [id,title] of [['','全部'],['chatgpt','ChatGPT'],['claude','Claude'],['gemini','Gemini']]){
    const n=state.index.filter(c=>!id||convSource(c)===id).length;
    const b=el('button',id?'':'on');
    if(id)b.append(el('i'));
    b.append(title,el('small','',n>=10000?(n/10000).toFixed(1)+'萬':n));
    b.title=title+' · '+n+' 段對話';
    b.disabled=n===0;
    b.onclick=()=>{state.source=id;$('#proj').value='';fillProjects();
      for(const e of $('#sources').children)e.classList.toggle('on',e===b);
      applyFilters()};
    $('#sources').append(b);
  }
  setupPrefs();
  initSidebar();
  initSplitter();
  setupHome(d);
  fillProjects();
  applyFilters();

  const hashId=()=>{
    const m=location.hash.match(/conv=([^&]+)/);
    try{return m?decodeURIComponent(m[1]):''}catch{return ''}
  };
  const initial=state.byId.get(hashId());
  if(initial)openConv(initial.id,'');
  else showHome(false);
  addEventListener('hashchange',()=>{
    const id=hashId();
    if(!id)return showHome(false);
    if(id&&id!==state.conv?.id&&state.byId.has(id))openConv(id,'');
  });
  if(state.settings.pin && innerWidth>1250){$('#tp-forks').checked=true;state.treeTouched=true}
  $('.mask').onclick=()=>setSidebar(true,false);
  let timer;
  function search(full,wait=0){
    clearTimeout(timer);ftToken++;
    state.mode=full?'full':'title';state.hits=null;state.query='';
    $('#btn-full').classList.toggle('on',full);$('#by-title').classList.toggle('on',!full);
    $('#q').placeholder=full?'搜尋所有分支':'搜尋標題';
    timer=setTimeout(()=>{if(full&&$('#q').value.trim())fullSearch($('#q').value);else applyFilters()},wait);
  }
  $('#q').oninput=()=>search(state.mode==='full',state.mode==='full'?380:90);
  $('#q').onkeydown=e=>{if(e.isComposing)return;
    if(e.key==='Enter')search(true);
    if(e.key==='Escape'){$('#q').value='';search(false)}
  };
  $('#btn-full').onclick=()=>{search(true);$('#q').focus()};
  $('#by-title').onclick=()=>{search(false);$('#q').focus()};
  $('#proj').onchange = () => applyFilters();
  $('#proj-name').onclick = renameGroup;
  $('#proj-save').onclick = e => { e.preventDefault(); exportNames(); };
  $('#f-branch').onchange = applyFilters;
  $('#f-star').onchange = applyFilters;
  $('#sort').onchange = applyFilters;
  $('#btn-tree').onclick = () => {
    if ($('#treepanel').hidden) openTree();
    else closeTree(true);
  };
  $('#tp-close').onclick = () => closeTree(true);
  $('#tp-forks').onchange = () => { state.treeTouched = true; renderTree(true); };
  $('#btn-png').onclick=openPng;
  $('#btn-md').onclick = exportMd;
  $('#btn-html').onclick = () => exportHtml($('#embed-assets').checked);
  $('#btn-jsonl').onclick = exportJsonl;
  document.addEventListener('click',e=>{
    if(!e.target.closest('#exports')||e.target.closest('.menu button'))$('#exports').open=false;
  });
  $('#prefs').onclose=flushNames;
  for (const id of ['#nm-user', '#nm-asst']) {
    $(id).addEventListener('input', () => {
      clearTimeout(nmTimer);
      nmTimer = setTimeout(()=>{nmTimer=null;saveNameBox()}, 400);
    });
  }
  $('#nm-apply').onchange = saveNameBox;
  $('#nm-default').onclick = setAsDefault;
  document.addEventListener('keydown', e => {
    if($('#prefs').open||document.querySelector('dialog[open]'))return;
    if(e.key==='Escape'){
      if($('#exports').open)$('#exports').open=false;
      else if(!$('#treepanel').hidden) closeTree(true);
      else if(innerWidth<900)setSidebar(true,false);
    }
    if(e.key==='/'&&!e.target.matches('input,textarea,select')){e.preventDefault();setSidebar(false,false);$('#q').focus()}
  });
}
function convSource(c){return c.svc||(['gemini','claude'].includes(state.service)?state.service:'chatgpt')}
function closeTree(manual){
  $('#treepanel').hidden=true;state.fitSidebar?.();$('#btn-tree').classList.remove('on');
  if(manual&&innerWidth>1250&&state.settings.pin){state.settings.pin=false;$('#pin').checked=false;saveSettings()}
}
function setupPrefs(){
  const s=state.settings;
  function apply(){
    reading(s);
    $('#font').value=s.size||17;$('#size').textContent=$('#font').value+' px';
    $('#summary').textContent=({light:'淺色',dark:'深色'}[s.theme]||'系統')+' · '+$('#size').textContent;
    for(const b of $('#themes').children){b.classList.toggle('on',b.dataset.theme===(s.theme||'auto'));b.setAttribute('aria-pressed',b.classList.contains('on'))}
    $('#compact').checked=!!s.compact;$('#pin').checked=!!s.pin;
    document.body.classList.toggle('compact',!!s.compact);
  }
  const save=async()=>{$('#save-note').textContent=await saveSettings()?'':'設定無法寫入，僅本次生效。'};
  apply();matchMedia('(prefers-color-scheme:dark)').addEventListener('change',apply);
  $('#appearance').onclick=$('#settings').onclick=()=>{
    $('#namebox').hidden=!state.conv;if(state.conv)fillNameBox();$('#prefs').showModal()};
  $('#space-check').onclick=async function(){
    const area=$('#space-info');
    area.hidden=false;area.textContent='正在統計檔案大小…';this.disabled=true;
    const size=n=>{
      if(n===null)return '未統計';
      const i=Math.min(3,Math.max(0,Math.floor(Math.log(n||1)/Math.log(1024))));
      return (n/1024**i).toLocaleString('zh-TW',{maximumFractionDigits:2})+' '+['B','KiB','MiB','GiB'][i];
    };
    try{
      const r=await fetch('api/storage',{cache:'no-store'});
      if(!r.ok)throw Error();
      const usage=await r.json();
      area.replaceChildren();
      for(const [label,key] of [['對話索引','index'],['解壓資料與附件','export'],['仍在此處的已匯入 ZIP','archives']]){
        const row=el('div');row.append(el('span','',label),el('strong','',size(usage[key])));area.append(row);
      }
      area.append(el('p','',(usage.export===null?'舊版資料夾未單獨統計解壓檔。':'')+'索引與附件供閱讀使用，請保留。確認匯入完整後，可將原始 ZIP 移到其他磁碟備存。'));
    }catch{area.textContent='無法統計，請確認 Coco Reader 仍在執行。'}
    finally{this.disabled=false;this.textContent='重新統計'}
  };
  $('#done').onclick=()=>$('#prefs').close();
  $('#prefs').onclick=e=>{if(e.target===$('#prefs')&&!e.target.matches(':hover'))e.target.close()};
  for(const b of $('#themes').children)b.onclick=()=>{s.theme=b.dataset.theme;apply();save()};
  const size=n=>{s.size=Math.max(12,Math.min(30,n));apply()};
  $('#font').oninput=e=>size(+e.target.value);$('#font').onchange=save;
  for(const [k,d] of [['minus',-1],['plus',1],['reset',0]])$('#'+k).onclick=()=>{size(d?+$('#font').value+d:17);save()};
  $('#compact').onchange=e=>{s.compact=e.target.checked;apply();renderList(true);save()};
  $('#pin').onchange=e=>{s.pin=e.target.checked;if(s.pin&&innerWidth>1250){state.treeTouched=true;$('#tp-forks').checked=true;openTree()}else closeTree(false);save()};
  matchMedia('(max-width:899px)').onchange=e=>setSidebar(e.matches||s.sidebarOff,false);
  matchMedia('(max-width:1250px)').onchange=e=>{if(e.matches)closeTree(false);else if(s.pin)openTree()};
}
// Only the in-memory list gets the overlay. Never export the title map.
function loadTitles(){
  let t=state.settings.titles;
  if(!t||typeof t!=='object'||Array.isArray(t))t=state.settings.titles={};
  for(const c of state.index){
    c.originalTitle=c.title;
    const custom=t[convSource(c)+'/'+c.id];
    if(typeof custom==='string'&&custom.trim())c.title=custom;
  }
}
function editTitle(){
  const c=state.byId.get(state.conv?.id);
  if(!c)return;
  const key=convSource(c)+'/'+c.id, titles=state.settings.titles;
  const dlg=$('#title-dialog'),field=$('#title-input'),error=$('#title-error');
  const reset=$('#title-reset'),cancel=$('#title-cancel'),save=$('#title-save');
  let busy=false;
  field.value=c.title;
  $('#original-title').textContent=c.originalTitle;
  error.textContent='';
  reset.disabled=!Object.hasOwn(titles,key);
  cancel.onclick=()=>dlg.close();
  dlg.oncancel=e=>{if(busy)e.preventDefault()};
  async function commit(value){
    if(busy)return;
    if(value!==c.originalTitle&&(!value||value.length>180)){
      error.textContent='請輸入 1～180 個字的標題。';
      field.focus();return;
    }
    if(value===c.title&&!(value===c.originalTitle&&Object.hasOwn(titles,key))){dlg.close();return}
    const prev=titles[key];
    busy=save.disabled=cancel.disabled=reset.disabled=field.readOnly=true;
    if(value===c.originalTitle)delete titles[key];
    else titles[key]=value;
    const ok=await saveSettings();
    busy=save.disabled=cancel.disabled=field.readOnly=false;
    if(!ok){
      if(prev===undefined)delete titles[key];else titles[key]=prev;
      reset.disabled=prev===undefined;
      error.textContent=saveProblem();
      return;
    }
    c.title=value;
    if(state.conv?.id===c.id){
      state.conv.title=value;
      setConversationTitle($('#ctitle'),value);
      $('#ctitle').title=value+'　更新 '+fmtTime(state.conv.update_time);
    }
    dlg.close();
    applyFilters(true);
  }
  reset.onclick=()=>commit(c.originalTitle);
  $('#title-form').onsubmit=e=>{e.preventDefault();return commit(field.value.trim())};
  dlg.showModal();field.select();
}
function isFavorite(c){
  const key=convSource(c)+'/'+c.id;
  return state.settings.stars?.[key]??!!c.st;
}
function showStar(c){
  const b=$('#favorite');
  b.hidden=!c;
  if(!c)return;
  const on=isFavorite(c);
  b.setAttribute('aria-pressed',String(on));
  b.setAttribute('aria-label',b.title=on?'移除這段對話的星號':'將這段對話加入星號');
  b.onclick=async()=>{
    const stars=state.settings.stars??={};
    const key=convSource(c)+'/'+c.id;
    const prev=isFavorite(c);
    stars[key]=!prev;
    b.disabled=true;
    try{
      showStar(c);
      const info=listItems.get(c.id)?.querySelector('.s');
      if($('#f-star').checked)applyFilters(true);
      else if(info){
        if(prev)info.querySelector('.star')?.remove();
        else info.append(el('span','star','★'));
      }
      if(!await saveSettings()){
        stars[key]=prev;
        if(state.conv?.id===c.id)showStar(c);
        applyFilters();alert(saveProblem());
      }
    }finally{b.disabled=false}
  };
}

// Use an off-screen copy to reflow the viewer's own cards at the requested
// width. No embedded page, script, external media, or imported CSS is run.
const paperWidth=n=>Math.min(2560,Math.max(640,Math.round(Number(n)||1080)));
const paperMargin=w=>Math.max(38,Math.min(140,Math.round(w*.0722)));
const cssNumber=v=>parseFloat(v)||0;
const hasInk=c=>c&&c!=='transparent'&&c!=='rgba(0, 0, 0, 0)';
function roundPath(ctx,x,y,w,h,r){
  ctx.beginPath();
  if(r&&ctx.roundRect)ctx.roundRect(x,y,w,h,r);
  else ctx.rect(x,y,w,h);
}
function drawCard(ctx,card,left,top,width){
  const k=width/card.width;
  ctx.save();ctx.translate(left,top);ctx.scale(k,k);
  roundPath(ctx,0,0,card.width,card.height,13);
  ctx.clip();ctx.fillStyle=card.background;ctx.fillRect(0,0,card.width,card.height);
  for(const v of card.items){
    ctx.globalAlpha=v.alpha??1;
    const {x,y,w,h}=v;
    if(v.type==='box'){
      if(hasInk(v.bg)){ctx.fillStyle=v.bg;roundPath(ctx,x,y,w,h,v.r);ctx.fill()}
      if(v.edge&&hasInk(v.color)){
        const d=Math.min(v.edge,w/2,h/2);
        ctx.lineWidth=d;ctx.strokeStyle=v.color;
        roundPath(ctx,x+d/2,y+d/2,w-d,h-d,v.r.map(n=>Math.max(0,n-d/2)));ctx.stroke();
      }
    }else if(v.type==='text'){
      ctx.fillStyle=v.color;ctx.font=v.font;ctx.textAlign='left';ctx.textBaseline='middle';
      if('letterSpacing' in ctx)ctx.letterSpacing=v.spacing||'0px';
      ctx.fillText(v.text,x,y+h/2,w+.6);
    }else if(v.type==='image'&&v.image){
      ctx.save();roundPath(ctx,x,y,w,h,v.r||0);ctx.clip();
      ctx.drawImage(v.image,x,y,w,h);ctx.restore();
    }
  }
  ctx.restore();
}
function cssTextLines(node,rect,style,alpha,items){
  const raw=node.nodeValue;
  if(!raw.trim())return;
  const range=document.createRange();
  const pre=style.whiteSpace.startsWith('pre');
  const font=style.fontStyle+' '+style.fontWeight+' '+style.fontSize+' '+style.fontFamily;
  const emit=(text,r)=>{
    if(!pre)text=text.replace(/[ \n\r\t]+/g,' ');
    if(!text.trim()||!r.width||!r.height)return;
    items.push({type:'text',x:r.left-rect.left,y:r.top-rect.top,w:r.width,h:r.height,
      text,font,spacing:style.letterSpacing==='normal'?null:style.letterSpacing,color:style.color,alpha});
  };
  range.selectNodeContents(node);
  const lines=range.getClientRects();
  if(lines.length<=1){if(lines.length)emit(raw,lines[0]);return}
  // Ask the layout engine where lines break. Use a single draw call for
  // each run to keep kerning, joined emoji, and accented letters intact.
  // 換行點用二分搜尋找：每行只量 log(n) 個字，不必每個字都量一次。
  const n=raw.length;
  const next=i=>i+(raw.codePointAt(i)>65535?2:1);
  const seek=i=>{   // 從 i 開始第一個有寬度的字
    if(i>0&&i<n&&(raw.charCodeAt(i)&0xFC00)===0xDC00)i++;
    for(;i<n;i=next(i)){
      range.setStart(node,i);range.setEnd(node,next(i));
      const r=range.getBoundingClientRect();
      if(r.width>.01&&r.height)return {i,r};
    }
    return {i:n,r:null};
  };
  let at=seek(0);
  while(at.r){
    const top=at.r.top;
    let lo=next(at.i),hi=n;
    while(lo<hi){const mid=(lo+hi)>>1,p=seek(mid);if(!p.r||Math.abs(p.r.top-top)>1)hi=mid;else lo=mid+1}
    const nx=seek(lo),to=nx.r?nx.i:n;
    range.setStart(node,at.i);range.setEnd(node,to);
    emit(raw.slice(at.i,to),range.getBoundingClientRect());
    at=nx;
  }
}
async function snapshotVisual(source,available,sz){
  const root=el('div','body png-snapshot');
  root.setAttribute('aria-hidden','true');
  root.inert=true;
  const cssWidth=Math.round(Math.min(1250,Math.max(310,available*20/sz)));
  root.style.width=cssWidth+'px';
  const cards=new Map(),loads=[];
  // Clone only the selected viewer UI, retaining its choices and chart pixels.
  function clone(e){
    if(e.nodeType===3)return e.cloneNode();
    if(e.nodeType!==1||e.matches('iframe,object,embed,script,style,link,video,audio,source,.raw,.think,.att,.ui-fallback,.ui-missing,.ui-clip,.ui-cite,.ui-query,.vhead button,[hidden]'))return null;
    if(e.matches('img')&&!/^data:image\/(png|jpeg|webp|gif);base64,/i.test(e.getAttribute('src')||''))return null;
    if(e.matches('svg'))return e.cloneNode(true);
    const copy=e.cloneNode(false);copy.removeAttribute('id');copy.classList.remove('big');
    if(e.matches('img')){copy.loading='eager';loads.push(copy.decode())}
    if(e.matches('canvas')){
      if(e.redraw)e.redraw();
      if(!e.width||!e.height)return null;
      const frozen=el('canvas');frozen.width=e.width;frozen.height=e.height;
      frozen.getContext('2d').drawImage(e,0,0);
      cards.set(copy,frozen);copy.style.height='auto';copy.style.aspectRatio=e.width+' / '+e.height;
    }
    for(const child of e.childNodes){
      const v=clone(child);if(v)copy.append(v);
    }
    return copy;
  }
  const copy=clone(source);
  if(!copy)throw Error('無法排版此元件');
  root.append(copy);document.body.append(root);
  try{
    if(loads.length)await Promise.all(loads);
    if(document.fonts?.ready)await document.fonts.ready;
    if(root.scrollWidth>root.clientWidth+2)root.style.width=Math.min(1800,root.scrollWidth+4)+'px';
    const base=root.getBoundingClientRect();
    if(base.height<1||base.width<1||base.height>180000||root.scrollWidth>base.width+4)throw Error('元件尺寸超出範圍');
    const items=[],pending=[];
    function box(x,y,w,h,bg,r=[0,0,0,0],alpha=1,edge=0,color=''){
      if(w>0&&h>0)items.push({type:'box',x,y,w,h,bg,r,edge,color,alpha});
    }
    function visit(e,alpha=1){
      const style=getComputedStyle(e);
      if(style.display==='none'||style.visibility==='hidden')return;
      alpha*=Number(style.opacity);
      const bounds=e.getBoundingClientRect();
      const x=bounds.left-base.left,y=bounds.top-base.top,w=bounds.width,h=bounds.height;
      const radius=['TopLeft','TopRight','BottomRight','BottomLeft'].map(k=>{
        const v=style['border'+k+'Radius'];return v.endsWith('%')?Math.min(w,h)*cssNumber(v)/100:cssNumber(v);
      });
      if(e.matches('svg,img,canvas')){
        if(!w||!h)return;
        const o={type:'image',x,y,w,h,alpha,r:radius,image:cards.get(e)||e};
        if(e.matches('svg')){
          const v=e.cloneNode(true);
          v.setAttribute('xmlns','http://www.w3.org/2000/svg');v.removeAttribute('style');v.setAttribute('color',style.color);
          v.setAttribute('width',Math.ceil(w*3));v.setAttribute('height',Math.ceil(h*3));
          if(!v.hasAttribute('viewBox'))v.setAttribute('viewBox','0 0 '+w+' '+h);
          const im=new Image();
          im.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(new XMLSerializer().serializeToString(v));
          o.image=null;pending.push(im.decode().then(()=>{o.image=im}).catch(()=>{}));
        }
        items.push(o);return;
      }
      const edges=['Top','Right','Bottom','Left'].map(key=>cssNumber(style['border'+key+'Width']));
      const edge=edges.every(d=>d===edges[0])?edges[0]:0;
      if(hasInk(style.backgroundColor)||edge)box(x,y,w,h,style.backgroundColor,radius,alpha,edge,style.borderTopColor);
      if(!edge){
        const [t,r,b,l]=edges;
        if(t)box(x,y,w,t,style.borderTopColor);
        if(b)box(x,y+h-b,w,b,style.borderBottomColor);
        if(l)box(x,y,l,h,style.borderLeftColor);
        if(r)box(x+w-r,y,r,h,style.borderRightColor);
      }
      if(e.matches('.radio-dot,.values span')){
        const dot=getComputedStyle(e,'::before'),diameter=cssNumber(dot.width)+(dot.boxSizing==='border-box'?0:2*cssNumber(dot.borderLeftWidth));
        box(x+cssNumber(style.paddingLeft)+cssNumber(style.borderLeftWidth),y+(h-diameter)/2,diameter,diameter,dot.backgroundColor,[99,99,99,99],1,cssNumber(dot.borderLeftWidth),dot.borderLeftColor);
      }
      if(e.matches('.ui-marker:empty')){
        const list=e.closest('.ui-list'),mark=list?.dataset.marker;
        const number=mark==='number'?String(Array.from(list.children).indexOf(e.parentElement)+1):mark==='check'?'✓':'';
        if(number){
          const size=cssNumber(style.fontSize)*.82;
          items.push({type:'text',text:number,x:x+w/2-size*number.length*.28,y,w,h,font:'600 '+size+'px system-ui',color:style.color});
        }else if(mark!=='none')box(x+w/2-3,y+h/2-3,6,6,style.color,[4,4,4,4]);
      }
      if(e.matches('.ui-li:not(:last-child)')&&e.parentElement.dataset.connector!=='none'){
        const dot=e.querySelector('.ui-marker')?.getBoundingClientRect();
        if(dot)box(dot.left-base.left+dot.width/2-1,dot.bottom-base.top+2,2,e.nextElementSibling.getBoundingClientRect().top-dot.bottom-4,style.borderColor&&getComputedStyle(root).getPropertyValue('--line'));
      }
      if(e.matches('input[type=range]')){
        const t=Math.max(0,Math.min(1,(+e.value-Number(e.min))/(Number(e.max)-Number(e.min)||1)));
        box(x,y+h/2-2,w,4,getComputedStyle(root).getPropertyValue('--line'));
        box(x+t*(w-12),y+h/2-6,12,12,getComputedStyle(root).getPropertyValue('--blue'),[6,6,6,6]);
      }
      for(const n of e.childNodes){
        if(n.nodeType===3)cssTextLines(n,base,style,alpha,items);
        else if(n.nodeType===1)visit(n,alpha);
      }
    }
    visit(copy);
    await Promise.all(pending);
    if(!items.length)throw Error('元件沒有可見內容');
    return {width:base.width,height:base.height,background:getComputedStyle(root).backgroundColor,items};
  }finally{root.remove()}
}
async function prepareVisuals(parts,opts,stillActive){
  const available=opts.width-2*paperMargin(opts.width);
  let rendered=0,fallback=0;
  for(const part of parts){
    const list=[];
    for(const b of part.blocks){
      if(b.kind!=='visual'){list.push(b);continue}
      if(!stillActive())return;
      try{
        if(b.source.querySelector?.("svg[data-icon]"))await richMessage.loadIcons();
        const card=await snapshotVisual(b.source,available-(part.user?56:0),opts.size);
        list.push({kind:'card',card});rendered++;
      }catch{
        const text=articleBlocks(b.source);
        list.push(...text);fallback++;
      }
      if((rendered+fallback)%8===0)await new Promise(ok=>setTimeout(ok,0));
    }
    part.blocks=list;
  }
  return {rendered,fallback};
}

// Article images. Lay out once, then paint the preview and download from the same list.
const papers={
  cream:['#fbf7ed','#322f2a','#8b583b','#ded6c5','#f1ebdd'],
  white:['#ffffff','#20242b','#335799','#dce2ea','#f1f5fa'],
  ink:['#191e28','#ebedf2','#a8c8fb','#414a5b','#242c39']
};
function planArticle(parts,opts){
  const [bg,ink,accent,line,wash]=papers[opts.paper]||papers.cream;
  const w=paperWidth(opts.width), margin=paperMargin(w), inner=w-margin*2, size=opts.size;
  const face=opts.serif?'"Songti TC","Noto Serif TC","PMingLiU","Noto Serif CJK TC",serif':'"Microsoft JhengHei","PingFang TC","Noto Sans CJK TC",sans-serif';
  const ruler=document.createElement('canvas').getContext('2d');
  const pieces=[],widths=new Map();
  const segmenter=typeof Intl.Segmenter==='function'?new Intl.Segmenter('zh-Hant',{granularity:'grapheme'}):null;
  let y=76;
  const font=(sz,bold,italic,mono)=> (italic?'italic ':'')+(bold?'700 ':'400 ')+sz+'px '+(mono?'Consolas,monospace':face);
  function rect(x,top,width,height,color){pieces.push({x,top,width,height,color})}
  function layout(runs,max,sz,bold=false,mono=false){
    const out=[];
    let used=0,arr=[],last=null;
    function wrap(){out.push(arr);arr=[];used=0;last=null}
    function token(s,f){
      if(s==='\n'){wrap();return}
      if(!used&&!mono&&/^\s+$/.test(s))return;
      const key=f+'|'+s;
      if(!widths.has(key)){ruler.font=f;widths.set(key,ruler.measureText(s).width)}
      const dx=widths.get(key);
      if(dx>max&&s.length>1&&/^[A-Za-z0-9_./:%-]+$/.test(s)){for(const ch of s)token(ch,f);return}
      if(used+dx>max&&arr.length){
        // Move the last character with its closing mark, instead of placing
        // a Chinese punctuation mark alone on the next line.
        const close=/^[，。、？！：；」』）》】…,.!?]$/.test(s);
        if(!mono&&last&&(close||/^[「『（《【]$/.test(last.s))&&last.dx+dx<=max&&used>last.dx){
          const saved=last,tail=arr.at(-1);
          tail.s=tail.s.slice(0,-saved.s.length);
          if(!tail.s)arr.pop();
          wrap();token(saved.s,saved.f);
        }else wrap();
        if(!used&&!mono&&/^\s+$/.test(s))return;
      }
      const prev=arr.at(-1);
      if(prev?.f===f)prev.s+=s;
      else arr.push({x:used,s,f});
      used+=dx;last={s,f,dx};
    }
    for(const r of runs){
      const f=font(sz,bold||r.bold,r.italic,mono);
      const words=r.s.replace(/\r/g,'').replace(/\t/g,'    ').match(/[a-zA-Z0-9_./:%-]+|[^a-zA-Z0-9_./:%-]+/gu)||[];
      for(const word of words){
        if(/^[a-zA-Z0-9_./:%-]/.test(word))token(word,f);
        else if(segmenter)for(const v of segmenter.segment(word))token(v.segment,f);
        else for(const v of word)token(v,f);
      }
    }
    if(arr.length)wrap();
    return out;
  }
  function drawRows(rows,x,top,step,color){
    for(const row of rows){
      for(const part of row)pieces.push({x:x+part.x,top,height:step,f:part.f,s:part.s,color});
      top+=step;
    }
    return top;
  }
  function label(s,sz,bold,color,x=margin,width=inner){
    y=drawRows(layout([{s}],width,sz,bold),x,y,Math.round(sz*1.55),color);
  }
  function table(b,x,max){
    const n=Math.max(...b.rows.map(r=>r.length),1);
    const sz=Math.min(32,size-3),lh=Math.round(sz*1.5);
    if(n>Math.min(6,Math.floor(max/100))){
      for(const [index,r] of b.rows.entries()){
        if(index===0&&b.head)continue;
        for(const [k,s] of r.entries())label((b.head&&b.rows[0][k]?b.rows[0][k]+'　':'')+s,sz,false,ink,x,max);
        y+=16;rect(x,y,max,2,line);y+=14;
      }
      return;
    }
    const col=max/n;
    for(const [i,r] of b.rows.entries()){
      const strong=i===0&&b.head;
      const rows=r.map(s=>layout([{s}],col-34,sz,strong));
      const h=Math.max(1,...rows.map(lines=>lines.length))*lh+24;
      if(strong)rect(x,y,max,h,wash);
      rect(x,y,max,2,line);
      rows.forEach((v,j)=>{rect(x+col*j,y,2,h,line);drawRows(v,x+col*j+13,y+12,lh,ink)});
      rect(x+max-2,y,2,h,line);y+=h;
    }
    rect(x,y,max,2,line);y+=24;
  }
  if(opts.title){
    rect(margin,y,60,6,accent);y+=24;
    label(opts.title,Math.round(size*1.41),true,ink);y+=24;rect(margin,y,inner,2,line);y+=34;
  }
  for(const [idx,part] of parts.entries()){
    if(idx&&!part.user&&!parts[idx-1].user){
      y+=10;rect(w/2-46,y,92,3,line);y+=32;
    }
    if(opts.names){label(part.name,27,true,accent);y+=12}
    const pad=part.user?28:0;
    let userBox;
    if(part.user){rect(margin,y,inner,0,wash);userBox=pieces.at(-1);y+=22}
    for(const b of part.blocks){
      if(b.kind==='card'){
        const width=inner-2*pad;
        const height=Math.ceil(width*b.card.height/b.card.width);
        pieces.push({x:margin+pad,top:y+6,width,height,card:b.card});
        y+=height+Math.round(size*.82);
        continue;
      }
      const inset=pad+Math.min(5,b.depth||0)*28;
      const x=margin+inset,max=inner-inset-pad;
      if(b.kind==='hr'){y+=12;rect(x,y,max,2,line);y+=30;continue}
      if(b.kind==='table'){table(b,x,max);continue}
      const pre=b.kind==='pre',quote=b.kind==='quote',h=b.kind==='h1'||b.kind==='h2';
      const sz=Math.round(size*(h?(b.kind==='h1'?1.34:1.16):pre?.82:part.user?.92:1));
      const extra=pre||quote?26:0;
      if(h)y+=10;
      const rows=layout(b.runs,max-2*extra,sz,h,pre),step=Math.round(sz*(pre?1.55:h?1.58:1.83));
      if(pre){rect(x,y,max,rows.length*step+34,wash);y+=17}
      if(quote)rect(x,y+6,5,Math.max(6,rows.length*step-12),accent);
      y=drawRows(rows,x+extra,y,step,quote?accent:ink);
      y+=pre?43:b.depth?10:Math.round(size*.58);
      if(y>250000)throw Error('選取內容太長，請縮小範圍或調小字級。');
    }
    if(part.user){userBox.height=y-userBox.top+6;y+=38}
  }
  const height=Math.ceil(y+50);
  if(height>250000)throw Error('長圖高度超過上限，請減少回覆數量。');
  // 同一張圖的預覽與下載分別按 4096、768 px 分段繪製。保留跨段的背景和繪製順序。
  return {w,height,pieces,bg};
}
function bandPieces(plan,offset,h){
  if(h===plan.height || plan.pieces.length<128)return plan.pieces;
  const step=offset%4096===0 && h===Math.min(4096,plan.height-offset)?4096:768;
  if(offset%step || h!==Math.min(step,plan.height-offset))return plan.pieces;
  const bands=plan.bands??={};
  if(!bands[step]){
    const rows=Array.from({length:Math.ceil(plan.height/step)},()=>[]);
    for(const p of plan.pieces){
      const start=Math.max(0,Math.ceil((p.top-6)/step)-1);
      const end=Math.min(rows.length-1,Math.floor((p.top+p.height+6)/step));
      for(let i=start;i<=end;i++)rows[i].push(p);
    }
    bands[step]=rows;
  }
  return bands[step][offset/step]||[];
}
function paintArticle(plan,canvas,offset=0,h=plan.height,scale=1){
  canvas.width=Math.ceil(plan.w*scale);canvas.height=Math.ceil(h*scale);
  const ctx=canvas.getContext('2d',{alpha:false});
  if(!ctx)throw Error('瀏覽器無法建立畫布，請減少選取的回覆。');
  ctx.fillStyle=plan.bg;ctx.fillRect(0,0,canvas.width,canvas.height);
  ctx.scale(scale,scale);ctx.textBaseline='middle';
  for(const piece of bandPieces(plan,offset,h)){
    const y=piece.top-offset;
    if(y+piece.height< -6||y>h+6)continue;
    if(piece.card){drawCard(ctx,piece.card,piece.x,y,piece.width);continue}
    ctx.fillStyle=piece.color;
    if(piece.f){ctx.font=piece.f;ctx.fillText(piece.s,piece.x,y+piece.height*.5)}
    else ctx.fillRect(piece.x,y,piece.width,piece.height);
  }
  return ctx;
}
// PNG stream with a bounded raster working set. All bands belong to ONE image.
async function articlePNG(plan,progress){
  const canvas=document.createElement('canvas');
  if((plan.height<=12500&&plan.w*plan.height<=16000000)||typeof CompressionStream==='undefined'){
    if(plan.height>30000)throw Error('此瀏覽器無法輸出這麼長的單圖，請減少選取的回覆。');
    paintArticle(plan,canvas);
    return await new Promise((ok,no)=>canvas.toBlob(b=>b?ok(b):no(Error('PNG 產生失敗，請縮小範圍。')),'image/png'));
  }
  function u32(n){return new Uint8Array([n>>>24,n>>>16,n>>>8,n])}
  const crcTable=Uint32Array.from({length:256},(_,n)=>{
    for(let j=0;j<8;j++)n=n&1?0xedb88320^(n>>>1):n>>>1;
    return n;
  });
  const bytes=[new Uint8Array([137,80,78,71,13,10,26,10])];
  function chunk(name,buf){
    const key=new TextEncoder().encode(name);
    let crc=-1;
    for(const arr of [key,buf])for(let i=0;i<arr.length;i++)crc=(crc>>>8)^crcTable[(crc^arr[i])&255];
    bytes.push(u32(buf.length),key,buf,u32(~crc));
  }
  chunk('IHDR',new Uint8Array([...u32(plan.w),...u32(plan.height),8,6,0,0,0]));
  const stream=new CompressionStream('deflate'),writer=stream.writable.getWriter();
  const collect=stream.readable.pipeTo(new WritableStream({write(data){chunk('IDAT',data)}}));
  try{
    const pitch=plan.w*4;
    for(let y=0;y<plan.height;y+=768){
      const h=Math.min(768,plan.height-y);
      const ctx=paintArticle(plan,canvas,y,h),rgba=ctx.getImageData(0,0,plan.w,h).data;
      const rows=new Uint8Array((pitch+1)*h);
      for(let i=0;i<h;i++)rows.set(rgba.subarray(i*pitch,i*pitch+pitch),i*(pitch+1)+1);
      await writer.write(rows);
      progress(Math.round(100*(y+h)/plan.height));
    }
    await writer.close();await collect;
  }catch(e){await writer.abort().catch(()=>{});await collect.catch(()=>{});throw e}
  chunk('IEND',new Uint8Array());
  return new Blob(bytes,{type:'image/png'});
}
function collectReplies(thread){
  const replies=[];let users=[];
  for(const box of thread.children){
    if(box.classList.contains('user'))users.push(box);
    if(box.dataset.answer){
      replies.push({box,no:Number(box.dataset.answer),users});users=[];
    }
  }
  return replies;
}
function selectParts(replies,selected,withUsers,names,blocksOf){
  const parts=[];
  for(const r of replies){
    if(!selected.has(r.no))continue;
    if(withUsers)for(const user of r.users){
      const blocks=blocksOf(user);
      if(blocks.length)parts.push({blocks,user:true,name:names.u});
    }
    const blocks=blocksOf(r.box);
    if(blocks.length)parts.push({blocks,user:false,name:names.a});
  }
  return parts;
}
function openPng(){
  const thread=$('#thread'),replies=collectReplies(thread);
  if(!replies.length){alert('目前的分支沒有可匯出的 AI 文字回覆。');return}
  const dialog=$('#png-dialog'),pick=$('#png-pick'),stage=$('#png-stage'),note=$('#png-status');
  const first=$('#png-first'),last=$('#png-last'),save=$('#png-save'),close=$('#png-close');
  const title=state.conv.title,labels=activeNames(),names={u:labels.u||'你',a:labels.a||svcName()};
  const widthInput=$('#png-width'),ruler=$('#png-ruler'),visual=$('#png-visual');
  const widths=dialog.querySelectorAll('[data-px]');
  const plainCache=new WeakMap(),visualCache=new WeakMap();
  const blocksOf=box=>{
    const cache=visual.checked?visualCache:plainCache;
    if(!cache.has(box))cache.set(box,articleBlocks(box.querySelector('.body'),visual.checked));
    return cache.get(box);
  };
  let paper=dialog.dataset.paper||'cream',plan=null,timer,busy=false,suffix='';
  let generation=0;
  const total=replies.length;
  const top=$('#chead').getBoundingClientRect().bottom;
  const current=replies.find(r=>r.box.getBoundingClientRect().bottom>top)?.no||1;
  first.max=last.max=total;first.value=last.value=current;
  $('#png-total').textContent='共 '+total+' 則';
  pick.replaceChildren();
  const boxes=replies.map(({no,box})=>{
    const x=state.conv.nodes[box.dataset.node]?.x||'';
    const hint=firstLine(plainText(richMessage.separateResidue(x).text),95)||'視覺化內容';
    const row=el('label','png-pick-row'),check=el('input');
    check.type='checkbox';check.checked=no===current;check.onchange=()=>{sync();refresh()};
    row.title=hint;row.append(check,el('small','','#'+no),el('span','',hint));pick.append(row);return check;
  });
  function selected(){return boxes.flatMap((b,i)=>b.checked?[i+1]:[])}
  function sync(){
    const s=selected();first.value=s[0]??'';last.value=s.at(-1)??'';
  }
  function range(){
    const a=Number(first.value),b=Number(last.value);
    boxes.forEach((box,i)=>box.checked=Number.isInteger(a)&&Number.isInteger(b)&&a>=1&&b<=total&&a<=i+1&&i+1<=b);
    refresh();
  }
  function refresh(){
    if(busy)return;
    const ticket=++generation;
    const active=()=>ticket===generation&&dialog.open;
    clearTimeout(timer);save.disabled=true;plan=null;stage.replaceChildren();
    const px=+widthInput.value;
    if(!Number.isInteger(px)||px<640||px>2560){note.textContent='請輸入 640 至 2560 的整數寬度。';return}
    const nums=selected();
    if(!nums.length){note.textContent='請勾選回覆，或輸入有效的起訖編號。';return}
    note.textContent='正在排版…';
    timer=setTimeout(async()=>{
      try{
        const parts=selectParts(replies,new Set(nums),$('#png-users').checked,names,blocksOf);
        const opts={width:px,size:+$('#png-size').value,paper,serif:$('#png-face').value==='serif',names:$('#png-names').checked,title:$('#png-title').checked?title:''};
        const result=await prepareVisuals(parts,opts,active);
        if(!active())return;
        const count=parts.filter(p=>!p.user&&p.blocks.length).length;
        if(!count)throw Error('所選回覆沒有可匯出的內容。');
        const data=planArticle(parts,opts);
        const scale=data.height*data.w>60000000 ? .125 : data.height*data.w>22000000 ? .25 : .5;
        for(let y=0;y<data.height;y+=4096){
          const canvas=el('canvas');paintArticle(data,canvas,y,Math.min(4096,data.height-y),scale);stage.append(canvas);
        }
        stage.parentElement.scrollTop=0;
        suffix=nums.length===1?'第'+nums[0]+'則':nums.length===nums.at(-1)-nums[0]+1?'第'+nums[0]+'-'+nums.at(-1)+'則':'選取'+nums.length+'則';
        note.textContent=count+' 則 AI 回覆'+(count!==nums.length?'（略過無文字內容）':'')+' · '+data.w+' × '+data.height+' px'+(result.rendered?' · '+result.rendered+' 個視覺區塊':'')+(result.fallback?' · '+result.fallback+' 個區塊僅保留可讀文字':'');
        plan=data;save.disabled=false;
      }catch(e){if(active())note.textContent=e.message}
    },100);
  }
  function changeWidth(value,commit=true){
    const w=paperWidth(value);
    if(commit)widthInput.value=w;
    ruler.value=w;
    for(const button of widths)button.setAttribute('aria-pressed',String(+button.dataset.px===+widthInput.value));
    refresh();
  }
  ruler.oninput=()=>changeWidth(ruler.value);
  widthInput.oninput=()=>changeWidth(widthInput.value,false);
  widthInput.onchange=()=>changeWidth(widthInput.value);
  for(const button of widths)button.onclick=()=>changeWidth(button.dataset.px);
  visual.onchange=refresh;
  first.oninput=last.oninput=range;
  $('#png-all').onclick=()=>{first.value=1;last.value=total;range()};
  const themes=dialog.querySelectorAll('[data-paper]');
  for(const btn of themes)btn.onclick=()=>{
    paper=dialog.dataset.paper=btn.dataset.paper;
    for(const b of themes)b.setAttribute('aria-pressed',String(b===btn));
    refresh();
  };
  for(const k of ['users','title','names','size','face'])$('#png-'+k).onchange=refresh;
  close.onclick=()=>dialog.close();
  dialog.oncancel=e=>{if(busy)e.preventDefault()};
  dialog.onclose=()=>{
    generation++;clearTimeout(timer);stage.replaceChildren();pick.replaceChildren();plan=null;
    for(const b of dialog.querySelectorAll('button,input,select')){b.onclick=b.onchange=b.oninput=null}
    dialog.oncancel=dialog.onclose=null;
  };
  save.onclick=async()=>{
    if(!plan||busy)return;
    busy=save.disabled=close.disabled=true;
    const controls=dialog.querySelector('.png-controls');controls.inert=true;
    note.textContent='正在產生 PNG…';
    try{
      const img=await articlePNG(plan,p=>note.textContent='正在產生 PNG… '+p+'%');
      download(img,safeName(title)+'_'+suffix+'.png');
      note.textContent='已產生長圖 · '+plan.w+' × '+plan.height+' px';
    }catch(e){note.textContent=e.message||'匯出失敗，請減少回覆數量。'}
    finally{busy=save.disabled=close.disabled=controls.inert=false}
  };
  dialog.showModal();
  pick.scrollTop=Math.max(0,boxes[current-1].parentElement.offsetTop-pick.offsetTop-45);
  refresh();
}

init().catch(e=>{$('#empty').hidden=false;$('#home').hidden=true;$('#intro').textContent='無法讀取索引。'+e.message});
