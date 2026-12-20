#!/usr/bin/env bash
# 입법 동향 수집 (T-241) — 국회 법률안(열린국회정보)과 법제처 공포 법령. 서버 cron 이 하루 한 번 부른다(법령 동기화 뒤):
#   10 5 * * * cd ~/policy_manager && bash scripts/oracle/regulatory-sync.sh >> ~/regulatory-sync.log 2>&1
# 원천 하나라도 받지 못했거나 회사별 맞추기가 실패하면 종료 코드 1 — "새 소식 없음"과 "받지 못함"이 섞이지 않게 한다.
# 인증키가 없는 원천은 '설정 필요'로 찍고 실패로 세지 않는다.
# 인자는 그대로 넘긴다(예: --source moleg_law — 그 원천만).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "[$(date '+%F %T')] regulatory-sync 시작"
bash "$SCRIPT_DIR/compose.sh" exec -T api node dist/regulatory/regulatory.cli.js "$@"
