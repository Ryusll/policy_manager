import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { NOTICE_FAILED } from '../apps/api/src/amendments/amendment-notice-rules';
import { amendmentsLine } from '../apps/api/src/amendments/amendment-sync-report';

/**
 * 동기화 명령(cron)이 찍는 개정 후보 요약 줄 (T-159 검토 반영).
 *
 * 실패에는 성질이 다른 둘이 있다. 후보 생성과 처리 표시·확인 알림의 실패(failed)는 그 변경이 처리 전으로 남아 다음 실행이 다시
 * 한다. 후보 알림을 두 번 다 쓰지 못한 것(noticeFailed, 회사·판마다 1건)은 다시 가지 않는다 — 후보가 이미 있어 다음 실행에는
 * 알릴 것이 없다. 전에는 둘을 한 수로 세고 모두 '다음 실행에서 다시 처리'라고 찍어, 이 줄만 본 운영자가 손쓸 일이 없다고 읽었다.
 */
describe('동기화 명령이 찍는 개정 후보 요약 줄 (T-159)', () => {
  const summary = { events: 3, tenants: 1, created: 2, failed: 0, noticeFailed: 0, headsUps: 1 };
  const HEAD = '[law-sync] 개정 후보 — 이벤트 3건 처리 · 새 후보 2건(회사 1곳) · 확인 필요 알림 1건(회사·판마다 1건)';

  it('실패가 없으면 처리한 변경·새 후보·확인 필요 알림만 찍는다', () => {
    expect(amendmentsLine(summary)).toBe(HEAD);
  });

  it('다시 처리되는 실패만 있으면 그 수와 다음 실행에서 다시 처리한다는 말만 찍는다', () => {
    expect(amendmentsLine({ ...summary, failed: 2 })).toBe(`${HEAD} · 실패 2건(다음 실행에서 다시 처리)`);
  });

  it('후보 알림을 끝내 쓰지 못한 것은 따로 찍는다 — 회사·판마다 1건, 다시 가지 않는다는 것과 찾을 로그 문구를 함께', () => {
    const line = amendmentsLine({ ...summary, noticeFailed: 1 });
    expect(line.startsWith(`${HEAD} · 후보 알림 실패 1건(회사·판마다 1건, `)).toBe(true);
    expect(line).toContain('다시 가지 않는다');
    expect(line).toContain(`'${NOTICE_FAILED}'`);
    // 다시 처리되는 실패가 없으니 그 말은 찍지 않는다
    expect(line).not.toContain('다음 실행에서 다시 처리');
  });

  it('둘 다 있으면 둘을 갈라 찍는다 — 다시 처리되는 실패가 먼저', () => {
    const line = amendmentsLine({ ...summary, failed: 3, noticeFailed: 2 });
    expect(line.startsWith(`${HEAD} · 실패 3건(다음 실행에서 다시 처리) · 후보 알림 실패 2건(회사·판마다 1건, `)).toBe(true);
  });

  it('명령이 이 문구를 쓴다 — 요약 줄을 명령 파일에서 따로 만들지 않는다', () => {
    const cli = readFileSync(join(__dirname, '../apps/api/src/laws/law-sync.cli.ts'), 'utf8');
    expect(cli).toContain('amendmentsLine(run.amendments)');
    expect(cli).not.toContain('다음 실행에서 다시 처리');
  });
});
