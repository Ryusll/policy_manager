/**
 * 오래 도는 계산이 다른 요청을 막지 않게 틈을 준다(T-165 검토 반영).
 *
 * Node 는 요청을 한 줄기에서 받는다 — 기다림 없이 이어지는 계산은 그동안 모든 회사의 요청을 세운다. 조문 수백 개를 차례로 훑는 것처럼
 * 한 건은 짧고 건수가 많은 일은 건과 건 사이에 `await pause()` 를 넣는다. 마지막으로 틈을 준 뒤 `everyMs` 가 지났을 때만 실제로
 * 비켜 주므로(setImmediate — 밀린 요청을 받고 돌아온다) 짧은 일에는 비용이 없다.
 *
 * 한 건이 길면 소용없다 — 한 건 안의 계산은 끊지 못한다. 한 건이 입력 길이에 비례하는 시간 안에 끝나는 것은 그 계산이 지킨다.
 */
export function breather(everyMs = 20): () => Promise<void> {
  let last = Date.now();
  return async () => {
    if (Date.now() - last < everyMs) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
    last = Date.now();
  };
}
