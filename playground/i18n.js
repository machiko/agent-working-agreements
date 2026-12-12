// i18n.js — 規則檔健檢的語言判斷與字典查詢。純函式，不碰 DOM、不存任何東西。
// 語言只來自網址參數 ?lang= 或瀏覽器語言；不寫 localStorage、不用 cookie。
import { STRINGS_EN } from "./strings-en.js";
import { STRINGS_ZH } from "./strings-zh.js";

export const DEFAULT_LANG = "zh-Hant";
export const LANGS = Object.freeze(["zh-Hant", "en"]);
const DICTS = Object.freeze({ "zh-Hant": STRINGS_ZH, en: STRINGS_EN });

/** 把一個語言標籤對到支援的語言；對不上回傳 null */
function matchLang(tag) {
  const lower = String(tag || "").trim().toLowerCase();
  if (!lower) return null;
  if (lower === "zh" || lower.startsWith("zh-")) return "zh-Hant";
  if (lower === "en" || lower.startsWith("en-")) return "en";
  return null;
}

/**
 * 決定介面語言：網址參數優先；參數沒有或不認得，就看瀏覽器偏好的第一個語言（中文 → 中文，其他 → 英文）。
 * @param {string|null|undefined} param 網址的 ?lang= 值
 * @param {readonly string[]} languages navigator.languages
 * @returns {"zh-Hant"|"en"}
 */
export function resolveLang(param, languages) {
  const fromParam = matchLang(param);
  if (fromParam) return fromParam;
  const first = languages?.[0];
  if (!first) return DEFAULT_LANG;
  return matchLang(first) === "zh-Hant" ? "zh-Hant" : "en";
}

/**
 * 瀏覽器偏好的語言清單；少數 WebView 的 navigator.languages 是空的，改用 navigator.language。
 * @param {{ languages?: readonly string[], language?: string }} nav
 * @returns {string[]}
 */
export function browserLanguages(nav) {
  if (nav?.languages?.length) return [...nav.languages];
  return nav?.language ? [nav.language] : [];
}

function lookup(lang, key) {
  const dict = Object.hasOwn(DICTS, lang) ? DICTS[lang] : DICTS[DEFAULT_LANG];
  if (!Object.hasOwn(dict, key)) throw new Error(`i18n: missing key "${key}" for ${lang}`);
  return dict[key];
}

// 用函式取代，值裡的 $& 這類特殊字串才會照原樣放入
const fill = (template, vars) =>
  template.replace(/\{(\w+)\}/g, (whole, name) => (Object.hasOwn(vars, name) ? String(vars[name]) : whole));

/**
 * 取一句字串並代入 {name} 佔位符。
 * @param {string} lang
 * @param {string} key
 * @param {Record<string, unknown>} [vars]
 * @returns {string}
 */
export function t(lang, key, vars = {}) {
  const value = lookup(lang, key);
  if (typeof value !== "string") throw new Error(`i18n: key "${key}" is not a string`);
  return fill(value, vars);
}

/**
 * 取多行字串（例如深度健檢 prompt 的段落）並代入佔位符。
 * @returns {string[]}
 */
export function tLines(lang, key, vars = {}) {
  const value = lookup(lang, key);
  if (!Array.isArray(value)) throw new Error(`i18n: key "${key}" is not a list`);
  return value.map((line) => fill(line, vars));
}
