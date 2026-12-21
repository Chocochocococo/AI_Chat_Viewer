# -*- coding: utf-8 -*-
"""打包一份可以分享給別人的檢視器。

只收執行檔和兩份使用說明，不會放進 data/、project-names.json、settings.json——
那些是使用者自己的對話內容。
"""
import tempfile, os, sys, zipfile, datetime

HERE = os.path.dirname(os.path.abspath(__file__))

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

# 檢查建置需要的來源，原始碼不放入分享包
CODE_FILES = [
    "paths.py", "importer.py", "build.py", "claude_build.py", "claude_items.py", "gemini_build.py", "build_all.py",
    "serve.py", "launch.py",
    "index.html", "files.html", "knowledge.html", "export-template.html",
    "marked.js", "visual.js", "components.js", "icons.js", "Coco-Reader.svg", "Coco-Reader.ico", "LICENSES.md", "core.js", "app.js", "style.css",
]

EXE = os.path.join(HERE, "dist", "Coco Reader.exe")

def main():
    stamp = datetime.date.today().strftime("%Y%m%d")
    out = os.path.join(os.path.dirname(HERE), "Coco-Reader-%s.zip" % stamp)

    missing = [f for f in CODE_FILES if not os.path.exists(os.path.join(HERE, f))]
    if missing or not os.path.isfile(EXE):
        raise SystemExit("缺少程式檔或 dist/Coco Reader.exe。請先執行 build-exe.py。")
    parent=os.path.dirname(HERE)
    docs=["使用說明.md","使用說明.html"]
    if not all(os.path.isfile(os.path.join(parent,f)) for f in docs):
        raise SystemExit("說明文件不完整，未打包。")
    sources=[os.path.join(HERE,f) for f in CODE_FILES if f.endswith((".js",".py",".html",".ico",".css",".svg"))]
    sources.append(os.path.join(parent,"使用說明.html"))
    if os.path.getmtime(EXE)<max(map(os.path.getmtime,sources)):
        raise SystemExit("程式檔比執行檔新，請先重新執行 build-exe.py。")
    with tempfile.NamedTemporaryFile(dir=parent, suffix=".tmp", delete=False) as tmp:
        path = tmp.name
    try:
        with zipfile.ZipFile(path,"w",zipfile.ZIP_DEFLATED) as z:
            z.write(EXE,"Coco Reader.exe")
            for f in docs:
                z.write(os.path.join(parent,f),f)
        os.replace(path,out)
    finally:
        if os.path.exists(path):
            os.remove(path)
    print("已產生："+out)


if __name__=="__main__":
    main()
