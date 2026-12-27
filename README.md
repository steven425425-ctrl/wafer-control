# Wafer Control 記錄系統（GitHub Pages + Supabase）

所有人透過 GitHub Pages 網址開啟即可使用，資料即時儲存於 Supabase 共用資料庫（約每 5 秒自動同步）。

## 規則
- **LOT ID 顯示條件**：狀態必須選取 **「使用中」**，且 **「使用機台」與「使用者」皆有選取** 才會顯示對應 LOT ID；不符合時一律顯示 `請選取狀態與使用機台`。
- **優先權**：該列獨立綁定 LOT ID（`專屬`）＞「wafer 名稱 ＋ 狀態」對照規則（`規則`）＞ `未設定對應 LOT ID`。
- **預設管理員密碼**：`admin123`（登入後請至「備份與密碼設定」修改）。

## Supabase 初始化（只需執行一次）
1. 開啟 Supabase 專案 → **SQL Editor** → **New query**。
2. 貼上 [`supabase/schema.sql`](./supabase/schema.sql) 全部內容並按 **Run**。
3. 確認沒有錯誤後，重新整理網站即可看到「已連線至共用資料」。

## 安全說明
- `config.js` 中只放 Supabase `url` 與公開用 `publishable key`，**請勿放入 `service_role` / `secret` 金鑰**。
- 資料庫已啟用 Row Level Security：一般訪客僅能透過 `set_selection` 修改狀態／機台／使用者／備註；後台設定一律經由資料庫驗證管理員密碼。
