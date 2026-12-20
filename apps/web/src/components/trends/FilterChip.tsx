import type { ReactNode } from 'react';
import { clsx } from 'clsx';

/** 거르기 단추 — 눌린 것을 `aria-pressed` 와 색으로 함께 알린다. 검토 항목의 상태, 전체 동향의 종류·기간이 같이 쓴다 */
export default function FilterChip({
  pressed,
  onClick,
  testId,
  children,
}: {
  pressed: boolean;
  onClick: () => void;
  testId?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      onClick={onClick}
      className={clsx(
        'px-2.5 py-1 rounded text-xs border',
        pressed ? 'bg-navy-700 text-white border-navy-700' : 'bg-white text-gray-700 border-gray-300 hover:border-navy-300',
      )}
      data-testid={testId}
    >
      {children}
    </button>
  );
}
