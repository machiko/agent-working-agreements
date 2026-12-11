// checkup-report.js — 把 buildReport() 的文字畫成 PNG 對照圖並下載。
// 只畫傳進來的 report（全是數字與固定標籤），不接觸規則原文；純瀏覽器 canvas，不連網。
import { h } from "./dom.js";
import { DEFAULT_LANG, t } from "./i18n.js";

const WIDTH = 1200;
const HEIGHT = 630;
const PAD = 72;
const FILE_NAME = "rules-checkup-report.png";
const REVOKE_DELAY_MS = 1000;
const FONT = '"PingFang TC", "Noto Sans TC", "Microsoft JhengHei", system-ui, sans-serif';
const MONO = 'ui-monospace, "SF Mono", Menlo, Consolas, monospace';
const COLOR = Object.freeze({
  paper: "#f8f5ef",
  ink: "#1f2430",
  soft: "#5b6170",
  line: "#d9d3c7",
  down: "#2f7a4d",
  up: "#b3402e",
});

const TOKENS_FONT_PX = 64;
const PCT_GAP = 32;

const pctColor = (text) => (text.startsWith("−") ? COLOR.down : text.startsWith("+") ? COLOR.up : COLOR.soft);

function drawRows(ctx, rows, top) {
  const colWidth = (WIDTH - PAD * 2) / 2;
  const rowHeight = 52;
  rows.forEach((row, i) => {
    const x = PAD + (i % 2) * colWidth;
    const y = top + Math.floor(i / 2) * rowHeight;
    ctx.fillStyle = COLOR.soft;
    ctx.font = `28px ${FONT}`;
    ctx.fillText(row.label, x, y);
    ctx.fillStyle = COLOR.ink;
    ctx.font = `600 28px ${MONO}`;
    ctx.textAlign = "right";
    ctx.fillText(`${row.before} → ${row.after}`, x + colWidth - 40, y);
    ctx.textAlign = "left";
  });
}

/** 「12,345 → 10,234 tokens −17%」這種長數字放不下時，等比縮小字級，不讓百分比被切掉 */
export function fitFontSize(measure, maxWidth, basePx) {
  const width = measure(basePx);
  return width <= maxWidth ? basePx : Math.floor((basePx * maxWidth) / width);
}

function drawTokensLine(ctx, report) {
  const measure = (px) => {
    ctx.font = `700 ${px}px ${MONO}`;
    return ctx.measureText(report.tokensLine).width + PCT_GAP + ctx.measureText(report.pctText).width;
  };
  const px = fitFontSize(measure, WIDTH - PAD * 2, TOKENS_FONT_PX);
  ctx.font = `700 ${px}px ${MONO}`;
  ctx.fillStyle = COLOR.ink;
  ctx.fillText(report.tokensLine, PAD, PAD + 150);
  const tokensWidth = ctx.measureText(report.tokensLine).width;
  ctx.fillStyle = pctColor(report.pctText);
  ctx.fillText(report.pctText, PAD + tokensWidth + PCT_GAP, PAD + 150);
}

/**
 * @param {{ title: string, tokensLine: string, pctText: string, rows: Array<{label: string, before: string, after: string}>, subtitle: string, footer: string }} report
 * @returns {HTMLCanvasElement | null} 瀏覽器不支援 canvas 2D 時回傳 null
 */
export function drawReport(report) {
  const canvas = h("canvas", { width: WIDTH, height: HEIGHT });
  const ctx = canvas.getContext("2d");
  if (!ctx) return null;
  ctx.fillStyle = COLOR.paper;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.textBaseline = "alphabetic";

  ctx.fillStyle = COLOR.ink;
  ctx.font = `700 52px ${FONT}`;
  ctx.fillText(report.title, PAD, PAD + 40);

  drawTokensLine(ctx, report);

  ctx.fillStyle = COLOR.soft;
  ctx.font = `26px ${FONT}`;
  ctx.fillText(report.subtitle, PAD, PAD + 196);

  ctx.strokeStyle = COLOR.line;
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(PAD, PAD + 228);
  ctx.lineTo(WIDTH - PAD, PAD + 228);
  ctx.stroke();

  drawRows(ctx, report.rows, PAD + 290);

  ctx.fillStyle = COLOR.soft;
  ctx.font = `24px ${FONT}`;
  ctx.fillText(report.footer, PAD, HEIGHT - PAD + 16);
  return canvas;
}

/**
 * 畫好對照圖並下載。
 * @param {string} [lang] 狀態文字的語言
 * @returns {Promise<string>} 給使用者看的狀態文字
 */
export function downloadReport(report, lang = DEFAULT_LANG) {
  const canvas = drawReport(report);
  if (!canvas) return Promise.resolve(t(lang, "report.failed"));
  return new Promise((resolve) => {
    canvas.toBlob((blob) => {
      if (!blob) {
        resolve(t(lang, "report.failed"));
        return;
      }
      const link = h("a", { href: URL.createObjectURL(blob), download: FILE_NAME });
      link.click();
      // 太快 revoke 會讓部分瀏覽器（例如 Safari）的下載中斷
      setTimeout(() => URL.revokeObjectURL(link.href), REVOKE_DELAY_MS);
      resolve(t(lang, "report.done", { file: FILE_NAME }));
    }, "image/png");
  });
}
