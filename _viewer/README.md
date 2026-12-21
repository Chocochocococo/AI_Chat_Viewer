# AI 備份檢視器 v1.4.3 技術說明

使用方式、升級與預覽限制請先讀上層的「使用說明.html」或「使用說明.md」。

本版保留 v1.1 本機伺服器與資料目錄，新增單檔 ChatGPT conversations.json 辨識、視覺化資料、閱讀設定、分支路徑及整合資料頁。v1.2 可直接沿用既有索引，更早版本請先閱讀升級說明。只複製新版前端至舊版 exe 旁邊不會更新 exe 內建的資源。

## v1.4.3 維護筆記

- settings.json 的 titles 以平台與對話 ID 組合成鍵，僅在顯示及匯出時套用。請勿提交個人設定、索引或備份。
- AI-Viewer.svg 為向量圖示，AI-Viewer.ico 含 16、24、32、48、64、128、256 像素，build-exe.py 以它作為 Windows 程式圖示。
- claude_items.py 從對話和 Claude Code 整理檔案。若僅有專案或成品，索引會帶 library_only 標記。

## v1.4.2 維護筆記

- gemini_build.gallery_index 以本機附件與對話節點建立 data/gemini-files.json。v1.4.1 可直接建立檔案庫，不用重建整份對話。
- 在標準 Takeout 活動目錄或解壓的 Gemini Apps 目錄中，額外取得符合 Takeout 檔名與格式的圖片和文字檔。沒有明確來源的檔案只列在檔案庫，保留原始檔名供下載。同名同大小的跨批次檔案依內容去重。
- core.js 計算標題的概略寬度，style.css 依閱讀區可用空間調整字級。components.js 以受限的求值器處理 split、slice 和成員搜尋。

## v1.4.1 維護筆記

- Gemini 可從原始 ZIP、活動 JSON 或解壓後的 Takeout 目錄匯入。單檔模式依內容指紋判定變動。若同筆問答有多份來源，合併可用的附件。
- 只讀取活動檔明確列出且在同一目錄的圖片和文字附件，匯入時使用產生的檔名。獨立放在主目錄的 JSON 不會帶入其他檔案。
- 原有 Gemini 索引會在完整來源可用時重新建立一次。活動事件以對話連結、時間與問答內容分組，排除評分等非對話活動。
- components.js 新增中文物件欄位、變數及可選串連的方括號索引。視覺化元件的資料仍由限制運算範圍的解析器處理。

## v1.4.0 維護筆記

- 無資料時 importer.auto_import 建立空白索引，讓使用者先閱讀備份教學。收到可識別的 ZIP 後重建。首頁與側欄寬度由 app.js 管理，sidebarWidth 寫入 settings.json。
- gemini_build.py 讀取 Takeout 的 Gemini 活動 JSON 和部分 HTML。以對話識別碼或官方對話網址分組，沒有識別碼的問答逐筆獨立。不展開其他服務的檔案。
- 新增來源時請同步更新 build_all、build-exe 和 make-share-zip。請用空白資料夾測試，再測已有索引的升級與混合匯入。

## v1.3.4 維護筆記

- components.js 可讀取 Chart 的 content 物件和 JSON 字串。visual.js 在不截斷資料的前提下採用 yAxisMin 和 yAxisMax。
- 試算卡片支援 Number、String、單參數格式化函式、物件展開，以及 map 和 reduce 的運算式回呼。讀取器限制迭代次數、運算深度與字串長度。無法辨識時可展開檢查原文。
- 只使用原始碼也能啟動。在主目錄執行 `python _viewer/launch.py`，或在 Windows 雙擊 `_viewer/啟動檢視器.cmd`。請將備份放在主目錄，切勿提交個人資料。

## v1.3.3 維護筆記

- 請從 launch.py 啟動。build_all.py 先在 _viewer 內建立暫存索引，通過檢查再替換 data。單獨執行 build.py 或 claude_build.py 會跳過此保護。暫存索引需要額外磁碟空間。
- 本版 Windows 執行檔沿用 fix-4 的 PyInstaller 啟動程式和 Python 3.14 執行環境，更新應用模組與前端資源。Windows 原生重建時，請連同上層的使用說明.html 一起保留。
- 全文搜尋保留每段前兩個摘要，命中結果依清單選定的排序方式排列。PNG 預覽和下載使用各自的分段索引，繪製時保留原先的圖層順序。

## 專案結構

- launch.py、paths.py、importer.py 負責啟動、識別來源和解壓縮。每批原始對話放在 export/_imports，圖片和附件通常放在 export。請保留原始 ZIP，作為重建索引的來源。
- build.py 處理 ChatGPT 的分片或單一 JSON。視覺化欄位存放在節點的 visuals，依名稱找到的檔案內容放在 refs。只讀取匯出內容，不會執行備份內的 Python 或 shell。
- claude_build.py 處理 Claude 的 chat_messages、部分工具內容與 projects 資料夾。缺少目前節點時，依時間與順序推定分支。沒有實體附件時只能使用匯出檔中的純文字。
- build_all.py 合併多個來源。_viewer/data 下有 index.json、conv、ft、files.json、groups.json 及可能的 knowledge.json、kdoc。原始附件仍從 export 讀取。避免在只有索引而缺原始 JSON 的狀態下重建。
- serve.py 使用 Python 標準函式庫，預設從 8777 開始尋找空閒埠。可在命令列執行 python launch.py 8888 指定起始埠。
- index.html、app.js、style.css 提供主介面。files.html 為整合資料頁，knowledge.html 保留舊連結。
- core.js、components.js 和 visual.js 共用於主畫面和 export-template.html 的單檔匯出。Markdown 使用本地 Marked，圖示取自 Lucide，放在 icons.js，用到時才載入；單檔匯出只內嵌用到的圖示。授權見 LICENSES.md。
- settings.json 儲存外觀與顯示名稱，project-names.json 儲存專案名稱，imported.json 記錄已處理的 ZIP。

## Windows 重新建置

在 Windows 的 _viewer 資料夾中執行以下命令。執行成品無須另裝 Python。

    python -m pip install pyinstaller
    python build-exe.py

產出 dist/AI備份檢視器.exe。原始碼或介面修改後須重新打包，使用 Python 版則可直接重啟。

## 產生乾淨的分享包

    python make-share-zip.py

使用程式檔白名單，若 dist 內有建好的 exe 會一併加入。請勿直接壓縮已使用過的資料夾分享，因為裡面可能有對話與附件。

components.js 先辨識對話中的宣告式版面，將允許的元件、顏色、尺寸與樣板輸出成內嵌版面，其他文字由 Marked 處理。支援基本資料、欄位存取、比較、四則運算和條件式，不支援執行任意函式。內含 Lucide 圖示，授權見 LICENSES.md。

v1.2.2 支援部分宣告式互動。狀態在每段回應內獨立保存。使用白名單處理算式與設定值，不執行輸入的 JavaScript。GET /_viewer/api/storage 僅回傳檔案大小統計。瀏覽器回應均送出 private, no-store。

v1.3.0 在 core.js 共用正文擷取和複製。app.js 依目前分支的畫面順序編號，使用 Canvas 排版長圖，超長輸出採用 CompressionStream 串流 PNG。個人星號狀態以服務和對話 ID 作為鍵，保存在 settings.json 的 stars 欄位。

v1.3.1 在 app.js 使用選取的回覆建立離屏排版，以 DOM Range 取得行內文字位置，再用 Canvas 畫出背景、文字、圖示和原生圖表。依設定將圖文按順序合併成一張圖，不讀取獨立預覽框內容。複製鍵由 core.js 放在正文後方，單檔 HTML 也會套用。

v1.3.2 使用 components.js 處理未解析的標記，共用 ui-fallback 摺疊框。正文提取與視覺化快照都會排除該框。
