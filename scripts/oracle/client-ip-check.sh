#!/usr/bin/env bash
# 요청 횟수 제한이 사용자 IP 마다 따로 세지는지 읽기 전용으로 본다(T-188, 런북 7-12). Mac에서 돌린다.
#
#   ORACLE_SSH=ubuntu@<서버주소> bash scripts/oracle/client-ip-check.sh
#
# 서버에 아무것도 쓰지 않는다. IP·주소는 출력하지 않고 개수·모양과 '같다/다르다'만 적는다(실패도 자체 문구로 알린다).
# 반영 전후로 한 번씩 돌린다. 다시 돌릴 때는 앞 실행이 끝나고 60초가 지난 뒤에 돌린다(한도는 요청마다 60초 뒤에 하나씩 풀린다).
# 이 Mac 의 프록시 설정(HTTPS_PROXY·~/.curlrc)은 쓰지 않는다. 결과 끝의 '종합' 줄이 할 일이다.
#  1) api 기동 로그의 '앞단 프록시 신뢰 단계' 줄 — T-188 반영 판부터 나온다. 2 면 반영 뒤, 없으면 반영 전으로 보고 판정한다
#  2) 앞단 — Caddy 가 도는지와 판, Caddyfile 의 trusted_proxies·header_up 줄 수, Tailscale Funnel 이 켜진 줄 수(못 읽으면 '읽지 못함').
#     전제(런북 7-12)는 Caddy active, 두 줄 0, Funnel 0 이다
#  3) web(nginx) 접근 로그 최근 2000줄의 모양(참고) — 앞단을 거친 줄의 접속 주소 가짓수가 1 이 아니면 Caddy 말고 다른 길로도
#     web 에 들어온다. 앞단 프록시가 몇 겹인지는 이 줄이 아니라 2) 로 본다
#  4) 이 Mac 이 표식을 달고 부른 줄을 web 로그에서 찾아, api 가 2단계를 믿을 때 고를 주소(X-Forwarded-For 맨 오른쪽 —
#     Caddy 가 본 접속 주소)가 서버가 본 이 Mac 의 주소(ssh 접속 주소)와 같은지 본다. 다르면 앞단 구성이 런북 7-12 의 전제와
#     다를 수 있다. ssh 가 공인 IPv4 가 아닌 길(tailnet·VPN·IPv6)·점프 호스트로 들어왔거나, 표식 줄을 못 찾거나 로그 형식을
#     읽지 못하면 판단하지 않는다
#  5) 이 Mac → 서버 안에서 Caddy 를 거치지 않고 web 으로 다섯 번 → 이 Mac 순서로 불러, 이 Mac 의 남은 수
#     (X-RateLimit-Remaining)가 1 줄면 따로 센다. 4 이상 줄면 서버 안 호출과 같은 칸 — 모든 사용자가 호스트 쪽 주소
#     하나로 보인다(TRUST_PROXY 가 앞단보다 적다)
#  6) 이 Mac 이 X-Forwarded-For 에 문서용 주소를 적어 보내고 이어서 평범하게 한 번 더 부른다. 위조 호출의 남은 수가 이어서 줄면
#     위조가 먹히지 않고, 늘었는데(새 칸) 뒤 호출이 앞 칸을 이으면 먹힌다. web 로그에서 위조 값이 X-Forwarded-For 맨 오른쪽이면
#     앞단이 사용자 값을 넘기는 것이라 반영 전에도 먹힌다로 본다. Caddy 가 본 이 Mac 의 주소가 호출마다 달랐으면 5·6 은 판단하지 않는다

# >>> 판정 — 부작용 없는 함수만 둔다(tests/clientIpCheck*.test.ts 가 이 구간을 불러 시험한다)
num() { [[ "$1" =~ ^[0-9]+$ ]]; }
# curl -D 로 받은 응답 머리에서 남은 수를 꺼낸다. 없으면 빈 값
remaining_of() { tr -d '\r' | awk -F': ' 'tolower($1) == "x-ratelimit-remaining" { v = $2 } END { print v }'; }
verdict1() {
  case "$1" in
    ('') echo '1: 없음 — api 가 T-188 반영 전 판이다(반영 뒤인데 없으면 기동 로그가 넘어간 것이니 개발팀에 알린다)' ;;
    (*': 2') echo '1: 2 — api 가 앞단 2단계를 믿는다(반영 뒤 판)' ;;
    (*) echo "1: 확인 필요 — api 가 믿는 앞단 단계가 ${1##*: }이다(운영은 2)" ;;
  esac
}
verdict2() {
  local funnel0='Funnel 이 켜진 줄 0([^0-9]|$)'
  if [[ "$1" == *'Caddy active,'* && "$1" == *'trusted_proxies 줄 0, header_up 줄 0'* && "$1" =~ $funnel0 && "$1" != *'읽지 못함'* ]]; then
    echo '2: 맞음 — 앞단이 Caddy 하나다(Caddy active, trusted_proxies·header_up 0, Funnel 0)'
  else echo '2: 확인 필요 — 앞단이 Caddy 하나라는 전제(런북 7-12)와 다르거나 읽지 못했다. 위 2) 줄을 본다'; fi
}
verdict4() {
  case "$1" in
    (같다*) echo '4: 맞음 — api 가 2단계로 고를 주소가 이 Mac 의 주소다' ;;
    ('다르다(X-Forwarded-For 없음'*) echo "4: 확인 필요 — $1. 앞단 구성이 런북 7-12 의 전제와 다르다(Caddy 를 거치지 않는 길). 반영 전이면 반영을 멈추고, 반영 뒤면 그대로 두고 개발팀에 알린다" ;;
    (다르다*) echo "4: 확인 필요 — $1. 앞단 구성이 런북 7-12 의 전제와 다를 수 있다(Caddy 앞 프록시·다른 길). 반영 전이면 반영을 멈추고, 반영 뒤면 그대로 두고 개발팀에 알린다. 다만 반영 전에 4 만 다르면 이 Mac 의 회선이 둘인 망일 수도 있으니 먼저 휴대폰 테더링 등 다른 망에서 한 번 더 돌려 본다(종합 줄을 따른다)" ;;
    ('판단 못 함'*) echo "4: $1" ;;
    # 모르는 글(빈 값, 서버 셸이 앞에 찍은 인사말 등)은 통과로 읽지 않고 찍지도 않는다(T-188 최종 검토 2차)
    (*) echo '4: 판단 못 함 — 4) 의 결과를 읽지 못했다(서버 셸이 다른 글을 함께 찍었을 수 있다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다' ;;
  esac
}
# $1·$2 앞뒤 남은 수, $3 Caddy 가 본 표식 호출의 주소 가짓수(없으면 1)
verdict5() {
  local d=$(($1 - $2))
  if num "${3:-}" && [ "$3" -gt 1 ]; then echo "5: 판단 못 함 — Caddy 가 본 이 Mac 의 주소가 호출마다 달랐다(${3}가지. 이 Mac 의 회선이 여럿이거나 Caddy 앞 프록시·CDN). 나가는 주소가 하나인 망에서 다시 돌린다"
  elif [ "$d" -eq 1 ]; then echo '5: 따로 센다 — 서버 안 호출은 다른 칸이었다. 반영 전이면 앞단이 전제와 다르니 반영을 멈춘다'
  elif [ "$d" -ge 4 ]; then echo '5: 같은 칸 — 모든 사용자가 호스트 쪽 주소 하나로 보인다(TRUST_PROXY 가 앞단보다 적다). 반영 뒤면 그대로 두고 개발팀에 알린다'
  elif [ "$d" -lt 0 ]; then echo '5: 판단 못 함 — 남은 수가 늘었다(한도가 풀렸거나 api 가 다시 떴다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다'
  else echo "5: 판단 못 함 — 남은 수가 ${d} 줄었다(다른 호출이 끼었거나 한도가 풀렸다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다"; fi
}
# $1 위조 앞 남은 수, $2 위조 호출, $3 위조 뒤 평범한 호출, $4 주소 가짓수(없으면 1), $5 위조 값이 X-Forwarded-For 맨 오른쪽인
# 표식 줄 수(없으면 0). 위조 뒤 호출이 앞 칸을 이어야(r3-1) 새 칸이 위조로 생긴 것이다 — api 가 다시 떠 칸이 비었으면 위조 호출도
# 뒤 호출도 새 칸에서 센다. 위조 값이 맨 오른쪽이면 앞단이 사용자 값을 넘긴다 — 반영 전 api 는 이 값을 보지 않아 남은 수로는 모른다.
# $6 api 기동 로그의 신뢰 단계(반영 전이면 빈 값). 1 이하면 넘긴 값을 고르지 않으므로 남은 수로 판정하고 넘긴다는 말만 덧붙인다 —
# TRUST_PROXY 를 1 로 내린 뒤 다시 돌려도 '먹힌다'가 나와 확인이 끝나지 않던 것(T-188 최종 검토 2차)
verdict6() {
  local low=''
  num "${6:-}" && [ "$6" -lt 2 ] && low=1
  if num "${5:-}" && [ "$5" -gt 0 ] && [ -z "$low" ]; then
    echo "6: 위조가 먹힌다 — 앞단이 사용자가 보낸 X-Forwarded-For 를 넘긴다(위조 값이 맨 오른쪽인 표식 줄 ${5}개). 반영 전이면 반영을 멈추고," \
      '반영 뒤면 api 의 TRUST_PROXY 를 1 로 내린다(런북 7-12)'
  elif num "${4:-}" && [ "$4" -gt 1 ]; then echo "6: 판단 못 함 — Caddy 가 본 이 Mac 의 주소가 호출마다 달랐다(${4}가지. 이 Mac 의 회선이 여럿이거나 Caddy 앞 프록시·CDN). 나가는 주소가 하나인 망에서 다시 돌린다"
  elif [ "$2" -lt "$1" ] && [ -n "$low" ] && num "${5:-}" && [ "$5" -gt 0 ]; then
    echo "6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다. 다만 앞단은 사용자가 보낸 X-Forwarded-For 를 넘긴다(위조 값이 맨 오른쪽인 표식 줄 ${5}개)." \
      "api 가 앞단을 ${6}단계만 믿어 지금은 그 값을 고르지 않는다. 앞단을 고치기 전에는 TRUST_PROXY 를 2 로 올리지 않는다"
  elif [ "$2" -lt "$1" ]; then echo '6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다'
  elif [ "$2" -gt "$1" ] && num "${3:-}" && [ "$3" -eq $(($1 - 1)) ]; then
    echo '6: 위조가 먹힌다 — X-Forwarded-For 에 적은 주소로 새 칸이 생기고, 뒤 호출은 앞 칸을 이었다(TRUST_PROXY 가 앞단보다 많거나 앞단이 사용자 값을 넘긴다).' \
      '반영 뒤면 api 의 TRUST_PROXY 를 1 로 내린다(런북 7-12)'
  elif [ "$2" -gt "$1" ]; then echo '6: 판단 못 함 — 위조 뒤 호출이 앞 칸을 잇지 않았다(api 가 다시 떴거나 한도가 풀렸다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다'
  else echo '6: 판단 못 함 — 남은 수가 그대로다(한도가 풀렸을 수 있다). 앞 실행이 끝나고 60초 뒤에 다시 돌린다'; fi
}
# 할 일 한 줄 — 1 로 반영 전후를 가른다. 위조가 먹히는 api(반영 뒤, 또는 단계가 2 보다 많은 판)면 그것부터, 판단 못 함이면 다시,
# 전제와 다르면 반영 전은 멈추고 반영 뒤는 알린다. 반영 전 6 은 남은 수로는 늘 '먹히지 않는다'(api 가 nginx 가 본 주소만 본다)여서
# 참고로만 본다 — 먹힌다면 잡음으로 보고 다시 돌린다. 반영 전에도 앞단이 위조 값을 넘긴 줄이 있거나 2 가 다르면 바로 멈춘다
verdict_all() {
  local stage='' keep='5: 같은 칸' more='' passed=''
  case "$1" in ('1: 2 '*) stage=after; keep='5: 따로 센다' ;; ('1: 없음'*) stage=before ;; esac
  [[ "$1" == '1: 확인 필요 — api 가 믿는 앞단 단계가 '[3-9]* ]] && more=1
  [[ "$5" == '6: 위조가 먹힌다 — 앞단이 사용자가 보낸'* ]] && passed=1
  if [[ "$5" == '6: 위조가 먹힌다'* ]] && { [ "$stage" = after ] || [ -n "$more" ]; }; then
    echo '종합: api 의 TRUST_PROXY 를 1 로 내린다(런북 7-12) — 다른 판정보다 먼저 한다'
  elif [ -n "$more" ] && [[ "$5" == '6: 판단 못 함'* ]]; then
    # 단계가 2 보다 많으면 위조가 먹힐 수 있다 — 6 을 판단하지 못한 채 '확인 필요'로 끝내지 않는다(T-188 최종 검토 2차)
    echo '종합: 다시 돌린다 — api 가 앞단을 2 단계보다 많이 믿는데 6 을 판단하지 못했다(위조가 먹힐 수 있다). 6 줄의 안내를 따라 앞 실행이 끝나고' \
      '60초 뒤에 돌리고, 세 번 이어지면 api 의 TRUST_PROXY 를 1 로 내린다(런북 7-12)'
  elif [ -z "$stage" ]; then echo '종합: 확인 필요 — api 의 단계가 2 도 없음도 아니다. 반영 전이면 반영하지 말고, 반영 뒤면 그대로 두고 개발팀에 알린다'
  elif [ "$stage" = before ] && { [ -n "$passed" ] || [[ "$2" == '2: 확인 필요'* ]]; }; then
    echo '종합: 반영을 멈춘다 — 앞단이 런북 7-12 의 전제와 다르다(위 2·6 줄). T-188 을 뺀 판으로 내고(대장 T-187) 결과를 개발팀에 넘긴다'
  elif [[ "$3" == '4: 판단 못 함'* || "$4" == '5: 판단 못 함'* || "$5" == '6: 위조가 먹힌다'* ]] ||
    { [ "$stage" = after ] && [[ "$5" == '6: 판단 못 함'* ]]; }; then
    if [ "$stage" = before ]; then local three='T-188 을 뺀 판으로 내고(대장 T-187) 결과를 개발팀에 넘긴다'
    else local three='판은 그대로 두고 결과를 개발팀에 넘긴다'; fi
    echo '종합: 다시 돌린다 — 판단 못 함이 있다(반영 전에 6 이 먹힌다로 나와도 다시 본다). 그 줄의 안내를 따라 앞 실행이 끝나고 60초 뒤에 돌리고,' \
      "세 번 이어지면 $three"
  elif [ "$stage" = before ] && [[ "$3" == '4: 확인 필요 — 다르다(X-Forwarded-For 주소'* && "$4" == "$keep"* ]]; then
    echo '종합: 다른 망에서 한 번 더 돌린다 — 4 만 다르다(이 Mac 의 회선이 둘일 수 있다). 휴대폰 테더링 등에서 60초 뒤에 돌리고, 그래도 다르면' \
      '반영을 멈춘다(T-188 을 뺀 판, 대장 T-187)'
  elif [[ "$2" == '2: 확인 필요'* || "$3" == '4: 확인 필요'* || "$4" != "$keep"* ]]; then
    if [ "$stage" = before ]; then echo '종합: 반영을 멈춘다 — 앞단이 런북 7-12 의 전제와 다르다. T-188 을 뺀 판으로 내고(대장 T-187) 결과를 개발팀에 넘긴다'
    else echo '종합: 그대로 두고 개발팀에 알린다 — 위조는 먹히지 않지만 앞단이 전제와 다르다(위 2·4·5 줄)'; fi
  elif [ "$stage" = before ]; then echo '종합: 반영해도 된다 — 반영 전 모양이 전제와 같다(1 없음, 2 맞음, 4 맞음, 5 같은 칸)'
  else echo '종합: 끝 — 반영 뒤 모양이 전제와 같다(1 이 2, 2 맞음, 4 맞음, 5 따로 센다, 6 먹히지 않는다)'; fi
}
# <<< 판정

[[ "${BASH_SOURCE[0]}" == "$0" ]] || return 0
set -uo pipefail

: "${ORACLE_SSH:?ORACLE_SSH=ubuntu@<서버주소> 를 지정하세요}"
KEY="${ORACLE_SSH_KEY:-$HOME/.ssh/veda_oci}"
# -4: 공개 주소 호출(curl -4)과 같은 IPv4 로 들어가야 4) 에서 두 주소를 견줄 수 있다
remote() { ssh -4 -i "$KEY" -o BatchMode=yes -o ConnectTimeout=10 -o LogLevel=ERROR "$ORACLE_SSH" "$@" 2>/dev/null; }
fail() { echo "멈춤: $1" >&2; exit 1; }

remote true || fail '서버에 접속하지 못했습니다(ORACLE_SSH·키·SSH 허용 IP 를 확인하세요).'

# 로그는 먼저 변수로 받는다 — 받기가 실패하면 빈 결과(0줄·'없음')가 아니라 실패로 알린다
echo '== 1) api 기동 로그의 앞단 단계'
line=$(remote 'bash -s' <<'EOS'
# client-ip-check: api-log
cd ~/policy_manager || exit 3
bash scripts/oracle/compose.sh ps --status running -q api 2>/dev/null | grep -q . || exit 3
logs=$(bash scripts/oracle/compose.sh logs --no-log-prefix api 2>/dev/null) || exit 3
printf '%s\n' "$logs" | grep -a '앞단 프록시 신뢰 단계' | tail -1
EOS
) || fail 'api 컨테이너 로그를 읽지 못했습니다(compose·docker).'
echo "${line:-없음 — T-188 반영 전 판이거나 로그가 넘어갔다}"

echo '== 2) 앞단'
front=$(remote 'bash -s' <<'EOS'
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
) || fail '앞단 설정을 읽지 못했습니다.'
echo "$front"

echo '== 3) web(nginx) 접근 로그 최근 2000줄의 모양 — 주소는 찍지 않는다'
remote 'bash -s' <<'EOS' || fail 'web 컨테이너 로그를 읽지 못했습니다(compose·docker).'
# client-ip-check: web-shape
cd ~/policy_manager || exit 3
bash scripts/oracle/compose.sh ps --status running -q web 2>/dev/null | grep -q . || exit 3
logs=$(bash scripts/oracle/compose.sh logs --no-log-prefix --tail 2000 web 2>/dev/null) || exit 3
printf '%s\n' "$logs" | awk '
  /^[0-9A-Fa-f.:]+ - / {
    if (!match($0, /"[^"]*"$/)) { bad++; next }
    x = substr($0, RSTART + 1, RLENGTH - 2)
    if (x == "-" || x == "") { direct++; if ($1 != "127.0.0.1" && $1 != "::1" && !($1 in da)) { da[$1] = 1; nda++ } next }
    via++; k = split(x, p, /, */); if (k > 1) multi++
    if (!($1 in ra)) { ra[$1] = 1; nra++ }
    next
  }
  /./ { other++ }
  END {
    if (via) printf "앞단을 거친 줄 %d — 접속 주소 가짓수 %d(1 이 아니면 Caddy 말고 다른 길로도 web 에 들어온다), X-Forwarded-For 주소가 2개 이상인 줄 %d\n", via, nra, multi
    else print "앞단을 거친 줄 0 — 판단 못 함(최근 줄에 Caddy 를 거친 호출이 없다)"
    printf "앞단 없이 온 줄(컨테이너 헬스체크 등) %d, 형식을 읽지 못한 줄 %d\n", direct, bad
    printf "앞단 없이 온 줄의 127.0.0.1 밖 접속 주소 가짓수 %d(앞서 돌린 이 점검의 서버 안 호출도 든다), 접근 로그가 아닌 줄 %d\n", nda, other
  }'
EOS

url=$(remote 'set -o pipefail; grep -m1 "^PUBLIC_URL=" ~/policy_manager/.env.oracle | cut -d= -f2-') || fail '서버 .env.oracle 에서 PUBLIC_URL 을 읽지 못했습니다.'
url=${url%\"}; url=${url#\"}
[[ "$url" =~ ^https:// ]] || fail '서버 .env.oracle 의 PUBLIC_URL 이 https 주소가 아닙니다.'
MARK="veda-ip-check-$(date +%s)-$$"
# 공개 주소의 /api/health 를 한 번 부르고 남은 수를 찍는다. $1 은 더할 헤더(선택). 실패하면 빈 값.
# -q(맨 앞)는 ~/.curlrc 를, --noproxy '*' 는 프록시 환경 변수를 쓰지 않는다 — 회사망 프록시를 거치면 4·5·6 이 이 Mac 을 보지 못한다
hit() {
  local h
  if [ -n "${1:-}" ]; then
    h=$(curl -q -4 --noproxy '*' -sS -m 15 -o /dev/null -D - -A "$MARK" -H "$1" "$url/api/health" 2>/dev/null) || return 1
  else
    h=$(curl -q -4 --noproxy '*' -sS -m 15 -o /dev/null -D - -A "$MARK" "$url/api/health" 2>/dev/null) || return 1
  fi
  printf '%s\n' "$h" | remaining_of
}

echo '== 4) api 가 2단계로 고를 주소가 이 Mac 의 주소인가'
r1=$(hit) && num "$r1" || fail '공개 주소에서 남은 수(X-RateLimit-Remaining)를 읽지 못했습니다 — 연결 실패이거나 429 입니다.'
# 파이프로 grep -q 에 넘기지 않는다 — pipefail 아래에서 grep 이 먼저 끝나 ssh 가 SIGPIPE 를 받으면 찾고도 거짓이 된다
sshg=$(ssh -G "$ORACLE_SSH" 2>/dev/null)
if grep -qiE '^proxy(jump|command) ' <<<"$sshg"; then
  same='판단 못 함 — ssh 가 점프 호스트(ProxyJump·ProxyCommand)를 거쳐 서버가 본 ssh 주소가 이 Mac 의 주소가 아니다. 점프 호스트 없이 ssh 해 다시 돌린다'
else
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
logs=$(bash scripts/oracle/compose.sh logs --no-log-prefix --since 10m web 2>/dev/null) || exit 3
line=$(printf '%s\n' "$logs" | grep -F -- "$1" | tail -1)
[ -n "$line" ] || { echo '판단 못 함 — web 로그에서 표식 줄을 찾지 못했다. 앞 실행이 끝나고 60초 뒤에 다시 돌린다'; exit 0; }
# 표식(User-Agent) 바로 뒤 칸이 X-Forwarded-For 다(nginx 기본 main 형식). 그 꼴이 아니면 다른 칸을 주소로 읽지 않게 판단하지 않는다
xff=$(printf '%s' "$line" | sed -nE "s/.*\"$1\" \"([^\"]*)\"\$/=\1/p")
[ -n "$xff" ] || { echo '판단 못 함 — web 로그 형식을 읽지 못했다(nginx 기본 main 형식이 아니다)'; exit 0; }
xff=${xff#=}
if [ "$xff" = '-' ] || [ -z "$xff" ]; then echo '다르다(X-Forwarded-For 없음 — 표식 호출이 Caddy 를 거치지 않았다)'; exit 0; fi
last=${xff##*,}; last=${last// /}; last=${last#::ffff:}
n=$(printf '%s' "$xff" | awk -F',' '{ print NF }')
if [ "$last" = "$mac" ]; then echo "같다(X-Forwarded-For 주소 ${n}개)"; else echo "다르다(X-Forwarded-For 주소 ${n}개)"; fi
EOS
  ) || fail 'web 로그에서 표식 줄을 읽지 못했습니다.'
fi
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
r5=$(hit) && num "$r5" || fail '위조 뒤 호출에서 남은 수를 읽지 못했습니다.'
echo "이 Mac 의 남은 수: $r3 → $r4(위조) → $r5"
marks=$(remote "bash -s -- $MARK" <<'EOS'
# client-ip-check: mark-ways
cd ~/policy_manager || exit 3
logs=$(bash scripts/oracle/compose.sh logs --no-log-prefix --since 10m web 2>/dev/null) || exit 3
# Caddy 가 본 표식 호출의 주소(X-Forwarded-For 맨 오른쪽) 가짓수와, 위조 주소가 맨 오른쪽인 줄 수(앞단이 사용자 값을 넘긴 줄 —
# 가짓수에는 넣지 않는다). 주소는 찍지 않는다
printf '%s\n' "$logs" | grep -F -- "$1" | sed -nE "s/.*\"$1\" \"([^\"]*)\"\$/\1/p" |
  awk -F',' '{ x = $NF; gsub(/ /, "", x); sub(/^::ffff:/, "", x); if (x == "192.0.2.1") { p++; next } if (x == "" || x == "-") next; if (!(x in s)) { s[x] = 1; n++ } }
    END { print n + 0, p + 0 }'
EOS
) || fail 'web 로그에서 표식 줄을 읽지 못했습니다.'
read -r ways passed <<<"$marks"
num "${ways:-}" && num "${passed:-}" || fail 'web 로그의 표식 줄을 세지 못했습니다.'
echo "Caddy 가 본 표식 호출의 주소 가짓수: ${ways}(2 이상이면 5·6 은 판단하지 않는다), 위조 값이 맨 오른쪽인 표식 줄: ${passed}(0 이 아니면 앞단이 사용자 값을 넘긴다)"

echo '== 결과'
v1=$(verdict1 "$line"); v2=$(verdict2 "$front"); v4=$(verdict4 "$same"); v5=$(verdict5 "$r1" "$r3" "$ways"); v6=$(verdict6 "$r3" "$r4" "$r5" "$ways" "$passed" "${line:+${line##*: }}")
printf '%s\n' "$v1" "$v2" "$v4" "$v5" "$v6"
verdict_all "$v1" "$v2" "$v4" "$v5" "$v6"
