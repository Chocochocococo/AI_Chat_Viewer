# Coco Reader

**v1.4.8　·　ChatGPT、Claude、Gemini 離線備份閱讀器**

在本機整理三個平台的對話，搜尋全文、查看分支、重讀附件，並匯出 HTML、Markdown、JSONL 或 PNG 長圖。程式會在電腦上啟動本機服務，以瀏覽器開啟閱讀介面。

[使用說明](使用說明.md) · [離線圖文版](使用說明.html) · [第三方授權](_viewer/LICENSES.md)

Windows 版請到 [Releases](https://github.com/Chocochocococo/Coco-Reader/releases/latest) 下載 `Coco-Reader-v1.4.8.zip`，解壓後雙擊 `Coco Reader.exe` 即可，不用安裝 Python。

這裡提供原始碼，不含 Windows 執行檔。使用 Python 3.8 以上版本，在 `_viewer` 目錄執行 `python launch.py`。請勿上傳個人備份、索引或設定。更新時保留 `export/` 和 `_viewer/` 裡的資料。

## 專案結構

- launch.py、paths.py、importer.py 負責啟動、識別來源和解壓縮。每批原始對話放在 export/_imports，圖片和附件通常放在 export。請保留原始 ZIP，作為重建索引的來源。
- build.py 處理 ChatGPT 的分片或單一 JSON。視覺化欄位存放在節點的 visuals，依名稱找到的檔案內容放在 refs。只讀取匯出內容，不會執行備份內的 Python 或 shell。
- claude_build.py 處理 Claude 的 chat_messages、部分工具內容與 projects 資料夾。缺少目前節點時，依時間與順序推定分支。沒有實體附件時只能使用匯出檔中的純文字。
- gemini_build.py 處理 Google Takeout 的 Gemini 活動紀錄與附件。
- build_all.py 合併多個來源。_viewer/data 下有 index.json、conv、ft、files.json、groups.json 及可能的 knowledge.json、kdoc。原始附件仍從 export 讀取。避免在只有索引而缺原始 JSON 的狀態下重建。
- serve.py 使用 Python 標準函式庫，預設從 8777 開始尋找空閒埠。可在命令列執行 python launch.py 8888 指定起始埠。
- index.html、app.js、style.css 提供主介面。files.html 為整合資料頁，knowledge.html 保留舊連結。
- core.js、components.js 和 visual.js 共用於主畫面和 export-template.html 的單檔匯出。Markdown 使用本地 Marked，圖示取自 Lucide，放在 icons.js，用到時才載入；單檔匯出只內嵌用到的圖示。授權見 LICENSES.md。
- settings.json 儲存外觀、顯示名稱、星號與本機分類，project-names.json 儲存備份專案與 GPT 別名，imported.json 記錄已處理的 ZIP。

## Windows 重新建置

在 Windows 的 _viewer 資料夾中執行以下命令。執行成品無須另裝 Python。

    python -m pip install pyinstaller
    python build-exe.py

產出 dist/Coco Reader.exe。原始碼或介面修改後須重新打包，使用 Python 版則可直接重啟。

## 產生乾淨的分享包

    python make-share-zip.py

只包含兩份使用說明及 dist 內新建的執行檔。缺少該執行檔時會停止。請勿直接壓縮已使用過的資料夾分享，因為裡面可能有對話與附件。

## 渲染方式

components.js 先辨識對話中的宣告式版面，將允許的元件、顏色、尺寸與樣板輸出成內嵌版面，其他文字由 Marked 處理。支援基本資料、欄位存取、比較、四則運算和條件式，不支援執行任意函式。內含 Lucide 圖示，授權見 LICENSES.md。

---

# Claude Code對話檢視器

於2026/8/29新增：`claude-code-archive-viewer-v4.html`檔案。

## 功能
檢視Claude Code的對話紀錄。

## 使用方式：
1. 下載該檔案並雙擊開啟
2. 選擇Claude code的`~/.claude/project`資料夾，或是將該資料內的對話紀錄複製到其他地方備份，並選擇該備份資料夾
3. 開始瀏覽你的Claude code對話紀錄！

## 為什麼多做了這個檔案？
因為退訂Claude後，桌面版Claude Code直接不給進，連對話紀錄都沒辦法看。

本檢視器由ChatGPT製作，感謝ChatGPT👍

## 為什麼不跟Coco Reader合併就好？
因為我的對話紀錄不多，而且瀏覽器打開直接用還是比較方便。
