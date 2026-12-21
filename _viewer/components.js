/* Local renderer for the declarative tags found in older exported messages.
   The template grammar reads plain values only. It never runs the supplied code. */
'use strict';
const richMessage = (() => {
  // 圖示表約 390 KB，獨立放在 icons.js，第一次真的用到圖示時才載入。
  // 單檔匯出時會直接內嵌只含用到圖示的小表（globalThis.richIcons）。
  let icons=globalThis.richIcons||null,iconLoad=null;
  function loadIcons(){
    if(icons)return Promise.resolve(icons);
    if(iconLoad)return iconLoad;
    if(typeof document==='undefined')return Promise.resolve(icons={});
    return iconLoad=new Promise(done=>{
      const s=document.createElement('script');
      s.src='icons.js?v=148';
      s.onload=()=>{icons=globalThis.richIcons||{};
        for(const svg of document.querySelectorAll('svg.ui-icon[data-icon]')){svg.innerHTML=dict(icons,svg.dataset.icon,icons.circle||'');svg.removeAttribute('data-icon')}
        done(icons)};
      s.onerror=()=>{iconLoad=null;done({})};
      document.head.append(s);
    });
  }
  const known=new Set(('svg g path rect circle line ellipse polygon polyline tspan favicon pressable table table-row table-cell table-head table-header table-body table-footer table-header-cell tr th td thead tbody tfoot writingblock writing-block asyncimage async-image segmented-control radio-group radio select switch checkbox toggle slider box row col column stack flex grid grid-item griditem list list-item listitem text caption title heading subtitle label badge tag chip icon entity cite citation divider separator spacer card section-header callout alert note avatar button progress progress-bar meter stat metric kpi code-block chart line-chart bar-chart pie-chart scatter-chart sparkline image img-link link timeline timeline-item accordion details summary tabs tab tab-item message bubble chat-bubble strong em markdown br dashboard ui widget').split(' '));
  const inlines=new Set('favicon entity cite citation icon badge chip tag strong em link br'.split(' '));
  const standalone=new Set('favicon divider separator spacer progress progress-bar meter br icon image avatar asyncimage async-image segmented-control select slider'.split(' '));
  const starts=/\{@(?:body|const)\s|<(?:[A-Z][a-z]+\w*[A-Z]\w*|[a-z][\w]*-[\w-]+)\b/;
  const recognized=/<(?:pressable|favicon|svg|link|writingblock|writing-block|table|asyncimage|async-image|segmented-control|radio-group|button|select|switch|checkbox|toggle|slider|box|row|col(?:umn)?|grid|stack|list|badge|caption|icon|entity|cite|citation|card|text|divider|chart|sparkline|(?:bar|line|scatter|pie)-chart|timeline|metric|progress|avatar|callout|alert|ui|widget|bubble|chat-bubble|stat|message|flex|dashboard|tabs)\b/i;
  const detects=s=>recognized.test(s)||starts.test(s)||/<(?:progressbar|select|checkbox|toggle|meter|accordion|details|writing-block|switch|kpi|segmentedcontrol|radiogroup)\b/i.test(s);
  const own=(o,k)=>o!=null&&Object.hasOwn(o,k)&&!['__proto__','constructor','prototype'].includes(k);
  const fail=()=>{throw Error('不支援此版面語法')};
  const primitive=v=>typeof v==='string'||typeof v==='number'||typeof v==='boolean';
  const str=v=>primitive(v)?String(v):'';
  const norm=s=>s.toLowerCase().replace(/[-_]/g,'');
  const bounded=(v,lo=0,hi=1000)=>Math.max(lo,Math.min(hi,Number(v)||0));
  const options=(v,valid,otherwise='')=>valid.split(' ').includes(v)?v:otherwise;
  const dict=(map,k,def='')=>own(map,k)?map[k]:def;
  // Return the end of a quoted string or balanced template brace, including nested literals.
  function end(s,i){
    const c=s[i],stop=c==='{'?'}':c;
    for(let j=i+1,depth=1;j<s.length;j++){
      const k=s[j];
      if(k==='\\'){j++;continue}
      if(k===stop){if(!--depth)return j+1}
      else if(c==='{'&&k==='{'){if(++depth>48)fail()}
      else if(c==='{'&&['"',"'","`"].includes(k))j=end(s,j)-1;
    }
    fail();
  }
  // Tiny expression interpreter. Only explicit built-ins, no general calls or assignments.
  function interpolate(s,env,level=0){
    if(level>12)fail();
    let i=0,t='',j;
    while((j=s.indexOf('${',i))>=0){
      const k=end(s,j+1);
      t+=s.slice(i,j)+str(value(s.slice(j+2,k-1),env,level+1));i=k;
      if(t.length>65536)fail();
    }
    return t+s.slice(i);
  }
  const math=Symbol('math'),budget=Symbol('work');
  const formulas=new WeakMap();
  // Expression-only callbacks are parsed as data. Never compile the message as JS.
  function formula(source){
    const m=/^(?:([A-Za-z_$][\w$]*)|\(\s*([A-Za-z_$][\w$]*(?:\s*,\s*[A-Za-z_$][\w$]*){0,2})\s*\))\s*=>\s*([\s\S]+)$/.exec(source.trim());
    if(!m)return null;
    const params=(m[1]||m[2]).split(/\s*,\s*/);
    if(m[3].length>4096||m[3].startsWith('{')||new Set(params).size!==params.length)fail();
    return {params,expr:m[3]};
  }
  function invoke(fn,args,env,level){
    if(!fn||fn.params.length>args.length||level>=12)fail();
    const local={...env};
    fn.params.forEach((p,i)=>{local[p]=args[i]});
    return value(fn.expr,local,level+1);
  }
  function expressionEnd(s,start){
    const pairs={'(':')','[':']','{':'}'},stack=[];
    let ternary=0;
    for(let j=start;j<s.length;j++){
      const c=s[j];
      if(c==='"'||c==="'"||c==='`'){j=end(s,j)-1;continue}
      if(!stack.length){
        if(c==='?'&&['?','.'].includes(s[j+1])){j++;continue}
        if(c==='?')ternary++;
        if(c===':'){if(!ternary)return j;ternary--}
        if(',)]}'.includes(c))return j;
      }
      if(pairs[c]){if(stack.length>40)fail();stack.push(pairs[c])}
      else if(')]}'.includes(c)&&stack.pop()!==c)fail();
    }
    if(stack.length||ternary)fail();
    return s.length;
  }
  function value(s,env,level=0){
    if(level>12)fail();
    const work=env[budget]??={left:250000,chars:6000000};
    let i=0,depth=0;
    const ws=()=>{while(i<s.length&&/\s/.test(s[i]))i++};
    function take(t){ws();if(s.startsWith(t,i)){i+=t.length;return true}return false}
    function need(t){if(!take(t))fail()}
    function match(re){ws();re.lastIndex=i;const m=re.exec(s);if(m)i+=m[0].length;return m?.[0]}
    function key(){return match(/[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d-]*/uy)||fail()}
    function quoted(){
      ws();const q=s[i],j=end(s,i),t=s.slice(i,j);i=j;
      if(q==='`'||t.includes('${'))return interpolate(t.slice(1,-1),env,level);
      if(q==='"')try{return JSON.parse(t)}catch{}
      return t.slice(1,-1).replace(/\\(u[0-9a-fA-F]{4}|.)/g,(_,k)=>k[0]==='u'?String.fromCharCode(parseInt(k.slice(1),16)):dict({n:'\n',t:'\t',r:'\r'},k,k));
    }
    function atom(){
      ws();
      if('"\u0027`'.includes(s[i]))return quoted();
      if(take('[')){
        const a=[];
        while(!take(']')){a.push(expr());if(take(']'))break;need(',')}
        return a;
      }
      if(take('{')){
        const o=Object.create(null);
        while(!take('}')){
          if(take('...')){
            const base=expr();
            if(!base||typeof base!=='object'||Array.isArray(base)||formulas.has(base))fail();
            for(const k of Object.keys(base)){
              if(--work.left<0)fail();
              if(own(base,k))o[k]=base[k];
            }
          }else{
            const k=['"',"'"].includes(s[i])?quoted():key();
            if(take(':'))o[k]=expr();
            else if(own(env,k))o[k]=env[k];
            else fail();
          }
          if(take('}'))break;need(',');
        }
        return o;
      }
      if(take('(')){const a=expr();need(')');return a}
      if(take('!'))return !expr(9);
      if(take('-'))return -Number(expr(9));
      const num=match(/(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/y);
      if(num)return Number(num);
      const name=match(/[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*/uy);
      if(name==='true'||name==='false')return name==='true';
      if(name==='null'||name==='undefined')return null;
      if(name==='Math')return math;
      if(name&&take('(')){
        const arg=expr();need(')');
        if(!primitive(arg))fail();
        if(name==='Number'){
          if(typeof arg==='string'&&!arg.trim())fail();
          const num=Number(arg);if(!Number.isFinite(num))fail();return num;
        }
        if(name==='String')return str(arg);
        if(!own(env,name))fail();
        return invoke(formulas.get(env[name]),[arg],env,level);
      }
      if(!name||!own(env,name))fail();
      return env[name];
    }
    function expr(min=0){
      if(++depth>40||--work.left<0)fail();
      let a=atom();
      while(true){
        let k;
        // Both names[owner]?.[sender] and names[owner]?.sender are data lookups.
        const optional=take('?.');
        if(take('[')){k=str(expr());need(']')}
        else if(optional||take('.'))k=match(/[$_\p{ID_Start}][$\p{ID_Continue}\u200c\u200d]*/uy)||fail();
        else break;
        if(take('(')){
          if(Array.isArray(a)&&(k==='map'||k==='reduce')){
            if(a.length>1000)fail();
            const stop=expressionEnd(s,i),fn=formula(s.slice(i,stop));i=stop;
            if(!fn)fail();
            if(k==='map'){
              need(')');
              a=a.map((row,j)=>invoke(fn,[row,j],env,level));
            }else{
              const initial=take(',');let acc=initial?expr():a[0];need(')');
              if(!initial&&!a.length)fail();
              for(let j=initial?0:1;j<a.length;j++){
                acc=invoke(fn,[acc,a[j],j],env,level);
                if(!primitive(acc))fail();
              }
              a=acc;
            }
            continue;
          }
          if(Array.isArray(a)&&['find','findIndex','some'].includes(k)){
            // Evaluate the predicate with the same work budget and property guards as map.
            if(a.length>1000)fail();
            const stop=expressionEnd(s,i),fn=formula(s.slice(i,stop));i=stop;
            if(!fn||fn.params.length>2)fail();
            need(')');
            let idx=-1;
            for(let j=0;j<a.length;j++){
              const pass=invoke(fn,[a[j],j],env,level);
              if(pass){idx=j;break}
            }
            a=k==='some'?idx!==-1:k==='findIndex'?idx:(a[idx]??null);continue;
          }
          const args=[];
          while(!take(')')){if(args.length>16)fail();args.push(expr());if(take(')'))break;need(',')}
          if(a===math&&['round','floor','ceil','trunc','abs','max','min'].includes(k)&&args.every(primitive))a=Math[k](...args.map(Number));
          else if(k==='toLocaleString'&&typeof a==='number')a=a.toLocaleString('zh-TW');
          else if(k==='toFixed'&&typeof a==='number')a=a.toFixed(bounded(args[0],0,12));
          else if(k==='toString'&&primitive(a))a=str(a);
          else if(k==='split'&&typeof a==='string'){
            // String separators only. Bound output so nested loops cannot multiply arbitrarily.
            if(args.length>2 || (args.length && typeof args[0]!=='string') ||
               (args.length===2 && !Number.isSafeInteger(args[1])))fail();
            const limit=args.length===2?Math.min(4097,args[1]>>>0):4097;
            const parts=a.split(args[0],limit);
            if(parts.length>4096||(work.left-=parts.length)<0)fail();
            a=parts;
          }
          else if(k==='slice'&&(typeof a==='string'||Array.isArray(a))){
            if(args.length>2||!args.every(Number.isSafeInteger))fail();
            a=a.slice(...args);
            if(Array.isArray(a)&&(work.left-=a.length)<0)fail();
          }
          else if(k==='includes'&&(Array.isArray(a)||typeof a==='string'))a=a.includes(args[0]);
          else if(a==null)a=null;
          else fail();
        }else a=own(a,k)?a[k]:null;
      }
      const prec={'||':1,'??':1,'&&':2,'==':3,'===':3,'!=':3,'!==':3,'<':4,'<=':4,'>':4,'>=':4,'+':5,'-':5,'*':6,'/':6,'%':6};
      for(;;){
        ws();const m=/^(?:===|!==|!=|==|>=|<=|&&|\|\||\?\?|[<>+\-*/%])/.exec(s.slice(i,i+3));
        if(!m||prec[m[0]]<min)break;
        const op=m[0];i+=op.length;
        const b=expr(prec[op]+1);
        // Logical predicates can test a lookup object, for example sender && people[sender].
        if(!['&&','||','??'].includes(op)&&(!primitive(a)&&a!=null||!primitive(b)&&b!=null))fail();
        if(['+','-','*','/','%'].includes(op)&&(a==null||b==null))fail();
        switch(op){
          case '==':case '===':a=a===b;break;case '!=':case '!==':a=a!==b;break;
          case '>':a=a>b;break;case '<':a=a<b;break;case '>=':a=a>=b;break;case '<=':a=a<=b;break;
          case '||':a=a||b;break;case '&&':a=a&&b;break;case '??':a=a??b;break;
          case '+':a=a+b;break;case '-':a=a-b;break;case '*':a=a*b;break;case '/':a=a/b;break;case '%':a=a%b;break;
        }
        if(typeof a==='string'&&a.length>65536)fail();
      }
      if(min===0&&take('?')){
        // Only evaluate the chosen side. A missing value can have a valid alternative.
        if(a){a=expr();need(':');i=expressionEnd(s,i)}
        else{i=expressionEnd(s,i);need(':');a=expr()}
      }
      if(typeof a==='number'&&!Number.isFinite(a))fail();
      if(typeof a==='string'&&(work.chars-=a.length)<0)fail();
      depth--;return a;
    }
    const out=expr();ws();if(i!==s.length)fail();return out;
  }
  function tag(s,i){
    const m=/^<(\/?)([a-z][\w-]*)\b/i.exec(s.slice(i,i+64));
    if(!m)return null;
    const flat=m[2].toLowerCase(),dashed=m[2].replace(/([a-z])([A-Z])/g,'$1-$2').toLowerCase();
    const name=known.has(dashed)?dashed:flat;
    if(!known.has(name)&&!/-|^[A-Z][a-z]+\w*[A-Z]/.test(m[2]))return null;
    let j=i+m[0].length;
    const attrs=[];
    function skip(){while(j<s.length&&/\s/.test(s[j]))j++}
    while(j<s.length){
      skip();
      if(s[j]==='>'||s.startsWith('/>',j)){
        const solo=s[j]==='/';
        return {name,close:!!m[1],attrs,solo,to:j+(solo?2:1)};
      }
      const key=/^[\w:-]+/.exec(s.slice(j,j+100))?.[0];
      if(!key||attrs.length>80)fail();
      j+=key.length;skip();
      let literal=true,v=true;
      if(s[j]==='='){
        j++;skip();const c=s[j];
        if(c==='"'||c==="'"||c==='{'){
          const k=end(s,j);v=s.slice(j+1,k-1);j=k;literal=c!=='{';
        }else{
          const k=/^[^\s/>]+/.exec(s.slice(j,j+1000));if(!k)fail();
          v=k[0];j+=v.length;
        }
      }
      attrs.push([norm(key),literal,v]);
    }
    fail();
  }
  // Build the tree before Markdown so an indented component never turns into a code block.
  function parse(s){
    const root={name:'root',kids:[]},stack=[root],lower=s.toLowerCase();let i=0,last=0;
    function cur(){return stack.at(-1)}
    function flush(){if(i>last)cur().kids.push(s.slice(last,i))}
    function put(item,to,open=false){
      flush();cur().kids.push(item);
      if(open)stack.push(item);
      if(stack.length>80)fail();
      last=i=to;
    }
    while(i<s.length){
      if(s[i]==='`'||s.startsWith('~~~',i)){
        const fence=s[i];let j=i+1;while(s[j]===fence)j++;
        const close=s.indexOf(s.slice(i,j),j);
        if(close>=0){i=close+j-i;continue}
        i=j;continue;
      }
      if(s[i]==='<'&&s[i-1]!=='\\'){
        const t=tag(s,i);
        if(t){
          if(t.close){
            if(stack.length>1&&cur().name===t.name){
              flush();const node=stack.pop();node.stop=t.to;last=i=t.to;continue;
            }
          }else{
            const solo=t.solo||standalone.has(t.name)&&!lower.includes('</'+t.name+'>',t.to);
            put({...t,kids:[],start:i,stop:t.to},t.to,!solo);continue;
          }
        }
      }
      if(s[i]==='{'&&s[i-1]!=='\\'&&(stack.length>1||/^[#@]/.test(s[i+1]))){
        const k=end(s,i),token=s.slice(i+1,k-1).trim();
        if(/^@(?:body|const)\s/.test(token)){
          put({name:'@body',code:token.replace(/^@body\s+|^@(?=const)/,''),start:i,stop:k},k);continue;
        }
        if(/^#(?:each|if)\s/.test(token)){
          const name=token.split(/\s/)[0];
          put({name,code:token.slice(name.length).trim(),kids:[],start:i},k,true);continue;
        }
        if((token==='/if'||token==='/each')&&cur().name==='#'+token.slice(1)){
          flush();stack.pop().stop=k;last=i=k;continue;
        }
        if(token.startsWith(':else')&&cur().name==='#if'){
          put({name:':else',code:token.slice(5).trim().replace(/^if\s+/,'')},k);continue;
        }
        if(/^[\p{ID_Start}\w$!(`\-'"]/u.test(token)){
          if(s[i-1]==='$'&&last<i&&!/(?:NT|US|HK|CA|AU)\$$/i.test(s.slice(Math.max(0,i-3),i))&&!/^(?:fmt\s*\(|[\w$]+\.(?:p|price|cost)\.toFixed\s*\()/.test(token))i--;
          put({name:'var',code:token,start:i,stop:k},k);continue;
        }
        i=k;continue;
      }
      i++;
    }
    flush();
    if(stack.length!==1)fail();
    return root.kids;
  }
  function attrs(n,env){
    const a=Object.create(null);
    for(const [k,simple,v] of n.attrs){
      if(simple){
        a[k]=v;
        if(typeof v==='string'&&v.includes('${'))try{a[k]=interpolate(v,env)}catch{}
      }
      else try{a[k]=value(v,env)}catch{if(/^[\w-]+$/.test(v))a[k]=v}
    }
    return a;
  }
  const colors={
    primary:'var(--fg)',secondary:'var(--fg2)',tertiary:'var(--ui-muted)',muted:'var(--ui-muted)',
    default:'var(--fg)',subtle:'var(--line)',border:'var(--line)','border-strong':'var(--ui-muted)',
    success:'var(--green)',positive:'var(--green)',green:'var(--green)',danger:'var(--ui-red)',negative:'var(--ui-red)',
    error:'var(--ui-red)',red:'var(--ui-red)',warning:'var(--amber)',orange:'var(--orange)',yellow:'var(--amber)',
    purple:'#a178df',violet:'#9678df',accent:'var(--blue)',brand:'var(--blue)',info:'var(--blue)',blue:'var(--blue)',
    interactive:'var(--blue)',inverse:'var(--bg)',white:'#fff',black:'#000',transparent:'transparent',
    'surface-primary':'var(--surface)','surface-secondary':'var(--soft)','surface-tertiary':'var(--ui-3)',
    surface:'var(--surface)',background:'var(--bg)','surface-elevated':'var(--surface)'
  };
  function color(v,bg=false){
    if(typeof v!=='string')return '';
    if(/^#(?:[\da-f]{3,4}|[\da-f]{6}|[\da-f]{8})$/i.test(v))return v;
    const k=v.toLowerCase().replace(/^(?:text|fg|bg|background)-/,'').replace(/-(?:subtle|soft)$/,'');
    if(bg&&['secondary','tertiary','primary'].includes(k))return colors['surface-'+k];
    const c=dict(colors,k);
    if(bg&&c&&/success|positive|negative|danger|warning|error|accent|info|blue|red|green|orange|purple|brand/.test(k))return 'color-mix(in srgb,'+c+' 14%,transparent)';
    return c;
  }
  function length(v,space=false){
    if(typeof v==='number'||/^\d+(?:\.\d+)?$/.test(str(v)))return bounded(v,0,space?32:1400)*(space?4:1)+'px';
    if(/^\d{1,4}(?:\.\d+)?(?:px|%|rem|em|ch|vh|vw)$/.test(str(v)))return v;
    return dict({full:'100%',auto:'auto',none:'0px',xs:'4px',sm:'8px',md:'12px',lg:'16px',xl:'20px'},str(v));
  }
  function style(type,a){
    const css=[];
    function prop(k,v){if(v!==''&&v!=null)css.push(k+':'+v)}
    const align=v=>dict({start:'flex-start',end:'flex-end',between:'space-between',around:'space-around',evenly:'space-evenly'},str(v),options(v,'center stretch baseline space-between space-around space-evenly flex-start flex-end'));
    const text=/^(?:text|caption|heading|title|label|subtitle|badge|tag|chip|stat|metric|kpi|strong|em)$/.test(type);
    const flex=/^(?:pressable|box|row|col|stack|column|flex|grid|card|grid-item|griditem|list|list-item|listitem|message|bubble|chat-bubble|timeline|timeline-item|ui|widget|dashboard)$/.test(type);
    if(flex){
      if(a.direction)prop('flex-direction',options(a.direction,'row column row-reverse column-reverse'));
      prop('align-items',align(a.align||a.alignitems));prop('justify-content',align(a.justify||a.justifycontent));
      prop('align-self',align(a.alignself||a.self));prop('flex-wrap',a.wrap===true?'wrap':options(a.wrap,'wrap nowrap'));
      if(a.flex!=null)prop('flex',bounded(a.flex,0,20)+' 1 0%');
      if(a.grow!=null)prop('flex-grow',bounded(a.grow,0,20));
      if(a.shrink!=null)prop('flex-shrink',bounded(a.shrink,0,5));
      if(a.gap!=null){prop('gap',length(a.gap,true));prop('--ui-gap',length(a.gap,true))}
      if(type==='grid')prop('--ui-cols',Math.round(bounded(a.columns||a.cols||2,1,12)));
      if(a.colspan||a.span)prop('grid-column','span '+Math.round(bounded(a.colspan||a.span,1,12)));
    }
    if(text){
      const sizes={'2xs':'.73em',xs:'.8em',sm:'.89em',md:'1em',base:'1em',lg:'1.125em',xl:'1.3em','2xl':'1.55em','3xl':'1.9em','4xl':'2.2em'};
      prop('font-size',dict(sizes,str(a.size||a.fontsize),length(a.fontsize||a.size)));
      prop('text-align',options(a.align||a.textalign,'start end left right center justify'));
      if(a.italic)prop('font-style','italic');
      if(a.mono||a.font==='mono')prop('font-family','monospace');
      if(a.strikethrough)prop('text-decoration','line-through');
    }
    prop('font-weight',dict({normal:400,regular:400,medium:500,semibold:600,bold:700,strong:700},str(a.weight),a.bold?700:options(str(a.weight||a.fontweight),'400 500 600 700 800 900')));
    for(const [key,k] of Object.entries({width:'width',height:'height',minheight:'min-height',minwidth:'min-width',maxwidth:'max-width',maxheight:'max-height'})){
      const v=a[key]??(!text&&['width','height'].includes(key)?a.size:null);
      if(v!=null)prop(k,length(v));
    }
    // A compact avatar must not inherit the default basis of a full text column.
    if(flex && length(a.width??a.size))prop('--ui-sized','1');
    const bg=a.background||a.bg||a.backgroundcolor;
    prop('background',color(bg,true));prop('color',color(a.color||a.textcolor));
    if(a.border&&a.border!=='false'&&a.border!=='none')prop('border','1px solid '+(color(a.bordercolor||a.border?.color||a.border)||'var(--line)'));
    if(a.radius!=null||a.rounded)prop('border-radius',dict({none:'0px',xs:'4px',sm:'6px',md:'10px',lg:'14px',xl:'20px','2xl':'24px',full:'999px'},str(a.radius),length(a.radius)||'10px'));
    for(const field of ['padding','margin']){
      const x=a[field]??a[field[0]];
      if(x!=null&&typeof x!=='object')prop(field,length(x,true));
      for(const side of ['top','bottom','left','right']){
        const axis=['left','right'].includes(side)?'x':'y';
        const v=a[field+side]??a[field+axis]??a[field[0]+axis]??x?.[side]??x?.[axis]??x?.[axis==='x'?'horizontal':'vertical'];
        if(v!=null)prop(field+'-'+side,length(v,true));
      }
    }
    if(a.opacity!=null)prop('opacity',bounded(a.opacity,0,1));
    return css.length?' style="'+esc(css.join(';'))+'"':'';
  }
  const iconAlias={'bar-chart':'chart-column','bar-chart-3':'chart-column','line-chart':'chart-line','alert-circle':'circle-alert','check-circle':'circle-check','message-circle-more':'message-circle','trending-up':'trending-up','help-circle':'circle-help','alert-triangle':'triangle-alert','pie-chart':'chart-pie','edit':'square-pen','send-horizontal':'send-horizontal'};
  const iconId=name=>{const key=str(name).replace(/([a-z])([A-Z])/g,'$1-$2').replace(/_/g,'-').toLowerCase();return dict(iconAlias,key,key)};
  function glyph(a){
    const id=iconId(a.name||a.icon);
    const size=dict({xs:13,sm:16,md:19,lg:24,xl:30,'2xl':36},str(a.size),bounded(parseInt(str(a.size),10)||19,10,96));
    const open=`<svg class="ui-icon" aria-hidden="true" viewBox="0 0 24 24" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round"${style('icon',{color:a.color})}`;
    if(!icons){loadIcons();return open+` data-icon="${esc(id)}"></svg>`}
    return open+`>${dict(icons,id,icons.circle||'')}</svg>`;
  }
  // 單檔匯出用：挑出這段對話可能用到的圖示（含其他分支文字裡出現的名稱），不用整包 390 KB 塞進去
  async function iconSubset(text){
    // 未開過的分支也可能使用預設圖示，不能只靠頁面曾經畫過的名稱。
    const want=new Set(['circle']);
    if(/<writing-?block\b/i.test(text))want.add('square-pen');
    if(/<(?:async-?image|image|img-link)\b/i.test(text))want.add('image');
    if(/<favicon\b/i.test(text))want.add('globe');
    if(/<avatar\b/i.test(text))want.add('user');
    if(/<(?:callout|alert|note)\b/i.test(text)){
      for(const key of ['circle-alert','triangle-alert','circle-check','info'])want.add(key);
    }
    const explicit=/\bicon\b/i.test(text);
    if(!explicit&&want.size===1)return {};
    const all=await loadIcons();
    if(explicit){
      for(const m of text.matchAll(/[A-Za-z][A-Za-z0-9_-]{0,40}/g)){
        const k=iconId(m[0]);
        if(own(all,k))want.add(k);
      }
    }
    const out={};for(const k of want)if(own(all,k))out[k]=all[k];
    return out;
  }
  // SVG geometry only. Ignore imported scripts, URLs, events, styles and foreign elements.
  const shapes=new Set('svg path g circle rect line ellipse polyline polygon text tspan title'.split(' '));
  const geometry={viewbox:'viewBox',strokewidth:'stroke-width',strokelinecap:'stroke-linecap',strokelinejoin:'stroke-linejoin',strokedasharray:'stroke-dasharray',fillrule:'fill-rule',fillopacity:'fill-opacity',strokeopacity:'stroke-opacity',textanchor:'text-anchor',fontsize:'font-size',fontweight:'font-weight',dominantbaseline:'dominant-baseline'};
  function drawShape(n,env){
    if(!shapes.has(n.name))return '';
    const a=attrs(n,env),t=n.name;
    let html='<'+t+(t==='svg'?' class="ui-drawing" xmlns="http://www.w3.org/2000/svg"':'');
    for(const [k,v] of Object.entries(a)){
      const x=str(v);
      if(!x)continue;
      if(['stroke','fill','color'].includes(k)){
        const paint=/^(?:currentColor|none|transparent|[a-z]{1,20}|#[a-f0-9]{3,8})$/i.test(x)?x:color(x);
        if(paint)html+=' '+k+'="'+esc(paint)+'"';
      }else if(own(geometry,k)||/^(?:x|y|dx|dy|x1|y1|x2|y2|cx|cy|r|rx|ry|width|height|opacity|points|d|transform)$/.test(k)){
        if(!/^[a-z0-9%., +()\-:\s]+$/i.test(x)||/url|var\s*\(/i.test(x))continue;
        html+=' '+dict(geometry,k,k)+'="'+esc(x)+'"';
      }
    }
    html+='>';
    for(const c of n.kids){
      if(typeof c==='string'){if(['text','tspan','title'].includes(t))html+=esc(c)}
      else if(c.name==='var'){html+=esc(str(value(c.code,env)))}
      else html+=drawShape(c,env);
    }
    return html+'</'+t+'>';
  }
  // Preserve explicit code examples. Extract leftover export tokens before
  // Markdown can turn underscores, links or line ranges into formatting.
  function separateResidue(s){
    const raw=[];
    if(!/[\ue200-\ue203□�]|filecite|【(?:\d+†|turn\d+)/i.test(s))return {text:s,raw};
    const text=s.replace(/^([`~]{3,})[^\n]*\n[\s\S]*?(?:^\1[ \t]*$|(?![\s\S]))|(`+)[^`\n]*?\2|\ue200[^\ue200\ue201]*\ue201|(?:[\ue200□�])?(?:filecite|cite|filenavlist)(?:[\ue202□�]turn\d+[\w.-]+(?:[\ue202□�]L?\d+(?:[-–]L?\d+)?)?)+[\ue201□�]?|【(?:turn\d+[\w.-]+|\d+†[^\n】]{0,150})】|(?:\ue200(?:filecite|cite|filenavlist)\ue202)?turn\d+file\d+[\ue202□�]L\d+(?:-L?\d+)?\ue201?/gim,
      (v,fence,code)=>{
        if(fence||code)return v;
        raw.push(v);return '';
      });
    return {text,raw};
  }
  function foldHTML(chunks){
    if(!chunks.length)return '';
    return '<details class="ui-fallback residue"><summary>無法顯示，按此查看原文</summary><pre>'+esc(chunks.join('\n'))+'</pre></details>';
  }
  function render(src,plots=[],state=Object.create(null),actions=[]){
    const cleaned=separateResidue(src);
    return renderMarkup(cleaned.text,plots,state,actions)+foldHTML(cleaned.raw);
  }
  // Inspect only visible text, never attributes, links, source panels or code.
  // Unknown widget tags can then be hidden without swallowing nearby prose.
  function foldUnparsed(host){
    if(!host.querySelectorAll||!host.ownerDocument)return;
    const raw=[];
    const walker=document.createTreeWalker(host,NodeFilter.SHOW_TEXT);
    const tags=/<\/?(?:(?:box|row|col|grid|grid-item|text|list-item|table-row|table-cell|pressable|segmented-control|radio-group|AsyncImage|WritingBlock|Entity|Cite|favicon|icon|badge|chart|divider|caption|ui|widget|chat-bubble|progress-bar)\b|(?:[a-z]+-[\w-]+|[A-Z][a-z]+\w*[A-Z]\w*)\b(?=[^<>\n]*(?:=|\/>)))(?:"[^"]*"|'[^']*'|[^"'<>]){0,1800}\/?>|\{@body\s+(?:const|let)\s+[^\n]{1,500}?DIL\.useState\([^\n]{0,400}?\)\s*;?\}|\{(?:#(?:each|if)\s+[^{}\n]{1,300}|:else(?:\s+if\s+[^{}\n]+)?|\/(?:each|if))\}/g;
    while(walker.nextNode()){
      const t=walker.currentNode;
      if(!/[<{]/.test(t.data)||t.parentElement.closest('pre,code,kbd,samp,svg,script,style,textarea,.ui-fallback,.raw,.think,.tools,.att,.viz'))continue;
      const v=t.data.replace(tags,x=>{raw.push(x);return ''});
      if(v!==t.data)t.data=v;
    }
    for(const el of host.querySelectorAll('.ui-missing')){
      if(el.closest('.ui-fallback,.raw,.think'))continue;
      raw.push('{'+(el.title||el.textContent)+'}');el.remove();
    }
    if(raw.length)host.insertAdjacentHTML('beforeend',foldHTML(raw));
  }

  function renderMarkup(src,plots=[],state=Object.create(null),actions=[]){
    const original=src;
    if(src.includes('&lt;')&&detects(src.replace(/&lt;/g,'<'))){
      src=src.replace(/&lt;(\/?[\w-]+\b(?:(?!&lt;|&gt;)[\s\S])*?)&gt;/gi,(m,body)=>{
        const tagName=body.match(/^\/?([\w-]+)/)?.[1].toLowerCase();
        return known.has(tagName)?'<'+body.replace(/&quot;/gi,'"').replace(/&#(?:39|x27);/gi,"'")+'>':m;
      });
    }
    if(!detects(src))return md(original);
    // Explicit component fences are display data. Quoted code examples stay as code.
    src=src.replace(/^(?:```|~~~)(?:ui|genui|widget|visualization|chatgpt-ui|dil|components?)\s*\n([\s\S]*?)^(?:```|~~~)\s*$/gmi,'$1');
    let sequence=0,emitted=0,steps=0;
    const refs=new Map(),bindings=new WeakMap(),radio=Symbol(),iteration=Symbol();
    function act(fn){return ' data-ui-action="'+(actions.push(fn)-1)+'"'}
    function bind(n,env){
      const m=/^(?:const|let)\s*\[\s*([\w$]+)\s*,\s*([\w$]+)\s*\]\s*=\s*(?:DIL\.)?useState\s*\(([\s\S]*)\)\s*;?$/.exec(n.code.trim());
      if(m){
        const id=n.start+'-'+m[1]+'-'+(env[iteration]||'');
        if(!own(state,id))state[id]=value(m[3]||'null',env);
        env[m[1]]=state[id];
        const token=Object.create(null);
        env[m[2]]=token;
        bindings.set(token,v=>{if(primitive(v)||v==null)state[id]=v});
        return '';
      }
      const c=/^(?:const|let)\s+([$_\p{ID_Start}][$\p{ID_Continue}]*)\s*=\s*([\s\S]+?)\s*;?$/u.exec(n.code.trim());
      if(!c)fail();
      const fn=formula(c[2]);
      if(fn){
        if(fn.params.length!==1)fail();
        const token=Object.create(null);
        formulas.set(token,fn);env[c[1]]=token;
      }else env[c[1]]=value(c[2],env);
      return '';
    }
    function fallback(n){
      const raw=src.slice(n.start,n.stop);
      return '<details class="ui-fallback"><summary>無法顯示，按此查看原文</summary><pre>'+esc(raw)+'</pre></details>';
    }
    function run(n,env,nested){
      if(++steps>18000)fail();
      if(n.name==='@body'){
        const parts=n.code.split(/;\s*(?=(?:const|let)\s)/);
        for(const code of parts)bind({...n,code},env);
        return '';
      }
      if(n.name==='var'){
        try{return esc(str(value(n.code,env)))}catch{return '<span class="ui-missing" title="'+esc(n.code.slice(0,150))+'">〔無法計算〕</span>'}
      }
      if(n.name==='#if'){
        let show=value(n.code,env),start=0;
        for(let i=0;i<n.kids.length;i++){
          const x=n.kids[i];if(x.name!==':else')continue;
          if(show)return group(n.kids.slice(start,i),env,nested);
          show=!x.code||value(x.code,env);start=i+1;
        }
        return show?group(n.kids.slice(start),env,nested):'';
      }
      if(n.name==='#each'){
        const m=/^([\s\S]+)\s+as\s+([$\w]+)(?:\s*,\s*([$\w]+))?(?:\s+\([^)]*\))?\s*$/.exec(n.code);if(!m)fail();
        const a=value(m[1],env);if(!Array.isArray(a)||a.length>1000)fail();
        const parts=[];
        for(let i=0;i<a.length;i++){
          if(++steps>18000)fail();
          const inner={...env,[m[2]]:a[i],[iteration]:(env[iteration]||"")+"."+i};if(m[3])inner[m[3]]=i;
          parts.push(group(n.kids,inner,nested));
        }
        return parts.join('');
      }
      const a=attrs(n,env),name=n.name;
      const kids=()=>group(n.kids,{...env},true);
      const inlineKids=()=>kids().replace(/^<div class="ui-copy">([\s\S]*)<\/div>$/,'$1');
      const caption=v=>v?'<span class="ui-title">'+esc(str(v))+'</span>':'';
      const paint=(tag,kind,inside,extra='')=>'<' +tag+' class="ui-'+kind+'"'+style(name,a)+extra+'>'+inside+'</'+tag+'>';
      const label=str(a.label??a.name??a.value??a.title);
      if(name==='writingblock'||name==='writing-block'){
        const title=str(a.title||a.subject)||dict({social_post:'社群貼文',email:'電子郵件',standard:'文稿',chat_message:'訊息',message:'訊息',document:'文件'},str(a.variant),'文稿');
        return '<section class="ui-writing"><header>'+glyph({name:'square-pen',size:'sm'})+'<strong>'+esc(title)+'</strong><button type="button" class="ui-clip" data-ui-copy>複製內文</button></header><div class="ui-prose">'+group(n.kids,env,true)+'</div></section>';
      }
      if(name==='table')return '<div class="ui-table" tabindex="0"><table>'+(a.title?'<caption>'+esc(str(a.title))+'</caption>':'')+kids()+'</table></div>';
      if(['table-row','tr'].includes(name))return paint('tr','tr',kids());
      if(['table-head','table-header','thead','table-body','tbody','tfoot','table-footer'].includes(name)){
        const cells=n.kids.some(x=>['table-cell','table-header-cell','td','th'].includes(x.name));
        const part=/body/.test(name)?'tbody':/foot/.test(name)?'tfoot':'thead';
        return '<'+part+'>'+(cells?'<tr>'+kids()+'</tr>':kids())+'</'+part+'>';
      }
      if(['table-cell','table-header-cell','td','th'].includes(name)){
        const header=a.header||a.isheader||name==='th'||name==='table-header-cell';
        const align=options(a.align||a.textalign,'left right center start end','start');
        return paint(header?'th':'td','cell',kids()||esc(str(a.value??a.text)),' colspan="'+Math.round(bounded(a.colspan||1,1,24))+'" data-align="'+align+'"');
      }
      if(['asyncimage','async-image','image','img-link'].includes(name)){
        const query=str(a.query||a.prompt||a.alt||a.caption||a.title);
        const w=length(a.maxwidth||a.width||a.size)||'100%';
        const img=str(a.src||a.url||a.data);
        if(/^data:image\/(?:png|jpeg|gif|webp);base64,[a-z\d+/=]+$/i.test(img))
          return '<img class="ui-photo" loading="lazy" style="max-width:min(100%,'+w+')" src="'+esc(img)+'" alt="'+esc(query)+'">';
        const tiny=/^\d+(px)?$/.test(w)&&parseInt(w)<=112;
        const detail=query?'<span class="ui-query">'+esc(query)+'</span>':'';
        const icon=glyph({name:'image',size:tiny?'md':'lg'});
        return '<details class="ui-async'+(tiny?' tiny':'')+'" style="--image-w:'+w+'" title="'+esc(query||'備份未附原圖')+'"><summary aria-label="圖片未內嵌，查看說明">'+icon+'<span>'+(tiny?'未附圖':'圖片未內嵌')+'</span></summary>'+(detail||'備份未附原圖')+'</details>';
      }
      const handler=bindings.get(a.onchange??a.onvaluechange??a.oncheckedchange);
      function choice(v,text,current,set,asRadio=false){
        const on=String(v)===String(current);
        return '<button type="button" class="ui-choice'+(asRadio?' radio-dot':'')+'" aria-pressed="'+on+'"'+(set?act(()=>set(v)):' disabled title="備份未提供可用的切換動作"')+'>'+text+'</button>';
      }
      if(['segmented-control','select','radio-group'].includes(name)){
        const fromOptions=Array.isArray(a.options)?a.options.map(o=>choice(o?.value??o?.id??o,esc(str(o?.label??o?.text??o?.value??o)),a.value,handler,name==='radio-group')).join(''):'';
        return '<div class="ui-options'+(name==='radio-group'?' radios':'')+(['col','column','vertical'].includes(a.direction)?' column':'')+'" role="group" aria-label="'+esc(str(a.label)||'切換內容')+'">'+(fromOptions||group(n.kids,{...env,[radio]:a},true))+'</div>';
      }
      if(name==='radio'){
        const parent=env[radio]||a;
        return choice(a.value,kids()||esc(label),parent.value,bindings.get(parent.onchange||parent.onvaluechange),true);
      }
      if(['toggle','switch','checkbox'].includes(name)){
        const checked=Boolean(a.checked??a.value);
        return choice(true,kids()||esc(str(a.label)||'切換'),checked,handler&&(()=>handler(!checked)),true);
      }
      if(name==='slider'){
        const lo=bounded(a.min??0,-1000000,1000000),hi=bounded(a.max??100,lo,1000000);
        return '<label class="ui-range">'+esc(str(a.label))+'<input type="range" min="'+lo+'" max="'+hi+'" step="'+bounded(a.step||1,0.001,1000000)+'" value="'+bounded(a.value,lo,hi)+'"'+(handler?act(e=>handler(+e.value)):' disabled')+'><output>'+esc(str(a.value))+'</output></label>';
      }
      if(name==='svg')return drawShape(n,env);
      if(name==='favicon'){
        let host='';
        try{host=new URL(str(a.url||a.href)).hostname.replace(/^www\./,'')}catch{}
        return '<span class="ui-site" title="'+esc(host||'網站')+'">'+(host?esc(host[0].toUpperCase()):glyph({name:'globe',size:'sm'}))+'</span>';
      }
      if(name==='button'||name==='pressable'){
        const raw=n.attrs.find(([k])=>k==='onclick'||k==='onpress')?.[2];
        const source=typeof raw==='string'?raw.trim().replace(/^\(\s*\)\s*=>\s*/,'').trim():'';
        const call=/^([\w$]+)\(([\s\S]*)\)\s*;?$/.exec(source.replace(/^\{([\s\S]*)\}$/,'$1').trim());
        const set=call&&bindings.get(env[call[1]]);
        const content=kids()||esc(label);
        const kind=name==='pressable'?'press':'button';
        if(set){
          try{
            const v=value(call[2],env);
            if(primitive(v)||v==null){
              const selected=env[call[1].slice(3,4).toLowerCase()+call[1].slice(4)]===v;
              return paint('button',kind,content,' type="button"'+(kind==='press'?' aria-pressed="'+selected+'"':'')+act(()=>set(v)));
            }
          }catch{}
        }
        if(name==='pressable')return paint('div','press',content,' title="這個選項僅保留備份中的文字與外觀"');
      }
      if(name==='icon')return glyph(a);
      if(name==='entity'){
        const text=str(a.value||a.name||a.label||a.title),tip=str(a.disambig||a.description||a.category);
        return '<span class="ui-entity"'+(tip?' title="'+esc(tip)+'"':'')+'>'+(text?esc(text):kids())+'</span>';
      }
      if(name==='cite'||name==='citation'){
        const all=a.refs??a.ref??a.id??a.ids??[];
        const ids=(Array.isArray(all)?all:[all]).map(v=>str(v?.ref||v?.id||v)).filter(Boolean);
        const nums=ids.map(id=>{if(!refs.has(id))refs.set(id,refs.size+1);return refs.get(id)});
        return '<span class="ui-cite" title="'+esc(ids.join(' · ')||'未附來源網址')+'">來源'+(nums.length?' '+nums.join('、'):'')+'</span>';
      }
      if(name==='br')return '<br>';
      if(name==='strong'||name==='em')return '<'+name+'>'+inlineKids()+'</'+name+'>';
      if(name==='link'){
        const url=str(a.href||a.url);
        return /^https?:\/\//i.test(url)?'<a href="'+esc(url)+'" rel="noopener noreferrer" target="_blank">'+(inlineKids()||esc(label||url))+'</a>':inlineKids()||esc(label);
      }
      if(name==='divider'||name==='separator'){
        const vertical=a.orientation==='vertical'||a.vertical;
        return '<span class="ui-rule'+(vertical?' vertical':'')+'" style="background:'+(color(a.color)||'var(--line)')+'"></span>';
      }
      if(name==='spacer')return paint('span','spacer','');
      if(name==='avatar')return paint('span','avatar',a.icon?glyph({name:a.icon}):esc(Array.from(str(a.initials||label)).slice(0,2).join(''))||glyph({name:'user'}));
      if(['badge','chip','tag'].includes(name)){
        const kind=color(a.color||a.variant);
        return paint('span','badge',(a.icon?glyph({name:a.icon,size:'xs'}):'')+(kids()||esc(label)),kind?' data-tinted="true"':'');
      }
      if(name==='button')return paint('span','button',(a.icon?glyph({name:a.icon,size:'sm'}):'')+(kids()||esc(label)),' title="備份中的按鈕外觀"');
      if(['progress','progress-bar','meter'].includes(name)){
        const max=Number(str(a.max))||100;
        const raw=str(a.value??a.percent??a.progress),v=parseFloat(raw);
        const p=bounded(raw.endsWith('%')?v:v/max*100,0,100);
        return '<span class="ui-progress" role="img" aria-label="'+p+'%"><i style="width:'+p+'%;background:'+(color(a.color)||'var(--blue)')+'"></i></span>';
      }
      if(['chart','line-chart','bar-chart','scatter-chart','pie-chart','sparkline'].includes(name)){
        const spec={...a,chartType:name==='sparkline'?'line':name==='chart'?a.charttype||a.type:name.split('-')[0],xKey:a.xkey||a.x,yKey:a.ykey||a.y,valueKey:a.valuekey,nameKey:a.namekey};
        if(Array.isArray(a.data)&&a.data.length&&a.data.every(v=>typeof v==='number')){
          spec.data=a.data.map((v,i)=>({x:a.labels?.[i]??i+1,y:v}));spec.xKey='x';spec.yKey='y';
        }
        if(spec.series)spec.series=spec.series.map(s=>typeof s==='string'?{dataKey:s}:{...s,dataKey:s.dataKey||s.key||s.data_key});
        // A Chart may wrap the whole spec in content, as an object or serialized JSON.
        let payload=a.content;
        if(typeof payload==='string'){
          try{payload=JSON.parse(payload)}catch{payload=null}
        }
        spec.yAxisMin=a.yaxismin;spec.yAxisMax=a.yaxismax;
        const plot=chartSpec(payload)||chartSpec(spec)||chartSpec(a.data)||chartSpec(a.spec);
        if(!plot)return fallback(n);
        plots.push(plot);
        return '<div class="ui-plot-slot" data-plot="'+(plots.length-1)+'"></div>';
      }
      if(['stat','metric','kpi'].includes(name)){
        const change=str(a.change||a.delta||a.description);
        return paint('div','metric',caption(a.label||a.title)+'<b>'+esc(str(a.value)+str(a.unit))+'</b>'+(change?'<span>'+esc(change)+'</span>':'')+kids());
      }
      if(name==='list'||name==='timeline'){
        const marker=name==='timeline'?'dot':options(a.marker||a.type,'number decimal ordered dot bullet check none disc icon','dot');
        const numbered=['number','decimal','ordered'].includes(marker);
        return paint('div','list',kids(),' data-marker="'+(numbered?'number':marker)+'" data-connector="'+options(a.connector,'solid dashed dotted none',name==='timeline'?'solid':'none')+'" role="list"');
      }
      if(name==='list-item'||name==='listitem'||name==='timeline-item'){
        const badge=a.icon?glyph({name:a.icon,size:'sm',color:a.color}):'';
        return paint('div','li','<span class="ui-marker">'+badge+'</span><div class="ui-li-body">'+caption(a.title)+kids()+'</div>',' role="listitem"');
      }
      if(['text','caption','title','heading','subtitle','label'].includes(name)){
        return paint('div',name,kids()||esc(str(a.value||a.text||a.label)));
      }
      if(name==='code-block')return '<pre>'+esc(n.kids.filter(x=>typeof x==='string').join(''))+'</pre>';
      if(name==='details'||name==='accordion'){
        return paint('details','details',(a.title||a.label?'<summary>'+esc(label)+'</summary>':'')+kids(),a.open?' open':'');
      }
      if(name==='summary')return '<summary>'+kids()+'</summary>';
      if(['callout','alert','note'].includes(name)){
        const tone=options(a.color||a.variant||a.type,'warning danger info success','info');
        return paint('div','callout',glyph({name:a.icon||dict({danger:'circle-alert',warning:'triangle-alert',success:'circle-check'},tone,'info')})+'<div>'+caption(a.title)+kids()+'</div>',' data-tone="'+tone+'"');
      }
      if(['message','bubble','chat-bubble'].includes(name)){
        const right=['right','end','outgoing','user','me'].includes(a.side||a.align||a.role);
        return paint('div','bubble',caption(a.sender)+kids()+(a.time?'<small>'+esc(str(a.time))+'</small>':''),' data-out="'+right+'"');
      }
      if(!known.has(name))return '<div class="ui-unknown">'+(kids()||esc(str(a.alt||label||a.description)))+fallback(n)+'</div>';
      const kind=dict({'griditem' :'grid-item','column':'col','stack':'col','section-header':'row',flex:'row',tab:'panel','tab-item':'panel'},name,name);
      const head=caption(a.title||(['tab','tab-item'].includes(name)&&a.label));
      return paint('div',kind,head+kids());
    }
    function group(nodes,env,nested=false){
      let out='',buffer='';const local=[];
      const prefix='RICHTEXT'+(++sequence)+'V';
      const placeholder=new RegExp(prefix+'(\\d+)Z','g');
      function flush(){
        let t=buffer;buffer='';
        if(!t.trim())return;
        if(nested)t=t.trim().replace(/\n[ \t]+/g,'\n');
        let html;
        if(nested)t=t.replace(/\*\*\s+(?=RICHTEXT)/g,'**').replace(/(RICHTEXT\d+V\d+Z)\s+\*\*/g,'$1**');
        if(nested&&!/[\n`*_~\[<>&\\]/.test(t))html=esc(t);
        else{
          // A CJK punctuation mark followed immediately by a letter otherwise leaves ** visible.
          if(nested)t=t.replace(/(\*\*[^*\n]+[。，、？！；：）」』》】]\*\*)(?=[\p{L}\p{N}])/gu,'$1\ufeff');
          html=md(t).trim().replace(/<\/strong>\ufeff/g,'</strong>');
          if(nested&&/^<p>(?:(?!<\/p>)[\s\S])*<\/p>$/.test(html))html=html.slice(3,-4);
        }
        if(local.length){
          // Only substitute text, never link attributes or arbitrary HTML attributes.
          html=html.replace(/<[^>]*>|[^<]+/g,p=>p.startsWith('<')?p:p.replace(placeholder,(m,k)=>local[k]??m));
        }
        if(nested)html='<div class="ui-copy">'+html+'</div>';
        emitted+=html.length;if(emitted>6000000)fail();out+=html;
      }
      for(const node of nodes){
        if(typeof node==='string'){buffer+=node;continue}
        const inline=node.name==='var'||inlines.has(node.name)&&!(nested&&['icon','badge','tag','chip','favicon'].includes(node.name));
        if(!inline)flush();
        let result;
        try{result=run(node,env,nested)}catch(e){if(steps>18000||emitted>6000000||!node.stop)throw e;result=fallback(node)}
        if(inline){
          const key=local.push(result)-1;
          buffer+=prefix+key+'Z';
        }else out+=result;
      }
      flush();return out;
    }
    try{return group(parse(src),{[budget]:{left:250000,chars:6000000}})}
    catch{
      if(/<(?:box|row|grid|asyncimage|writingblock|table-row)\b/i.test(original)&&original.length>1200){
        return '<details class="ui-fallback"><summary>無法顯示，按此查看原文</summary><pre>'+esc(original)+'</pre></details>';
      }
      return md(original);
    }
  }
  function insert(body,text){
    const state=Object.create(null);
    let host=body;
    function draw(first=false){
      const plots=[],actions=[];
      const html=render(text,plots,state,actions);
      if(first&&(actions.length||html.includes('data-ui-copy'))){
        host=el('div','ui-interactive');body.append(host);
      }
      if(host===body)body.insertAdjacentHTML('beforeend',html);
      else host.innerHTML=html;
      if(plots.length)for(const slot of host.querySelectorAll('.ui-plot-slot')){
        const spec=plots[Number(slot.dataset.plot)];if(spec)slot.replaceWith(chart(spec));
      }
      foldUnparsed(host);
      if(host===body)return;
      for(const control of host.querySelectorAll('[data-ui-action]')){
        const k=control.dataset.uiAction;
        control[control.type==='range'?'onchange':'onclick']=()=>{
          const fn=actions[Number(k)];if(!fn)return;
          const before=control.getBoundingClientRect().top;
          fn(control);draw();
          const next=host.querySelector('[data-ui-action="'+k+'"]');
          if(next){
            next.focus({preventScroll:true});
            const diff=next.getBoundingClientRect().top-before;
            if(Math.abs(diff)>1)(host.closest('#main')||window).scrollBy(0,diff);
          }
        };
      }
      for(const btn of host.querySelectorAll('[data-ui-copy]')){
        btn.onclick=async()=>{
          const block=btn.closest('.ui-writing').querySelector('.ui-prose');
          try{await navigator.clipboard.writeText(block.innerText);btn.textContent='已複製'}
          catch{
            const selection=window.getSelection(),range=document.createRange();
            range.selectNodeContents(block);selection.removeAllRanges();selection.addRange(range);
            btn.textContent='已選取，請複製';
          }
          setTimeout(()=>btn.textContent='複製內文',2100);
        };
      }
    }
    draw(true);
  }
  return {insert,render,detect:detects,separateResidue,iconSubset,loadIcons};
})();
