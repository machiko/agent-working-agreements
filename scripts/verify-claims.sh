#!/usr/bin/env bash
# verify-claims.sh — Claude Code hook：AI 說「測試通過」，但這一輪沒有成功執行過任何驗證指令，就擋下一次。
#
# 用法（由 hooks/hooks.json 呼叫，stdin 是 hook 的 JSON）：
#   verify-claims.sh --record   PostToolUse（Bash）：成功執行驗證指令時記下這一輪的 prompt_id
#   verify-claims.sh --check    Stop：回覆聲稱通過、這一輪卻沒有紀錄時擋下（被擋過的下一次一律放行）
#
# 判斷邏輯在 verify-claims.py；沒有 python3 時直接放行（fail open），不能讓 Claude 結束不了。
# 停用開關 AGREEMENTS_HOOKS_DISABLE=1；團隊策略檔設 "prohibit_disable_hooks": true 時開關失效。
# 規格：.claude/PRPs/verify-claims.md
set -uo pipefail

command -v python3 >/dev/null 2>&1 || exit 0

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-}"
case "$MODE" in --record|--check) ;; *) exit 0 ;; esac

INPUT="$(cat)"
[ -n "$INPUT" ] || exit 0

if [ "$MODE" = "--record" ]; then
  printf '%s' "$INPUT" | python3 "$ROOT/scripts/verify-claims.py" --record 2>/dev/null
  exit 0
fi

# ── --check：停用開關、團隊策略檔與語言只在這裡判斷（--record 每個 Bash 都會跑，不做目錄上溯）──
# shellcheck source=lib/policy.sh
. "$ROOT/scripts/lib/policy.sh"
start_dir="$(printf '%s' "$INPUT" | python3 -c 'import json,sys
try:
    d=json.load(sys.stdin); c=d.get("cwd") if isinstance(d,dict) else None
    print(c if isinstance(c,str) else "")
except Exception:
    print("")' 2>/dev/null)"
[ -n "$start_dir" ] && [ -d "$start_dir" ] || start_dir="$PWD"
policy="$(aw_find_policy "$start_dir" 2>/dev/null || true)"

if [ -n "${AGREEMENTS_HOOKS_DISABLE:-}" ] && [ "$AGREEMENTS_HOOKS_DISABLE" != "0" ]; then
  if [ -z "$policy" ] || ! aw_policy_prohibits_disable "$policy" 2>/dev/null; then
    exit 0
  fi
fi

lang=""
[ -n "$policy" ] && lang="$(aw_policy_lang "$policy" 2>/dev/null || true)"
[ -n "$lang" ] || lang="${AGREEMENTS_LANG:-}"
case "$lang" in en|en-*) lang="en" ;; *) lang="zh-TW" ;; esac

printf '%s' "$INPUT" | python3 "$ROOT/scripts/verify-claims.py" --check --lang "$lang" 2>/dev/null
exit 0
