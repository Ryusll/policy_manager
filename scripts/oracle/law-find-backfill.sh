#!/usr/bin/env bash
# 배포 뒤 기존 조문 일괄 찾기 (T-249, S15 반영 때 한 번) — 런북 7-5. 서버의 ~/policy_manager 에서 2-1(묻힌 법령 보정) 뒤,
# crontab 을 되살리거나 '지금 확인'을 누르기 전에(언급·연결이 생기면 --rebaseline --reset 이 막힌다):
#   bash scripts/oracle/law-find-backfill.sh 2>&1 | tee ~/law-find-backfill-$(date +%Y%m%d%H%M).log
# 모든 회사의 규정을 하나씩 훑어 추천 연결·법령 언급을 쓰고 반영 전 추천의 근거를 채운다. 알림·개정 후보는 만들지 않는다. 다시 돌려도 새로 쓰는 것이 없다.
# 종료 코드: 0 성공, 1 실패(훑지 못한 규정이 하나라도 — 로그의 '실패:' 줄). tee 로 받으면 종료 코드 대신 마지막 합계 줄로 판단한다.
# 인자는 그대로 넘긴다(예: --tenant <회사 id> — 그 회사만). 환경 변수는 쓰지 않는다(compose.sh 가 .env.oracle 로 띄운 api 컨테이너 안에서 돈다).
set -euo pipefail
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
echo "[$(date '+%F %T')] law-find-backfill 시작"
bash "$SCRIPT_DIR/compose.sh" exec -T api node dist/law-links/law-find-backfill.cli.js "$@"
