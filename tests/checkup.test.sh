#!/usr/bin/env bash
# checkup.test.sh — Playground「規則檔健檢」的判斷邏輯測試（playground/checkup.js，純函式）。
# 規格：.claude/PRPs/rules-checkup.md 的驗收情境 A1–A12。
set -uo pipefail
export PATH="/usr/bin:/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "▸ 略過 checkup 測試（環境沒有 node）"
  exit 0
fi

node --input-type=module - "$ROOT" <<'JS'
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
const root = process.argv[2];
const { runCheckup, buildDeepPrompt } = await import(pathToFileURL(join(root, "playground/checkup.js")).href);

let pass = 0;
let fail = 0;
const check = (name, ok) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.error(`  ✗ ${name}`); }
};
const lines = (hits) => hits.map((x) => x.line);

console.log("▸ 空泛用語");
{
  const r = runCheckup("# 規則\n\n- 寫乾淨易讀的程式碼。\n- Always follow best practices.\n");
  check("A1 中文「寫乾淨易讀」命中第 3 行", lines(r.vague).includes(3));
  check("A1 英文 best practices 命中第 4 行", lines(r.vague).includes(4));
  check("命中項目帶原文", r.vague.find((x) => x.line === 3)?.text === "- 寫乾淨易讀的程式碼。");
}
{
  const r = runCheckup("- 測試用 `npm test --properly`。\n- 不要寫「盡量」這種詞。\n");
  check("A2 反引號與「」內的字不算", r.vague.length === 0);
}
{
  const r = runCheckup("```\n盡量 properly\n```\n");
  check("程式碼區塊內的空泛詞不算", r.vague.length === 0);
}
{
  const r = runCheckup("- Write readable tests.\n- Use already-cleaned data.\n");
  check("英文整詞比對：readable 命中、cleaned 不算 clean code", lines(r.vague).join() === "1");
}

console.log("▸ 強調詞稀釋");
{
  const r = runCheckup("說明\n```\nIMPORTANT: MUST NEVER ALWAYS\n```\n- 一定要跑測試\n");
  check("A3 程式碼區塊內的強調詞不計入", r.emphasis.count === 1);
}
{
  const r = runCheckup("- IMPORTANT: 用 npm\n- 一定要跑測試\n- 務必寫理由\n");
  check("A4 3 個強調詞會提示", r.emphasis.flagged && r.emphasis.count === 3);
  check("A4 列出 3 處", lines(r.emphasis.hits).join() === "1,2,3");
}
{
  const r = runCheckup("- IMPORTANT: 用 npm\n- 一定要跑測試\n- must 小寫不算\n- 用絕對路徑\n");
  check("A5 只有 2 個不提示（小寫 must、絕對路徑不算）", !r.emphasis.flagged && r.emphasis.count === 2);
}

console.log("▸ 可改成 hook 的候選");
{
  const r = runCheckup("- commit 前一定要跑 `npm test`。\n- 回答用繁體中文。\n");
  check("A6 commit 前一定要跑測試命中", lines(r.hook).join() === "1");
}
{
  const r = runCheckup("- ALWAYS run tests before pushing.\n");
  check("英文 ALWAYS run tests 命中", r.hook.length === 1);
}

console.log("▸ 可能沒寫理由");
{
  const r = runCheckup("- 不要用 `git add -A`，因為會帶進 .env。\n");
  check("A7 有「因為」就不命中", r.noReason.length === 0);
}
{
  const r = runCheckup("- 套件管理用 npm。\n");
  check("A8 沒理由詞命中", lines(r.noReason).join() === "1");
}
{
  const r = runCheckup("- 不要 force push\n  否則會蓋掉別人的 commit\n1. 用 pnpm\n");
  check("續行裡的理由算數；編號清單也檢查", lines(r.noReason).join() === "3");
}
{
  const r = runCheckup("```\n- 套件管理用 npm。\n```\n");
  check("程式碼區塊內的清單不檢查", r.noReason.length === 0);
}

console.log("▸ 重複");
{
  const r = runCheckup("- 用繁體中文回答\n\n-   用繁體中文回答 \n");
  check("A9 重複列出兩個行號", r.duplicates.length === 1 && r.duplicates[0].lines.join() === "1,3");
}
{
  const r = runCheckup("---\nA\n---\n");
  check("分隔線這類符號行不算重複", r.duplicates.length === 0);
}

console.log("▸ 過長段落");
{
  const body = (n) => Array.from({ length: n }, (_, i) => `第 ${i + 1} 行`).join("\n");
  const r41 = runCheckup(`## 長段落\n${body(41)}\n## 下一段\n短\n`);
  check("A10 41 行命中", r41.longSections.length === 1 && r41.longSections[0].line === 1 && r41.longSections[0].bodyLines === 41);
  const r40 = runCheckup(`## 剛好\n${body(40)}\n`);
  check("A10 40 行不命中", r40.longSections.length === 0);
  const rDup = runCheckup("## 長段落\n" + body(41));
  check("長段落的「第 N 行」不被當成重複", rDup.duplicates.length === 0);
}

console.log("▸ 真實規則檔常見寫法不誤報");
{
  const r = runCheckup("- `npm test`：跑全部測試\n- `src/api/`：API 路由\n- [架構說明](docs/arch.md)\n- docs/arch.md：架構說明\n");
  check("指令速查、路徑說明、純連結不報「可能沒寫理由」", r.noReason.length === 0);
}
{
  const r = runCheckup("---\npaths:\n  - \"**/*.ts\"\nincidents:\n  - \"一定要 MUST\"\n---\n\n# 規則\n");
  check("YAML frontmatter 不進規則檢查", r.noReason.length === 0 && r.emphasis.count === 0);
}
{
  const r = runCheckup("| a | b |\n|---|---|\n| c | d |\n|---|---|\n```\n}\n```\n```\n}\n```\n");
  check("表格分隔線、程式碼區塊內的行不算重複", r.duplicates.length === 0);
}
{
  const r = runCheckup("## 測試\n- Foo bar\n## 測試\n* foo BAR\n");
  check("標題重複、清單符號與大小寫正規化後重複", r.duplicates.length === 2);
}
{
  const r = runCheckup("- 一定要用繁體中文\n- `npm test`：跑全部測試\n```\ncommit 前一定要跑 `npm test`\n```\n");
  check("hook：只有強調詞、只有指令、程式碼區塊內都不命中", r.hook.length === 0);
}
{
  const r = runCheckup("- 設定 `CRITICAL_TIMEOUT` 與 `MUST_VERIFY`\n- IMPORTANT: MUST 用 npm\n- 絕對不要 force push\n- 用絕對路徑\n");
  check("強調詞：反引號內不算、同行兩個算 2 處、「絕對不」算、「絕對路徑」不算", r.emphasis.count === 3);
}
{
  const r = runCheckup("- 寫乾淨易讀的程式碼\n");
  check("同行多個空泛詞只列一筆，matched 列出命中詞", r.vague.length === 1 && r.vague[0].matched.join() === "乾淨,易讀");
}
{
  const r = runCheckup("- 套件管理用 npm\r\n- 套件管理用 npm\r\n");
  check("CRLF：行號與重複判斷正常、原文不帶 \\r", r.duplicates.length === 1 && !r.noReason[0].text.endsWith("\r"));
}
{
  const body = Array.from({ length: 35 }, (_, i) => `第 ${i + 1} 行\n`).join("\n");
  const r = runCheckup(`## 有空行\n${body}`);
  check("段落長度不計空行（35 行文字＋空行不命中）", r.longSections.length === 0);
  const withCode = "## 含程式碼\n```\n" + Array.from({ length: 41 }, () => "x").join("\n") + "\n## 註解\n```\n";
  const rc = runCheckup(withCode);
  check("程式碼區塊內的 ## 不算標題；程式碼行算進段落長度", rc.longSections.length === 1 && rc.longSections[0].title === "## 含程式碼");
}

{
  const r = runCheckup("## 不要直接改 main\n\n**為什麼：** 曾經蓋掉別人的 commit。\n\n- 開分支再改\n- 合併走 PR\n\n## 其他\n\n- 用 npm\n");
  check("段落裡有寫理由，底下的清單項目不算沒理由；別的段落照查", lines(r.noReason).join() === "10");
}
{
  const r = runCheckup("- [ ] Code is readable\n- [x] Tests pass\n");
  check("勾選清單不檢查理由", r.noReason.length === 0);
}
{
  const r = runCheckup("## Immutability\nRationale: prevents hidden side effects.\n- Never mutate objects\n");
  check("英文 Rationale 算理由", r.noReason.length === 0);
}
{
  const r = runCheckup("## A\n**怎麼做：**\n- x 甲\n## B\n**怎麼做：**\n- y 乙\n");
  check("粗體小標（**怎麼做：**）不算重複", r.duplicates.length === 0);
}

console.log("▸ 審查修正（agyrev 第 4 段）");
{
  const r = runCheckup("- An important note about `config.json`\n- Run lint before pushing\n");
  check("hook：小寫 important 不觸發；before（不分大小寫）照常觸發", lines(r.hook).join() === "2");
}
{
  const r = runCheckup("## 為什麼要用 npm\n\n- 用 npm\n");
  check("標題裡的理由詞不豁免整段清單", lines(r.noReason).join() === "3");
}
{
  const r = runCheckup("---\n\n# 標題\n\n- 一定要用 npm\n- 務必寫理由\n- IMPORTANT x\n\n---\n");
  check("開頭的 --- 若不是 YAML（沒有 key: 行或有標題），不當成 frontmatter", r.emphasis.count === 3);
}
{
  const r = runCheckup("````markdown\n```\n盡量\n```\n盡量\n````\n- 盡量寫測試\n");
  check("四個反引號的 fence 包三個反引號時，內層不提前結束", lines(r.vague).join() === "7");
}
{
  const r = runCheckup("- `any`：禁止使用\n- CI/CD：所有 PR 必須通過檢查\n- `npm test`：跑測試\n");
  check("冒號後有禁令詞的項目不當速查略過", lines(r.noReason).join() === "1,2");
}

console.log("▸ 給畫面用的欄位");
{
  const r = runCheckup("- 寫乾淨的程式碼\n- 寫乾淨的程式碼\n- IMPORTANT a\n- IMPORTANT b\n- IMPORTANT c\n");
  check("stats.chars", r.stats.chars === "- 寫乾淨的程式碼\n- 寫乾淨的程式碼\n- IMPORTANT a\n- IMPORTANT b\n- IMPORTANT c\n".length);
  check("stats.flaggedLines 是不重複行數（同一行多項只算一次）", r.stats.flaggedLines === 5);
  check("duplicates[].text", r.duplicates[0].text === "- 寫乾淨的程式碼");
}
{
  const r = runCheckup("- IMPORTANT 用 npm，因為 lockfile 是 npm 的\n");
  check("強調詞未達提示門檻時，不算進 flaggedLines", r.stats.flaggedLines === 0 && !r.emphasis.flagged);
}

console.log("▸ 空白輸入與規模");
{
  const r = runCheckup("   \n\n");
  check("A11 空白輸入標記 empty、不拋錯", r.empty === true && r.vague.length === 0);
}
{
  const text = readFileSync(join(root, "rules/writing/lean-instructions.md"), "utf8");
  let r;
  try { r = runCheckup(text); } catch (e) { r = null; }
  const nonEmpty = text.split("\n").filter((l) => l.trim()).length;
  check("A12 真實守則檔不拋錯", r !== null);
  check("A12 行數＝非空行數", r && r.stats.lines === nonEmpty);
  check("A12 估計 token 介於字元數的 1/4 與字元數之間", r && r.stats.tokens > text.length / 4 && r.stats.tokens <= text.length);
}
{
  const r = runCheckup("中文ab");
  check("token 估計：CJK 每字 1、其他每 4 字 1（無條件進位）", r.stats.tokens === 3);
}

console.log("▸ 深度健檢 prompt");
{
  const p = buildDeepPrompt("- 寫乾淨的程式碼");
  check("prompt 含使用者全文", p.includes("- 寫乾淨的程式碼"));
  check("prompt 含判斷句", p.includes("拿掉這一行"));
  check("prompt 限定四種結論", ["保留", "改寫", "建議刪除", "待你確認"].every((w) => p.includes(w)));
  check("prompt 要求零例外的事改 hook 並說明時機", p.includes("hook") && p.includes("時機"));
  check("prompt 要求表格輸出四欄", ["行號", "原文", "結論", "理由"].every((w) => p.includes(w)) && p.includes("表格"));
}

console.log(`\n${pass} 通過，${fail} 失敗`);
process.exit(fail ? 1 : 0);
JS
