'use strict';
// Local display preferences and self-contained interactive content.
function reading(s={}) {
  const root=document.documentElement;
  root.dataset.mode=['light','dark'].includes(s.theme)?s.theme:
    matchMedia('(prefers-color-scheme:dark)').matches?'dark':'light';
  const icon=document.querySelector?.('#book-icon');
  if(icon){
    const base=icon.dataset.original ||= icon.href;
    icon.href=root.dataset.mode==='dark'?base:base.replace(/233442|ffffff/g,x=>x==='ffffff'?'233442':'ffffff');
  }
  root.style.setProperty('--font',Math.max(12,Math.min(30,+s.size||17))+'px');
  document.querySelectorAll('.plot').forEach(c=>c.redraw?.());
  document.querySelectorAll('.viz').forEach(w=>w.refreshTheme?.());
}
function localAsset(name){
  if(typeof name==='string'&&/^_imports\/\d{8}-\d{6}-gemini(?:-\d+)?\/media-[a-f0-9]{32}\.(?:png|jpe?g|webp|gif|txt|md|heic)$/i.test(name)) return '../'+name;
  return typeof name==='string'&&/^file[-_][^/\\]+$/i.test(name)?'../'+encodeURIComponent(name):'';
}
function sourcePanel(raw,label='查看原始內容'){
  const d=el('details','raw');
  d.append(el('summary','',label),el('pre','',typeof raw==='string'?raw:JSON.stringify(raw,null,2)));
  return d;
}
function card(label){
  const w=el('section','viz'), h=el('div','vhead');
  h.append(el('strong','',label));w.append(h);return w;
}
function control(parent,label,fn){
  const b=el('button','',label);b.onclick=fn;parent.append(b);return b;
}
function enlarge(w){
  // Keep the same iframe mounted so that a running game's state survives resizing.
  const b=control(w.firstChild,'放大',()=>{
    const open=w.classList.toggle('big');
    b.textContent=open?'縮回':'放大';
    document.body.classList.toggle('zooming',open);
    if(open)b.focus();
  });
}
document.addEventListener('keydown',e=>{
  if(e.key==='Escape'&&document.querySelector('.viz.big')){
    e.stopImmediatePropagation();document.querySelector('.viz.big .vhead button:last-child').click();
  }
});
// 靜態預覽的高度跟著內容走。框內預設不准執行程式，所以讓這一小段量高度的程式
// 用雜湊值（CSP sha256）列入白名單，對話內容自帶的程式照樣被擋。
// 修改 FIT_SCRIPT 後必須重算 FIT_HASH，不然會退回固定高度。
const FIT_SCRIPT="(function(){var d=document.documentElement,l=0;function s(){var h=Math.ceil(d.getBoundingClientRect().height);if(h&&h!==l){l=h;parent.postMessage({viewerFit:h},'*')}}addEventListener('load',s);if(window.ResizeObserver)new ResizeObserver(s).observe(d)})()";
const FIT_HASH="'sha256-i6UgOnB50KUwj5pxL6ewm7R/EEwkUxOXw9NbJWvI0i0='";
// 允許程式後 <meta http-equiv="refresh"> 會生效，可能把預覽框導向外部網站。
// 內容含有這種標籤時，就維持原本的固定高度、完全不執行程式。
function autoRedirects(code){
  try{
    const doc=new DOMParser().parseFromString(code,'text/html');
    return [...doc.querySelectorAll('meta[http-equiv]')].some(m=>m.getAttribute('http-equiv').trim().toLowerCase()==='refresh');
  }catch(e){return true}
}
addEventListener('message',e=>{
  const h=e.data&&typeof e.data==='object'?e.data.viewerFit:null;
  if(typeof h!=='number'||!(h>0))return;
  for(const f of document.querySelectorAll('iframe.sandbox[data-fit]')){
    if(f.contentWindow!==e.source)continue;
    // 回報的高度等於框高時，多半是內容用了 100vh 之類跟著框變的寫法，不再調整以免越長越高
    if(Math.abs(h-f.clientHeight)<=2)return;
    f.style.height=Math.round(Math.max(80,Math.min(h,Math.max(390,innerHeight*.8))))+'px';
    return;
  }
});
function preview(code,title='互動內容'){
  const w=card(title), h=w.firstChild;
  const scripts=/\x3cscript\b|\son[a-z]+\s*=|javascript:/i.test(code);
  let frame,active=false;
  const fitOK=!autoRedirects(code);
  function mount(run){
    active=run;
    const dark=document.documentElement.dataset.mode==='dark';
    const f=el('iframe','sandbox');
    f.title=title;f.loading='lazy';
    const fit=!run&&fitOK;
    if(fit)f.dataset.fit='';
    if(frame?.style.height)f.style.height=frame.style.height;   // 切換主題或啟動互動時保留目前高度
    f.setAttribute('sandbox',run||fit?'allow-scripts':'');
    f.referrerPolicy='no-referrer';
    const policy="default-src 'none';base-uri 'none';form-action 'none';object-src 'none';connect-src 'none';frame-src 'none';worker-src 'none';img-src data: blob:;media-src data: blob:;font-src data:;style-src 'unsafe-inline';script-src "+(run?"'unsafe-inline'":fit?FIT_HASH:"'none'");
    const theme=dark?['#222329','#f1f2f6','#aaaeb9','#30323a','#474a57','#9ab6ff']:['white','#22252b','#626772','#f5f5f4','#dddfe3','#345de5'];
    const style=`:root{color-scheme:${dark?'dark':'light'};--color-background-primary:${theme[0]};--color-text-primary:${theme[1]};--color-text-secondary:${theme[2]};--color-text-tertiary:${theme[2]};--color-background-secondary:${theme[3]};--color-background-tertiary:${theme[3]};--color-border-primary:${theme[4]};--color-border-secondary:${theme[4]};--color-border-tertiary:${theme[4]};--color-text-info:${theme[5]};--font-sans:system-ui,sans-serif;--font-mono:monospace;--border-radius-md:8px;--border-radius-lg:12px}body{font:15px/1.55 system-ui,sans-serif;background:var(--color-background-primary);color:var(--color-text-primary);margin:12px}button,input,select{font:inherit}button{cursor:pointer}img,svg{max-width:100%}.card{padding:14px;border:1px solid var(--color-border-primary);border-radius:14px}.muted,.secondary{color:var(--color-text-secondary)}`;
    const error=run?`\x3cscript>window.addEventListener('error',function(e){if(e.message){let p=document.createElement('p');p.style.cssText='font:14px system-ui;color:#cb7138';p.textContent='互動執行失敗，可能缺少程式或外部套件。'+e.message;document.body?.append(p)}});<\/script>`:'';
    const prefix=`<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${policy}"><meta name="referrer" content="no-referrer"><style>${style}</style>${error}${fit?'\x3cscript>'+FIT_SCRIPT+'<\/script>':''}`;
    // The policy precedes every byte of imported markup, even in a complete document.
    f.srcdoc='<!doctype html>'+prefix+code.replace(/^\s*<!doctype[^>]*>/i,'');
    if(frame)frame.replaceWith(f);else w.append(f);
    frame=f;
  }
  if(scripts){
    const play=control(h,'啟動互動',()=>{mount(!active);play.textContent=active?'停止互動':'啟動互動'});
    play.className='play';
    play.title='只執行信任的內容。預覽限制外部資源，部分功能可能無法運作。';
  }
  enlarge(w);
  mount(false);
  let mode=document.documentElement.dataset.mode;
  w.refreshTheme=()=>{if(!active&&mode!==document.documentElement.dataset.mode){mode=document.documentElement.dataset.mode;mount(false)}};
  if(scripts)w.append(el('small','notice','靜態預覽可能留白。僅對信任的內容啟動互動，外部套件可能無法載入。'));
  w.copySource=code;
  w.append(sourcePanel(code,'查看原始碼'));
  return w;
}
function recover(label,raw,why){
  const w=card(label);
  w.append(el('p','notice',why));
  const input=el('input');input.type='file';input.accept='.html,.htm,.svg,.json';input.hidden=true;
  control(w.firstChild,'載入本機檔案',()=>input.click());
  input.onchange=async()=>{
    const f=input.files[0];if(!f)return;
    const body=await f.text();
    const d=decodeVisual(body,{},f.name);
    if(d?.code||d?.spec)w.replaceWith(drawVisual(d));
    else w.querySelector('.notice').textContent='無法辨識檔案，請選擇 HTML、SVG 或含圖表資料的 JSON。';
  };
  w.append(input,sourcePanel(raw));return w;
}
function numberOf(x){
  if(typeof x==='number'&&isFinite(x))return x;
  if(typeof x==='string'&&x.trim()&&isFinite(Number(x)))return Number(x);
  return null;
}
function chartSpec(o){
  if(!o||typeof o!=='object')return;
  let rows=o.data||o.prices||o.history||o.points||o.values;
  if(o.chartType&&!['bar','pie','line','scatter'].includes(o.chartType))return;
  if(Array.isArray(o.series)&&o.series.length>1&&o.series[0]?.data)return;
  const kind=String(o.chartType||o.type||'line').toLowerCase();
  const type=['bar','pie','scatter','line'].includes(kind)?kind:'line';
  const title=o.meta?.title||o.title||o.symbol||o.ticker||'備份圖表';
  let x=o.xKey||o.nameKey, series=o.series;
  if(rows?.datasets||o.datasets){
    const ds=rows?.datasets||o.datasets, labels=rows?.labels||o.labels;
    if(!Array.isArray(ds)||!Array.isArray(labels))return;
    rows=labels.map((t,i)=>Object.fromEntries([['t',t],...ds.map((s,k)=>['y'+k,s.data?.[i]])]));
    x='t';series=ds.map((s,i)=>({dataKey:'y'+i,label:s.label||title}));
  }
  if(!Array.isArray(rows)&&Array.isArray(series)&&series.length){
    if(series[0]?.data)rows=series[0].data;
    else if(Array.isArray(series[0])||series[0]?.price!=null||series[0]?.close!=null){rows=series;series=null}
  }
  if(!Array.isArray(rows)||!rows.length||!rows[0])return;
  if(Array.isArray(rows[0])){
    if(rows[0].length!==2)return;
    rows=rows.map(r=>({time:r[0],price:r[1]}));x='time';series=null;
  }
  if(typeof rows[0]!=='object')return;
  const field=keys=>keys.find(k=>k && Object.hasOwn(rows[0],k));
  x=x||field(['date','timestamp','time','t','x','day','label','name','category']);
  if(!x)return;
  if(type==='pie'&&o.valueKey)series=[{dataKey:o.valueKey}];
  if(!Array.isArray(series)||!series[0]?.dataKey){
    const key=field([o.yKey,o.valueKey,'close','price','value','v','y','c','amount']);
    if(!key)return;
    series=[{dataKey:key,label:o.symbol||o.ticker||key}];
  }
  if(!rows.some(r=>r&&r[x]!=null&&series.some(s=>numberOf(r[s.dataKey])!=null)))return;
  if(rows.some(r=>!r||r[x]==null)||series.some(s=>!s?.dataKey))return;
  return {rows,x,series,type,title,meta:o.meta||{},raw:o};
}
const palette=['#4385ef','#10aa8a','#e68b3b','#a474e8','#e66984','#329bb5','#929947'];
function chart({rows,x,series,type,title,meta,raw}){
  const w=card(String(title));enlarge(w);
  if(meta.description)w.append(el('div','notice',meta.description));
  const plot=el('canvas','plot');plot.setAttribute('aria-label',String(title));
  const readout=el('div','values'),legend=el('div','values');w.append(legend,plot,readout);
  const pie=type==='pie', len=rows.length, val=(r,s)=>numberOf(r[s.dataKey]);
  const name=s=>s.label||s.dataKey;
  const format=(r,s)=>val(r,s)==null?'—':(s.valuePrefix||'')+val(r,s).toLocaleString('zh-TW',{maximumFractionDigits:9})+(s.valueSuffix||'');
  const label=r=>String(r[x]);
  let lo=Infinity,hi=-Infinity;
  for(const r of rows)for(const s of series){
    const v=val(r,s);if(v!=null){lo=Math.min(v,lo);hi=Math.max(v,hi)}
  }
  if(type==='bar'){lo=Math.min(0,lo);hi=Math.max(0,hi)}
  const pad=(hi-lo||Math.abs(hi)||1)*.08;
  const lower=numberOf(raw.yAxisMin),upper=numberOf(raw.yAxisMax);
  const autoPad=type!=='bar'||hi===lo?pad:0;
  // Preserve explicit bounds when they cover the original values, never clip a series.
  lo=lower!=null&&lower<=lo?lower:lo-autoPad;
  hi=upper!=null&&upper>=hi?upper:hi+autoPad;
  if(hi===lo){lo-=pad;hi+=pad}
  if(type==='bar'&&lo===0&&hi>0&&upper==null){
    const unit=10**Math.floor(Math.log10(hi/4));
    const step=[1,2,2.5,5,10].map(v=>v*unit).find(v=>4*v>=hi);
    if(step&&Number.isFinite(4*step))hi=4*step;
  }
  function key(container,i,text){
    const entry=el('span','',text);entry.style.setProperty('--key',palette[i%palette.length]);container.append(entry);
  }
  if(pie){
    if(series.length!==1||rows.some(r=>val(r,series[0])==null||val(r,series[0])<0)||hi<=0)return sourcePanel(raw,'無法繪製圓餅圖，查看資料');
    rows.forEach((r,i)=>key(legend,i,label(r)+' '+format(r,series[0])));
  }else series.forEach((s,i)=>key(legend,i,name(s)));
  let idx=len-1,coords=[];
  function draw(){
    if(!plot.isConnected)return;
    const W=plot.clientWidth,H=plot.clientHeight;if(!W||!H)return;
    const d=Math.min(3,devicePixelRatio||1), c=plot.getContext('2d');
    plot.width=W*d;plot.height=H*d;c.scale(d,d);
    const css=getComputedStyle(w), ink=css.getPropertyValue('--fg2'),grid=css.getPropertyValue('--line');
    readout.textContent='';
    if(pie){
      let a=-Math.PI/2;const sum=rows.reduce((t,r)=>t+val(r,series[0]),0);
      rows.forEach((r,i)=>{const b=a+2*Math.PI*val(r,series[0])/sum;c.beginPath();c.moveTo(W/2,H/2);c.arc(W/2,H/2,Math.min(W,H)*.46,a,b);c.fillStyle=palette[i%palette.length];c.fill();a=b});
      return;
    }
    const L=Math.min(76,W*.25),R=W-16,T=16,B=H-31,bar=type==='bar';
    const y=v=>B-(B-T)*(v-lo)/(hi-lo);
    const linear=(raw.xAxisScale==='linear'||type==='scatter')&&rows.every(r=>numberOf(r[x])!==null);
    const minX=linear?rows.reduce((a,r)=>Math.min(a,+r[x]),Infinity):0,maxX=linear?rows.reduce((a,r)=>Math.max(a,+r[x]),-Infinity):0;
    coords=rows.map((r,i)=>L+(R-L)*(linear&&maxX!==minX?(+r[x]-minX)/(maxX-minX):bar?(i+.5)/len:len===1?.5:i/(len-1)));
    c.font='12px system-ui';c.fillStyle=ink;c.textAlign='right';c.strokeStyle=grid;
    for(let i=0;i<=4;i++){
      const v=lo+(hi-lo)*i/4;c.fillText(String(+v.toPrecision(6)),L-8,y(v)+4,L-11);
      c.beginPath();c.moveTo(L,y(v));c.lineTo(R,y(v));c.stroke();
    }
    const step=Math.max(1,Math.ceil(len/Math.max(1,Math.floor((R-L)/92))));
    c.textAlign='center';
    for(let i=0;i<len;i+=step)c.fillText(label(rows[i]),Math.max(41,Math.min(W-41,coords[i])),H-8,80);
    series.forEach((s,j)=>{
      c.strokeStyle=c.fillStyle=palette[j%palette.length];c.lineWidth=2.2;
      let newLine=true;c.beginPath();
      rows.forEach((r,i)=>{
        const v=val(r,s);if(v==null){newLine=true;return}
        const X=coords[i],Y=y(v);
        if(bar){const bw=(R-L)/len*.74/series.length;c.fillRect(X+bw*(j-series.length/2),y(0),bw*.94,Y-y(0))}
        else if(type==='scatter'){c.moveTo(X+3,Y);c.arc(X,Y,3,0,Math.PI*2);c.fill()}
        else{if(newLine)c.moveTo(X,Y);else c.lineTo(X,Y);newLine=false}
      });
      if(type==='line')c.stroke();
      if(!bar)rows.forEach((r,i)=>{const v=val(r,s);if(v==null||i!==idx&&(len>65||type==='scatter'))return;c.beginPath();c.arc(coords[i],y(v),i===idx?4.3:2.5,0,Math.PI*2);c.fill()});
    });
    readout.append(el('b','',label(rows[idx])));series.forEach((s,i)=>key(readout,i,name(s)+' '+format(rows[idx],s)));
  }
  plot.onpointermove=plot.onclick=e=>{
    if(pie||!coords.length)return;
    const next=coords.reduce((best,v,i)=>Math.abs(v-e.offsetX)<Math.abs(coords[best]-e.offsetX)?i:best,0);
    if(next!==idx){idx=next;draw()}
  };
  plot.tabIndex=0;
  plot.onkeydown=e=>{if(['ArrowLeft','ArrowRight'].includes(e.key)){e.preventDefault();idx=Math.max(0,Math.min(len-1,idx+(e.key==='ArrowLeft'?-1:1)));draw()}};
  plot.redraw=draw;
  new ResizeObserver(draw).observe(plot);
  if(meta.footer)w.append(el('small','notice',meta.footer));
  w.copySource=typeof raw==='string'?raw:JSON.stringify(raw,null,2);
  w.append(sourcePanel(raw,'圖表原始資料'));return w;
}
function decodeVisual(v,refs={},title='',level=0){
  if(level>9||!v)return;
  if(typeof v==='string'){
    const t=v.trim();
    // Handle wrapped declarative content without turning it into an executable preview.
    if(/^(?:\{@body\s|<(?:pressable|favicon|box|row|grid|writingblock|asyncimage|segmented-control|radio-group|chart|line-chart|bar-chart|chat-bubble)\b)/i.test(t)||
       /^<table\b/i.test(t)&&/<table-(?:row|cell)\b/i.test(t))return {markup:true,code:v};
    if(/^(?:<!doctype\s+html|<(?:html|svg|head|body|div|section|main|canvas|script|style|article|button|form|table|p|header|h[1-6]|figure)\b|\x3c!--|<\?xml)/i.test(t))return {code:v,title:title||(/<svg\b/i.test(t)&&!/\x3cscript/i.test(t)?'向量圖':'互動預覽')};
    if(/^[\[{"]/.test(t)){try{return decodeVisual(JSON.parse(t),refs,title,level+1)}catch{}}
    if(t.length>1024||!Object.keys(refs).length)return;
    const name=t.split(/[?#]/)[0].split('/').at(-1);
    if(Object.hasOwn(refs,name))return {code:refs[name],title:title||name};
    return;
  }
  if(typeof v!=='object')return;
  const spec=chartSpec(v);if(spec)return {spec};
  if(Array.isArray(v)){
    for(const child of v){const d=decodeVisual(child,refs,title,level+1);if(d)return d}
    return;
  }
  const head=v.title||v.filename||title;
  for(const [k,child] of Object.entries(v)){
    if(!/dil|markup|template|html|svg|srcdoc|code|visual|chart|widget|canvas|artifact|finance|stock|interactive|content|payload|result|^data$|^value$|^path$|^text$|^spec$|^url$|^input$|^output$|^file_name$|^body$|^source$/i.test(k))continue;
    const d=decodeVisual(child,refs,head,level+1);if(d)return d;
  }
}
function drawVisual(v){
  if(v.markup){const node=el('div','ui-content');richMessage.insert(node,v.code);return node}
  return v.spec?chart(v.spec):preview(v.code,v.title)}
// 一般技術回答保留可選取的原始碼。只有展開時才建立預覽，複製與 PNG 不會重複計入。
function codeExample(source,v){
  const wrap=el('div','code-example'),pre=el('pre');
  pre.append(el('code','',source.replace(/\r?\n$/,'')));wrap.append(pre);
  if(v){
    const details=el('details','code-preview');
    details.append(el('summary','','預覽結果'));
    details.ontoggle=()=>{
      if(!details.open||details.children.length>1)return;
      try{details.append(drawVisual(v))}catch{details.append(el('p','','無法預覽此格式。'))}
    };
    wrap.append(details);
  }
  return wrap;
}
function renderVisualText(body,n){
  const raw=n.x||'',refs=n.refs||{},items=[],seen=new Set(),extra=n.visuals||[];
  const toKey=v=>v.code||JSON.stringify(v.spec.raw);
  const add=v=>{if(v&&!seen.has(toKey(v))){seen.add(toKey(v));return drawVisual(v)}};
  function decode(v){try{return decodeVisual(v,refs)}catch{return null}}
  const recovered=extra.map(decode).filter(Boolean);
  const full=decode(raw);
  const ordinary=!n.hidden&&n.r!=='tool'&&(!n.recipient||n.recipient==='all');
  if(ordinary&&full&&!full.markup&&/^(?:<|[{\[])/.test(raw.trim())){
    body.append(codeExample(raw,full));return;
  }
  if(!full&&!richMessage.detect(raw)&&/^\s*\{/.test(raw)&&/visual|canvas|chart|widget|artifact/i.test(n.recipient||'')){
    body.append(recover('視覺化資料',raw,'備份中沒有可直接預覽的內容。'));return;
  }
  if(full&&(!full.markup||/^[\[{"]/.test(raw.trim())&&!/^\{@body\b/.test(raw.trim()))&&(full.markup||full.spec||/^(?:<!doctype|<html|<svg|<style|\x3cscript|<canvas|<div|<section|<main)/i.test(raw.trim())||/visual|chart|widget|canvas/i.test(n.recipient||'')||/^[{\[]/.test(raw.trim()))){
    body.append(add(full));return;
  }
  function slot(node){if(!node)return '';items.push(node);return '\n\nVIZSLOT'+items.length+'ENDVIZ\n\n'}
  const text=raw.replace(/^(```|~~~)([^\n]*)\n([\s\S]*?)^\1\s*$|\ue200([^\ue202\ue201]+)\ue202([^\ue201]*)\ue201|<antArtifact\b([^>]*)>([\s\S]*?)<\/antArtifact>/gmi,
    (m,fence,language,code,kind,payload,attrs,artifact)=>{
      if(fence||artifact){
        const lang=(language||attrs||'').toLowerCase();
        if(!/html|xml|svg|visual|widget|chart|json|artifact|canvas/.test(lang)&&!artifact)return m;
        const v=decode(code||artifact);
        if(fence&&ordinary&&/^(?:html?|xml|svg|jsonc?|application\/json|text\/html)\b/i.test(lang.trim())){
          if(v)seen.add(toKey(v));
          return slot(codeExample(code,v));
        }
        if(v)return slot(add(v));
        return artifact?slot(sourcePanel(m,'Artifact 原始內容')):m;
      }
      const cite=ids=>{
        const list=(Array.isArray(ids)?ids:[ids]).filter(x=>typeof x==='string'&&/^[\w:.-]{1,120}$/.test(x));
        return list.length?'<Cite refs={'+JSON.stringify(list)+'}/>':'〔來源〕';
      };
      if(/^(?:cite|citation|navlist)$/i.test(kind))return cite(payload.split('\ue202'));
      if(/^entity$/i.test(kind)){
        try{const v=JSON.parse(payload);return esc(String(v[1]||v.value||v.name||''))}catch{return '〔實體資料〕'}
      }
      if(!/dil|genui|visual|widget|finance|chart|artifact|interactive|canvas/i.test(kind))return m;
      if(/"citation"\s*:/.test(payload)){try{const c=JSON.parse(payload).citation;return cite(c.refs||c.ref)}catch{}}
      let v=decode(payload);
      if(!v&&recovered.length===1)v=recovered[0];
      if(v)return slot(add(v));
      const stock=/financ|stock|chart/i.test(kind+payload);
      return slot(recover(stock?'圖表資料不完整':'視覺化內容未附檔',payload,stock?'備份裡沒有可辨識的完整數列，無法重畫當時的走勢。':'備份只留下引用或未支援的格式。可暫時載入原本的 HTML、SVG 或圖表 JSON。'));
    });
  for(const part of text.split(/(VIZSLOT\d+ENDVIZ)/)){
    const match=part.match(/^VIZSLOT(\d+)ENDVIZ$/);
    if(match&&items[+match[1]-1])body.append(items[+match[1]-1]);
    else if(part.trim())richMessage.insert(body,part);
  }
  for(const d of recovered){const node=add(d);if(node)body.append(node)}
  for(const [title,code] of Object.entries(refs)){const node=add({title,code});if(node)body.append(node)}
  if(extra.length&&!recovered.length&&!items.length&&!seen.size)body.append(recover('視覺化資料',extra,'無法直接顯示這種格式，已保留原始內容。'));
}
