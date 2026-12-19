# -*- coding: utf-8 -*-
"""從 Claude 的備份整理出「成品」：對話裡的 Artifact，和 Claude Code 寫出的檔案。

對話匯出不會另外存成品，只有每次建立／修改時的工具呼叫：
  artifacts      command=create/rewrite 帶完整內容；update 只帶 old_str → new_str
  create_file    path + file_text（電腦使用模式建立的檔案）
  str_replace    path + old_str → new_str
所以要依時間把修改套回去，才拿得到最後一版。修改對不上時保留最後一次完整的內容，
並標記 partial，畫面上會提醒可能不是最新版。

Claude Code 的匯出（claude_code_cloud-*.zip）格式沒有公開說明，這裡不依賴固定結構：
把裡面每個 JSON / JSONL 檔走一遍，找出 type 為 tool_use 的區塊（Write、Edit、
MultiEdit、create_file…），依工作階段分組。只修改、沒有完整寫出過的檔案（本來就在
專案裡的程式碼）拼不回全文，不列出。
"""
import hashlib, json, os, re

import paths

ARTIFACT_TOOLS = {"artifacts", "artifact"}
FILE_WRITE = {"create_file", "Write", "write_file"}
FILE_EDIT = {"str_replace", "Edit", "MultiEdit", "edit_file", "str_replace_based_edit_tool"}
WIDGET_TOOLS = {"show_widget", "visualize"}
# 檔案儲存在 Artifact 服務（claude.ai 的「成品」頁）
PUBLISH = ("publish_version", "edit_version")

EXT_LANG = {"py": "python", "js": "javascript", "ts": "typescript", "tsx": "tsx", "jsx": "jsx",
            "md": "markdown", "markdown": "markdown", "html": "html", "htm": "html", "svg": "svg",
            "css": "css", "json": "json", "sh": "bash", "txt": "text", "csv": "csv",
            "yml": "yaml", "yaml": "yaml", "xml": "xml", "sql": "sql", "java": "java",
            "go": "go", "rs": "rust", "c": "c", "cpp": "cpp", "cs": "csharp", "rb": "ruby",
            "php": "php", "kt": "kotlin", "swift": "swift", "vue": "vue"}
TYPE_LANG = {"text/markdown": "markdown", "text/html": "html", "image/svg+xml": "svg",
             "application/vnd.ant.react": "jsx", "application/vnd.ant.mermaid": "mermaid"}
UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")


def item_id(prefix, *parts):
    return prefix + "-" + hashlib.sha1("\x1f".join(parts).encode("utf-8", "replace")).hexdigest()[:20]


def lang_of(path="", typ="", lang=""):
    if lang:
        return str(lang).lower()
    if typ in TYPE_LANG:
        return TYPE_LANG[typ]
    ext = path.rsplit(".", 1)[-1].lower() if "." in os.path.basename(path or "") else ""
    return EXT_LANG.get(ext, ext)


def _input(block):
    inp = block.get("input") or {}
    if isinstance(inp, str):
        try:
            inp = json.loads(inp)
        except ValueError:
            return {}
    return inp if isinstance(inp, dict) else {}


def _replace(text, old, new, every=False):
    """套一次修改；對不上回傳 None。"""
    if not isinstance(old, str) or not isinstance(new, str) or text is None:
        return None
    if old == "":
        return None
    if old not in text:
        return None
    return text.replace(old, new) if every else text.replace(old, new, 1)


class Tracker:
    """同一個來源（對話或工作階段）裡的成品，依出現順序記錄每一版。"""

    def __init__(self):
        self.items = {}
        self.order = []

    def get(self, key):
        if key not in self.items:
            self.items[key] = {"body": None, "v": 0, "partial": False}
            self.order.append(key)
        return self.items[key]

    def write(self, key, body, ts, **meta):
        if not isinstance(body, str):
            return
        it = self.get(key)
        it.update(meta)
        it["body"], it["partial"] = body, False
        it["v"] += 1
        it["ct"] = it.get("ct") or ts
        it["ut"] = ts or it.get("ut")

    def edit(self, key, pairs, ts, **meta):
        """pairs：[(old, new, every)]。沒有基底的檔案不建立項目。"""
        if key not in self.items or self.items[key]["body"] is None:
            return
        it = self.items[key]
        it.update({k: v for k, v in meta.items() if v})
        body = it["body"]
        for old, new, every in pairs:
            nxt = _replace(body, old, new, every)
            if nxt is None:
                it["partial"] = True
                continue
            body = nxt
        it["body"] = body
        it["v"] += 1
        it["ut"] = ts or it.get("ut")

    def has(self, key):
        return key in self.items and self.items[key]["body"] is not None


def _edit_pairs(inp):
    if isinstance(inp.get("edits"), list):
        out = []
        for e in inp["edits"]:
            if isinstance(e, dict):
                out.append((e.get("old_string", e.get("old_str", e.get("old_text"))),
                            e.get("new_string", e.get("new_str", e.get("new_text", ""))),
                            bool(e.get("replace_all"))))
        return out
    return [(inp.get("old_string", inp.get("old_str")),
             inp.get("new_string", inp.get("new_str", "")),
             bool(inp.get("replace_all")))]


def apply_tool(tr, name, inp, ts, files_only=False):
    """把一個工具呼叫套到 tracker。回傳受影響的 key（或 None）。"""
    short = name.split("__")[-1] if name else ""
    if name in ARTIFACT_TOOLS and not files_only:
        key = "a:" + str(inp.get("id") or inp.get("title") or "artifact")
        cmd = inp.get("command") or ("update" if "old_str" in inp else "create")
        meta = {"title": inp.get("title") or "", "type": inp.get("type") or "",
                "lang": inp.get("language") or ""}
        if cmd == "update":
            tr.edit(key, [(inp.get("old_str"), inp.get("new_str", ""), False)], ts, **meta)
            if not tr.has(key) and isinstance(inp.get("new_str"), str):
                # 第一版沒在這份對話裡（例如分支被剪掉），先留下修改的片段
                tr.write(key, inp["new_str"], ts, **meta)
                tr.items[key]["partial"] = True
        else:
            tr.write(key, inp.get("content"), ts, **meta)
        return key
    if name in WIDGET_TOOLS and not files_only:
        body = inp.get("widget_code") or inp.get("html") or inp.get("content")
        title = inp.get("title") or "視覺化"
        key = "w:%s:%d" % (title, len(tr.order))
        tr.write(key, body, ts, title=title, lang="html")
        return key
    path = inp.get("file_path") or inp.get("path") or ""
    if name in FILE_WRITE and isinstance(path, str) and path:
        tr.write("f:" + path, inp.get("content", inp.get("file_text")), ts,
                 title=os.path.basename(path), path=path)
        return "f:" + path
    if name in FILE_EDIT and isinstance(path, str) and path:
        if inp.get("command") == "create":   # str_replace_based_edit_tool 的建立
            tr.write("f:" + path, inp.get("file_text"), ts, title=os.path.basename(path), path=path)
        else:
            tr.edit("f:" + path, _edit_pairs(inp), ts)
        return "f:" + path
    if short == "publish_version" and isinstance(inp.get("content"), str):
        key = "p:" + str(inp.get("slug") or "new-%d" % len(tr.order))
        old = tr.items.get(key, {})
        tr.write(key, inp["content"], ts, title=inp.get("title") or old.get("title") or "成品頁面",
                 lang="html")
        return key
    if short == "edit_version" and inp.get("slug") and isinstance(inp.get("edits"), list):
        key = "p:" + str(inp["slug"])
        if not inp.get("path"):
            tr.edit(key, _edit_pairs(inp), ts, title=inp.get("title"))
        return key
    if short == "publish_files" and isinstance(inp.get("files"), list):
        # 發佈本機檔案：如果同一個工作階段寫過那個檔，就拿那份內容
        for f in inp["files"]:
            if isinstance(f, dict) and f.get("as") == "index.html" and tr.has("f:" + str(f.get("path"))):
                src = tr.items["f:" + f["path"]]
                key = "p:" + str(inp.get("slug") or "new-%d" % len(tr.order))
                tr.write(key, src["body"], ts, title=inp.get("title") or tr.items.get(key, {}).get("title") or "成品頁面",
                         lang="html")
                return key
    return None


def link_slug(tr, key, result_text):
    """建立成品頁面時 slug 寫在工具結果裡；之後的修改用 slug 指名。"""
    if not key or not key.startswith("p:new-") or not isinstance(result_text, str):
        return
    m = UUID.search(result_text)
    if not m:
        return
    new = "p:" + m.group(0)
    if new in tr.items:
        return
    tr.items[new] = tr.items.pop(key)
    tr.order[tr.order.index(key)] = new


def _text(content):
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        return "\n".join(_text(c.get("text") if isinstance(c, dict) else c) for c in content)
    return ""


# ---------------------------------------------------------------- 對話中的 Artifact

def _branch(msgs, cur):
    """從使用中的葉節點往回走到根，得到使用者最後看到的那條分支。"""
    by = {m["uuid"]: m for m in msgs}
    path, seen = [], set()
    k = cur
    while k in by and k not in seen:
        seen.add(k)
        path.append(by[k])
        k = by[k].get("parent_message_uuid")
    return list(reversed(path)) or msgs


def from_conversation(conv, cur):
    msgs = [m for m in conv.get("chat_messages") or []
            if isinstance(m, dict) and isinstance(m.get("uuid"), str)]
    tr = Tracker()
    for m in _branch(msgs, cur):
        ts = m.get("created_at") or ""
        pending = {}
        for b in m.get("content") or []:
            if not isinstance(b, dict):
                continue
            if b.get("type") == "tool_use":
                key = apply_tool(tr, b.get("name") or "", _input(b), ts)
                if key and b.get("id"):
                    pending[b["id"]] = key
            elif b.get("type") == "tool_result" and b.get("tool_use_id") in pending:
                link_slug(tr, pending[b["tool_use_id"]], _text(b.get("content")))
    return tr


# ---------------------------------------------------------------- Claude Code

def _walk(obj, visit, depth=0):
    if depth > 12:
        return
    if isinstance(obj, dict):
        visit(obj)
        for v in obj.values():
            if isinstance(v, (dict, list)):
                _walk(v, visit, depth + 1)
    elif isinstance(obj, list):
        for v in obj:
            if isinstance(v, (dict, list)):
                _walk(v, visit, depth + 1)


def _records(fp):
    """一個檔裡的紀錄：JSONL 一行一筆；JSON 是陣列就逐筆，否則整份一筆。"""
    with open(fp, encoding="utf-8-sig", errors="replace") as fh:
        if fp.lower().endswith(".jsonl"):
            for line in fh:
                line = line.strip()
                if line:
                    try:
                        yield json.loads(line)
                    except ValueError:
                        continue
            return
        try:
            data = json.load(fh)
        except ValueError:
            fh.seek(0)
            for line in fh:      # 副檔名是 .json 的 JSONL
                try:
                    yield json.loads(line)
                except ValueError:
                    continue
            return
    if isinstance(data, list):
        yield from data
    elif isinstance(data, dict):
        # {"sessions": [...]} 這類外層包裝：逐個工作階段讀
        for k in ("sessions", "conversations", "items", "data"):
            if isinstance(data.get(k), list):
                yield from data[k]
                return
        yield data


SESSION_KEYS = ("sessionId", "session_id", "session_uuid", "conversation_id", "conversationId")
TITLE_KEYS = ("title", "session_title", "customTitle", "aiTitle")
SESSION_LISTS = ("messages", "events", "transcript")


def _read_log(fp, log):
    try:
        yield from _records(fp)
    except OSError:
        log("  無法讀取 Claude Code 紀錄：" + os.path.basename(fp))


def from_code_exports(dirs, log=print):
    """回傳 [(session_id, meta, tracker)]。"""
    sessions = {}
    order = []

    def session(sid, fallback_title):
        if sid not in sessions:
            sessions[sid] = {"tr": Tracker(), "title": "", "first": "", "ct": "", "ut": "",
                             "fallback": fallback_title, "cwd": ""}
            order.append(sid)
        return sessions[sid]

    nfiles = 0
    for root in dirs:
        for base, _dirs, names in os.walk(root):
            _dirs.sort()
            for name in sorted(names):
                if not name.lower().endswith((".json", ".jsonl")):
                    continue
                fp = os.path.join(base, name)
                nfiles += 1
                file_sid = os.path.relpath(fp, root).rsplit(".", 1)[0]
                for rec in _read_log(fp, log):
                    if not isinstance(rec, dict):
                        continue
                    sid = next((str(rec[k]) for k in SESSION_KEYS if rec.get(k)), None)
                    whole = any(isinstance(rec.get(k), list) for k in SESSION_LISTS)
                    if not sid and whole:
                        sid = rec.get("uuid") or rec.get("id")     # 一筆就是一整個工作階段
                    s = session(str(sid or file_sid), os.path.splitext(name)[0])
                    ts = rec.get("timestamp") or rec.get("created_at") or rec.get("createdAt") or ""
                    if isinstance(ts, (int, float)):
                        ts = ""
                    if ts:
                        s["ct"] = min(s["ct"] or ts, ts)
                        s["ut"] = max(s["ut"], ts)
                    keys = TITLE_KEYS + (("name",) if whole else ())
                    if rec.get("type") == "summary":
                        keys = ("summary",)
                    for k in keys:
                        if isinstance(rec.get(k), str) and rec[k].strip() and not s["title"]:
                            s["title"] = rec[k].strip()[:120]
                            break
                    if not s["cwd"] and isinstance(rec.get("cwd"), str):
                        s["cwd"] = rec["cwd"]
                    if not s["first"]:
                        msg = rec.get("message") if isinstance(rec.get("message"), dict) else rec
                        if (msg.get("role") == "user" or rec.get("type") == "user") and not rec.get("isMeta"):
                            t = _text(msg.get("content")).strip()
                            t = re.sub(r'@"[^"]*"\s*|@\S+\s*', "", t).strip()   # 去掉附加檔案的路徑
                            if t and not t.startswith("<") and "tool_result" not in str(msg.get("content"))[:200]:
                                s["first"] = t.splitlines()[0][:80]
                    def visit(d, s=s, ts=ts):
                        if d.get("type") == "tool_use" and isinstance(d.get("name"), str):
                            seen = s.setdefault("seen", set())
                            if d.get("id") and _input(d):
                                # 同一個呼叫可能在串流紀錄裡出現好幾次，只套一次
                                if d["id"] in seen:
                                    return
                                seen.add(d["id"])
                            key = apply_tool(s["tr"], d["name"], _input(d), ts or s["ut"])
                            if key and d.get("id"):
                                s.setdefault("pending", {})[d["id"]] = key
                        elif d.get("type") == "tool_result" and d.get("tool_use_id") in s.get("pending", {}):
                            link_slug(s["tr"], s["pending"][d["tool_use_id"]], _text(d.get("content")))
                    _walk(rec, visit)
    out = []
    for sid in order:
        s = sessions[sid]
        if not any(it["body"] is not None for it in s["tr"].items.values()):
            continue
        title = s["title"] or s["first"] or s["fallback"] or sid
        out.append((sid, {"title": title, "ct": s["ct"], "ut": s["ut"], "cwd": s["cwd"]}, s["tr"]))
    if nfiles:
        log("  Claude Code：讀了 %d 個紀錄檔，%d 個工作階段有寫出檔案" % (nfiles, len(out)))
    return out


# ---------------------------------------------------------------- 輸出

def dump(tr, prefix, src, kdir):
    """把 tracker 裡的成品寫進 kdoc/，回傳清單。"""
    docs = []
    for key in tr.order:
        it = tr.items[key]
        body = it["body"]
        if body is None or not body.strip():
            continue
        did = item_id(prefix, src, key)
        with open(os.path.join(kdir, did + ".txt"), "w", encoding="utf-8") as fh:
            fh.write(body)
        path = it.get("path") or ""
        doc = {"id": did, "n": it.get("title") or os.path.basename(path) or "(未命名)",
               "lang": lang_of(path, it.get("type") or "", it.get("lang") or ""),
               "len": len(body), "ct": it.get("ut") or it.get("ct") or "", "v": it["v"]}
        if path:
            doc["path"] = path
        if it["partial"]:
            doc["partial"] = True
        docs.append(doc)
    return docs
