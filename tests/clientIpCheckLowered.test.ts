import { describe, expect, it } from 'vitest';
import { call, fakeServer } from './clientIpCheckHarness';

/**
 * client-ip-check.sh 최종 검토 2차 반영분 (T-188, 런북 7-12) — TRUST_PROXY 를 1 로 내린 뒤 다시 돌린 점검이 끝나는지, 단계가 2 보다
 * 많은데 6 을 판단하지 못했을 때, 4) 의 모르는 결과. 틀은 clientIpCheckHarness.ts 에 있다.
 */

const { e2e } = fakeServer();
const lastLine = (out: string) => out.trim().split('\n').pop() ?? '';

describe('TRUST_PROXY 를 1 로 내린 뒤 — 앞단이 넘긴 위조 값 (T-188)', () => {
  it('api 가 1단계 이하면 넘긴 위조 값으로 먹힌다고 하지 않고 남은 수로 판정한 뒤 넘긴다는 말을 덧붙인다', () => {
    const low = call('verdict6', '93', '92', '91', '1', '1', '1');
    expect(low).toMatch(/^6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다\. 다만 앞단은 사용자가 보낸 X-Forwarded-For 를 넘긴다/);
    expect(low).toContain('api 가 앞단을 1단계만 믿어 지금은 그 값을 고르지 않는다. 앞단을 고치기 전에는 TRUST_PROXY 를 2 로 올리지 않는다');
    expect(call('verdict6', '93', '92', '91', '1', '1', '0')).toMatch(/^6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다\. 다만/);
    // 반영 뒤(2단계)와 반영 전(단계 없음)은 그대로 먹힌다 — 반영 전이면 반영하면 먹힌다는 뜻이다
    expect(call('verdict6', '93', '92', '91', '1', '1', '2')).toMatch(/^6: 위조가 먹힌다 — 앞단이 사용자가 보낸/);
    expect(call('verdict6', '93', '92', '91', '1', '1', '')).toMatch(/^6: 위조가 먹힌다 — 앞단이 사용자가 보낸/);
    // 넘긴 값이 없으면 덧붙이지 않는다
    expect(call('verdict6', '93', '92', '91', '1', '0', '1')).toBe('6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다');
  });

  it('처음부터 끝까지 — 앞단이 넘기는 서버에서 1 로 내린 뒤 다시 돌리면 6 은 먹히지 않고 종합은 확인 필요다(런북 7-12)', () => {
    const r = e2e('pre', { apiLog: '앞단 프록시 신뢰 단계: 1\n', env: { FAKE_XFF_PUBLIC: '-', FAKE_XFF_SPOOF: '192.0.2.1' } });
    expect(r.code).toBe(0);
    expect(r.out).toContain('이 Mac 의 남은 수: 93 → 92(위조) → 91');
    expect(r.out).toMatch(/\n6: 위조가 먹히지 않는다 — 같은 칸을 이어 썼다\. 다만 앞단은/);
    expect(r.out).not.toMatch(/\n6: 위조가 먹힌다/);
    expect(lastLine(r.out)).toMatch(/^종합: 확인 필요 — /);
  });
});

describe('단계가 2 보다 많은데 6 을 판단하지 못함, 4) 의 모르는 결과 (T-188)', () => {
  const ok = ['2: 맞음 — x', '4: 맞음 — x', '5: 따로 센다 — x'] as const;
  it('api 가 3단계 이상을 믿는데 6 이 판단 못 함이면 확인 필요로 끝내지 않고 다시 돌린다 — 세 번이면 1 로 내린다', () => {
    const three = call('verdict_all', '1: 확인 필요 — api 가 믿는 앞단 단계가 3이다(운영은 2)', ...ok, '6: 판단 못 함 — x');
    expect(three).toMatch(/^종합: 다시 돌린다 — api 가 앞단을 2 단계보다 많이 믿는데 6 을 판단하지 못했다/);
    expect(three).toContain('세 번 이어지면 api 의 TRUST_PROXY 를 1 로 내린다(런북 7-12)');
    // 1단계에서는 그대로 확인 필요다
    expect(call('verdict_all', '1: 확인 필요 — api 가 믿는 앞단 단계가 1이다(운영은 2)', ...ok, '6: 판단 못 함 — x')).toMatch(/^종합: 확인 필요/);
  });

  it('4) 가 모르는 글(빈 값·서버 셸의 인사말)을 내면 통과로 읽지 않고 그 글을 찍지도 않는다', () => {
    for (const odd of ['', 'Welcome to Ubuntu', 'Welcome to Ubuntu\n같다(X-Forwarded-For 주소 1개)']) {
      const v4 = call('verdict4', odd);
      expect(v4).toMatch(/^4: 판단 못 함 — 4\) 의 결과를 읽지 못했다/);
      expect(v4).not.toContain('Welcome');
      expect(call('verdict_all', '1: 없음 — x', '2: 맞음 — x', v4, '5: 같은 칸 — x', '6: 위조가 먹히지 않는다 — x')).toMatch(/^종합: 다시 돌린다/);
    }
    // 아는 꼴은 그대로다. 4 만 다를 때의 다른 망 안내는 반영 전으로 묶는다
    expect(call('verdict4', '판단 못 함 — web 로그에서 표식 줄을 찾지 못했다.')).toBe('4: 판단 못 함 — web 로그에서 표식 줄을 찾지 못했다.');
    expect(call('verdict4', '다르다(X-Forwarded-For 주소 1개)')).toContain('다만 반영 전에 4 만 다르면 이 Mac 의 회선이 둘인 망일 수도 있으니');
  });
});
