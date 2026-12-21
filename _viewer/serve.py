# -*- coding: utf-8 -*-
"""啟動本機伺服器並開啟檢視器。

從匯出資料夾根目錄提供檔案，所以 file-XXXX.dat 附件可以直接被網頁讀到。
.dat 檔會依檔頭判斷真正的類型（png/jpeg/pdf/...），讓圖片能正常顯示。
"""
import io, codecs, http.server, socketserver, os, sys, json, webbrowser, threading

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace", line_buffering=True)
except Exception:
    pass

import paths

ASSETS = paths.asset_dir()      # html/js/css（exe 模式下唯讀）
ROOT = paths.export_dir()       # conversations-*.json、file-*.dat
WORK = paths.work_dir()         # data/、project-names.json
HERE = WORK                     # 相容舊名稱
def _arg_port(default=8777):
    for a in sys.argv[1:]:
        if a.isdigit():
            return int(a)
    return default


PORT = _arg_port()

# 這些是使用者資料，永遠從 work_dir 讀寫，不能跟打包在 exe 裡的程式檔混在一起
USER_DATA = {"settings.json", "project-names.json", "imported.json"}

MAGIC = [
    (b"\x89PNG\r\n\x1a\n", "image/png"),
    (b"\xff\xd8\xff", "image/jpeg"),
    (b"GIF87a", "image/gif"),
    (b"GIF89a", "image/gif"),
    (b"%PDF-", "application/pdf"),
    (b"PK\x03\x04", "application/zip"),
    (b"RIFF", "image/webp"),
]


def storage_usage():
    """Return file lengths only. Do not inspect file contents, follow links or delete files."""
    import importer
    def linked(p):
        return os.path.islink(p) or getattr(os.path, "isjunction", lambda _: False)(p)
    def broken(err):
        raise err
    def tree(folder):
        if linked(folder):
            return None
        total = 0
        try:
            for base, dirs, files in os.walk(folder, onerror=broken):
                dirs[:] = [d for d in dirs if not linked(os.path.join(base, d))]
                for f in files:
                    p = os.path.join(base, f)
                    if not linked(p) and os.path.isfile(p):
                        total += os.path.getsize(p)
        except OSError:
            return None
        return total
    try:
        record = importer._load_record()
        archives = 0
        for f in os.listdir(paths.app_dir()):
            p = os.path.join(paths.app_dir(), f)
            if f.lower().endswith(".zip") and not linked(p) and os.path.isfile(p) and importer._key(p) in record:
                archives += os.path.getsize(p)
    except (OSError, TypeError):
        archives = None
    return {"index": tree(paths.data_dir(create=False)),
            "export": None if paths.is_legacy_layout() else tree(ROOT),
            "archives": archives}


class Handler(http.server.SimpleHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    # HTTP/1.1 會保持連線，閒置的連線不設 timeout 會一直佔著執行緒
    timeout = 60

    def __init__(self, *a, **kw):
        super().__init__(*a, directory=ROOT, **kw)

    def translate_path(self, path):
        """一個 URL 空間對應三個實體目錄。

        /_viewer/data/...          -> WORK/data      （轉出來的資料）
        /_viewer/project-names.json-> WORK           （使用者取的名字）
        /_viewer/<其他>            -> ASSETS         （打包進 exe 的前端檔案）
        /<其他>                    -> ROOT           （匯出檔與附件）
        """
        clean = path.split("?", 1)[0].split("#", 1)[0]
        if clean == "/_viewer/guide.html":
            return os.path.join(ASSETS if paths.is_frozen() else paths.app_dir(), "使用說明.html")
        if clean.startswith("/_viewer/"):
            rel = clean[len("/_viewer/"):]
            safe = []
            for part in rel.split("/"):
                if ":" in part or "\\" in part:
                    return os.path.join(ASSETS, "index.html")
                if part in ("", ".", "..") or os.sep in part or (os.altsep and os.altsep in part):
                    continue
                safe.append(part)
            if not safe:
                return os.path.join(ASSETS, "index.html")
            # 使用者資料一律在 WORK。exe 模式下 ASSETS 是 exe 內部解壓出來的
            # 唯讀暫存目錄，把設定檔導去那裡就會永遠讀不到自己寫的東西。
            if safe[0] in USER_DATA or safe[0] == "data":
                return os.path.join(WORK, *safe)
            hit = os.path.join(ASSETS, *safe)
            if os.path.exists(hit):
                return hit
            return os.path.join(WORK, *safe)      # .py 模式下兩者是同一個資料夾
        return super().translate_path(path)

    def guess_type(self, path):
        if path.lower().endswith(".js"):
            return "text/javascript; charset=utf-8"
        if path.lower().endswith(".css"):
            return "text/css; charset=utf-8"
        if path.lower().endswith((".dat",".pdf")):
            try:
                with open(path, "rb") as fh:
                    head = fh.read(4096)
                for sig, mime in MAGIC:
                    if head.startswith(sig):
                        self._pdf = mime == "application/pdf"
                        if mime == "image/webp" and head[8:12] != b"WEBP":
                            continue
                        return mime
                # 只讀檔頭時，最後一個中文字可能被切成一半，用遞增解碼器忽略結尾不完整的字；
                # 中間出現 NUL 或不合法的位元組才當成二進位檔
                if b"\x00" not in head:
                    codecs.getincrementaldecoder("utf-8")().decode(head, final=False)
                    return "text/plain; charset=utf-8"
            except Exception:
                pass
            return "application/octet-stream"
        t = super().guess_type(path)
        if t == "application/json":
            return "application/json; charset=utf-8"
        return t

    # 只有這幾個路徑可以寫檔，各自對應一個固定的檔名
    settings_lock = threading.Lock()
    WRITABLE = {
        "/_viewer/api/project-names": "project-names.json",
        "/_viewer/api/settings": "settings.json",
    }

    def do_POST(self):
        """把設定寫成檔案。

        存成檔案而不是只放在瀏覽器 localStorage，這樣換連接埠、
        清瀏覽器資料、甚至日後重新匯出備份都不會弄丟。
        """
        port = self.server.server_address[1]
        if self.headers.get("Origin") not in ("http://127.0.0.1:%d"%port,"http://localhost:%d"%port) or self.headers.get_content_type()!="application/json":
            self.send_error(403)
            return
        target = self.WRITABLE.get(self.path.split("?")[0])
        if not target:
            self.send_error(404)
            return
        try:
            n = int(self.headers.get("Content-Length") or 0)
            if n <= 0 or n > 1_000_000:
                raise ValueError("body 大小不合理")
            data = json.loads(self.rfile.read(n).decode("utf-8"))
            if not isinstance(data, dict):
                raise ValueError("格式必須是物件")
            compare_names = False
            if target == "project-names.json":
                # 舊版傳來的是純字串對照表，新版另附開啟時讀到的檔案內容。
                if isinstance(data.get("previous"), dict) and isinstance(data.get("names"), dict):
                    compare_names = True
                    previous_names, data = data["previous"], data["names"]
                if not all(isinstance(k, str) and isinstance(v, str)
                           for k, v in data.items()):
                    raise ValueError("格式必須是 {id: 名稱}")
                clean = {k: v for k, v in data.items() if v.strip()}
            else:
                clean = data
            path = os.path.join(paths.work_dir(), target)
            if target == "settings.json":
                # Compare and write under the same lock across all browser tabs.
                with self.settings_lock:
                    current = 0
                    if os.path.exists(path):
                        with open(path, encoding="utf-8-sig") as fh:
                            current = json.load(fh).get("_revision", 0)
                    if data.get("_revision", 0) != current:
                        self.send_error(409, "Settings updated in another tab")
                        return
                    if "_revision" in data:
                        clean["_revision"] = current + 1
                    paths.write_json(path, clean)
            else:
                with self.settings_lock:
                    if compare_names:
                        current_names = {}
                        if os.path.isfile(path):
                            with open(path, encoding="utf-8-sig") as fh:
                                current_names = json.load(fh)
                        if previous_names != current_names:
                            self.send_error(409, "Names updated in another tab")
                            return
                    paths.write_json(path, clean)
        except Exception as e:
            self.send_error(400, "Invalid request or write failed")
            return
        body = json.dumps({"ok": True, "n": len(clean)}).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        p = self.path.split("?")[0].lower()
        self.send_header("Cache-Control", "private, no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("X-Frame-Options","DENY")
        if getattr(self,"_pdf",False):
            self.send_header("Content-Disposition","inline")
        elif p not in ("/_viewer/", "/_viewer/index.html","/_viewer/files.html","/_viewer/knowledge.html"):
            self.send_header("Content-Security-Policy", "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")
        self._pdf=False
        super().end_headers()

    def list_directory(self, path):
        self.send_error(403)

    def send_head(self):
        self._pdf=False
        if self.headers.get("Host") not in ("127.0.0.1:%d"%self.server.server_address[1], "localhost:%d"%self.server.server_address[1]):
            self.send_error(403)
            return
        clean = self.path.split("?")[0]
        # 還沒存過設定時回傳空物件，不要讓瀏覽器主控台每次開啟都出現 404
        if clean in ("/_viewer/settings.json", "/_viewer/project-names.json"):
            if not os.path.exists(os.path.join(WORK, clean.rsplit("/", 1)[1])):
                body = b"{}"
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                return io.BytesIO(body)
        # Optional catalogues do not exist in every single-platform index.
        if clean in ("/_viewer/data/claude-items.json", "/_viewer/data/gemini-files.json"):
            if not os.path.isfile(self.translate_path(clean)):
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", "2")
                self.end_headers()
                return io.BytesIO(b"[]")
        if clean == "/_viewer/api/storage":
            if self.headers.get("Sec-Fetch-Site") not in (None, "same-origin", "none"):
                self.send_error(403)
                return
            body = json.dumps(storage_usage()).encode("ascii")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            return io.BytesIO(body)
        if "If-Modified-Since" in self.headers:
            del self.headers["If-Modified-Since"]
        return super().send_head()

    def log_message(self, fmt, *args):
        pass


class Server(socketserver.ThreadingTCPServer):
    # Windows 的 SO_REUSEADDR 允許兩個程式綁同一個連接埠：重複開啟 exe 時
    # 第二個不會收到「被佔用」，而是和第一個搶同一個埠，網頁會隨機連到其中一個。
    # 所以 Windows 改用 SO_EXCLUSIVEADDRUSE，其他平台維持 SO_REUSEADDR。
    allow_reuse_address = os.name != "nt"
    daemon_threads = True

    def server_bind(self):
        import socket
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


def serve(port=PORT, open_browser=True):
    """回傳 0 表示正常結束，2 表示連接埠不能用（呼叫端可以換一個再試）。"""
    if not os.path.exists(os.path.join(paths.data_dir(create=False), "index.json")):
        print("尚未建立資料，請先執行 build.py")
        return 1
    url = "http://127.0.0.1:%d/_viewer/index.html" % port
    try:
        httpd = Server(("127.0.0.1", port), Handler)
    except OSError as e:
        print("連接埠 %d 無法使用（%s）" % (port, e))
        return 2
    with httpd:
        print("Coco Reader 已啟動")
        print("  " + url)
        print("  按 Ctrl+C 結束")
        if open_browser:
            threading.Timer(0.8, lambda: webbrowser.open(url)).start()
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print('\n已結束')
    return 0


if __name__ == "__main__":
    sys.exit(serve(PORT))
