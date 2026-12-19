# -*- coding: utf-8 -*-
"""打包一份可以分享給別人的檢視器。

白名單只收程式碼，不會放進 data/、project-names.json、settings.json——
那些是使用者自己的對話內容。
"""
import os, sys, zipfile, datetime

HERE = os.path.dirname(os.path.abspath(__file__))

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# 白名單：只有列在這裡的檔案會被打包
CODE_FILES = [
    "paths.py", "importer.py", "build.py", "claude_build.py", "claude_items.py", "gemini_build.py", "build_all.py",
    "serve.py", "launch.py",
    "make-share-zip.py", "build-exe.py",
    "index.html", "files.html", "knowledge.html", "export-template.html",
    "marked.js", "visual.js", "components.js", "icons.js", "AI-Viewer.svg", "AI-Viewer.ico", "LICENSES.md", "core.js", "app.js", "style.css",
    "README.md", "啟動檢視器.cmd", "start.sh",
]

# 有打包好的 exe 就一起帶上（對方連 Python 都不用裝）。
# 先找剛用 build-exe.py 打包的 dist/，沒有再找放在上一層、平常雙擊的那個。
EXE_CANDIDATES = [os.path.join(HERE, "dist", "AI備份檢視器.exe"),
                  os.path.join(os.path.dirname(HERE), "AI備份檢視器.exe")]

# 使用說明直接讀上一層的「使用說明.md」，不在程式裡另存一份，改說明時就不會兩邊不一致。
GUIDE = os.path.join(os.path.dirname(HERE), "使用說明.md")

def main():
    stamp = datetime.date.today().strftime("%Y%m%d")
    out = os.path.join(os.path.dirname(HERE), "ai-chat-viewer-%s.zip" % stamp)

    missing = [f for f in CODE_FILES if not os.path.exists(os.path.join(HERE, f))]
    included = [f for f in CODE_FILES if os.path.exists(os.path.join(HERE, f))]

    exe_path = next((p for p in EXE_CANDIDATES if os.path.exists(p)), None)
    has_exe = exe_path is not None
    has_guide = os.path.exists(GUIDE)

    with zipfile.ZipFile(out, "w", zipfile.ZIP_DEFLATED) as z:
        for f in included:
            z.write(os.path.join(HERE, f), "_viewer/" + f)
        if has_exe:
            z.write(exe_path, "AI備份檢視器.exe")
        if has_guide:
            z.write(GUIDE, "使用說明.md")
        guide_html = os.path.join(os.path.dirname(HERE), "使用說明.html")
        if os.path.isfile(guide_html):
            z.write(guide_html, "使用說明.html")

    print("已產生：%s" % out)
    print("  收錄 %d 個程式檔%s" % (len(included), "，含 exe" if has_exe else "（沒有 exe，先跑 build-exe.py 可以一起打包）"))
    if missing:
        print("  找不到（略過）：%s" % "、".join(missing))
    if not has_guide:
        print("  找不到上一層的「使用說明.md」，這次沒有放使用說明")
    print()
    print("沒有放進去的東西（都是你自己的資料）：")
    for name, desc in (("data/", "全部對話內容"),
                       ("project-names.json", "你替專案取的名字"),
                       ("settings.json", "顯示名稱設定")):
        p = os.path.join(HERE, name.rstrip("/"))
        if os.path.exists(p):
            print("  - %-20s %s" % (name, desc))
    # 保險起見，掃一遍 zip 裡有沒有混到不該有的東西
    with zipfile.ZipFile(out) as z:
        leaked = [n for n in z.namelist()
                  if "/data/" in n or n.endswith("project-names.json")
                  or n.endswith("settings.json")]
    print()
    print("檢查結果：%s" % ("有東西不該在裡面 → " + str(leaked) if leaked else "乾淨，沒有夾帶對話資料"))


if __name__ == "__main__":
    main()
