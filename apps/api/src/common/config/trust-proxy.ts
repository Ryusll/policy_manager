/**
 * TRUST_PROXY — api 앞에 놓인 프록시 단계 수(T-188).
 *
 * 요청 횟수 제한(ThrottlerGuard)은 `req.ip` 로 센다. express 는 바로 앞 프록시(소켓 상대)를 첫 단계로 세어 이 수만큼의
 * 프록시를 믿는다 — `req.ip` 는 X-Forwarded-For 의 오른쪽에서 N번째 주소다(운영 'user, host' 에 2 → user).
 * - 실제보다 적게 믿으면 앞단 프록시의 주소 하나가 모든 사용자의 `req.ip` 가 되어, 전 고객이 경로마다 한도 하나를
 *   나눠 쓴다(운영 compose 가 '1'이던 때의 설정이 이 꼴이다 — 실측은 런북 7-12 점검).
 * - 실제보다 많이 믿으면 사용자가 X-Forwarded-For 에 적어 보낸 값이 `req.ip` 가 되어 한도를 피할 수 있다.
 *
 * 개발(docker-compose.yml)은 브라우저 → web(nginx) → api 라 1, 운영(docker-compose.oracle.yml)은
 * 사용자 → 호스트 Caddy → web(nginx) → api 라 2 다. 운영 값은 배포 전 설정 검사(validate-config.py)가 보고, 2 는
 * nginx 가 X-Forwarded-For 에 자기가 본 주소를 덧붙여야 맞다(apps/web/nginx.conf — tests/trustProxy.test.ts 가 본다).
 */

/** 앞단이 이보다 많을 리는 없다 — 넘으면 오타로 보고 멈춘다(크게 믿을수록 위조를 받아들인다). */
export const MAX_TRUST_PROXY_HOPS = 5;

/** 기동 로그에 단계 수를 남기는 줄의 머리 — 운영 점검(scripts/oracle/client-ip-check.sh)이 이 글자로 찾는다 */
export const TRUST_PROXY_LOG_LABEL = '앞단 프록시 신뢰 단계';

/**
 * 값을 믿을 단계 수로 읽는다. 비었거나 '0'·'false' 면 0(믿지 않음 — `req.ip` 는 소켓 상대),
 * '1'·'true' 는 1(예전에 받던 두 값 그대로 — 'true' 를 express 처럼 '모든 단계'로 읽지 않는다), '2'~'5' 는 그 수.
 * 그 밖의 값은 던진다. 예전에는 '1'·'true' 밖의 값을 조용히 꺼 버려서 '2'를 넣어도 신뢰가 꺼졌다.
 */
export function trustProxyHops(raw: string | undefined): number {
  const value = (raw ?? '').trim();
  if (value === '' || value === '0' || value === 'false') return 0;
  if (value === 'true') return 1;
  if (/^[1-9]\d*$/.test(value) && Number(value) <= MAX_TRUST_PROXY_HOPS) return Number(value);
  throw new Error(
    `TRUST_PROXY 는 앞단 프록시 단계 수(0~${MAX_TRUST_PROXY_HOPS})나 true·false 여야 합니다(받은 값: '${value}'). ` +
      '운영은 사용자 → 호스트 Caddy → web(nginx) → api 라 2 다.',
  );
}

/** express 앱에 단계 수를 건다. 0 이면 건드리지 않는다(express 기본 — 믿지 않음). */
export function applyTrustProxy(app: { set(setting: string, value: unknown): unknown }, hops: number): void {
  if (hops > 0) app.set('trust proxy', hops);
}
