#!/usr/bin/env bash
# checkup-i18n.test.sh — 規則檔健檢的多語系：語言判斷、字典一致、英文產出不夾中文、英文範例檔。
# 規格：.claude/PRPs/checkup-i18n.md 的驗收情境 E4、E5、E6、E10。
set -uo pipefail
export PATH="/usr/bin:/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "▸ 略過 checkup-i18n 測試（環境沒有 node）"
  exit 0
fi

node --input-type=module - "$ROOT" <<'JS'
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { readFileSync } from "node:fs";
const root = process.argv[2];
const load = (rel) => import(pathToFileURL(join(root, rel)).href);
const { resolveLang, t, DEFAULT_LANG, browserLanguages } = await load("playground/i18n.js");
const { STRINGS_ZH } = await load("playground/strings-zh.js");
const { STRINGS_EN } = await load("playground/strings-en.js");
const { runCheckup, buildDeepPrompt } = await load("playground/checkup.js");
const { compareCheckups, buildReport } = await load("playground/checkup-compare.js");
const { SAMPLE_RULES_EN } = await load("playground/checkup-sample.js");

let pass = 0;
let fail = 0;
const check = (name, ok) => {
  if (ok) { pass += 1; console.log(`  ✓ ${name}`); }
  else { fail += 1; console.error(`  ✗ ${name}`); }
};
const HAN = /\p{Script=Han}/u;

console.log("▸ E10 語言判斷");
check("?lang=en → en", resolveLang("en", ["zh-TW"]) === "en");
check("?lang=zh-Hant → zh-Hant", resolveLang("zh-Hant", ["en-US"]) === "zh-Hant");
check("參數大小寫不拘", resolveLang("EN", ["zh-TW"]) === "en");
check("沒有參數、瀏覽器 en-US → en", resolveLang(null, ["en-US", "zh-TW"]) === "en");
check("沒有參數、瀏覽器 zh-TW → zh-Hant", resolveLang(null, ["zh-TW", "en"]) === "zh-Hant");
check("沒有參數、瀏覽器 ja → en", resolveLang("", ["ja"]) === "en");
check("未知參數 fr 退回瀏覽器語言", resolveLang("fr", ["zh-HK"]) === "zh-Hant" && resolveLang("fr", ["de"]) === "en");
check("瀏覽器語言清單空的 → 預設語言", resolveLang(null, []) === DEFAULT_LANG && DEFAULT_LANG === "zh-Hant");
check("languages 空、但有 navigator.language 時用它", resolveLang(null, browserLanguages({ languages: [], language: "en-GB" }))[0] === "e");
check("languages 與 language 都沒有 → 預設語言", resolveLang(null, browserLanguages({})) === DEFAULT_LANG);

console.log("▸ E5 字典一致");
{
  const zhKeys = Object.keys(STRINGS_ZH).sort();
  const enKeys = Object.keys(STRINGS_EN).sort();
  const missingEn = zhKeys.filter((k) => !Object.hasOwn(STRINGS_EN, k));
  const extraEn = enKeys.filter((k) => !Object.hasOwn(STRINGS_ZH, k));
  check(`中英字典的鍵完全相同（英文缺 ${missingEn.join(",") || "無"}；多 ${extraEn.join(",") || "無"}）`, !missingEn.length && !extraEn.length);
  const asList = (v) => (Array.isArray(v) ? v : [v]);
  const holes = (v) => asList(v).flatMap((s) => [...s.matchAll(/\{(\w+)\}/g)].map((m) => m[1])).sort().join(",");
  const badHoles = zhKeys.filter((k) => Object.hasOwn(STRINGS_EN, k) && holes(STRINGS_ZH[k]) !== holes(STRINGS_EN[k]));
  check(`佔位符兩邊一致（不一致：${badHoles.join(",") || "無"}）`, !badHoles.length);
  const empty = [...zhKeys.filter((k) => !asList(STRINGS_ZH[k]).length || asList(STRINGS_ZH[k]).some((s) => typeof s !== "string")), ...enKeys.filter((k) => !asList(STRINGS_EN[k]).length || asList(STRINGS_EN[k]).some((s) => typeof s !== "string"))];
  check("每個值都是字串（或字串陣列）且非空", !empty.length && [...Object.values(STRINGS_ZH), ...Object.values(STRINGS_EN)].every((v) => asList(v).join("").trim()));
  const hanInEn = enKeys.filter((k) => HAN.test(asList(STRINGS_EN[k]).join("")));
  check(`英文字典不含中文字（含中文：${hanInEn.join(",") || "無"}）`, !hanInEn.length);
  check("t() 代入佔位符", t("en", "summary.stats", { lines: 3, chars: "12", tokens: "4", flagged: 1 }).includes("3"));
  check("t() 代入的值含 $& 也照原樣放入", t("en", "hook.blocked", { code: "$& rm" }).includes("$& rm"));
  // index.html 用到的鍵都要在字典裡、而且是單一字串（拼錯鍵名只會在瀏覽器執行期才拋錯）
  const html = readFileSync(join(root, "playground/index.html"), "utf8");
  const htmlKeys = [...html.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)].map((m) => m[1]);
  const badHtmlKeys = htmlKeys.filter((k) => typeof STRINGS_ZH[k] !== "string" || typeof STRINGS_EN[k] !== "string");
  check(`index.html 的 data-i18n 鍵都在字典裡（有問題：${badHtmlKeys.join(",") || "無"}）`, htmlKeys.length >= 15 && !badHtmlKeys.length);
  check("對照表 tokens 列也走字典", typeof STRINGS_EN["row.tokens"] === "string" && /^[A-Z]/.test(STRINGS_EN["row.tokens"]));
  let threw = false;
  try { t("en", "no.such.key"); } catch { threw = true; }
  check("t() 找不到鍵時拋錯，不會默默顯示空白", threw);
}

console.log("▸ E6 英文產出不夾中文");
{
  // 規則內容是中文，但標題與反引號內是英數：產出的固定文字都該是英文
  const rules = [
    "# Rules",
    "",
    "## Workflow",
    "- 盡量寫測試",
    "- 寫乾淨易讀的程式碼，注意安全",
    "- commit 前一定要跑 `npm test`",
    "- 禁止在 commit 訊息加 `Co-Authored-By`",
    "- 不要執行 `git push --force`",
    "- 一定要先跑 `make check`",
    "- 不要直接改 `main`",
    "- 套件一律用 pnpm",
    "- 套件一律用 pnpm",
  ].join("\n");
  const r = runCheckup(rules, "en");
  check("英文改寫方向不含中文", r.vague.length > 0 && r.vague.every((x) => x.direction && !HAN.test(x.direction)));
  const kinds = new Set(r.hook.map((x) => x.kind));
  check("hook 範例涵蓋 pre-commit、commit-msg、block、claude-code", ["pre-commit", "commit-msg", "block", "claude-code"].every((k) => kinds.has(k)));
  check("英文 hook 範例與說明不含中文", r.hook.every((x) => !HAN.test(x.fix) && !HAN.test(x.fixNote || "")));
  check("英文重複建議不含中文", r.duplicates.length === 1 && !HAN.test(r.duplicates[0].fix));
  check("中文預設不變：重複建議仍是中文", runCheckup(rules).duplicates[0].fix.startsWith("保留第"));

  const prompt = buildDeepPrompt(rules, "en");
  const fixed = prompt.split(rules).join("");
  check("英文深度 prompt 的固定文字不含中文", !HAN.test(fixed));
  check("英文深度 prompt 有兩階段", /stage 1/i.test(prompt) && /stage 2/i.test(prompt));
  check("英文深度 prompt 有四種結論", ["Keep", "Rewrite", "Suggest removing", "Needs confirmation"].every((w) => prompt.includes(w)));
  check("英文深度 prompt 原文完整附在最後", prompt.includes(rules));

  const c = compareCheckups(rules, "- 套件一律用 pnpm\n", "en");
  check("英文對照列名稱不含中文", c.rows.every((x) => !HAN.test(x.label)));
  check("英文新版問題類別不含中文", compareCheckups(rules, `${rules}\n- 盡量寫文件\n`, "en").newIssues.every((x) => !HAN.test(x.label)));
  const report = buildReport(c, "en");
  check("英文對照圖文字不含中文", !HAN.test(JSON.stringify(report)));
  check("tokens 變少時英文標題是 slimmed down", report.title === "Rules file slimmed down");
  check("tokens 沒變少時英文標題是 checkup", buildReport(compareCheckups(rules, rules, "en"), "en").title === "Rules file checkup");
}

console.log("▸ E4 英文範例檔");
{
  const r = runCheckup(SAMPLE_RULES_EN, "en");
  check("範例本身是英文", !HAN.test(SAMPLE_RULES_EN));
  check("太籠統至少一筆", r.vague.length >= 1);
  check("強調詞超過門檻", r.emphasis.flagged === true);
  check("hook 同時有 commit-msg 與 pre-commit", ["commit-msg", "pre-commit"].every((k) => r.hook.some((x) => x.kind === k)));
  check("可能沒寫理由至少一筆", r.noReason.length >= 1);
  check("重複至少一組", r.duplicates.length >= 1);
  check("最大段標佔比高", r.sections[0]?.heavy === true);
  check("非空行數 ≤ 25", r.stats.lines <= 25);
}

console.log(`\n${pass} 通過，${fail} 失敗`);
process.exit(fail ? 1 : 0);
JS
