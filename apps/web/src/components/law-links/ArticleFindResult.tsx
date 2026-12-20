import { useState } from 'react';
import { createPortal } from 'react-dom';
import { clsx } from 'clsx';
import type { ArticleSuggestResult } from '../../api/lawLinkFind';
import { articleFindNotice, findErrorText, scannedVersionLine } from '../../lib/lawLinkFind';
import { useI18n } from '../../i18n/useI18n';
import RegisterLawModal from '../RegisterLawModal';
import { LawFindNotes } from './LawFindNotes';

type Props = {
  /** 이 조문을 찾은 응답 — 아직 찾지 않았으면 undefined */
  result: ArticleSuggestResult | undefined;
  /** 찾기가 실패했을 때의 오류 */
  error: unknown;
  /** 찾는 중 — 법령 등록을 열지 않는다 */
  busy: boolean;
  /** 법령을 등록한 뒤 이 조문을 다시 찾는다 */
  onRescan: () => void;
};

/**
 * 조문 패널(걸린 법)의 자동 찾기 결과(T-166·T-165·T-156) — 새 추천이 생겼는지, 어느 버전을 읽었는지(시행 중인 버전인지 가장 최근
 * 버전인지), 등록되지 않은 법령과 법령 단위 언급. 뒤 둘은 규정 전체 찾기 창과 같은 조각(`LawFindNotes`)으로 보인다.
 *
 * 법령 등록 창은 문서 맨 위(body)에 그린다 — 조문 보조 패널은 좁고 화면에 붙어 다니는 칸이라, 그 안에 그리면 상단 메뉴에 가려질 수 있다.
 */
export function ArticleFindResult({ result, error, busy, onRescan }: Props) {
  const { t } = useI18n();
  const [registerName, setRegisterName] = useState<string | null>(null);
  if (!result && !error) return null;
  const notice = result ? articleFindNotice(result) : null;
  const version = result ? scannedVersionLine(result.scannedVersion) : null;
  return (
    <div className="space-y-1.5" data-testid="article-find-result">
      {!result && (
        <p role="alert" className="text-[11px] text-red-700 bg-red-50 border border-red-200 rounded px-2 py-1.5">
          {findErrorText(error, t('lawLinkFind.article.failed'))}
        </p>
      )}
      {result && notice && (
        <div
          role="status"
          className={clsx(
            'text-[11px] rounded px-2 py-1.5 border leading-relaxed',
            notice.tone === 'ok' ? 'text-emerald-800 bg-emerald-50 border-emerald-200' : 'text-amber-800 bg-amber-50 border-amber-200',
          )}
        >
          <p>{t(notice.line.key, notice.line.vars)}</p>
          {version && (
            <p className="text-[10px] text-gray-600 mt-0.5" data-testid="article-find-version">
              {t(version.key, version.vars)}
            </p>
          )}
        </div>
      )}
      {result && (
        <LawFindNotes
          scope="article"
          unregistered={result.unregistered ?? []}
          mentionCount={result.mentions?.length ?? 0}
          mentions={result.mentions}
          onRegister={setRegisterName}
          disabled={busy}
        />
      )}
      {registerName !== null &&
        createPortal(<RegisterLawModal initialQuery={registerName} onClose={() => setRegisterName(null)} onRegistered={onRescan} />, document.body)}
    </div>
  );
}
