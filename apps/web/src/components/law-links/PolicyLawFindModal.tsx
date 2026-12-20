import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { bulkConfirmMutation, bulkPreviewMutation, findModalModel, policyScanQuery, suggestedListQuery } from '../../lib/lawLinkFindFlow';
import { useLatest } from '../../lib/useLatest';
import { useI18n } from '../../i18n/useI18n';
import RegisterLawModal from '../RegisterLawModal';
import { BulkConfirmDialog } from './BulkConfirmDialog';
import { PolicyLawFindView } from './PolicyLawFindView';

/** 창을 연 차례 — 찾기 조회의 키에 넣는다. 창을 다시 열면 앞서 열었을 때의 결과를 쓰지 않고 다시 찾는다(`policyScanQuery`) */
let openSeq = 0;

type Props = {
  policyId: string;
  /** 창 머리에 보일 규정 이름(코드와 제목) */
  policyTitle: string;
  onClose: () => void;
  /** 창을 닫고 그 조문으로 간다 — 명시 인용이 아닌 추천은 조문 패널에서 하나씩 확정한다 */
  onOpenArticle?: (articleId: string) => void;
};

/**
 * 규정 전체 법령 인용 찾기·한꺼번에 확정 창(T-166, SRS LAW-26). 규정 상세의 더보기 메뉴와 조문 패널에서 연다 — 관리자·편집자만
 * (서버도 관리자·편집자만 받는다).
 *
 * 흐름: 열면 규정 전체를 찾는다 → 요약과 조문별 추천 → 명시 인용만 골라 '선택한 N건 확정' → 확정하면 생길 개정 후보를 미리 보고 확정 →
 * 결과. 등록되지 않은 법령은 이름으로 법령 등록 창을 열고, 등록이 끝나면 다시 찾는다.
 * 확정은 사람이 누를 때만 한다 — 찾기는 추천까지만 만든다(ADR-0021).
 *
 * 여기서는 상태와 조회·요청을 만들기만 한다. 조회 설정과 '무엇을 누르면 무엇이 나가는가'는 `lib/lawLinkFindFlow` 에 있다(단위 시험이 잰다).
 */
export default function PolicyLawFindModal({ policyId, policyTitle, onClose, onOpenArticle }: Props) {
  const qc = useQueryClient();
  const { t } = useI18n();
  const [unchecked, setUnchecked] = useState<ReadonlySet<string>>(() => new Set());
  const [batch, setBatch] = useState<string[] | null>(null);
  const [registerName, setRegisterName] = useState<string | null>(null);
  const [openId] = useState(() => ++openSeq);

  const scan = useQuery(policyScanQuery(qc, policyId, openId));
  const list = useQuery(suggestedListQuery(policyId, scan.data !== undefined));
  const preview = useMutation(bulkPreviewMutation());
  const confirm = useMutation(bulkConfirmMutation(qc));

  const model = findModalModel({
    qc,
    policyId,
    policyTitle,
    t,
    scan,
    list,
    preview,
    confirm,
    unchecked,
    setUnchecked,
    batch,
    setBatch,
    registerName,
    setRegisterName,
    onClose,
    onOpenArticle,
  });

  const keyDown = useLatest(model.onKeyDown);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => keyDown.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keyDown]);

  return (
    <PolicyLawFindView {...model.view}>
      {model.bulk && <BulkConfirmDialog {...model.bulk} />}
      {model.register && <RegisterLawModal {...model.register} />}
    </PolicyLawFindView>
  );
}
