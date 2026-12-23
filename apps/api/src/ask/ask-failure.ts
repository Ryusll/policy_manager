import { ServiceUnavailableException } from '@nestjs/common';
import type { AiUsage } from './ask-provider';

/**
 * T-208 규정 질문 실패의 기록 문구 — 화면에 보이는 문구와 질문 기록(AiQaLog.failure)에 남길 문구를 나눈다.
 * 화면에는 회사 관리자가 할 일만 보이고, 기록에는 아스트룸이 영향받은 회사를 찾는 데 필요한 것을 남긴다.
 */

/** 서버 설정을 점검해야 한다 — 회사 관리자가 고칠 수 없어 아스트룸에 묻게 한다 */
export const ASK_CHECK_SETUP = 'AI 연결 설정을 점검해야 합니다. 아스트룸에 문의해 주세요.';

/**
 * 허용 밖 제공사가 답했다 — 질문이 고지 밖으로 나간 것이다(답하기 단계였다면 조문 본문까지). 답은 버리고 10분 동안 보내지
 * 않는다(ask-openai-compat.ts). 화면에는 점검 안내만, 기록에는 답한 곳(`X-Routed-Via`)을 남겨 그 시각 범위의 질문 기록으로
 * 영향받은 회사를 찾게 한다(런북 7-9-1). 헤더가 아예 없으면 형식 문제일 수도 있어 '표시 없음'으로 따로 남긴다.
 */
export class AskOfflistError extends ServiceUnavailableException {
  constructor(
    readonly servedBy: string,
    readonly usage?: AiUsage,
  ) {
    super(ASK_CHECK_SETUP);
  }
}

/**
 * 실패에 그때까지 쓴 사용량(앞선 시도의 토큰·넘어간 시도)을 싣는다 — 질문 기록의 토큰 합과 실측 로그에서 빠지지 않게
 * (`ask.service.ts` 의 usageOf 가 꺼낸다). 응답 본문은 바뀌지 않는다(Nest 예외의 응답은 getResponse 다)
 */
export function withUsage<E>(e: E, usage: AiUsage): E {
  if (e && typeof e === 'object' && !('usage' in e && (e as { usage?: unknown }).usage)) Object.assign(e, { usage });
  return e;
}

/**
 * 넘어간 시도(무료 제공사)를 질문 기록 id 와 함께 로그에 남긴다 — 실측(T-207 ⑤, 런북 7-9-1)이 모델별 형식 미달·한도를 센다.
 * 모델 이름과 까닭뿐이고 질문 내용은 없다. 넘어간 시도가 없어도 '없음'으로 기록마다 한 줄 남긴다 — 줄이 없는 기록은 받은 로그가
 * 그 시각을 덮지 못한 것으로 가린다(첫 모델이 받았다고 잘못 세지 않게, T-207 검토)
 */
export function logTried(log: { log: (message: string) => void }, logId: string, usages: AiUsage[]): void {
  const tried = usages.flatMap((u) => u.tried ?? []);
  log.log(`질문 기록 ${logId} — 넘어간 시도: ${tried.length ? tried.join(', ') : '없음'}`);
}

/** 질문 기록의 실패 칸 — 허용 밖 제공사면 답한 곳을 앞에 붙인다. 질문·본문은 넣지 않는다(오류 문구는 고정 문구뿐) */
export function askFailureText(e: unknown): string {
  const message = String((e as Error)?.message ?? e);
  const text = e instanceof AskOfflistError ? `offlist:${e.servedBy.slice(0, 120) || '표시 없음'} — ${message}` : message;
  return text.slice(0, 500);
}
