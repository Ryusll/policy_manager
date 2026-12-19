import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { describe, expect, it } from 'vitest';
import { main } from '../scripts/ask-eval/run-ask-eval.mjs';
import { ENV, deps, fakeServer, io } from './askEvalHarness';

/**
 * T-207 ⑤ 실측 실행의 실제 파일 — S11 마지막 검토. 보내기 전에 멈춘 실행이 빈 재료를 남겨 같은 --out 으로 다시 돌릴 수 없던 것과,
 * 보고서 다시 만들기(--from)가 이미 있는 --out(다른 실행의 재료)을 덮던 것. 이 컴퓨터의 임시 폴더에만 쓴다.
 */

const inTemp = async (f: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'ask-eval-files-'));
  try {
    await f(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
};
/** 실제 파일로 본다 — 있는지 보기·지우기·쓰기를 모두 이 컴퓨터에서 */
const real = (fetchImpl: unknown, extra: Record<string, unknown> = {}) => deps(fetchImpl, { exists: undefined, unlink: undefined, ...extra });

describe('보내기 전에 멈춘 실행 (T-207 ⑤ S11 마지막 검토)', () => {
  it('비밀번호가 없거나 회사가 꺼져 멈추면 빈 재료를 남기지 않고, 같은 --out 으로 다시 돌리면 보낸다 (T-207)', async () => {
    await inTemp(async (dir) => {
      const out = join(dir, 'r.md');
      const none = fakeServer();
      const noPassword = { ...ENV, VEDA_DEMO_PASSWORD: '' };
      expect(await main(['--only', 'Q1', '--out', out], noPassword, io().io, real(none.fetchImpl, { prompt: () => Promise.resolve('') }))).toBe(2);
      expect(existsSync(`${out}.json`)).toBe(false);
      const off = fakeServer({ status: { enabled: false } });
      expect(await main(['--only', 'Q1', '--out', out], ENV, io().io, real(off.fetchImpl))).toBe(3);
      expect(existsSync(`${out}.json`)).toBe(false);
      expect([...none.asked(), ...off.asked()]).toEqual([]);

      const on = fakeServer();
      expect(await main(['--only', 'Q1', '--out', out], ENV, io().io, real(on.fetchImpl))).toBe(0);
      expect(on.asked()).toHaveLength(1);
      expect(JSON.parse(readFileSync(`${out}.json`, 'utf8')).rows).toHaveLength(1);
    });
  });

  it('보낸 뒤에 실패하면(보고서 쓰기 실패) 받은 행이 든 재료는 지우지 않는다 (T-207)', async () => {
    await inTemp(async (dir) => {
      const out = join(dir, 'r.md');
      const { asked, fetchImpl } = fakeServer();
      // 재료(.json)는 쓰고 마크다운 보고서만 쓰지 못한다
      const writeFile = (p: string, text: string, o?: { flag?: string }) => {
        if (!p.endsWith('.json')) throw new Error('ENOSPC: no space left on device');
        writeFileSync(p, text, o);
      };
      expect(await main(['--only', 'Q1', '--out', out], ENV, io().io, real(fetchImpl, { writeFile }))).toBe(1);
      expect(asked()).toHaveLength(1);
      expect(JSON.parse(readFileSync(`${out}.json`, 'utf8')).rows).toHaveLength(1);
    });
  });
});

describe('보고서 다시 만들기의 --out (T-207 ⑤ S11 마지막 검토)', () => {
  const material = (tag: string) => `${JSON.stringify({ meta: { when: '2026-12-07T00:00:00Z', provider: tag, rounds: 1 }, questions: [], rows: [], answers: [] })}\n`;

  it('이미 있는 --out 은 덮지 않고 2 로 멈춘다 — 다른 실행의 재료를 잃지 않게. 없는 이름이면 쓴다 (T-207)', async () => {
    await inTemp(async (dir) => {
      const a = join(dir, 'a.md.json');
      const b = join(dir, 'b.md.json');
      writeFileSync(a, material('A'));
      writeFileSync(b, material('B'));
      const o = io();
      expect(await main(['--from', a, '--out', b], {}, o.io, real(null))).toBe(2);
      expect(readFileSync(b, 'utf8')).toBe(material('B'));
      expect(o.lines.join('\n')).toContain('--out 에 이미 파일이 있습니다');
      // 대소문자만 다른 이름이 같은 파일인 디스크(macOS)에서는 방금 읽은 재료도 그렇게 지킨다
      const upper = join(dir, 'A.md.json');
      if (existsSync(upper)) {
        expect(await main(['--from', a, '--out', upper], {}, io().io, real(null))).toBe(2);
        expect(readFileSync(a, 'utf8')).toBe(material('A'));
      }
      const fresh = join(dir, 'r2.md');
      expect(await main(['--from', a, '--out', fresh], {}, io().io, real(null))).toBe(0);
      expect(readFileSync(fresh, 'utf8')).toContain('# ');
    });
  });
});
