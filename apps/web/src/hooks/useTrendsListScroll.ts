import { useEffect, useRef, type RefObject } from 'react';
import { useLocation } from 'react-router-dom';
import { useIsFetching, useQueryClient, type Query } from '@tanstack/react-query';
import { isRegulatoryListKey } from '../api/regulatory';
import { listScrollStep, type ListScrollState, type TrendsFilter } from '../lib/trendsFilter';

const isListQuery = (q: Query) => isRegulatoryListKey(q.queryKey);

/**
 * 요약 칸을 눌러 조건이 걸리거나 쪽을 넘겼을 때 화면을 탭 자리로 옮긴다(T-243) — 목록이 화면 아래에 있어 바뀐 것이 보이지 않거나,
 * 쪽을 넘긴 뒤 목록의 끝에 서 있지 않게. 옮길지와 언제 옮길지는 `listScrollStep` 이 정한다: 목록을 받는 동안에는 미루고
 * (받는 동안 화면이 짧아져 거기까지 내려갈 수 없다) 받은 뒤에 옮긴다. 이미 받아 둔 목록(뒤로 가기 등)이면 바로 옮긴다.
 * 같은 요약 칸을 다시 누르면 주소가 그대로라 조건은 바뀌지 않는다 — 이동마다 달라지는 location.key 로 그것을 알아본다
 */
export function useTrendsListScroll(target: RefObject<HTMLElement>, filter: TrendsFilter) {
  const qc = useQueryClient();
  const { key } = useLocation();
  // 목록 조회가 시작되거나 끝나면 다시 그려 아래 effect 를 돌린다
  const fetching = useIsFetching({ predicate: isListQuery });
  const state = useRef<ListScrollState>({ seen: null, wanted: false });
  useEffect(() => {
    // 목록(자식)의 조회는 이 effect 보다 먼저 시작된다 — 그리던 때의 수(fetching)가 아니라 지금 상태를 본다
    const { scroll, ...next } = listScrollStep(state.current, filter, qc.isFetching({ predicate: isListQuery }) > 0, key);
    state.current = next;
    if (scroll) target.current?.scrollIntoView?.({ block: 'start' });
  }, [qc, target, filter, fetching, key]);
}
