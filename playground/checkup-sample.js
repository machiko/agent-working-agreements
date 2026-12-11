// checkup-sample.js — 「用範例試試」載入的合成規則檔。
// 不是任何真實專案：內容自己編，讓每張檢查卡都至少命中一次，手邊沒有規則檔的人也看得到健檢能做什麼。

export const SAMPLE_RULES = `# 專案規則

## 回答方式
- 用繁體中文回答
- 盡量寫得簡潔
- IMPORTANT: 不確定的地方一定要先問

## 程式碼
- 寫乾淨易讀的程式碼，注意安全
- 套件一律用 pnpm
- 用繁體中文回答

## Git
- commit 前一定要跑 \`npm test\`
- 禁止在 commit 訊息加 \`Co-Authored-By\`
- 務必先開分支再改，NEVER 直接改 main

## 架構說明
這是一個線上預約系統。前台讓客人選服務、挑時段、填聯絡資料後送出預約；後台讓店家管理服務項目、營業時間與每位人員的班表。預約送出後寄確認信，前一天再寄提醒信。前台用 Next.js，後台用 Laravel，兩邊共用同一個 MySQL 資料庫，排程任務跑在 Laravel 的 queue worker 上，所有時間都以台北時區儲存與顯示。客人取消預約時，名額會立刻釋出給其他人，店家也會收到通知。
`;

// 英文範例：一樣是自己編的，每張檢查卡都至少命中一次
export const SAMPLE_RULES_EN = `# Project rules

## Answering
- Reply in English
- Try to keep answers short
- IMPORTANT: if anything is unclear, you MUST ask first

## Code
- Write clean code and be careful with security
- Use pnpm for all packages
- Reply in English

## Git
- ALWAYS run \`npm test\` before you commit
- NEVER add \`Co-Authored-By\` to commit messages
- Create a branch before any change; NEVER edit main directly

## Architecture
This is an online booking system. On the storefront, customers pick a service, choose a time slot, fill in their contact details, and submit a booking. In the back office, shop owners manage services, opening hours, and each staff member's shifts. After a booking is submitted, we send a confirmation email, and a reminder the day before. The storefront uses Next.js and the back office uses Laravel. Both share one MySQL database, scheduled jobs run on Laravel's queue worker, and all times are stored and shown in the Taipei time zone. When a customer cancels, the slot is released to others right away and the shop gets a notification.
`;
