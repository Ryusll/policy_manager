/**
 * 배포 뒤 기존 조문 일괄 찾기 — S15 반영(마이그레이션) 뒤 한 번, 운영 서버에서 사람이 돌린다(T-249, 런북 7-5).
 *
 * S15 의 마이그레이션은 기존 자료를 채우지 않는다. 법령 언급(`law_mentions`)은 회사가 찾기를 돌리거나 규정을 새로 가져와야 생기고, 반영 전
 * 추천은 근거(`suggest_detail`)가 비어 한꺼번에 확정에 들지 않는다. 이 명령이 모든 회사의 규정을 규정 전체 찾기와 같은 규칙으로 한 번 훑어
 * 언급과 새 추천을 쓰고 옛 추천의 근거를 채운다 — 그래야 '확인 필요' 알림(T-240)·입법 동향 맞추기(T-242)가 언급으로도 그 회사에 닿는다.
 * 알림·개정 후보는 만들지 않는다. 다시 돌리면 새로 쓰는 것이 없다(이미 쓴 추천·언급·근거는 건너뛴다).
 *
 * 실행: `node dist/law-links/law-find-backfill.cli.js [--tenant <회사 id>]` — 서버에서는 `scripts/oracle/law-find-backfill.sh`
 * - `--tenant`: 그 회사만(실패한 회사를 다시 돌리거나 점검할 때). 그 밖의 인자는 받지 않는다
 * - 규정은 조문 수 상한 없이 끝까지 훑는다(화면의 규정 전체 찾기는 3,000행에서 자른다). 지운 규정은 행이 없고, 쓰지 않는 규정(is_active
 *   false)도 화면에서 찾을 수 있으니 훑는다. 조문을 다른 작업이 잡고 있으면 10초 뒤 그 규정을 한 번 더 훑는다(가져오기 뒤 찾기와 같다)
 * 출력: 시작 줄(UTC 시각), 실패한 규정마다 한 줄, 회사마다 한 줄, 끝에 합계 한 줄. 회사 id 가 찍히니 대장에는 합계 줄만 옮긴다.
 * 종료 코드: 0 모든 규정을 훑음, 1 실패(인자·없는 회사·훑지 못한 규정이 하나라도·DB 를 읽지 못함)
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { PrismaService } from '../common/prisma/prisma.service';
import { BACKFILL_TAG, parseBackfillArgs, prismaBackfillDeps, reasonOf, runBackfill } from './law-find-backfill';
import { LawLinksPolicyService } from './law-links-policy.service';

async function main(): Promise<number> {
  // 인자를 먼저 본다 — 틀린 인자로 앱을 띄우지 않는다
  const args = parseBackfillArgs(process.argv.slice(2));
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const deps = prismaBackfillDeps(app.get(PrismaService), app.get(LawLinksPolicyService));
    return await runBackfill(deps, args, (line) => console.log(line));
  } finally {
    await app.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`${BACKFILL_TAG} 실행 실패: ${reasonOf(e)}`);
    process.exit(1);
  });
