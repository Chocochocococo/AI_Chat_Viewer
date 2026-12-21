# -*- coding: utf-8 -*-
"""路徑解析。程式要能用兩種方式跑、資料夾也有兩種擺法。

執行方式：
  .py  —— 程式碼在 <app>/_viewer/
  exe  —— html/js/css 打包在 exe 內部（PyInstaller 解壓到暫存目錄）

資料夾擺法：
  新版（自帶）  <app>/export/ 放匯出檔，整個 <app> 資料夾可以直接搬走
      Coco Reader/
        Coco Reader.exe
        某某備份.zip          ← 丟進來就會自動匯入
        export/               ← 解出來的匯出檔
          file-*.dat  file_*.dat  library_files.json …
          _imports/<時間戳>/conversations-*.json
        _viewer/
          (程式碼) data/ project-names.json imported.json

  舊版（相容）  匯出檔和 _viewer/ 平放在同一層
      你的匯出資料夾/
        conversations-*.json  file-*.dat …
        _viewer/

三種目錄要分清楚：
  asset_dir()   html / js / css —— exe 模式下在暫存目錄，不能寫入
  export_dir()  file-*.dat 之類的附件所在位置
  work_dir()    data/、project-names.json —— 一定要可寫、可保留
"""
import os, sys, glob

IMPORTS = "_imports"


def safe_id(value):
    return (isinstance(value, str) and 0 < len(value) < 200 and
            all(c.isalnum() or c in "_-." for c in value) and value not in (".", "..", "__proto__", "constructor", "prototype"))


def is_frozen():
    return bool(getattr(sys, "frozen", False))


def asset_dir():
    if is_frozen():
        return getattr(sys, "_MEIPASS", os.path.dirname(os.path.abspath(sys.executable)))
    return os.path.dirname(os.path.abspath(__file__))


def app_dir():
    """使用者實際操作的資料夾：exe 所在處，或 _viewer/ 的上一層。"""
    if is_frozen():
        return os.path.dirname(os.path.abspath(sys.executable))
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _single_gpt(d):
    p = os.path.join(d, 'conversations.json')
    if os.path.isfile(p):
        with open(p, encoding='utf-8-sig', errors='replace') as f:
            head = f.read(65536)
        return '"mapping"' in head and '"chat_messages"' not in head
    return False


def _has_conv(d):
    return _single_gpt(d) or bool(glob.glob(os.path.join(glob.escape(d), "conversations-*.json")))


def _has_claude(d):
    """Claude 的匯出：單一個 conversations.json，每筆帶 chat_messages。"""
    p = os.path.join(d, "conversations.json")
    if not os.path.exists(p):
        return False
    try:
        with open(p, encoding="utf-8") as fh:
            head = fh.read(65536)
        return '"chat_messages"' in head or '"parent_message_uuid"' in head
    except Exception:
        return False


def claude_sources():
    """所有 Claude 的 conversations.json，由舊到新排序。"""
    out = []
    app = app_dir()
    for d in (app, os.path.join(app, "export")):
        p = os.path.join(d, "conversations.json")
        if _has_claude(d) and p not in out:
            out.append(p)
    for d in sorted(glob.glob(os.path.join(glob.escape(export_dir()), IMPORTS, "*"))):
        p = os.path.join(d, "conversations.json")
        if _has_claude(d) and p not in out:
            out.append(p)
    return out


def claude_code_dirs():
    """匯入的 Claude Code 紀錄（claude_code_cloud-*.zip），由舊到新。"""
    out = []
    for d in sorted(glob.glob(os.path.join(glob.escape(imports_dir()), "*")), key=os.path.basename):
        if "-claude" in os.path.basename(d) and os.path.isdir(os.path.join(d, "claude_code")):
            out.append(os.path.join(d, "claude_code"))
    return out


def claude_project_dirs():
    """放有 Claude 專案的資料夾，由舊到新。

    舊版匯出的專案和 conversations.json 在同一個資料夾；新版把專案拆成
    projects-000.zip，匯入後是一個只有 projects/ 的 *-claude 資料夾。兩種都算。"""
    imports = os.path.normcase(os.path.abspath(imports_dir()))
    def in_imports(d):
        return os.path.normcase(os.path.abspath(os.path.dirname(d))) == imports
    dirs = [os.path.dirname(p) for p in claude_sources()]
    legacy = [d for d in dirs if not in_imports(d)]
    stamped = {d for d in dirs if in_imports(d)}
    for d in glob.glob(os.path.join(glob.escape(imports_dir()), "*")):
        if "-claude" in os.path.basename(d) and (
                os.path.isdir(os.path.join(d, "projects"))
                or os.path.isfile(os.path.join(d, "projects.json"))):
            stamped.add(d)
    return legacy + sorted(stamped, key=os.path.basename)


def gemini_sources():
    pattern = os.path.join(glob.escape(imports_dir()), "*", "gemini-activity-*.*")
    return sorted(f for f in glob.glob(pattern) if f.endswith((".json", ".html")))


def services_present():
    """這個資料夾裡有哪幾家的備份。"""
    out = []
    if conversation_sources():
        out.append("chatgpt")
    if claude_project_dirs() or claude_code_dirs():
        out.append("claude")
    if gemini_sources():
        out.append("gemini")
    return out


def service():
    """單一來源時回傳那一家；有多家時回傳 'both'。"""
    svcs = services_present()
    if len(svcs) > 1:
        return "both"
    return svcs[0] if svcs else "empty"


def _has_imports(d):
    return bool(glob.glob(os.path.join(glob.escape(d), IMPORTS, "*", "conversations-*.json")))


def is_legacy_layout():
    """匯出檔直接放在 app 資料夾裡（我們最早的擺法）。"""
    app = app_dir()
    if _has_conv(app) or _has_claude(app):
        return True
    # 已經轉過檔、原始 json 被刪掉的情況
    return (os.path.exists(os.path.join(app, "_viewer", "data", "index.json"))
            and not os.path.isdir(os.path.join(app, "export")))


def export_dir(create=False):
    app = app_dir()
    if is_legacy_layout():
        return app
    d = os.path.join(app, "export")
    if create:
        os.makedirs(d, exist_ok=True)
    return d


def imports_dir(create=False):
    d = os.path.join(export_dir(create), IMPORTS)
    if create:
        os.makedirs(d, exist_ok=True)
    return d


def conversation_sources():
    """所有 conversations-*.json，由舊到新排序。

    轉檔時後面的會蓋掉前面的，所以同一個對話會留下最新那一版。
    """
    exp = export_dir()
    out = sorted(glob.glob(os.path.join(glob.escape(exp), "conversations-*.json")))   # 舊版擺法
    for d in [exp] + sorted(glob.glob(os.path.join(glob.escape(exp), IMPORTS, "*"))):
        if d != exp:
            out += sorted(glob.glob(os.path.join(glob.escape(d), "conversations-*.json")))
        if _single_gpt(d):
            out.append(os.path.join(d, "conversations.json"))
    return out


def latest_import():
    """最新一次 ChatGPT 匯入的時間戳。

    只看含 conversations-*.json 的資料夾 —— 混放時 Claude 的匯入資料夾
    可能排在後面，拿它當「最新」會把整批 ChatGPT 對話誤標成「舊備份」。
    """
    ds = [d for d in sorted(glob.glob(os.path.join(glob.escape(export_dir()), IMPORTS, "*")))
          if _has_conv(d)]
    return os.path.basename(ds[-1]) if ds else ""


def current_imports():
    """目前實際存在的匯入批次名稱。

    轉檔程式把這組寫進 index.json，啟動時再拿來比對：一樣就不用重轉。
    三個轉檔程式都用同一個函式，避免各寫各的而對不上、每次都重轉。
    """
    if is_legacy_layout():
        return {""} | {os.path.basename(os.path.dirname(f)) for f in gemini_sources()}
    return {os.path.basename(d)
            for d in glob.glob(os.path.join(glob.escape(imports_dir()), "*")) if os.path.isdir(d)}


def meta_file(name):
    """library_files.json 之類的：優先用最新一次匯入的，再退回 export/ 根目錄。"""
    exp = export_dir()
    for d in sorted(glob.glob(os.path.join(glob.escape(exp), IMPORTS, "*")), reverse=True):
        p = os.path.join(d, name)
        if os.path.exists(p):
            return p
    p = os.path.join(exp, name)
    return p if os.path.exists(p) else None


def work_dir(create=True):
    w = os.path.join(app_dir(), "_viewer")
    if create:
        os.makedirs(w, exist_ok=True)
    return w


_DATA_OVERRIDE = None


def set_data_dir(p):
    """讓轉檔程式先寫進暫存區，之後再合併成一份 data/。"""
    global _DATA_OVERRIDE
    _DATA_OVERRIDE = p


def data_dir(create=True):
    d = _DATA_OVERRIDE or os.path.join(work_dir(create), "data")
    if create:
        os.makedirs(d, exist_ok=True)
    return d


def names_file():
    return os.path.join(work_dir(), "project-names.json")


def imported_file():
    return os.path.join(work_dir(), "imported.json")


def has_data():
    return os.path.exists(os.path.join(data_dir(create=False), "index.json"))


def describe():
    svc = " + ".join(dict(chatgpt="ChatGPT", claude="Claude", gemini="Gemini")[s] for s in services_present()) or "尚未匯入"
    n = len(conversation_sources()) + len(claude_sources()) + len(gemini_sources())
    return ("模式：%s／%s／%s 備份\n  資料夾：%s\n  匯出檔：%s（%d 個對話檔）\n  產生的資料：%s"
            % ("exe" if is_frozen() else "python 腳本",
               "舊版擺法" if is_legacy_layout() else "自帶資料夾",
               svc,
               app_dir(), export_dir(), n, data_dir(create=False)))


def write_json(path, value):
    """每次寫入使用獨立的暫存檔，避免不同分頁互相覆蓋寫到一半的 JSON。"""
    import tempfile, json
    f = tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", dir=os.path.dirname(path),
                                    prefix=".save-", delete=False)
    try:
        with f:
            json.dump(value, f, ensure_ascii=False, indent=2)
        os.replace(f.name, path)
    finally:
        if os.path.exists(f.name):
            os.unlink(f.name)


def retry_stamp(failed):
    """Only probe sources that failed. Retry if their input changes in place."""
    import hashlib
    stamps={}
    for svc in failed:
        if svc=="gemini":
            files=gemini_sources()
        elif svc=="chatgpt":
            files=conversation_sources()
        elif svc=="claude":
            files=claude_sources()
            for d in claude_project_dirs():
                files.extend(glob.glob(os.path.join(glob.escape(d),"projects","*.json")))
                files.append(os.path.join(d,"projects.json"))
            for d in claude_code_dirs():
                for root,_,names in os.walk(d):
                    files.extend(os.path.join(root,n) for n in names if n.lower().endswith((".json",".jsonl")))
        else:
            continue
        digest=hashlib.sha256()
        for p in sorted(files):
            try:
                st=os.stat(p)
                digest.update(("%s|%d|%d\n"%(os.path.relpath(p,app_dir()),st.st_size,st.st_mtime_ns)).encode())
            except OSError:
                continue
        stamps[svc]=digest.hexdigest()
    return stamps
