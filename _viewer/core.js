/* 共用核心：Markdown、樹的走訪、訊息與分支圖的繪製。
   index.html 與「匯出 HTML」產生的單檔都用這一份，不重複實作。 */
'use strict';

function el(tag, cls, txt) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (txt != null) e.textContent = txt;
  return e;
}
// Estimate full-width characters once. CSS adapts the result to the live column width.
function titleUnits(text) {
  let units=0;
  for(const ch of String(text||'')){
    if(/[\u0300-\u036f\ufe0f\u200d]/u.test(ch))continue;
    units+=/[\x00-\x7f]/.test(ch) ? 0.56 : 1;
    if(units>160)break;
  }
  return Math.max(1,Math.ceil(units));
}
function setConversationTitle(node,text){
  node.textContent=text;
  node.title=text;
  node.style.setProperty('--title-units',String(titleUnits(text)));
}
function esc(s) {
  return String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}
function fmtTime(t) {
  if (!t) return '';
  const d = new Date(t * 1000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
function fmtDate(t) {
  if (!t) return '';
  const d = new Date(t * 1000);
  return `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
}
// 清單與分支圖的一行摘要用：拿掉 Markdown 符號、表格框線、HTML 標籤與備份裡的私用標記
function plainText(s) {
  if (!s) return '';
  return String(s)
    .replace(/```[^\n]*\n?/g, ' ')
    .replace(/\ue200[^\ue201]*\ue201?/g, ' ')
    .replace(/<\/?[a-z][^>]{0,200}>/gi, ' ')
    .replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, '$1')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s?|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/\s*\|\s*/g, ' ');
}
function firstLine(s, n = 60) {
  if (!s) return '';
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n) + '…' : t;
}

// Imported HTML can only be displayed in the preview sandbox.
const renderer=new marked.Renderer();
renderer.html=({text})=>esc(text);
renderer.image=({text})=>esc(text||'圖片');
renderer.link=function({href,tokens}){
  const name=this.parser.parseInline(tokens);
  return /^https?:\/\//i.test(href)?`<a href="${esc(href)}" rel="noopener noreferrer" target="_blank">${name}</a>`:name;
};
function md(src) {
  if(!src)return '';
  try{return marked.parse(String(src),{renderer,gfm:true,breaks:true,async:false})}
  catch{return '<pre>'+esc(src)+'</pre>'}
}

/* ===================== 樹的走訪 ===================== */

function latestTime(conv, id, memo) {
  const stack=[[id,false]];
  while(stack.length){
    const [k,finish]=stack.pop();if(memo.has(k)&&!finish)continue;
    const n=conv.nodes[k]||{};
    if(!finish){
      memo.set(k,n.t||0);stack.push([k,true]);
      for(const c of n.c||[])if(!memo.has(c))stack.push([c,false]);
    }else{
      let best=n.t||0;
      for(const c of n.c||[])best=Math.max(best,memo.get(c)||0);
      memo.set(k,best);
    }
  }
  return memo.get(id);
}
/* 從 id 往下走到葉節點，每一步選最新的那條分支 */
function descend(conv, id) {
  const memo = conv._memo || (conv._memo = new Map());
  const out = [id],seen=new Set(out);
  let cur = id;
  for (;;) {
    const ch = (conv.nodes[cur] || {}).c || [];
    if (!ch.length) break;
    let best = ch[0], bt = -1;
    for (const c of ch) { const t = latestTime(conv, c, memo); if (t >= bt) { bt = t; best = c; } }
    if(seen.has(best))break;seen.add(best);
    out.push(best); cur = best;
  }
  return out;
}
function pathToRoot(conv, id) {
  const out = [];
  let cur = id;
  const seen=new Set();
  while(cur&&!seen.has(cur)){seen.add(cur);out.push(cur);cur=conv.nodes[cur]?.p}
  return out.reverse();
}
function pathThrough(conv, id) {
  return pathToRoot(conv, id).slice(0, -1).concat(descend(conv, id));
}
function leafCount(conv) {
  let n = 0;
  for (const k in conv.nodes) if (!(conv.nodes[k].c || []).length) n++;
  return n;
}
function markIn(root, q) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const targets = [];
  while (walker.nextNode()) {
    if (walker.currentNode.nodeValue.toLowerCase().includes(q)) targets.push(walker.currentNode);
  }
  const re = new RegExp('(' + q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + ')', 'ig');
  for (const t of targets) {
    const frag = document.createDocumentFragment();
    for (const p of t.nodeValue.split(re)) {
      if (p.toLowerCase() === q) frag.appendChild(el('mark', null, p));
      else frag.appendChild(document.createTextNode(p));
    }
    t.parentNode.replaceChild(frag, t);
  }
}

/* ===================== 繪製訊息 =====================
   opts:
     asset(f)      檔名 -> 可用的網址
     defaultPath   ChatGPT 原本選中的路徑（用來標示「你正在看別條分支」）
     highlight     要標記的關鍵字
     onSwitch(i,id) 按下分支切換器時呼叫
     names         {u, a} 顯示用的替換名稱（只改顯示，原始文本不動）
*/
function renderThread(conv, path, opts) {
  const frag = document.createDocumentFragment();
  const asset = opts.asset || (f => f);
  const dflt = new Set(opts.defaultPath || []);
  const nm = opts.names || {};
  document.querySelector('#thread')?.classList.toggle('claude-thread',opts.svc==='claude');
  document.querySelector('#thread')?.classList.toggle('gemini-thread',opts.svc==='gemini');
  const svcName = opts.svc==='gemini'?'Gemini':opts.svc === 'claude' ? 'Claude' : 'ChatGPT';
  const uName = nm.u || '你';
  const aName = nm.a || svcName;

  const brSwitch = (pathIdx, sibs, curId) => {
    const idx = sibs.indexOf(curId);
    const onDefault = dflt.has(curId);
    const w = el('span', 'brs' + (onDefault ? '' : ' other'));
    w.title = onDefault ? '這個節點有多個版本'
      : '目前顯示的不是預設選中的那個版本';
    const prev = el('button', null, '‹');
    const next = el('button', null, '›');
    prev.disabled = idx <= 0;
    next.disabled = idx >= sibs.length - 1;
    prev.onclick = () => opts.onSwitch(pathIdx, sibs[idx - 1]);
    next.onclick = () => opts.onSwitch(pathIdx, sibs[idx + 1]);
    prev.title='上一版';next.title='下一版';
    w.append(prev, el('span', 'n', `版本 ${idx + 1} / ${sibs.length}`), next);
    const original=sibs.find(id=>dflt.has(id));
    if(!onDefault && original)control(w,'回到預設',()=>opts.onSwitch(pathIdx,original)).className='back';
    return w;
  };

  /* Claude 的思考寫在同一則訊息裡（ChatGPT 是獨立節點），畫成可展開區塊 */
  const thinkBlock = (list, n) => {
    const det = document.createElement('details');
    det.className = 'think';
    det.appendChild(el('summary', null, `💭 思考過程（${list.length} 段）`));
    const tb = el('div', 'tb');
    tb.innerHTML = list.map(t =>
      (t.s ? `<strong>${esc(t.s)}</strong><br>` : '') + md(t.c)).join('<hr>');
    det.appendChild(tb);
    return det;
  };

  /* Claude 的工具呼叫。Artifact 有內容就展開成程式碼，其他收成一行。*/
  const toolBlock = list => {
    const w = el('div', 'tools');
    for (const t of list) {
      if (t.body) {
        const v=decodeVisual(t.body,{},t.title);
        if(v) w.append(drawVisual(v));
        else if(/markdown|^md$/i.test(t.lang)){
          const doc=el('details','artifact');const text=el('div','body');
          text.innerHTML=md(t.body);doc.append(el('summary','',t.title||'文件'),text);w.append(doc);
        }else w.append(sourcePanel(t.body,(t.title||'Artifact')+(t.lang?' · '+t.lang:'')));
      } else {
        const row = el('div', 'toolrow' + (t.err ? ' err' : ''));
        row.appendChild(el('span', 'tn', '🔧 ' + t.n));
        if (t.title || t.arg) row.appendChild(el('span', 'ta', t.title || t.arg));
        w.appendChild(row);
      }
    }
    return w;
  };

  // 檔案取不到（不在匯出檔裡，或單檔 HTML 沒內嵌）時的灰色標示
  const missing = txt => {
    const s = el('a', 'gone', txt);
    s.title = '這個檔案沒有內嵌在這份 HTML 裡，請到備份資料夾取用';
    return s;
  };
  const imgLink = (url, alt) => {
    const a = document.createElement('a');
    a.href = url; a.target = '_blank';a.rel='noopener noreferrer';
    const img = document.createElement('img');
    img.className = 'asset'; img.loading = 'lazy';
    img.src = url; img.alt = alt;
    a.appendChild(img);
    return a;
  };

  const referenced=new Set(path.flatMap(id=>Object.keys(conv.nodes[id]?.refs||{})));
  const outputBlock = (list, user=false) => {
    const w = el('div', 'out');
    const anyImg = list.some(f => (f.mt || '').startsWith('image/'));
    const lbl = el('div', 'lbl', user ? (anyImg ? '🖼 附加的圖片' : '📎 附加的檔案')
      : anyImg ? '🖼 ChatGPT 產生的圖片' : '📤 ChatGPT 產生的檔案');
    if (list.every(f => f.approx)) {
      const tip = el('span', 'approx', '（位置依時間推定）');
      tip.title = '這個檔案的匯出資料只記到屬於哪個對話，沒記到屬於哪則訊息，'
        + '所以是用建立時間找最接近的回覆掛上去的';
      lbl.appendChild(tip);
    }
    w.appendChild(lbl);
    const chips = el('div', 'att');
    for (const f of list) {
      const url = asset(f.f);
      if ((f.mt || '').startsWith('image/')) {
        if (url) w.appendChild(imgLink(url, f.n || f.f));
        else chips.appendChild(missing('🖼 ' + (f.n || f.f)));
      } else if (url) {
        if(/\.(?:html?|svg)$/i.test(f.n||'')&&!referenced.has(f.n)){
          const wrap=el('div','att');
          control(wrap,'預覽 '+f.n,async()=>{try{
            const r=await fetch(url);if(!r.ok)throw Error();
            wrap.replaceWith(preview(await r.text(),f.n));
          }catch{wrap.textContent='讀取失敗'}});
          w.append(wrap);
        }
        const link = el('a', null, '📄 ' + (f.n || f.f));
        link.href = url; link.target = '_blank';link.rel='noopener noreferrer';
        chips.appendChild(link);
      } else {
        chips.appendChild(missing('📄 ' + (f.n || f.f)));
      }
    }
    if (chips.children.length) w.appendChild(chips);
    return w;
  };

  let answerNumber=0;
  for (let i = 1; i < path.length; i++) {
    const id = path[i];
    const n = conv.nodes[id];
    if (!n) continue;
    const parent = conv.nodes[path[i - 1]];
    const sibs = (parent && parent.c) || [];
    const hasBranch = sibs.length > 1;

    // 有些回覆整則就只有一個 recap 節點（「已思考 N 秒」），內容是圖片。
    // 這種情況要畫成正常的助理訊息，否則掛在上面的圖片會消失。
    if (n.k === 'recap' && n.out && n.out.length) {
      const box = el('div', 'msg asst');
      box.dataset.node = id;
      const who = el('div', 'who');
      who.appendChild(el('span', 'speaker-name', n.m ? aName + ' · ' + n.m : aName));
      if (n.t) who.appendChild(el('span', null, fmtTime(n.t)));
    if (hasBranch) who.appendChild(brSwitch(i, sibs, id));
      box.appendChild(who);
      const body = el('div', 'body');
      body.appendChild(el('div', 'recap-inline', '💭 ' + (n.x || '已思考')));
      body.appendChild(outputBlock(n.out));
      box.appendChild(body);
      frag.appendChild(box);
      continue;
    }
    if (n.k === 'recap' && !hasBranch) {
      const recap=el('div','recap',n.x||'已思考');recap.dataset.node=id;frag.append(recap);
      continue;
    }
    if (n.k === 'thoughts') {
      const det = document.createElement('details');
      det.className = 'think';
      det.dataset.node=id;
      det.appendChild(el('summary', null, `💭 思考過程（${(n.th || []).length} 段）`));
      const tb = el('div', 'tb');
      tb.innerHTML = (n.th || []).map(t =>
        (t.s ? `<strong>${esc(t.s)}</strong><br>` : '') + md(t.c)).join('<hr>');
      det.appendChild(tb);
      if (hasBranch || (n.out && n.out.length)) {
        const w = el('div');
        w.dataset.node = id;
        if (hasBranch) w.appendChild(brSwitch(i, sibs, id));
        w.appendChild(det);
        if (n.out && n.out.length) w.appendChild(outputBlock(n.out));
        frag.appendChild(w);
      } else frag.appendChild(det);
      continue;
    }

    const hasVisual = (n.hidden||n.r==='tool'||n.recipient) && (richMessage.detect(n.x||"")||/\ue200(?:visualize|genui|finance|chart)|```(?:html|svg)/i.test(n.x||'') || !!decodeVisual(n.x));
    if(n.hidden && !hasVisual && !hasBranch && !(n.out?.length||n.img?.length||n.att?.length||n.visuals?.length||n.refs||n.tool?.length))continue;
    if (!(n.out?.length||n.img?.length||n.att?.length||n.visuals?.length||n.refs||n.tool?.length) &&
        ((n.hidden&&!hasVisual)||!n.r||n.r==='system'||n.r==='developer'||
          (n.r==='tool'||n.recipient)&&!hasVisual)){
      const wrapper=el('div','technical');wrapper.dataset.node=id;
      if(hasBranch)wrapper.append(brSwitch(i,sibs,id));
      if(n.r==='tool'&&n.x&&!n.hidden)wrapper.append(sourcePanel(n.x,'工具結果'));
      frag.append(wrapper);continue;
    }
    const isUser = n.r === 'user';
    const box = el('div', 'msg ' + (isUser ? 'user' : 'asst'));
    box.dataset.node = id;
    const who = el('div', 'who');
    who.appendChild(el('span', 'speaker-name', isUser ? uName : (n.m ? aName + ' · ' + n.m : aName)));
    if (n.t) who.appendChild(el('span', null, fmtTime(n.t)));
    if(opts.svc==='gemini' && isUser && n.missingAnswer)who.appendChild(el('span','no-answer','備份未含文字回覆'));
    if (hasBranch) who.appendChild(brSwitch(i, sibs, id));
    box.appendChild(who);

    const body = el('div', 'body');
    if(isUser)body.innerHTML=md(n.x);
    else if(n.visuals?.length && (n.recipient&&n.recipient!=='all'||n.hidden||n.r==='tool') && !decodeVisual(n.x) && !/\ue200/.test(n.x||'')){
      renderVisualText(body,{...n,x:''});
      if(n.x&&!n.hidden)body.append(sourcePanel(n.x,'工具原文'));
    }
    else{
      try{renderVisualText(body,n)}
      catch(e){console.warn('顯示原文',e);body.textContent=n.x||'';if(n.visuals)body.append(sourcePanel(n.visuals))}
    }
    if(!body.childNodes.length && !(n.img||n.att||n.out||n.tool||n.th))body.append(el('small','','（空白訊息）'));
    if(opts.highlight)markIn(body,opts.highlight);
    if (n.th && n.th.length) body.insertBefore(thinkBlock(n.th, n), body.firstChild);
    if (n.tool && n.tool.length) body.appendChild(toolBlock(n.tool));

    for (const im of n.img || []) {
      const url = im.f && asset(im.f);
      if (url) body.appendChild(imgLink(url, im.n || im.f));
      else {
        const a = el('div', 'att');
        a.appendChild(missing('🖼 ' + (im.n || im.f || '圖片')));
        body.appendChild(a);
      }
    }
    if (n.att && n.att.length) {
      const a = el('div', 'att');
      for (const f of n.att) {
        const url = f.f && asset(f.f);
        if (url) {
          const link = el('a', null, '📎 ' + (f.n || f.f));
          link.href = url; link.target = '_blank';link.rel='noopener noreferrer';
          a.appendChild(link);
        } else if (f.x) {
          // Claude 的匯出把附件的文字內容直接放在 json 裡，沒有原始檔案
          const det = document.createElement('details');
          det.className = 'think att-text';
          det.appendChild(el('summary', null, '📎 ' + (f.n || '附件') + '（純文字內容）'));
          const tb = el('div', 'tb');
          tb.innerHTML = md(f.x);
          det.appendChild(tb);
          body.appendChild(det);
        } else {
          const chip = missing('📎 ' + (f.n || f.f));
          if (!f.f) chip.title = '這個附件的檔案本體不在匯出檔裡';
          a.appendChild(chip);
        }
      }
      body.appendChild(a);
    }
    // library_files.json 也會列出使用者自己上傳的檔案，已經以圖片或附件顯示過的不要再畫一次
    const shown = new Set([...(n.img || []), ...(n.att || [])].map(f => f.f).filter(Boolean));
    const outs = (n.out || []).filter(f => !shown.has(f.f));
    if (outs.length) body.appendChild(outputBlock(outs, isUser));
    box.appendChild(body);
    if(isUser&&n.x?.trim())addAnswerTools(who,body,null,box);
    if(!isUser&&n.r==='assistant'&&!n.hidden&&!n.recipient&&n.k!=='recap'&&(n.x?.trim()||body.querySelector('.plot,.ui-content,.ui-box,.ui-grid'))){
      box.dataset.answer=String(++answerNumber);
      addAnswerTools(who,body,answerNumber,box);
    }
    frag.appendChild(box);
  }
  return frag;
}

/* ===================== 繪製分支圖 ===================== */

// One row per node, one lane per open alternative. Use iteration for long threads.
function renderTreeInto(container,conv,path,onPick,opts={}){
  const active=new Set(path),frag=document.createDocumentFragment(),keep=container.scrollTop;
  const nodes=conv.nodes,stack=[],visited=new Set(),step=15;
  const lane=d=>12+Math.min(d,6)*step;
  function line(row,d,main,extra='',width){
    const w=el('i','wire '+(main?'mainline ':'')+extra);w.style.left=lane(d)+'px';
    if(width)w.style.width=width+'px';row.append(w);return w;
  }
  function add(id,depth,rails,alt=false){
    const n=nodes[id],kids=n.c||[],selected=active.has(id);
    const row=el('button','tnode '+(n.r==='user'?'u':'a')+(selected?' active':'')+(opts.focus===id?' selected':''));
    row.style.paddingLeft=lane(depth)-4+'px';row.dataset.node=id;
    for(const [d,main] of rails)line(row,d,main);
    const link=line(row,depth,selected);
    if(alt){
      link.style.top='50%';
      line(row,depth-1,active.has(n.p),'elbow',step);
    }else if(n.p===conv.root)link.style.top='50%';
    if(!kids.length)link.style.bottom='50%';
    const label=n.k==='thoughts'?'思考過程':firstLine(plainText(n.x),66)||n.tool?.[0]?.title||(n.out||n.img?'圖片或附件':n.visuals?'視覺化內容':'（空白）');
    row.append(el('i','dot'),el('small','',n.r==='user'?'你':'AI'),el('span','tx',label));
    row.title=label;
    if(kids.length>1)row.append(el('span','fk',kids.length+' 版'));
    else if(!kids.length)row.append(el('small','',selected?'目前結尾':'結局'));
    row.onclick=()=>onPick(id);frag.append(row);
  }
  function push(list,depth,rails){
    if(!list.length)return;
    const main=list.find(id=>active.has(id))||list[0];
    stack.push([main,depth,rails,false]);
    if(list.length>1){
      const next=depth<6?[...rails,[depth,active.has(main)]]:rails;
      for(let i=list.length-1;i>=0;i--)if(list[i]!==main)stack.push([list[i],depth+1,next,true]);
    }
  }
  const visible=n=>n&&(n.r==='user'||n.r==='assistant'||n.out||n.refs||n.visuals||(n.c||[]).length>1)&&(!n.hidden||n.out||n.visuals||(n.c||[]).length>1);
  if(opts.pathOnly){
    for(const id of path.slice(1)){
      const n=nodes[id];if(!n)continue;
      const others=(nodes[n.p]?.c||[]).filter(k=>k!==id);
      if(visible(n)||others.length)add(id,0,[]);
      if(!others.length)continue;
      const open=opts.expanded?.has(id);
      const toggle=el('button','tnode alt',(open?'▾':'▸')+' 其他 '+others.length+' 個版本');
      line(toggle,0,true);toggle.style.paddingLeft='28px';toggle.onclick=()=>opts.onToggle?.(id);frag.append(toggle);
      if(open)for(const k of others)if(nodes[k])add(k,1,[[0,true]],true);
    }
  }else{
    push(nodes[conv.root]?.c||[],0,[]);
    while(stack.length){
      const [id,d,rails,alt]=stack.pop(),n=nodes[id];
      if(!n||visited.has(id))continue;
      visited.add(id);
      if(visible(n)||alt||(nodes[n.p]?.c||[]).length>1)add(id,d,rails,alt);
      push(n.c||[],d,rails);
    }
  }
  container.replaceChildren(frag);
  container.scrollTop=keep;
  if(opts.recenter){
    const focus=container.querySelector('.selected')||container.querySelector('.active');
    if(focus)focus.scrollIntoView({block:'nearest'});
  }
}

// Compatibility for earlier Claude indexes. Only consume a full, matching thinking
// block, ignoring differences in whitespace. Work on the in-memory copy.
// Claude 匯出時，沒辦法轉成文字的區塊會留下一行「This block is not supported on your
// current device yet.」（通常包在 ``` 裡）。舊版轉好的資料還留著它，開啟時順便拿掉。
const CLAUDE_PLACEHOLDER=/(?:^|\n)[ \t]*(?:```[^\n]*\n)?[ \t]*This block is not supported on your current device yet\.?[ \t]*(?:\n[ \t]*```)?[ \t]*(?=\n|$)/gi;
function stripPlaceholder(s){
  if(typeof s!=='string'||!/not supported on your current device/i.test(s))return s;
  return s.replace(CLAUDE_PLACEHOLDER,'').replace(/\n{3,}/g,'\n\n').trim();
}
function cleanClaude(conv){
  for(const n of Object.values(conv.nodes)){
    if(n.x)n.x=stripPlaceholder(n.x);
    if(n.r!=='assistant'||!n.x||!n.th?.length)continue;
    let body=n.x;
    for(const t of n.th){
      const thought=String(t.c||'').trim();
      if(!thought)continue;
      let head=body.trimStart(),wrapped=/^<(thinking|think|antThinking)>/i.exec(head);
      if(wrapped)head=head.slice(wrapped[0].length).trimStart();
      let i=0,j=0;
      while(i<thought.length&&j<head.length){
        if(/\s/u.test(thought[i])){i++;continue}
        if(/\s/u.test(head[j])){j++;continue}
        if(thought[i]!==head[j])break;
        i++;j++;
      }
      if(i!==thought.length)continue;
      if(!wrapped&&thought.length<12&&head[j]&&!/\s/.test(head[j]))continue;
      let rest=head.slice(j).trimStart();
      if(wrapped){
        const end='</'+wrapped[1]+'>';
        if(!rest.toLowerCase().startsWith(end.toLowerCase()))continue;
        rest=rest.slice(end.length).trimStart();
      }
      body=rest;
    }
    n.x=body;
  }
  return conv;
}

// Extract only readable content, following the current state of rendered cards.
// Separate text styles and paragraphs are shared by copying and PNG typesetting.
function articleBlocks(root,visuals=false,copySources=false){
  const blocks=[];
  let runs=[],kind='p',depth=0;
  function emit(){
    while(runs.length&&!runs.at(-1).s.trim())runs.pop();
    if(runs.length){
      if(kind!=='pre')runs[0].s=runs[0].s.trimStart();
      runs.at(-1).s=runs.at(-1).s.trimEnd();
      if(runs.some(v=>v.s))blocks.push({kind,runs,depth});
    }
    runs=[];
  }
  function add(s,bold=false,italic=false){
    if(!s)return;
    const prev=runs.at(-1);
    if(prev&&prev.bold===bold&&prev.italic===italic)prev.s+=s;
    else runs.push({s,bold,italic});
  }
  const ignore='.code-preview,.think,.tools,.att,.viz,.raw,.recap-inline,.ui-clip,.ui-writing>header,.ui-cite,.ui-async,.ui-fallback,.ui-unknown>details,.ui-query,.ui-icon,.ui-missing,.ui-marker,svg,canvas,iframe,script,style,input,select,textarea,summary,[hidden]';
  function walk(e,bold=false,italic=false){
    if(e.nodeType===3){
      const text=e.nodeValue||'';
      if(kind!=='pre'&&!text.trim()&&/[\r\n]/.test(text))return;
      add(kind==='pre'?text:text.replace(/[ \n\r\t]+/g,' '),bold,italic);
      return;
    }
    if(e.nodeType!==1)return;
    // 限複製明確標記的預覽原文。摺疊的未支援內容與長圖不走這條路。
    if(copySources&&e.copySource&&e.matches('.viz')&&!e.hidden){
      emit();blocks.push({kind:'pre',runs:[{s:e.copySource}],depth});return;
    }
    if(visuals&&e!==root&&!e.hidden){
      if(e.matches('.tools')){
        for(const card of e.querySelectorAll('.viz:has(.plot),.ui-content'))walk(card);
        return;
      }
      if(e.matches('.ui-box,.ui-col,.ui-row,.ui-card,.ui-grid,.ui-list,.ui-dashboard,.ui-metric,.ui-callout,.ui-options,.ui-bubble,.ui-progress,.ui-drawing,.ui-photo,.ui-press,.ui-panel,.ui-tabs,.ui-writing,.ui-widget,.ui-ui,.ui-range,.ui-button,.ui-details') ||
        (e.matches('.viz')&&e.querySelector('canvas.plot'))){
        emit();blocks.push({kind:'visual',source:e,depth});return;
      }
    }
    if(e.matches(ignore))return;
    const tag=e.tagName;
    if(tag==='BR'){add('\n');return}
    if(tag==='IMG')return;
    if(tag==='HR'||e.matches('.ui-rule')){emit();blocks.push({kind:'hr',runs:[],depth});return}
    if(tag==='TABLE'){
      emit();
      const rows=Array.from(e.rows, row=>Array.from(row.cells,cell=>articleText(articleBlocks(cell)).replace(/\n+/g,' ')));
      if(rows.length)blocks.push({kind:'table',rows,head:!!e.querySelector('th,thead'),depth});
      return;
    }
    if(e.matches('.ui-options')&&e.querySelector('[aria-pressed="true"]')){
      emit();add(e.querySelector('[aria-pressed="true"]').textContent.trim(),true);emit();return;
    }
    const block=/^(P|DIV|PRE|SECTION|ARTICLE|BLOCKQUOTE|H[1-6]|LI|UL|OL|BUTTON|FIGCAPTION|ASIDE)$/.test(tag);
    const saved=kind;
    if(block)emit();
    if(/^H[1-6]$/.test(tag)||e.matches('.ui-heading,.ui-title'))kind=tag==='H1'?'h1':'h2';
    if(tag==='PRE')kind='pre';
    if(tag==='BLOCKQUOTE')kind='quote';
    const li=tag==='LI'||e.matches('.ui-li');
    const first=blocks.length;
    if(li)depth++;
    for(const child of e.childNodes)walk(child,bold||tag==='STRONG'||tag==='B',italic||tag==='EM'||tag==='I');
    if(block)emit();
    if(li){
      depth--;
      const b=blocks[first],p=e.parentElement;
      if(b?.runs?.length){
        const numbered=p.tagName==='OL'||p.dataset.marker==='number';
        const idx=numbered?Array.from(p.children).indexOf(e)+(p.start||1):0;
        b.runs.unshift({s:numbered?idx+'. ':'• '});
      }
    }
    kind=saved;
  }
  walk(root);emit();
  while(blocks[0]?.kind==='hr')blocks.shift();
  while(blocks.at(-1)?.kind==='hr')blocks.pop();
  return blocks;
}
function articleText(blocks){
  return blocks.map(b=>b.kind==='hr'?'——':b.kind==='table'?b.rows.map(r=>r.join('\t')).join('\n'):b.runs.map(r=>r.s).join('')).join('\n\n').trim();
}
async function copyAnswer(btn,body){
  const text=articleText(articleBlocks(body,false,true));
  let status='沒有可複製的文字';
  if(text){
    try{await navigator.clipboard.writeText(text);status='已複製'}
    catch{
      const input=el('textarea');input.value=text;input.style.cssText='position:fixed;top:0;left:0;opacity:0';
      document.body.append(input);input.select();
      let ok=false;
      try{ok=document.execCommand('copy')}catch{}
      input.remove();
      if(ok)status='已複製';
      else{
        const d=el('dialog','manual-copy'),a=el('textarea'),close=el('button','','完成');
        a.value=text;a.readOnly=true;close.onclick=()=>d.close();d.onclose=()=>d.remove();
        d.append('請按 Ctrl+C 複製選取的文字',a,close);document.body.append(d);d.showModal();a.select();status='手動複製';
      }
    }
  }
  btn.querySelector('span').textContent=status;
  clearTimeout(btn.resetLabel);
  btn.resetLabel=setTimeout(()=>btn.querySelector('span').textContent='複製',1800);
}
function addAnswerTools(who,body,no,box){
  const btn=el('button','copy-answer');
  btn.type='button';btn.title=no===null?'複製這則提問':'複製這則回覆的正文';
  btn.setAttribute('aria-label',no===null?'複製這則使用者訊息':'複製第'+no+'則 AI 回覆');
  btn.innerHTML='<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8"><rect x="8" y="8" width="13" height="13" rx="3"/><path d="M15 5a2 2 0 0 0-2-2H5a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2"/></svg><span>複製</span>';
  btn.onclick=()=>copyAnswer(btn,body);
  if(no!==null)who.append(el('span','answer-number','#'+no));
  const foot=el('div','answer-foot');
  foot.append(btn);box.append(foot);
}
