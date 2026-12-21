# -*- coding: utf-8 -*-
"""依資料夾裡有什麼備份，決定要跑哪個轉檔程式。

只有一家 → 直接轉進 data/。
多個來源 → 各自轉進暫存區，再合併成同一份 data/：
  conv/<id>.json   Gemini 使用帶服務前綴的識別碼
  ft/ft-###.json   重新編號串在一起
  index.json       各來源的清單接起來，每筆帶 svc 標記來源
"""
import json, os, shutil, sys, tempfile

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

    for stage in stages:
        shutil.rmtree(stage, ignore_errors=True)
    return len(convs), ft_n


def _build(svcs, scratch, out):
    import build
    import claude_build, gemini_build
    stages = []
    for svc, mod in (("chatgpt", build), ("claude", claude_build), ("gemini", gemini_build)):
        if svc not in svcs:
            continue
        stage = out if len(svcs) == 1 else os.path.join(scratch, svc)
        os.makedirs(stage)
        print("── %s ──" % (dict(claude="Claude", chatgpt="ChatGPT", gemini="Gemini")[svc]))
        if _run(mod, stage):
            raise ValueError("轉檔未完成：" + svc)
        idx = _read(stage, "index.json", None)
        if not idx or not (idx.get("convs") or (svc == "claude" and idx.get("library_only"))):
            raise ValueError("沒有可讀取的對話：" + svc)
        del idx
        stages.append(stage)
    if len(stages) > 1:
        n, ft = merge(stages, out)
        print("合併完成：共 %d 個對話，全文分片 %d 個" % (n, ft))


def main():
    # 同一磁碟內更名。任一來源失敗時，保留先前整份索引和匯入批次清單。
    svcs = paths.services_present()
    if not svcs:
        print("找不到任何對話資料")
        return 1
    live = paths.data_dir(False)
    try:
        batches = paths.current_imports()
        with tempfile.TemporaryDirectory(prefix=".rebuild-", dir=paths.work_dir()) as scratch:
            new = os.path.join(scratch, "new")
            _build(svcs, scratch, new)
            if "gemini" in svcs:
                import gemini_build
                gemini_build.gallery_index(new)
                with open(os.path.join(new,"gemini-v2"),"wb") as f:
                    f.write(b"2")
            if batches != paths.current_imports():
                raise ValueError("匯入批次已變動，請關閉其他檢視器並重新啟動")
            old = live + ".previous"
            if os.path.lexists(old):
                raise ValueError("上次的索引仍在 " + old + "，請先備份並移走該資料夾")
            had_old = os.path.isdir(live)
            if had_old:
                os.rename(live, old)
            try:
                os.rename(new, live)
            except BaseException:
                if had_old:
                    os.rename(old, live)
                raise
            if had_old:
                shutil.rmtree(old, ignore_errors=True)
        print("已更新索引：" + live)
        return 0
    except Exception as e:
        print("索引更新失敗：%s" % e)
        return 1


if __name__ == "__main__":
    sys.exit(main())
