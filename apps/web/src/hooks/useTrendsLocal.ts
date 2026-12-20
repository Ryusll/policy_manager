import { useState } from 'react';
import { MEMO_CLOSED, type MemoEdit } from '../lib/trendsWrite';

/**
 * 입법 동향 화면 조각이 잠깐 쥐는 상태(T-243) — 서버에 보내기 전의 글과 열림 여부. 모두 React 상태 그대로다.
 * 이름을 붙여 한곳에 둔 까닭: 단위 시험은 DOM 없이 한 번 그린 결과만 본다. 시험이 이 모듈을 바꿔 끼워 '편집 중'·'입력한 뒤'의
 * 화면을 그리고, 누른 뒤 상태가 어떻게 바뀌는지를 잰다(tests/trendsPress.ts). 조회·저장 상태는 여기 두지 않는다(TanStack Query)
 */

/** 검토 항목 카드의 메모 편집 칸 */
export const useMemoEdit = () => useState<MemoEdit>(MEMO_CLOSED);

/** 관심 키워드 입력 칸에 쓰던 글 */
export const useKeywordDraft = () => useState('');

/** 관심 키워드 구역 — 펼쳤는가와, 입력 칸으로 포커스를 옮기라는 신호(값이 바뀔 때마다 한 번) */
export type KeywordsPanel = { open: boolean; focus: number };
export const useKeywordsPanel = () => useState<KeywordsPanel>({ open: false, focus: 0 });
