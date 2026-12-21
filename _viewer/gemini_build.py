"""Google Takeout / My Activity. Import only Gemini logs, not unrelated Google products."""
import os, re, html, json, time, datetime, hashlib, shutil
import paths

SERVICE = re.compile(r"gemini|\bbard\b", re.I)
LOG = re.compile(r"^(?:my[\s_-]*activity|我的活動(?:記錄|紀錄)?|我的活动(?:记录)?|マイアクティビティ|gemini(?:[\s_-]*activity)?)\s*(?:\(\d+\))?\.(json|html?)$", re.I)
URL_ID = re.compile(r"^https?://(?:gemini|bard)\.google\.com/(?:u/\d+/)?(?:app|chat)/([a-zA-Z0-9_-]+)(?:[/?#]|$)", re.I)
PREFIX = re.compile(r"^(?:Prompted(?:\s+|:\s*)|(?:提示詞|提示了|已提示|你提示了|您提示了|輸入提示|输入提示|提問了|詢問了|提示)(?:\s*[：:]\s*|\s+))", re.I)
BR = re.compile(r"<br\s*/?>",re.I)
DIV = re.compile(r'<div\b[^>]{0,1200}\bclass\s*=\s*["\x27]([^"\x27]*)["\x27][^>]*>', re.I)
HREF = re.compile(r"""href\s*=\s*["'](https?://(?:gemini|bard)\.google\.com/[^"']+)["']""",re.I)


# Takeout may be kept as a zip, an extracted Takeout directory, or a single file.
ACTIVITY = re.compile(r'^((?:my[\s_-]*activity)|我的活動(?:記錄|紀錄)?|我的活动(?:记录)?|マイアクティビティ)$',re.I)
FOLDER = re.compile(r'^(?:takeout|google[ _-]*takeout|gemini|bard|google 匯出)',re.I)
MARKER = re.compile(r'(?:"(?:header|products)"\s*:\s*\[?\s*"[^"]{0,50}(?:Gemini|Bard)|(?:Gemini|Bard)[^<>]{0,65}</(?:p|div|span)>)',re.I)


def linked(p):
    return os.path.islink(p) or getattr(os.path,"isjunction",lambda s:False)(p)


def loose_sources(root):
    # Only visit known Takeout paths, plus one wrapper level. Never traverse
    # the user's library, our indexed copies, symlinks or junctions.
    def visit(folder, depth):
        try:
            with os.scandir(folder) as it:
                entries=sorted(it,key=lambda e:e.name)
        except OSError:
            return
        for entry in entries:
            name=entry.name
            if name.startswith(".") or name.lower() in ("_viewer","_imports","node_modules","__pycache__"):
                continue
            try:
                if linked(entry.path):continue
                if entry.is_dir(follow_symlinks=False):
                    if depth<5 and (depth==0 or ACTIVITY.fullmatch(name) or FOLDER.match(name)):
                        yield from visit(entry.path,depth+1)
                    continue
                if not entry.is_file(follow_symlinks=False):continue
                if not LOG.fullmatch(name) and not (depth==0 and name.lower().endswith(".json") and not name.lower().startswith("conversations")):continue
                with open(entry.path,"rb") as fp:
                    head=fp.read(65536).decode("utf-8-sig","replace")
                if MARKER.search(head):
                    yield entry.path
            except OSError:
                continue
    yield from visit(root,0)


def members(z):
    for entry in z.infolist():
        parts=entry.filename.replace("\\","/").split("/")
        if entry.is_dir() or not LOG.fullmatch(parts[-1]):continue
        if len(parts)>1 and SERVICE.search(parts[-2]):
            yield entry
        elif len(parts)==1 or (len(parts)==2 and parts[0].lower()=="takeout"):
            with z.open(entry) as f:
                head=f.read(65536).decode("utf-8-sig","replace")
            if MARKER.search(head):
                yield entry


def digest(s):
    return hashlib.sha256(s.encode("utf-8","replace")).hexdigest()[:32]


def string(v):
    return v.strip() if isinstance(v,str) else ""


def markdown(raw):
    # Text and formatting only. Never serve the original HTML as a document.
    raw=re.sub(r"<(style|script|noscript|iframe)\b[^>]*>.*?</\1\s*>","",raw,flags=re.I|re.S)
    tok=re.compile(r"<!--.*?-->|<(/?)([a-z][\w:-]*)\b([^<>]*)>",re.I|re.S)
    out=[];pos=0;pre=False;row=None;table=False;links=[]
    def add(text):
        (row if row is not None else out).append(text)
    for m in tok.finditer(raw):
        add(html.unescape(raw[pos:m.start()]))
        pos=m.end()
        if not m[2]:continue
        close=bool(m[1]);tag=m[2].lower()
        if tag=="pre":
            pre=not close
            add("\n```\n")
        elif pre:
            if tag=="br":add("\n")
        elif tag=="table":
            table=False;add("\n\n")
        elif tag=="tr" and not close:
            row=[]
        elif tag=="tr" and row is not None:
            cells="".join(row).strip().strip("|").strip()
            row=None
            if cells:
                add("| "+cells+" |\n")
                if not table:add("|"+" --- |"*(cells.count("|")+1)+"\n")
                table=True
        elif tag in ("th","td") and close:add(" | ")
        elif tag=="a" and not close:
            link=re.search(r"""href\s*=\s*["'](https?://[^"'<>\s]+)["']""",m[3],re.I)
            href=html.unescape(link[1]).replace(")","%29") if link else ""
            links.append(href)
            if href:add("[")
        elif tag=="a" and links:
            href=links.pop()
            if href:add("]("+href+")")
        elif tag=="br":add("\n")
        elif tag in ("strong","b"):add("**")
        elif tag in ("i","em"):add("*")
        elif tag=="code":add("`")
        elif tag in ("p","div","section","ul","ol","blockquote"):
            if row is None:add("\n\n" if tag=="p" else "\n")
        elif tag=="li":add("\n" if close else "\n- ")
        elif re.fullmatch("h[1-6]",tag):add("\n\n" if close else "\n\n"+"#"*int(tag[1])+" ")
    add(html.unescape(raw[pos:]))
    if row:out.extend(row)
    return re.sub(r"\n(?:[ \t]*\n){2,}","\n\n","".join(out)).strip()


def epoch(value):
    if isinstance(value,str) and value.isdigit() and 10<=len(value)<=13:value=int(value)
    if isinstance(value,(float,int)) and 0<value<10**15:
        return value/1000 if value>10**12 else value
    text=" ".join(string(value).split())
    try:
        return datetime.datetime.fromisoformat(text.replace("Z","+00:00")).timestamp()
    except (ValueError,OverflowError,OSError):
        pass
    stamp=re.search(r"(\d{4})[年/.-]\s*(\d{1,2})[月/.-]\s*(\d{1,2})",text)
    en=re.search(r"([A-Za-z]{3})[a-z]*\s+(\d{1,2}),?\s+(\d{4})",text,re.I)
    clock=re.search(r"(\d{1,2}):(\d{2})(?::(\d{2}))?",text)
    if not clock:return 0
    if stamp:y,mo,d=map(int,stamp.groups())
    elif en:
        names="jan feb mar apr may jun jul aug sep oct nov dec".split()
        if en[1].lower() not in names:return 0
        y,mo,d=int(en[3]),names.index(en[1].lower())+1,int(en[2])
    else:return 0
    h=int(clock[1])
    if re.search(r"PM|下午|晚上",text,re.I):h=h%12+12
    elif re.search(r"AM|上午|凌晨",text,re.I):h=h%12
    zone=re.search(r"(?:UTC|GMT)\s*([+-]\d{1,2})?(?::?(\d\d))?",text)
    try:
        tz=None
        if zone:
            off=int(zone[1] or 0)*60+int(zone[2] or 0)*(-1 if (zone[1] or '').startswith('-') else 1)
            tz=datetime.timezone(datetime.timedelta(minutes=off))
        return datetime.datetime(y,mo,d,h,int(clock[2]),int(clock[3] or 0),tzinfo=tz).timestamp()
    except (ValueError,OSError,OverflowError):
        return 0


def html_events(doc):
    # The timestamp separates the prompt from the answer in Takeout content cells.
    blocks=[m for m in DIV.finditer(doc) if "outer-cell" in m[1].split()]
    has_headers=bool(blocks)
    if not blocks:blocks=[m for m in DIV.finditer(doc) if "content-cell" in m[1].split() and "body-1" in m[1]]
    for i,m in enumerate(blocks):
        block=doc[m.start():blocks[i+1].start() if i+1<len(blocks) else len(doc)]
        cells=[v for v in DIV.finditer(block) if "content-cell" in v[1].split()]
        if has_headers and cells:
            header=block[:cells[0].start()]
            if "header-cell" in header and not SERVICE.search(header):continue
        for j,cell in enumerate(cells):
            if "body-1" not in cell[1] and j:continue
            content=block[cell.end():cells[j+1].start() if j+1<len(cells) else len(block)]
            content=re.split(r'<div\b[^>]{0,500}\b(?:mdl-typography--caption|metadata-cell|action-cell)\b',content,1,flags=re.I)[0]
            lines=BR.split(content)
            for k in range(1,min(120,len(lines))):
                line=lines[k].strip()
                if len(line)>250:continue
                ts=epoch(markdown(line))
                if not ts:continue
                prompt=markdown("\n".join(lines[:k])).replace("\xa0"," ")
                reply=markdown("\n".join(lines[k+1:]))
                hit=HREF.search(block[:cell.end()]) or HREF.search(block[cell.end()+len(content):])
                yield {"title":prompt,"time":ts,"response":reply,"titleUrl":hit[1] if hit else ""}
                break
            else:continue
            break


def thread(rec):
    for key in ("conversationId","conversation_id","chatId","threadId"):
        v=string(rec.get(key))
        if v:return v
    urls=[rec.get("titleUrl"),rec.get("conversationUrl"),rec.get("url")]
    details=rec.get("details")
    for d in details if isinstance(details,list) else []:
        if isinstance(d,dict):urls.append(d.get("url"))
    for url in urls:
        m=URL_ID.match(string(url))
        if m:return m[1]
    return ""


def events(path):
    with open(path,encoding="utf-8-sig") as fh:
        if path.lower().endswith(".json"):
            data=json.load(fh)
            if isinstance(data,dict):data=data.get("activities") or data.get("items") or [data]
            if not isinstance(data,list):raise ValueError("活動紀錄格式不符")
        else:data=html_events(fh.read())
    for rec in data:
        if not isinstance(rec,dict):continue
        service=string(rec.get("header"))+" "+str(rec.get("products") or "")
        if service.strip() and not SERVICE.search(service):continue
        raw=string(rec.get("title")) or string(rec.get("prompt"))
        # Rating, deletion and Gem management events are not user turns.
        if not (rec.get("safeHtmlItem") or rec.get("safeHtmlItems") or rec.get("response") or rec.get("prompt")) and re.match(
                r"^(?:Gave|Cleared|Created|Selected|Deleted|Rated|Shared|已清除|已刪除|已建立|已評分)\s",raw,re.I):
            continue
        q=PREFIX.sub("",raw,1).strip()
        parts=rec.get("safeHtmlItem") or rec.get("safeHtmlItems") or []
        if isinstance(parts,(dict,str)):parts=[parts]
        ans=[]
        for part in parts if isinstance(parts,list) else []:
            body=string(part.get("html")) if isinstance(part,dict) else string(part)
            if body:ans.append(markdown(body))
        a="\n\n".join(filter(None,ans)) or string(rec.get("response")) or markdown(string(rec.get("description")))
        if not q and not a:continue
        if not a and re.match(r"^(?:Visited|Used|Opened|Viewed|已開啟|造訪了)\s",raw,re.I):continue
        stamp=rec.get("time") or rec.get("timestamp")
        ts=epoch(stamp)
        if not ts and not stamp and not a:continue
        tid=thread(rec)
        label=string(rec.get("conversationTitle")) or string(rec.get("chatTitle"))
        key=digest(json.dumps([ts or str(stamp),q,a],ensure_ascii=False))
        yield (tid,label,ts,key,q,a,references(rec))


MEDIA = re.compile(r"[^/\\:\x00-\x1f]+\.(?:png|jpe?g|webp|gif|txt|md)$",re.I)


def references(rec):
    files=rec.get("attachedFiles")
    names=[rec.get("imageFile")]+(files if isinstance(files,list) else [])
    return tuple(dict.fromkeys(s for s in names if isinstance(s,str) and MEDIA.fullmatch(s)))


def copy_media(activity, dest, open_file):
    # Only an exact same-directory reference can resolve to a local attachment.
    # Write generated filenames so no Takeout name can control the output path.
    wanted=set()
    for row in events(activity):
        wanted.update(row[-1])
    saved={}
    for original in sorted(wanted):
        fp=open_file(original)
        if fp is None:continue
        ext=original.rsplit(".",1)[1].lower()
        name="media-"+digest(os.path.basename(activity)+"/"+original)+"."+ext
        with fp,open(os.path.join(dest,name),"wb") as dst:
            shutil.copyfileobj(fp,dst,256*1024)
        saved[original]=name
    if saved:
        paths.write_json(activity+".assets",saved)
    return len(saved)


def stage_activity(source,folder,count,ext,log,open_file=None):
    dst=os.path.join(folder,"gemini-activity-%04d.%s"%(count,ext))
    with open(dst,"wb") as out:
        shutil.copyfileobj(source,out,256*1024)
    try:
        first=next(events(dst),None)
    except (UnicodeError,ValueError,RecursionError):
        first=None
    if first is None:
        log("  活動檔無法辨識或沒有問答。")
        os.remove(dst)
        return 0
    if open_file and ext=="json":
        n=copy_media(dst,folder,open_file)
        if n:log("  匯入 %d 個可精確配對的 Gemini 附件。"%n)
    return 1


def extract(z,folder,log):
    count=0
    entries={i.filename:i for i in z.infolist() if not i.is_dir()}
    for info in members(z):
        prefix=info.filename[:-len(info.filename.replace("\\","/").split("/")[-1])]
        def media(name):
            item=entries.get(prefix+name)
            return z.open(item) if item is not None else None
        ext="json" if info.filename.lower().endswith(".json") else "html"
        with z.open(info) as source:
            count+=stage_activity(source,folder,count,ext,log,media)
    if not count:raise ValueError("未辨識到 Gemini 問答，請改用「我的活動」的 JSON 格式。")
    log("  已擷取 %d 份 Gemini 活動檔。"%count)
    return count


def extract_file(path,folder,log):
    parent=os.path.dirname(path)
    # An isolated JSON must not gain access to other files next to the viewer.
    media=None
    if os.path.abspath(parent)!=os.path.abspath(paths.app_dir()) and SERVICE.search(os.path.basename(parent)):
        with os.scandir(parent) as it:
            known={e.name:e.path for e in it if e.is_file(follow_symlinks=False) and not linked(e.path)}
        def media(name):
            return open(known[name],"rb") if name in known else None
    ext="json" if path.lower().endswith(".json") else "html"
    with open(path,"rb") as source:
        if not stage_activity(source,folder,0,ext,log,media):
            raise ValueError("未找到可讀取的 Gemini 問答")
    return 1


def assets_for(source):
    if not os.path.isfile(source+".assets"):return {}
    with open(source+".assets",encoding="utf-8") as f:table=json.load(f)
    stamp=os.path.basename(os.path.dirname(source))
    return {k:"_imports/"+stamp+"/"+v for k,v in table.items()
            if re.fullmatch(r"media-[a-f0-9]{32}\.(?:png|jpe?g|webp|gif|txt|md)",v)}



# Keep unreferenced files in a gallery only. The trailing Takeout identifier
# can be shared by different files and must not be used as a conversation ID.
EXTRA = re.compile(r"[^/\\:\x00-\x1f]+-[a-f0-9]{16}\.(?:jpg|jpeg|png|gif|webp|txt|md|heic)$",re.I)
BATCH = re.compile(r"\d{8}-\d{6}-gemini(?:-\d+)?$")


def add_gallery_files(source, stamp):
    """Top up an existing batch without duplicating already extracted media."""
    import zipfile
    if not BATCH.fullmatch(stamp):
        return False
    folder=os.path.join(paths.imports_dir(),stamp)
    if linked(folder) or not os.path.isdir(folder):
        return False
    logs=[os.path.join(folder,n) for n in os.listdir(folder)
          if re.fullmatch(r"gemini-activity-\d+\.(?:html|json)",n)]
    if not logs:return False
    known={key for log in logs for key in assets_for(log)}
    extra={}
    def save(name,stream):
        ext=name.rsplit(".",1)[-1].lower()
        head=stream.read(16)
        # A Takeout image with a HEIC extension may actually contain JPEG data.
        if head.startswith(b"\xff\xd8\xff"):ext="jpg"
        elif head.startswith(b"\x89PNG\r\n\x1a\n"):ext="png"
        elif head.startswith(b"RIFF") and head[8:12]==b"WEBP":ext="webp"
        elif head.startswith((b"GIF87a",b"GIF89a")):ext="gif"
        elif ext not in ("txt","md","heic"):return
        local="media-"+digest("gallery/"+name)+"."+ext
        dest=os.path.join(folder,local)
        if linked(dest):return
        if not os.path.isfile(dest):
            import tempfile
            with tempfile.NamedTemporaryFile(dir=folder,delete=False) as tmp:
                try:
                    tmp.write(head)
                    shutil.copyfileobj(stream,tmp,256*1024)
                except BaseException:
                    tmp.close()
                    os.remove(tmp.name)
                    raise
            os.replace(tmp.name,dest)
        extra[name]=local
    if source.lower().endswith(".zip"):
        with zipfile.ZipFile(source) as z:
            dirs=set()
            for entry in members(z):
                parts=entry.filename.split("/")
                if len(parts)>=3 and ACTIVITY.fullmatch(parts[-3]) and SERVICE.search(parts[-2]):
                    dirs.add("/".join(parts[:-1]))
            for item in z.infolist():
                parent,_,name=item.filename.rpartition("/")
                if parent in dirs and name not in known and EXTRA.fullmatch(name):
                    with z.open(item) as fp:save(name,fp)
    else:
        parent=os.path.dirname(source)
        if (os.path.normcase(parent)!=os.path.normcase(paths.app_dir())
                and re.fullmatch(r'(?:Gemini(?: Apps| 系列應用程式| 應用程式)?|Bard)',os.path.basename(parent),re.I)):
            with os.scandir(parent) as items:
                for entry in items:
                    if (entry.name not in known and EXTRA.fullmatch(entry.name)
                            and entry.is_file(follow_symlinks=False) and not linked(entry.path)):
                        with open(entry.path,"rb") as fp:save(entry.name,fp)
    if extra:
        paths.write_json(os.path.join(folder,"unmatched.json"),extra)
    return bool(extra)


def gallery_index(out):
    """Derive the file catalog separately so old indexes need no conversation rebuild."""
    root=paths.export_dir()
    files={}
    media_path=re.compile(r"_imports/(\d{8}-\d{6}-gemini(?:-\d+)?)/media-[0-9a-f]{32}\.(jpg|jpeg|png|webp|gif|txt|md|heic)$")
    def add(name,rel,cid=None,title="",stamp=0):
        m=media_path.fullmatch(rel)
        if not m:return
        full=os.path.join(root,*rel.split("/"))
        if linked(full) or not os.path.isfile(full):return
        ext=m[2]
        date=""
        if stamp:
            try:date=datetime.datetime.fromtimestamp(stamp).isoformat(timespec="seconds")
            except (ValueError,OverflowError,OSError):pass
        item=files.setdefault(rel,dict(f=rel,n=name,s=os.path.getsize(full),
             mt={"jpg":"image/jpeg","txt":"text/plain","md":"text/markdown"}.get(ext,"image/"+ext),
             ct="",used=False,sources=[]))
        if cid:
            item["ct"]=max(item["ct"],date)
            item["used"]=True
            if not any(s["id"]==cid for s in item["sources"]):
                item["sources"].append(dict(id=cid,title=title))
    for log in paths.gemini_sources():
        for name,rel in assets_for(log).items():add(name,rel)
    for parent in {os.path.dirname(f) for f in paths.gemini_sources()}:
        manifest=os.path.join(parent,"unmatched.json")
        if os.path.isfile(manifest) and not linked(manifest):
            with open(manifest,encoding="utf-8") as fp:extra=json.load(fp)
            for name,local in extra.items():
                add(name,"_imports/"+os.path.basename(parent)+"/"+local)
    convdir=os.path.join(out,"conv")
    if os.path.isdir(convdir):
        for f in os.listdir(convdir):
            if not re.fullmatch(r"gemini-[0-9a-f]{32}\.json",f):continue
            with open(os.path.join(convdir,f),encoding="utf-8") as fp:conv=json.load(fp)
            for node in conv["nodes"].values():
                for media in node.get("img",[])+node.get("att",[]):
                    add(media["n"],media["f"],conv["id"],conv["title"],node.get("t"))
    # Repeated exports may include the same filename. Check contents only on collisions.
    unique=[]
    buckets={}
    def checksum(item):
        with open(os.path.join(root,*item["f"].split("/")),"rb") as fp:
            h=hashlib.sha256()
            for chunk in iter(lambda:fp.read(262144),b""):h.update(chunk)
        return h.digest()
    for item in files.values():buckets.setdefault((item["n"],item["s"]),[]).append(item)
    for group in buckets.values():
        if len(group)==1:
            unique.extend(group)
            continue
        seen={}
        for item in group:
            found=seen.setdefault(checksum(item),item)
            if found is item:unique.append(item)
            else:
                found["ct"]=max(found["ct"],item["ct"])
                found["used"]|=item["used"]
                for src in item["sources"]:
                    if src not in found["sources"]:found["sources"].append(src)
    paths.write_json(os.path.join(out,"gemini-files.json"),unique)
    return len(unique)


def main():
    out=paths.data_dir()
    for name in ("conv","ft"):os.makedirs(os.path.join(out,name),exist_ok=True)
    groups={}
    for source in paths.gemini_sources():
        media=assets_for(source)
        for tid,label,ts,key,q,a,files in events(source):
            cid="gemini-"+(digest("thread/"+tid) if tid else key)
            entries=groups.setdefault(cid,{})
            linked=entries[key][-1] if key in entries else {}
            for name in files:
                if name in media:linked[name]=media[name]
            entries[key]=(ts,label,q,a,bool(tid),linked)
    index=[];buf={};size=0;shard=0
    def flush():
        nonlocal buf,size,shard
        if not buf:return
        with open(os.path.join(out,"ft","ft-%03d.json"%shard),"w",encoding="utf-8") as f:
            json.dump(buf,f,ensure_ascii=False)
        shard+=1;size=0;buf={}
    for cid,entries in groups.items():
        turns=sorted(entries.values(),key=lambda e:e[0])
        nodes={"root":{"c":[]}};last="root";texts=[]
        for ts,label,q,a,_,links in turns:
            for role,body in (("user",q),("assistant",a)):
                if not body:continue
                node="m%d"%len(nodes)
                nodes[last]["c"].append(node)
                nodes[node]={"p":last,"r":role,"k":"text","t":ts,"x":body,"c":[]}
                if role=="user":
                    if not a:nodes[node]["missingAnswer"]=True
                    for name,path in links.items():
                        field="att" if name.lower().endswith((".txt",".md")) else "img"
                        nodes[node].setdefault(field,[]).append({"n":name,"f":path})
                texts.append(body);last=node
        title=next((v[1] for v in reversed(turns) if v[1]),"") or " ".join(texts[0].split())[:70] or "Gemini 活動"
        ct,ut=turns[0][0],turns[-1][0]
        conv=dict(id=cid,title=title,create_time=ct,update_time=ut,root="root",current_node=last,
                  nodes=nodes,model="",service="gemini",activity=not turns[0][4],starred=False,archived=False)
        with open(os.path.join(out,"conv",cid+".json"),"w",encoding="utf-8") as f:
            json.dump(conv,f,ensure_ascii=False)
        index.append(dict(id=cid,title=title,ct=ct,ut=ut,n=len(texts),preview=texts[-1][:130],br=1,mf=1,
                          forks=0,st=False,ar=False,pj=None,gz=None,md=[],src="",svc="gemini"))
        buf[cid]="\n".join(texts).lower();size+=len(buf[cid].encode("utf-8"))
        if size>=2097152:flush()
    flush()
    for name in ("groups","files","knowledge"):paths.write_json(os.path.join(out,name+".json"),[])
    index.sort(key=lambda x:x["ut"],reverse=True)
    paths.write_json(os.path.join(out,"index.json"),dict(convs=index,ft_shards=shard,service="gemini",
                     built=time.time(),latest="",imports=sorted(paths.current_imports())))
    print("Gemini：共 %d 筆對話或獨立活動"%len(index))
    return 0 if index else 1
