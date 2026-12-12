#!/usr/bin/env bash
# playground.test.sh — Playground（規則檔健檢，playground/）的測試入口，CI 的 check.yml 與 pages.yml 都跑這支。
# 頁面本身是靜態檔，這裡檢查每個模組都載入得了、頁面不再引用已刪除的檔案，再跑健檢的判斷邏輯測試。
set -uo pipefail
export PATH="/usr/bin:/bin:$PATH"

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
rc=0

echo "▸ 頁面結構"
html="$ROOT/playground/index.html"
if grep -q "connect-src 'none'" "$html"; then echo "  ✓ CSP 不允許任何連線（connect-src 'none'）"; else echo "  ✗ CSP 應為 connect-src 'none'" >&2; rc=1; fi
if grep -Eq 'role="tab"|data[.]json' "$html" "$ROOT"/playground/*.js; then echo "  ✗ 還有分頁或資料檔的殘留" >&2; rc=1; else echo "  ✓ 沒有分頁與資料檔的殘留"; fi
# 每個 import 的相對路徑都要存在
missing="$(grep -Eho "from ['\"]\./[^'\"]*['\"]" "$ROOT"/playground/*.js | sed -E "s/^from ['\"]\.\///; s/['\"]$//" | sort -u | while read -r f; do [ -f "$ROOT/playground/$f" ] || echo "$f"; done)"
if [ -z "$missing" ]; then echo "  ✓ 所有 import 的檔案都存在"; else echo "  ✗ 找不到：$missing" >&2; rc=1; fi
if grep -q 'src="app.js"' "$html" && [ -f "$ROOT/playground/app.js" ]; then echo "  ✓ 頁面載入 app.js"; else echo "  ✗ 頁面沒有載入 app.js" >&2; rc=1; fi

bash "$ROOT/tests/checkup.test.sh" || rc=1
bash "$ROOT/tests/checkup-compare.test.sh" || rc=1
bash "$ROOT/tests/checkup-i18n.test.sh" || rc=1
exit "$rc"
