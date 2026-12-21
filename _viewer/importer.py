# -*- coding: utf-8 -*-
"""把 ChatGPT、Claude 與 Gemini 的備份 ZIP 解進 export/。

規則：
  conversations-*.json  每次匯入各自放在 _imports/<時間戳>/ 底下。
      不是覆蓋 —— 新舊備份的分片數可能不一樣，直接覆蓋會殘留舊分片造成
      對話重複；整組刪掉又會弄丟「你已經在 ChatGPT 刪掉、但舊備份還有」
      的對話。分開存，轉檔時再用對話 id 去重取最新的那版。
  file-*.dat / file_*.dat  直接解到 export/，同名同大小就跳過。
      不同次匯出的附件不完全一樣，全部留下來才是最完整的。
  其他 json（library_files.json 等）兩邊都放一份，讀取時以最新的為準。

匯入過的 zip 記在 _viewer/imported.json，不會重複解。
"""
import os, re, json, glob, zipfile, datetime, shutil, tempfile, sys

import paths
import hashlib
import gemini_build

CONV_RE = re.compile(r"(^|/)conversations-\d+\.json$")        # ChatGPT
CLAUDE_RE = re.compile(r"(^|/)conversations\.json$")           # Claude
# 新版 Claude 匯出把資料拆成好幾個 ZIP，專案單獨放在 projects-000.zip，
# 裡面是 projects/<uuid>.json（一個專案一個檔），沒有 conversations.json。
CLAUDE_PROJECT_RE = re.compile(r"(^|/)projects(/[^/]+)?\.json$")


def is_claude_code(zpath, names=None):
    """Claude Code（雲端）的紀錄：claude_code_cloud-000.zip，裡面是 JSON / JSONL。"""
    if not os.path.basename(zpath).lower().startswith("claude_code"):
        return False
    if names is None:
        with zipfile.ZipFile(zpath) as z:
            names = z.namelist()
    return any(n.lower().endswith((".json", ".jsonl")) for n in names)


def _load_record():
    p = paths.imported_file()
    if os.path.exists(p):
        try:
            with open(p, encoding="utf-8-sig") as fh:
                data = json.load(fh)
                if isinstance(data, dict):
                    return {k: v for k, v in data.items() if isinstance(v, dict)}
        except Exception:
            pass
    return {}


def _save_record(rec):
    paths.write_json(paths.imported_file(), rec)


def _key(path):
    st = os.stat(path)
    return "%s|%d" % (os.path.basename(path), st.st_size)


def zip_kind(zpath, report=None):
    """這個 zip 是誰的備份：'chatgpt'、'claude'、'gemini'，或 None（不是備份）。"""
    try:
        with zipfile.ZipFile(zpath) as z:
            if next(gemini_build.members(z), None) is not None:
                return "gemini"
            names = z.namelist()
            # Google 匯出可能也有雲端硬碟內的同名檔案，不能當成另一家的備份解開。
            if any(n.lower().startswith("takeout/") for n in names):
                if report and any("gemini" in n.lower() for n in names):
                    report("此 ZIP 未找到可辨識的 Gemini 活動檔，請確認已勾選「我的活動」。")
                return None
            if is_claude_code(zpath, names):
                return "claude"
            if any(CONV_RE.search(n) for n in names):
                return "chatgpt"
            for n in names:
                if CLAUDE_RE.search(n):
                    # Claude 的 conversations.json 才有 chat_messages
                    with z.open(n) as fh:
                        head = fh.read(65536).decode("utf-8", "replace")
                    if '"chat_messages"' in head or '"parent_message_uuid"' in head:
                        return "claude"
                    if '"mapping"' in head:
                        return "chatgpt"
            for n in names:
                if CLAUDE_PROJECT_RE.search(n):
                    with z.open(n) as fh:
                        head = fh.read(65536).decode("utf-8", "replace")
                    if ('"uuid"' in head and '"name"' in head
                            and '"mapping"' not in head and '"chat_messages"' not in head):
                        return "claude"
                    break
    except Exception as e:
        if report:
            report("無法辨識壓縮檔 %s：%s" % (os.path.basename(zpath), e))
    return None


def looks_like_export(zpath):
    return zip_kind(zpath) is not None


def find_zips(folder):
    """資料夾裡看起來像 ChatGPT 匯出的 zip。"""
    out = []
    for f in sorted(os.listdir(folder)):
        if not f.lower().endswith(".zip"):
            continue
        p = os.path.join(folder, f)
        if os.path.isfile(p) and looks_like_export(p):
            out.append(p)
    return out


def _stamp_from(zpath):
    """優先用檔名裡的日期（ChatGPT 的檔名帶時間），否則用檔案時間。"""
    m = re.search(r"(20\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})",
                  os.path.basename(zpath))
    if m:
        return "%s%s%s-%s%s%s" % m.groups()
    t = datetime.datetime.fromtimestamp(os.path.getmtime(zpath))
    return t.strftime("%Y%m%d-%H%M%S")


def _unique_stamp(base, taken):
    """兩個 zip 可能算出同一個時間戳（檔名沒日期、又同一秒複製進來的）。
    共用同一個 _imports 資料夾會讓後解的蓋掉先解的分片，對話會憑空消失，
    所以撞到就加序號。"""
    imports = paths.imports_dir(create=True)
    s, i = base, 2
    while s in taken or os.path.isdir(os.path.join(imports, s)):
        s = "%s-%d" % (base, i)
        i += 1
    return s


def import_zip(zpath, log=print, taken=(), kind=None):
    """解一個 zip 進 export/，回傳 (新增檔案數, 跳過數, 時間戳)。"""
    exp = paths.export_dir(create=True)
    kind = kind or zip_kind(zpath) or "chatgpt"
    base = _stamp_from(zpath)
    if kind == "claude":
        base += "-claude"     # 資料夾名字就看得出是誰的備份
    if kind == "gemini":
        base += "-gemini"
    stamp = _unique_stamp(base, set(taken))
    conv_dir = os.path.join(paths.imports_dir(create=True), stamp)
    # 隱藏尚未完成的批次，避免轉檔程式讀到半份對話。
    with tempfile.TemporaryDirectory(prefix=".unpack-", dir=os.path.dirname(conv_dir)) as temp:
        batch = os.path.join(temp, "batch")
        os.mkdir(batch)
        if kind=="gemini" and not zpath.lower().endswith(".zip"):
            result = gemini_build.extract_file(zpath, batch, log), 0, stamp
        else:
            result = _extract(zpath, kind, exp, batch, stamp, log)
        os.rename(batch, conv_dir)
        return result


def _extract(zpath, kind, exp, conv_dir, stamp, log):
    added = skipped = 0
    with zipfile.ZipFile(zpath) as z:
        if kind == "gemini":
            return gemini_build.extract(z, conv_dir, log), 0, stamp
        infos = [i for i in z.infolist() if not i.is_dir()]
        total = len(infos)
        code = kind == "claude" and is_claude_code(zpath, z.namelist())
        for n, info in enumerate(infos, 1):
            name = os.path.basename(info.filename)
            if not name or name in (".", "..") or ":" in name or "\\" in name:
                continue
            if kind == "claude":
                # Claude 的匯出全是 json，整份放進這次匯入的資料夾，
                # 保留 projects/ 的子目錄結構
                rel = info.filename.lstrip("/")
                if code:
                    # Claude Code 的紀錄可能是「工作階段資料夾/同名檔」，保留整個路徑才不會互蓋
                    parts = [p for p in rel.replace("\\", "/").split("/")
                             if p and p not in (".", "..") and ":" not in p]
                    targets = [os.path.join(conv_dir, "claude_code", *parts)]
                elif "/projects/" in "/" + rel:
                    targets = [os.path.join(conv_dir, "projects", name)]
                else:
                    targets = [os.path.join(conv_dir, name)]
                is_conv = True          # 不做「同名同大小就跳過」，每份備份各留各的
            else:
                is_conv = bool(CONV_RE.search(info.filename) or CLAUDE_RE.search(info.filename)
                               or (name.lower().endswith((".html", ".htm", ".svg")) and not name.startswith(("file-", "file_")) and name.lower() != "chat.html"))
                # conversations 每次分開放；其他中繼資料兩邊都放一份
                targets = [os.path.join(conv_dir, name)] if is_conv else [os.path.join(exp, name)]
                if not is_conv and info.filename.lower().endswith(".json"):
                    targets.append(os.path.join(conv_dir, name))

            for dst in targets:
                if (os.path.exists(dst) and os.path.getsize(dst) == info.file_size
                        and not is_conv):
                    skipped += 1
                    continue
                os.makedirs(os.path.dirname(dst), exist_ok=True)
                if os.path.dirname(dst) == exp:
                    tmp = os.path.join(os.path.dirname(conv_dir), "attachment.tmp")
                    with z.open(info) as src, open(tmp, "wb") as out:
                        shutil.copyfileobj(src, out, 1024 * 256)
                    os.replace(tmp, dst)
                else:
                    with z.open(info) as src, open(dst, "wb") as out:
                        shutil.copyfileobj(src, out, 1024 * 256)
                added += 1
            if n % 200 == 0 or n == total:
                log("    解壓中… %d/%d" % (n, total))
    return added, skipped, stamp


def auto_import(log=print):
    """把 app 資料夾裡沒匯入過的 zip 都解進來。回傳有沒有新東西。"""
    folder = paths.app_dir()
    live = paths.data_dir(False)
    prev = live + ".previous"
    if not os.path.exists(live):
        # A previous cleanup may have left an older (partial) directory behind.
        backups=[p for p in glob.glob(glob.escape(prev)+"-*") if p[len(prev)+1:].isdigit()]
        for folder_name in sorted(backups, reverse=True)+[prev]:
            if os.path.islink(folder_name) or getattr(os,"isjunction",lambda _:False)(folder_name):
                continue
            try:
                with open(os.path.join(folder_name,"index.json"),encoding="utf-8") as f:
                    idx=json.load(f)
                if not isinstance(idx,dict) or not isinstance(idx.get("convs"),list):
                    continue
                os.rename(folder_name,live)
                log("已復原上次中斷前的索引。")
                break
            except (OSError,ValueError):
                continue

    # 舊版平放的對話 JSON 已有 GPT/Claude 原始資料，只額外匯入 Gemini。
    flat = paths.is_legacy_layout() and (
        glob.glob(os.path.join(glob.escape(folder), "conversations-*.json"))
        or os.path.exists(os.path.join(folder, "conversations.json")))
    rec = _load_record()
    changed = False
    gallery_changed = False
    def catalog(zp, item):
        nonlocal gallery_changed
        try:
            if gemini_build.add_gallery_files(zp,item["stamp"]):gallery_changed=True
            item["gallery"]=1
        except (ValueError,RuntimeError,OSError,zipfile.BadZipFile) as e:
            log("Gemini 圖庫未完整匯入，會在下次啟動重試。")
    archives = [os.path.join(folder, f) for f in sorted(os.listdir(folder)) if f.lower().endswith(".zip")]
    for zp in archives + list(gemini_build.loose_sources(folder)):
        if not os.path.isfile(zp):
            continue
        archive = zp.lower().endswith(".zip")
        if archive:
            k = _key(zp)
        else:
            with open(zp,"rb") as f:
                h = hashlib.sha256()
                for chunk in iter(lambda:f.read(256*1024), b""):
                    h.update(chunk)
            # A full folder can supply media absent from an earlier standalone JSON.
            k = "activity|" + gemini_build.digest(os.path.relpath(zp, folder)) + "|" + h.hexdigest()
        old = rec.get(k) or {}
        if old.get("stamp") and os.path.isdir(os.path.join(paths.imports_dir(),old["stamp"])):
            if not old["stamp"].endswith("-gemini") and "-gemini-" not in old["stamp"]:
                continue
            if old.get("gemini_format")==2:
                if not old.get("gallery"):
                    catalog(zp,old)
                    _save_record(rec)
                continue
        kind = zip_kind(zp, report=log) if archive else "gemini"
        if not kind or (flat and kind != "gemini"):
            continue
        service = dict(claude="Claude", gemini="Gemini", chatgpt="ChatGPT")[kind]
        log("發現 %s 備份%s：%s（%.2f MB）" % (service, " ZIP" if archive else "活動檔",
               os.path.basename(zp), os.path.getsize(zp) / 1048576))
        log("  正在匯入到 export/…")
        taken = {v.get("stamp") for v in rec.values() if v.get("stamp")}
        try:
            added, skipped, stamp = import_zip(zp, log=log, taken=taken, kind=kind)
        except (ValueError, zipfile.BadZipFile, RuntimeError) as exc:
            log("  未匯入 %s：%s" % (service,exc))
            continue
        rec[k] = {"file": os.path.basename(zp), "stamp": stamp,
                  "added": added, "skipped": skipped,
                  "when": datetime.datetime.now().isoformat(timespec="seconds")}
        if kind == "gemini":
            rec[k]["gemini_format"]=2
            catalog(zp,rec[k])
        _save_record(rec)
        log("  完成：新增 %d 個檔案，跳過 %d 個已存在的" % (added, skipped))
        log("  已完成匯入。建議另存原始檔案作為備份。")
        changed = True
    # 讓首次啟動也能開啟教學，日後放入第一份備份時照常建立索引。
    if not changed and not paths.has_data() and not paths.services_present():
        paths.export_dir(create=True)
        data = paths.data_dir()
        for name in ("groups", "files", "knowledge"):
            target = os.path.join(data, name + ".json")
            if not os.path.exists(target):
                paths.write_json(target, [])
        paths.write_json(os.path.join(data, "index.json"),
                         dict(welcome=True, convs=[], ft_shards=0, imports=[]))
    elif not changed and not paths.current_imports() and paths.has_data():
        index = os.path.join(paths.data_dir(), "index.json")
        if os.path.getsize(index) < 512 and paths.services_present():
            with open(index, encoding="utf-8") as f:
                changed = bool(json.load(f).get("welcome"))
    if not changed and paths.has_data() and not os.path.isfile(os.path.join(live, "claude-items.json")) and (paths.claude_project_dirs() or paths.claude_code_dirs()):
        # v1.4.2-fix-2 起 Claude 的 Artifact 也列進檔案頁，舊索引要重建一次
        changed = True
    if not changed and paths.has_data() and paths.claude_sources() and not os.path.isfile(os.path.join(live, "claude-v144")):
        # v1.4.4 起 Claude 對話若有記專案會自動歸類，舊索引要重建一次
        changed = True
    if not changed and paths.has_data() and paths.gemini_sources() and not os.path.isfile(os.path.join(live,"gemini-v2")):
        # v1.4.0 已有原始活動檔，即使 ZIP 移走了仍可移除非對話項目。
        changed = True
    if not changed and paths.has_data() and (gallery_changed or not os.path.isfile(os.path.join(live,"gemini-files.json"))):
        if paths.gemini_sources():
            gemini_build.gallery_index(live)
        elif not os.path.isfile(os.path.join(live, "gemini-files.json")):
            paths.write_json(os.path.join(live, "gemini-files.json"), [])
    if not changed and os.path.isfile(os.path.join(live,"partial.json")):
        try:
            with open(os.path.join(live,"partial.json"),encoding="utf-8") as fh:
                stamp=json.load(fh)
            changed = paths.retry_stamp(stamp)!=stamp
        except (ValueError,OSError,TypeError):
            changed = True
    return changed or ("--rebuild" in sys.argv and bool(paths.services_present()))
