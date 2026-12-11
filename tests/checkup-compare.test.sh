#!/usr/bin/env bash
# checkup-compare.test.sh — 規則檔健檢的範例檔、前後對照與對照圖文字（純函式）。
# 規格：.claude/PRPs/checkup-only.md 的 PR 2 驗收情境 D4、D6–D8。
set -uo pipefail
export PATH="/usr/bin:/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "▸ 略過 checkup-compare 測試（環境沒有 node）"
  exit 0
fi

node --input-type=module - "$ROOT" <<'JS'
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const load = (rel) => import(pathToFileURL(join(root, rel)).href);
const { runCheckup } = await load("playground/checkup.js");
const { SAMPLE_RULES } = await load("playground/checkup-sample.js");
const { compareCheckups, buildReport, SITE_URL } = await load("playground/checkup-compare.js");

let pass = 0;
let fail = 0;
const check = (name, ok) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.error(`  ✗ ${name}`); }
};

console.log("▸ D4 範例檔");
{
  const r = runCheckup(SAMPLE_RULES);
  check("太籠統至少一筆", r.vague.length >= 1);
  check("強調詞超過門檻", r.emphasis.flagged === true);
  check("hook 同時有 commit-msg 與 pre-commit", ["commit-msg", "pre-commit"].every((k) => r.hook.some((x) => x.kind === k)));
  check("可能沒寫理由至少一筆", r.noReason.length >= 1);
  check("重複至少一組", r.duplicates.length >= 1);
  check("最大段標佔比高", r.sections[0]?.heavy === true);
  check("非空行數 ≤ 25", r.stats.lines <= 25);
}

const big = (n) => `## 大段\n這一段是很長的背景說明，${"用來把段落撐到超過一百五十個 token 的內容，".repeat(n)}\n`;
const base = `# 規則\n\n- 寫乾淨的程式碼\n- 套件一律用 pnpm\n\n${big(8)}`;

console.log("▸ D6 前後對照");
{
  const after = "# 規則\n\n- 套件一律用 pnpm，因為 lockfile 是 pnpm 的\n";
  const c = compareCheckups(base, after);
  check("tokens 減少：delta 為負、百分比為負", c.tokens.after < c.tokens.before && c.tokens.delta < 0 && c.tokens.pct < 0);
  check("百分比是四捨五入的整數", Number.isInteger(c.tokens.pct));
  const vague = c.rows.find((x) => x.key === "vague");
  check("太籠統 1 → 0", vague.before === 1 && vague.after === 0);
  check("對照列包含行數、各項命中與最大段佔比", ["lines", "vague", "emphasis", "hook", "noReason", "duplicates", "topShare"].every((k) => c.rows.some((x) => x.key === k)));
}
{
  const after = base.replace("- 套件一律用 pnpm", "- 套件一律用 pnpm，因為 lockfile 是 pnpm 的，換別的套件管理器會讓相依版本跟 CI 不一致");
  const c = compareCheckups(base, after);
  check("D6b tokens 變多：百分比為正", c.tokens.pct > 0);
  check("D6b 對照圖標題不寫「瘦身」", !buildReport(c).title.includes("瘦身"));
  check("D6b 對照圖百分比以 + 開頭", buildReport(c).pctText.startsWith("+"));
  check("tokens 減少時標題寫「瘦身」", buildReport(compareCheckups(base, "- 套件一律用 pnpm，因為 lockfile 是 pnpm 的\n")).title.includes("瘦身"));
}
{
  const c = compareCheckups(base, base);
  check("D6c 兩邊相同：差值 0、0%", c.tokens.delta === 0 && c.tokens.pct === 0);
  check("D6c 新版命中的問題為空", c.newIssues.length === 0);
  const zero = compareCheckups("", "- 寫測試\n");
  check("D6c 舊版 0 tokens 時百分比為 0、不是 Infinity 或 NaN", zero.tokens.pct === 0 && buildReport(zero).pctText === "0%");
}
{
  const c = compareCheckups("- 寫乾淨的程式碼\n", "- 寫測試\n");
  const top = c.rows.find((x) => x.key === "topShare");
  check("D6d 沒有標題時最大段佔比是 null、不拋錯", top.before === null && top.after === null);
  const oneSide = compareCheckups("## 段落\n內容\n", "- 寫測試\n");
  const topOne = oneSide.rows.find((x) => x.key === "topShare");
  check("D6d 只有一邊有標題：有的那邊是數字、沒有的是 null", topOne.before === 100 && topOne.after === null);
  const reportRow = buildReport(oneSide).rows.find((x) => x.label === "最大段佔比");
  check("D6d 對照圖把 null 顯示成「—」", reportRow.before === "100%" && reportRow.after === "—");
}

console.log("▸ D7 新版命中的問題");
{
  const before = "- 用繁體中文回答\n- 寫乾淨的程式碼\n";
  const after = "- 用繁體中文回答\n- 寫乾淨的程式碼\n- 盡量寫測試\n- 用繁體中文回答\n";
  const c = compareCheckups(before, after);
  const keys = c.newIssues.map((x) => `${x.category}:${x.text}`);
  check("新加的籠統句列在太籠統", keys.includes("vague:- 盡量寫測試"));
  check("多複製一句舊版就有的話，列在重複", keys.includes("duplicates:- 用繁體中文回答"));
  check("舊版同類別就有的不列", !keys.includes("vague:- 寫乾淨的程式碼"));
  check("每筆帶新版行號與類別名稱", c.newIssues.every((x) => Number.isInteger(x.line) && typeof x.label === "string"));
  check("強調詞不列逐行", c.newIssues.every((x) => x.category !== "emphasis"));
}

console.log("▸ D8 對照圖不含原文");
{
  const before = `# 規則\n\n- SECRET-MARKER-123 一定要先跑 \`npm test\`\n\n## 某客戶專案\n${"說明".repeat(120)}\n`;
  const after = "# 規則\n\n- commit 前一定要跑 `npm test`\n";
  const c = compareCheckups(before, after);
  const r = buildReport(c);
  const all = JSON.stringify(r);
  check("不含原文的 marker", !all.includes("SECRET-MARKER-123"));
  check("不含段落標題", !all.includes("某客戶專案"));
  check("不含原文裡的指令", !all.includes("npm test"));
  check("不含 L 開頭的行號", !/\bL\d+/.test(all));
  check("含前後 tokens 數字", all.includes(c.tokens.before.toLocaleString("en-US")) && all.includes(c.tokens.after.toLocaleString("en-US")));
  check("含網站網址", all.includes(SITE_URL) && SITE_URL.startsWith("https://"));
  check("buildReport 只接受數字：傳入原文欄位也不會被印出", !JSON.stringify(buildReport({ ...c, beforeText: "SECRET-MARKER-123" })).includes("SECRET"));
  const proto = buildReport({ ...c, rows: [{ key: "toString", before: 1, after: 2 }, { key: "constructor", before: 1, after: 2 }] });
  check("原型鏈上的鍵名（toString、constructor）不會變成對照圖的列", proto.rows.length === 0);
  const textual = buildReport({ ...c, rows: [{ key: "vague", before: "SECRET-MARKER-123", after: 1 }] });
  check("列的值不是數字時顯示「—」，不印出內容", textual.rows[0].before === "—" && !JSON.stringify(textual).includes("SECRET"));
}

console.log(`\n${pass} 通過，${fail} 失敗`);
process.exit(fail ? 1 : 0);
JS
