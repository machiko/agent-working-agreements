// checkup-compare.js — 「改完再檢一次」：比較舊版與 AI 改好的新版，並產生對照圖上的文字。
// 純函式、不碰 DOM。對照圖只放數字，不放任何原文、段落標題或行號。
import { normalize, runCheckup } from "./checkup.js";
import { DEFAULT_LANG, t } from "./i18n.js";

export const SITE_URL = "https://machiko.github.io/agent-working-agreements/";

/** 對照表的每一列：key 固定，標籤一律用 key 從字典取（row.<key>），不從外部資料取 */
const ROWS = Object.freeze([
  { key: "lines", pick: (r) => r.stats.lines },
  { key: "vague", pick: (r) => r.vague.length },
  { key: "emphasis", pick: (r) => r.emphasis.count },
  { key: "hook", pick: (r) => r.hook.length },
  { key: "noReason", pick: (r) => r.noReason.length },
  { key: "duplicates", pick: (r) => r.duplicates.length },
  { key: "topShare", pick: (r) => (r.sections[0] ? Math.round(r.sections[0].share * 100) : null), percent: true },
]);
const LABELS = Object.freeze(Object.fromEntries(ROWS.map((row) => [row.key, row])));

/** 逐行列出「新版命中的問題」的類別；強調詞只比總處數，不列逐行 */
const ISSUE_CATEGORIES = Object.freeze([
  { category: "vague", hits: (r) => r.vague },
  { category: "hook", hits: (r) => r.hook },
  { category: "noReason", hits: (r) => r.noReason },
  // 重複以「新版最後出現的那一行」為行號，通常就是多出來的那一份
  { category: "duplicates", hits: (r) => r.duplicates.map((d) => ({ line: d.lines[d.lines.length - 1], text: d.text })) },
]);

const percentChange = (before, after) => (before ? Math.round(((after - before) / before) * 100) : 0);

/**
 * 新版某類別命中、但舊版同類別沒有同一句（正規化後比對）的問題。
 * AI 只改幾個字也會對不上，所以畫面上稱為「新增或改寫後仍命中」，不宣稱都是新引入的。
 */
function findNewIssues(before, after, lang) {
  return ISSUE_CATEGORIES.flatMap(({ category, hits }) => {
    const label = t(lang, `row.${category}`);
    const seen = new Set(hits(before).map((x) => normalize(x.text)));
    return hits(after)
      .filter((x) => !seen.has(normalize(x.text)))
      .map((x) => ({ category, label, line: x.line, text: x.text.trim() }));
  });
}

/**
 * @param {string} beforeText 原本的規則檔
 * @param {string} afterText AI 改好的新版
 * @param {string} [lang] 列名稱與問題類別的語言
 */
export function compareCheckups(beforeText, afterText, lang = DEFAULT_LANG) {
  const before = runCheckup(beforeText, lang);
  const after = runCheckup(afterText, lang);
  const tokens = { before: before.stats.tokens, after: after.stats.tokens };
  return {
    tokens: { ...tokens, delta: tokens.after - tokens.before, pct: percentChange(tokens.before, tokens.after) },
    rows: ROWS.map(({ key, pick, percent }) => ({ key, label: t(lang, `row.${key}`), before: pick(before), after: pick(after), percent: Boolean(percent) })),
    newIssues: findNewIssues(before, after, lang),
  };
}

const finite = (v) => (typeof v === "number" && Number.isFinite(v) ? v : null);
const formatNumber = (v) => (v === null ? "—" : v.toLocaleString("en-US"));
export const formatPct = (pct) => (pct > 0 ? `+${pct}%` : pct < 0 ? `−${Math.abs(pct)}%` : "0%");

/**
 * 對照圖上的文字。只讀數字欄位、標籤只從內建表取，傳進來的其他欄位（例如原文）一律不碰。
 * @param {{ tokens: { before: number, after: number, pct: number }, rows: Array<{ key: string, before: number|null, after: number|null }> }} compare
 * @param {string} [lang] 對照圖的語言
 */
export function buildReport(compare, lang = DEFAULT_LANG) {
  const before = finite(compare.tokens?.before);
  const after = finite(compare.tokens?.after);
  const pct = finite(compare.tokens?.pct) ?? 0;
  const slimmer = before !== null && after !== null && after < before;
  const rows = (compare.rows || [])
    // 只認內建表自己的鍵，toString 這類原型鏈上的名字不算
    .filter((row) => Object.hasOwn(LABELS, row.key))
    .map((row) => {
      const { key, percent } = LABELS[row.key];
      const label = t(lang, `row.${key}`);
      const show = (v) => (finite(v) === null ? "—" : percent ? `${v}%` : formatNumber(v));
      return { label, before: show(row.before), after: show(row.after) };
    });
  return {
    title: t(lang, slimmer ? "report.titleSlim" : "report.titleCompare"),
    tokensLine: `${formatNumber(before)} → ${formatNumber(after)} tokens`,
    pctText: formatPct(pct),
    rows,
    subtitle: t(lang, "report.subtitle"),
    footer: t(lang, "report.footer", { url: SITE_URL }),
    url: SITE_URL,
  };
}
