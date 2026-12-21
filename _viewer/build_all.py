# -*- coding: utf-8 -*-
"""依資料夾裡有什麼備份，決定要跑哪個轉檔程式。

單一來源也先在暫存區驗證，成功後才替換 data/。
多個來源 → 各自轉進暫存區，再合併成同一份 data/：
  conv/<id>.json   Gemini 使用帶服務前綴的識別碼
  ft/ft-###.json   重新編號串在一起
  index.json       各來源的清單接起來，每筆帶 svc 標記來源
"""
import json, os, shutil, sys, tempfile, time

import paths

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
except Exception:
    pass


def _run(mod, stage):
    paths.set_data_dir(stage)
    try:
        rc = mod.main()
    finally:
        paths.set_data_dir(None)
    return rc


def _read(stage, name, default):
    p = os.path.join(stage, name)
    if not os.path.exists(p):
        return default
    with open(p, encoding="utf-8") as fh:
        return json.load(fh)


def merge(stages, out):
    """把幾個暫存區合併成一份 data/。"""
    for sub in ("conv", "ft", "kdoc"):
        d = os.path.join(out, sub)
        if os.path.isdir(d):
            shutil.rmtree(d)
        os.makedirs(d)

    convs, groups, files_all, knowledge, made = [], [], [], [], []
    ft_n = 0
    for stage in stages:
        idx = _read(stage, "index.json", None)
        if idx is None:
            raise ValueError("找不到轉檔索引")
        convs += idx.get("convs") or []
        groups += _read(stage, "groups.json", [])
        files_all += _read(stage, "files.json", [])
        knowledge += _read(stage, "knowledge.json", [])
        made += _read(stage, "claude-items.json", [])

        src_k = os.path.join(stage, "kdoc")
        if os.path.isdir(src_k):
            for f in os.listdir(src_k):
                shutil.move(os.path.join(src_k, f), os.path.join(out, "kdoc", f))

        src_conv = os.path.join(stage, "conv")
        if os.path.isdir(src_conv):
            for f in os.listdir(src_conv):
                shutil.move(os.path.join(src_conv, f), os.path.join(out, "conv", f))
        src_ft = os.path.join(stage, "ft")
        if os.path.isdir(src_ft):
            for f in sorted(os.listdir(src_ft)):
                shutil.move(os.path.join(src_ft, f),
                            os.path.join(out, "ft", "ft-%03d.json" % ft_n))
                ft_n += 1

    convs.sort(key=lambda c: c.get("ut") or c.get("ct") or 0, reverse=True)
    with open(os.path.join(out, "index.json"), "w", encoding="utf-8") as fh:
        json.dump({"convs": convs, "ft_shards": ft_n, "service": "both",
                   "built": __import__("time").time(),
                   "latest": paths.latest_import(),
                   "imports": sorted(paths.current_imports())}, fh, ensure_ascii=False)
    with open(os.path.join(out, "groups.json"), "w", encoding="utf-8") as fh:
        json.dump(groups, fh, ensure_ascii=False)
    with open(os.path.join(out, "files.json"), "w", encoding="utf-8") as fh:
        json.dump(files_all, fh, ensure_ascii=False)
    with open(os.path.join(out, "knowledge.json"), "w", encoding="utf-8") as fh:
        json.dump(knowledge, fh, ensure_ascii=False)
    with open(os.path.join(out, "claude-items.json"), "w", encoding="utf-8") as fh:
        json.dump(made, fh, ensure_ascii=False)

    return len(convs), ft_n


LABEL = {"chatgpt": "ChatGPT", "claude": "Claude", "gemini": "Gemini"}


def _validate(stage, svc):
    idx = _read(stage, "index.json", {})
    rows = idx.get("convs", [])
    if not rows and not (svc == "claude" and idx.get("library_only")):
        raise ValueError("沒有可讀取的對話或檔案")
    ids = set()
    for row in rows:
        key = row["id"]
        if not paths.safe_id(key) or not os.path.isfile(os.path.join(stage, "conv", key+".json")):
            raise ValueError("對話資料不完整")
        if key.casefold() in ids:
            raise ValueError("來源含重複對話 ID")
        ids.add(key.casefold())
    for i in range(idx.get("ft_shards", 0)):
        if not os.path.isfile(os.path.join(stage, "ft", "ft-%03d.json" % i)):
            raise ValueError("全文索引不完整")
    return ids


def _retain(live, stage, svc):
    """Salvage just one service from the last committed index, including its search shards."""
    old = _read(live, "index.json", {})
    rows = [r for r in old.get("convs", []) if r.get("svc", old.get("service")) == svc]
    ids = {r["id"] for r in rows}
    for name in ("conv", "ft"):
        os.makedirs(os.path.join(stage, name))
    for cid in ids:
        if not paths.safe_id(cid):
            raise ValueError("舊對話識別碼無效")
        rel = os.path.join("conv", cid + ".json")
        shutil.copy2(os.path.join(live, rel), os.path.join(stage, rel))
    count = 0
    for i in range(old.get("ft_shards", 0) if ids else 0):
        shard = _read(live, "ft/ft-%03d.json" % i, None)
        part = {k:v for k,v in shard.items() if k in ids}
        if part:
            paths.write_json(os.path.join(stage,"ft","ft-%03d.json" % count), part)
            count += 1
    groups = [g for g in _read(live,"groups.json",[]) if g.get("svc","chatgpt")==svc]
    paths.write_json(os.path.join(stage,"groups.json"),groups)
    has_docs = False
    for filename in {"chatgpt":["files.json"],"claude":["knowledge.json","claude-items.json"],
                     "gemini":["gemini-files.json"]}[svc]:
        data = _read(live, filename, [])
        if svc == "claude" and data:
            has_docs = True
        paths.write_json(os.path.join(stage,filename),data)
    if has_docs and os.path.isdir(os.path.join(live,"kdoc")):
        shutil.copytree(os.path.join(live,"kdoc"), os.path.join(stage,"kdoc"))
    paths.write_json(os.path.join(stage,"index.json"),
                     dict(convs=rows, service=svc, ft_shards=count, library_only=not rows and has_docs))


def _build(svcs, scratch, out):
    import build, claude_build, gemini_build
    stages, failed, seen = {}, {}, set()
    live = paths.data_dir(False)
    for svc, mod in (("chatgpt",build), ("claude",claude_build), ("gemini",gemini_build)):
        if svc not in svcs:
            continue
        stage = os.path.join(scratch,svc)
        os.makedirs(stage)
        print("── %s ──" % LABEL[svc])
        try:
            if _run(mod,stage):
                raise ValueError("沒有可讀取的資料或轉檔失敗")
            ids = _validate(stage,svc)
            if ids & seen:
                raise ValueError("對話 ID 與其他來源衝突")
            if svc=="gemini":
                gemini_build.gallery_index(stage)
            seen.update(ids)
            stages[svc]=stage
        except (Exception,SystemExit) as exc:
            print("警告：%s 略過本次更新（%s）" % (LABEL[svc],exc))
            failed[svc]=False
    if not stages:
        raise ValueError("所有來源都未能建立索引，保留原資料")
    # Prefer a previous working copy to dropping existing chats on a partial rebuild.
    for svc in failed:
        if not os.path.isfile(os.path.join(live,"index.json")):
            break
        stage=os.path.join(scratch,svc+"-cached")
        try:
            _retain(live,stage,svc)
            ids=_validate(stage,svc)
            if ids & seen:
                raise ValueError("舊對話識別碼衝突")
            seen.update(ids)
            stages[svc]=stage
            failed[svc]=True
            print("  %s 沿用上次索引。" % LABEL[svc])
        except Exception as exc:
            print("  %s 無可沿用的完整索引（%s）。" % (LABEL[svc],exc))
    if len(stages)==1:
        os.rename(next(iter(stages.values())),out)
    else:
        n,ft=merge(list(stages.values()),out)
        print("合併完成：共 %d 個對話，全文分片 %d 個" % (n,ft))
        if "gemini" in stages:
            shutil.copyfile(os.path.join(stages["gemini"],"gemini-files.json"),
                            os.path.join(out,"gemini-files.json"))
    if failed:
        idx=_read(out,"index.json",{})
        idx["skipped"]=failed
        idx["imports"]=sorted(paths.current_imports())
        if failed.get("chatgpt"):
            idx["latest"]=_read(live,"index.json",{}).get("latest","")
        paths.write_json(os.path.join(out,"index.json"),idx)
        paths.write_json(os.path.join(out,"partial.json"),paths.retry_stamp(failed))
    for svc,marker,content in (("claude","claude-v144",b"1"),("gemini","gemini-v2",b"2")):
        if svc in svcs:
            with open(os.path.join(out,marker),"wb") as f:
                f.write(content)
    for name in ("gemini-files.json","claude-items.json"):
        target=os.path.join(out,name)
        if not os.path.isfile(target):
            paths.write_json(target,[])


def _cleanup(path):
    if os.path.islink(path) or getattr(os.path,"isjunction",lambda x:False)(path):
        return
    for delay in (0,0.1,0.3):
        if delay:
            time.sleep(delay)
        try:
            shutil.rmtree(path)
            return
        except FileNotFoundError:
            return
        except OSError:
            pass
    print("舊索引暫時無法清除，不影響本次更新：" + path)


def main():
    svcs=paths.services_present()
    if not svcs:
        print("找不到任何對話資料")
        return 1
    live=paths.data_dir(False)
    scratch=tempfile.mkdtemp(prefix=".rebuild-",dir=paths.work_dir())
    try:
        batches=paths.current_imports()
        new=os.path.join(scratch,"new")
        _build(svcs,scratch,new)
        if batches!=paths.current_imports():
            raise ValueError("匯入批次已變動，請關閉其他檢視器並重新啟動")
        prev=live+".previous"
        # Never overwrite a leftover backup, even if Windows currently locks it.
        old=prev if not os.path.lexists(prev) else prev+"-"+str(time.time_ns())
        had_old=os.path.isdir(live)
        if had_old:
            os.rename(live,old)
        try:
            os.rename(new,live)
        except BaseException:
            if had_old:
                os.rename(old,live)
            raise
        if had_old:
            _cleanup(old)
        print("已更新索引："+live)
        return 0
    except Exception as e:
        print("索引更新失敗：%s"%e)
        return 1
    finally:
        _cleanup(scratch)


if __name__=="__main__":
    sys.exit(main())
