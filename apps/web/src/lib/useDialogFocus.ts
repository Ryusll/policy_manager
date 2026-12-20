import { useEffect, useRef } from 'react';

/**
 * 창이 열리면 초점을 창으로 옮기고, 닫히면 열기 전 자리로 돌려놓는다(T-166) — 키보드로 연 사람이 창 뒤 화면을 헤매지 않고,
 * Enter·Space 가 창 뒤의 단추를 다시 누르지 않게. 돌려받은 ref 를 창(tabIndex=-1)에 건다.
 *
 * 돌아갈 단추가 그사이 막혔으면(목록을 새로 받는 중의 확정 단추) 그 단추가 든 창으로 돌린다 — 막힌 단추는 초점을 받지 못해
 * 초점이 문서 처음으로 떨어진다.
 */
export function useDialogFocus<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  useEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ref.current?.focus();
    return () => {
      if (!before || !before.isConnected) return;
      // 초점을 돌려놓으며 화면을 굴리지 않는다 — 닫으면서 다른 곳으로 옮겨 가는 동작(조문 열기)을 되돌리지 않게
      if (before.matches(':disabled')) before.closest<HTMLElement>('[role="dialog"]')?.focus({ preventScroll: true });
      else before.focus({ preventScroll: true });
    };
  }, []);
  return ref;
}
