#!/usr/bin/env bash
# 요청 횟수 제한이 사용자 IP 마다 따로 세지는지 읽기 전용으로 본다(T-188, 런북 7-12). Mac에서 돌린다.
#
#   ORACLE_SSH=ubuntu@<서버주소> bash scripts/oracle/client-ip-check.sh
#
# 서버에 아무것도 쓰지 않는다. IP·주소는 출력하지 않고 개수·모양과 '같다/다르다'만 적는다(실패도 자체 문구로 알린다).
# 반영 전후로 한 번씩 돌린다. 다시 돌릴 때는 앞 실행이 끝나고 60초가 지난 뒤에 돌린다(한도는 요청마다 60초 뒤에 하나씩 풀린다).
#  1) api 기동 로그의 '앞단 프록시 신뢰 단계' 줄 — T-188 반영 판부터 나온다
#  2) 앞단 — Caddy 가 도는지와 판, Caddyfile 의 trusted_proxies·header_up 줄 수, Tailscale Funnel 이 켜진 줄 수(못 읽으면 '읽지 못함')
#  3) web(nginx) 접근 로그 최근 2000줄의 모양(참고) — 앞단을 거친 줄의 접속 주소 가짓수가 1 이 아니면 Caddy 말고 다른 길로도
#     web 에 들어온다. 앞단 프록시가 몇 겹인지는 이 줄이 아니라 2) 로 본다
#  4) 이 Mac 이 표식을 달고 부른 줄을 web 로그에서 찾아, api 가 2단계를 믿을 때 고를 주소(X-Forwarded-For 맨 오른쪽 —
#     Caddy 가 본 접속 주소)가 서버가 본 이 Mac 의 주소(ssh 접속 주소)와 같은지 본다. 다르면 앞단 구성이 런북 7-12 의 전제와
#     다를 수 있다. ssh 가 공인 IPv4 가 아닌 길(tailnet·VPN·IPv6)로 들어왔거나 표식 줄을 못 찾으면 판단하지 않는다
#  5) 이 Mac → 서버 안에서 Caddy 를 거치지 않고 web 으로 다섯 번 → 이 Mac 순서로 불러, 이 Mac 의 남은 수
#     (X-RateLimit-Remaining)가 1 줄면 따로 센다. 4 이상 줄면 서버 안 호출과 같은 칸 — 모든 사용자가 호스트 쪽 주소
#     하나로 보인다(TRUST_PROXY 가 앞단보다 적다)
#  6) 이 Mac 이 X-Forwarded-For 에 문서용 주소를 적어 보낸다. 남은 수가 이어서 줄면 위조가 먹히지 않고, 늘면(새 칸) 먹힌다
set -uo pipefail

# >>> 판정 — 부작용 없는 함수만 둔다(tests/clientIpCheck.test.ts 가 이 구간을 불러 시험한다)
num() { [[ "$1" =~ ^[0-9]+$ ]]; }
# curl -D 로 받은 응답 머리에서 남은 수를 꺼낸다. 없으면 빈 값
remaining_of() { tr -d '\r' | awk -F': ' 'tolower($1) == "x-ratelimit-remaining" { v = $2 } END { print v }'; }
verdict4() {
  case "$1" in
    같다*) echo '4: 맞음 — api 가 2단계로 고를 주소가 이 Mac 의 주소다' ;;
    다르다*) echo "4: 확인 필요 — $1. 앞단 구성이 런북 7-12 의 전제와 다를 수 있다(Caddy 앞 프록시·다른 길). 반영 전이면 반영을 멈추고, 반영 뒤면 그대로 두고 개발팀에 알린다" ;;
    *) echo "4: $1" ;;
  esac
}
verdict5() {
  local d=$(($1 - $2))
  if [ "$d" -eq 1 ]; then echo '5: 따로 센다 — 서버 안 호출은 다른 칸이었다'
  elif [ "$d" -ge 4 ]; then echo '5: 같은 칸 — 모든 사용자가 호스트 쪽 주소 하나로 보인다(T-188 반영 전 상태)'
  else echo "5: 판단 못 함 — 남은 수가 ${d} 줄었다(다른 호출이 끼었거나 한도가 풀렸다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다"; fi
}
verdict6() {
  if [ "$2" -lt "$1" ]; then echo '6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다'
  elif [ "$2" -gt "$1" ]; then
    echo '6: 위조가 먹힌다 — X-Forwarded-For 에 적은 주소로 새 칸이 생겼다(TRUST_PROXY 가 앞단보다 많거나 앞단이 사용자 값을 넘긴다).' \
      '반영 전이면 반영을 멈추고, 반영 뒤면 앞 판 패키지로 통째로 되돌린다(런북 7-12)'
  else echo '6: 판단 못 함 — 남은 수가 그대로다(한도가 풀렸을 수 있다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다'; fi
}
# <<< 판정

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0

: "${ORACLE_SSH:?ORACLE_SSH=ubuntu@<서버주소> 를 지정하세요}"
KEY="${ORACLE_SSH_KEY:-$HOME/.ssh/veda_oci}"
# -4: 공개 주소 호출(curl -4)과 같은 IPv4 로 들어가야 4) 에서 두 주소를 견줄 수 있다
remote() { ssh -4 -i "$KEY" -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR "$ORACLE_SSH" "$@" 2>/dev/null; }
fail() { echo "멈춤: $1" >&2; exit 1; }

remote true || fail '서버에 접속하지 못했습니다(ORACLE_SSH·키·SSH 허용 IP 를 확인하세요).'

echo '== 1) api 기동 로그의 앞단 단계'
line=$(remote 'bash -s' <<'EOS'
# client-ip-check: api-log
cd ~/policy_manager || exit 3
bash scripts/oracle/compose.sh ps --status running -q api 2>/dev/null | grep -q . || exit 3
bash scripts/oracle/compose.sh logs --no-log-prefix api 2>/dev/null | grep -a '앞단 프록시 신뢰 단계' | tail -1
EOS
) || fail 'api 컨테이너 로그를 읽지 못했습니다(compose·docker).'
echo "${line:-없음 — T-188 반영 전 판이거나 로그가 넘어갔다}"

echo '== 2) 앞단'
remote 'bash -s' <<'EOS' || fail '앞단 설정을 읽지 못했습니다.'
# client-ip-check: front
f=${CADDYFILE:-/etc/caddy/Caddyfile}
count() { if [ -r "$f" ]; then grep -c "$1" "$f"; else echo '읽지 못함'; fi; }
state=$(systemctl is-active caddy 2>/dev/null); ver=$(caddy version 2>/dev/null | cut -d' ' -f1)
printf 'Caddy %s, 판 %s\n' "${state:-알 수 없음}" "${ver:-알 수 없음}"
printf 'Caddyfile 의 trusted_proxies 줄 %s, header_up 줄 %s\n' "$(count trusted_proxies)" "$(count header_up)"
if ! command -v tailscale >/dev/null 2>&1; then funnel='0(tailscale 없음)'
elif out=$(tailscale funnel status 2>/dev/null); then funnel=$(printf '%s\n' "$out" | grep -c 'Funnel on')
else funnel='읽지 못함'; fi
printf 'Tailscale Funnel 이 켜진 줄 %s\n' "$funnel"
EOS

echo '== 3) web(nginx) 접근 로그 최근 2000줄의 모양 — 주소는 찍지 않는다'
remote 'bash -s' <<'EOS' || fail 'web 컨테이너 로그를 읽지 못했습니다(compose·docker).'
# client-ip-check: web-shape
cd ~/policy_manager || exit 3
bash scripts/oracle/compose.sh ps --status running -q web 2>/dev/null | grep -q . || exit 3
bash scripts/oracle/compose.sh logs --no-log-prefix --tail 2000 web 2>/dev/null | awk '
  /^[0-9A-Fa-f.:]+ - / {
    if (!match($0, /"[^"]*"$/)) { bad++; next }
    x = substr($0, RSTART + 1, RLENGTH - 2)
    if (x == "-" || x == "") { direct++; next }
    via++; k = split(x, p, /, */); if (k > 1) multi++
    if (!($1 in ra)) { ra[$1] = 1; nra++ }
  }
  END {
    printf "앞단을 거친 줄 %d — 접속 주소 가짓수 %d(1 이 아니면 Caddy 말고 다른 길로도 web 에 들어온다), X-Forwarded-For 주소가 2개 이상인 줄 %d\n", via, nra, multi
    printf "앞단 없이 온 줄(컨테이너 헬스체크 등) %d, 형식을 읽지 못한 줄 %d\n", direct, bad
  }'
EOS

url=$(remote 'grep -m1 "^PUBLIC_URL=" ~/policy_manager/.env.oracle | cut -d= -f2-') || fail '서버 .env.oracle 에서 PUBLIC_URL 을 읽지 못했습니다.'
url=${url%\"}; url=${url#\"}
[[ "$url" =~ ^https:// ]] || fail '서버 .env.oracle 의 PUBLIC_URL 이 https 주소가 아닙니다.'
MARK="veda-ip-check-$(date +%s)-$$"
# 공개 주소의 /api/health 를 한 번 부르고 남은 수를 찍는다. $1 은 더할 헤더(선택). 실패하면 빈 값
hit() {
  local h
  if [ -n "${1:-}" ]; then
    h=$(curl -4 -sS -m 15 -o /dev/null -D - -A "$MARK" -H "$1" "$url/api/health" 2>/dev/null) || return 1
  else
    h=$(curl -4 -sS -m 15 -o /dev/null -D - -A "$MARK" "$url/api/health" 2>/dev/null) || return 1
  fi
  printf '%s\n' "$h" | remaining_of
}

echo '== 4) api 가 2단계로 고를 주소가 이 Mac 의 주소인가'
r1=$(hit) && num "$r1" || fail '공개 주소에서 남은 수(X-RateLimit-Remaining)를 읽지 못했습니다 — 연결 실패이거나 429 입니다.'
same=$(remote "bash -s -- $MARK" <<'EOS'
# client-ip-check: mark
cd ~/policy_manager || exit 3
sleep 1
mac=${SSH_CONNECTION%% *}; mac=${mac#::ffff:}
case "$mac" in
  ('') echo '판단 못 함 — ssh 접속 주소를 읽지 못했다'; exit 0 ;;
  (*:*) echo '판단 못 함 — ssh 가 IPv6 로 들어왔다. 공인 IPv4 로 ssh 해 다시 돌린다'; exit 0 ;;
esac
IFS=. read -r a b _ <<<"$mac"
if [ "$a" = 10 ] || [ "$a" = 127 ] || { [ "$a" = 172 ] && [ "$b" -ge 16 ] && [ "$b" -le 31 ]; } ||
  { [ "$a" = 192 ] && [ "$b" = 168 ]; } || { [ "$a" = 100 ] && [ "$b" -ge 64 ] && [ "$b" -le 127 ]; }; then
  echo '판단 못 함 — ssh 가 공인 IPv4 가 아닌 길(tailnet·VPN·사설망)로 들어왔다. 공인 주소로 ssh 해 다시 돌린다'; exit 0
fi
line=$(bash scripts/oracle/compose.sh logs --no-log-prefix --since 10m web 2>/dev/null | grep -F -- "$1" | tail -1)
[ -n "$line" ] || { echo '판단 못 함 — web 로그에서 표식 줄을 찾지 못했다. 앞 실행이 끝나고 60초 뒤에 다시 돌린다'; exit 0; }
xff=$(printf '%s' "$line" | sed -E 's/.*"([^"]*)"$/\1/')
if [ "$xff" = '-' ] || [ -z "$xff" ]; then echo '다르다(X-Forwarded-For 없음 — 표식 호출이 Caddy 를 거치지 않았다)'; exit 0; fi
last=${xff##*,}; last=${last// /}; last=${last#::ffff:}
n=$(printf '%s' "$xff" | awk -F',' '{ print NF }')
if [ "$last" = "$mac" ]; then echo "같다(X-Forwarded-For 주소 ${n}개)"; else echo "다르다(X-Forwarded-For 주소 ${n}개)"; fi
EOS
) || fail 'web 로그에서 표식 줄을 읽지 못했습니다.'
echo "$same"

echo '== 5) 요청 횟수 칸 — 이 Mac 과 서버 안 호출'
remote 'bash -s' <<'EOS' || fail '서버 안에서 web 을 부르지 못했습니다.'
# client-ip-check: local-hits
cd ~/policy_manager || exit 3
port=$(grep -m1 '^ORACLE_WEB_PORT=' .env.oracle | cut -d= -f2-)
for i in 1 2 3 4 5; do curl -fsS -m 10 -o /dev/null "http://127.0.0.1:${port:-8080}/api/health" 2>/dev/null || exit 3; done
EOS
r3=$(hit) && num "$r3" || fail '두 번째 호출에서 남은 수를 읽지 못했습니다.'
echo "이 Mac 의 남은 수: $r1 → $r3"

echo '== 6) X-Forwarded-For 위조'
r4=$(hit 'X-Forwarded-For: 192.0.2.1') && num "$r4" || fail '위조 호출에서 남은 수를 읽지 못했습니다.'
echo "이 Mac 의 남은 수: $r3 → $r4"

echo '== 결과'
verdict4 "$same"
verdict5 "$r1" "$r3"
verdict6 "$r3" "$r4"
