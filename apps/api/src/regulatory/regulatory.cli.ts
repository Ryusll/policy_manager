/**
 * 입법 동향 수집 — 서버 cron 이 부르는 진입점 (T-241, SRS LAW-31).
 *
 * HTTP(`POST /platform-admin/regulatory/run`) 대신 이 CLI 를 쓰는 까닭은 법령 동기화(`laws/law-sync.cli.ts`)와 같다 —
 * 그 API 는 통합 관리자 토큰이 필요한데 cron 이 토큰이나 비밀번호를 쥐고 있을 수 없다. 컨테이너 안에서 서비스를 직접 부른다.
 *
 * 실행: `node dist/regulatory/regulatory.cli.js [--source assembly_bill|moleg_law]` — 서버에서는 `scripts/oracle/regulatory-sync.sh`
 * 종료 코드: 받지 못한 원천이 없고 회사별 맞추기도 끝났으면 0. 원천 하나라도 실패했거나, 회사별 맞추기가 실패했거나(일부 회사 포함),
 * 다른 수집이 진행 중이면 1 — cron 로그에서 "새 소식 없음"과 "받지 못함"을 가를 수 있게.
 * 인증키가 없는 원천은 '설정 필요'로 찍고 실패로 세지 않는다(키를 넣기 전의 상태다 — 통합 관리 화면이 따로 알린다).
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../app.module';
import { RegulatoryIngestService } from './regulatory-ingest.service';
import { REGULATORY_SOURCES, REGULATORY_SOURCE_INFO, type RegulatoryRunStatus, type RegulatorySourceCode } from './regulatory.types';

const STATUS_LABEL: Record<RegulatoryRunStatus, string> = { running: '진행 중', succeeded: '성공', failed: '실패', not_configured: '설정 필요' };

function parseSource(argv: string[]): RegulatorySourceCode[] | undefined {
  const i = argv.indexOf('--source');
  if (i === -1) return undefined;
  const source = REGULATORY_SOURCES.find((code) => code === argv[i + 1]);
  if (!source) throw new Error(`--source 뒤에 원천을 적으세요(${REGULATORY_SOURCES.join(' | ')}).`);
  return [source];
}

async function main(): Promise<number> {
  const sources = parseSource(process.argv.slice(2));
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ['error', 'warn'] });
  try {
    const { runs, match } = await app.get(RegulatoryIngestService).run({ trigger: 'schedule', sources });
    for (const run of runs) {
      const counts = `받은 행 ${run.fetchedCount} · 새 문서 ${run.newCount} · 바뀐 문서 ${run.changedCount} · 변경 기록 ${run.eventCount}`;
      const tail = run.status === 'succeeded' ? counts : (run.error ?? '사유 없음');
      console.log(`[regulatory-sync] ${REGULATORY_SOURCE_INFO[run.source].name}(${run.source}): ${STATUS_LABEL[run.status]} — ${tail} (run ${run.id})`);
    }
    if (match) {
      console.log(
        `[regulatory-sync] 회사별 맞추기 — 변경 기록 ${match.events}건 · 회사 ${match.tenants}곳 · 검토 항목 ${match.items}건 · 알림 ${match.notified}건` +
          (match.failed ? ` · 실패 ${match.failed}건(다음 실행에서 다시 처리)` : ''),
      );
    } else {
      console.log('[regulatory-sync] 회사별 맞추기 실패 — 변경 기록은 남아 있어 다음 실행이 다시 처리합니다(서버 로그 확인).');
    }
    const failed = runs.filter((run) => run.status === 'failed').length;
    return failed || !match || match.failed ? 1 : 0;
  } finally {
    await app.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(`[regulatory-sync] 실행 실패: ${e?.message ?? e}`);
    process.exit(1);
  });
