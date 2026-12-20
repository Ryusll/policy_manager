import { createElement, isValidElement, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

/*
 * 그린 화면의 단추를 눌러 보는 도구 (T-166 검토 반영).
 *
 * 단위 시험에는 브라우저(DOM)가 없어, `renderToStaticMarkup` 이 준 글자로는 '누르면 무엇이 불리는가'를 볼 수 없다. 그래서 그리는 중에
 * 함수 부품을 직접 불러 펼친 요소 나무를 남겨 두고, 거기서 단추·입력 칸의 onClick·onChange 를 꺼내 부른다. 부르는 것은 화면이 실제로
 * 단 그 함수다 — 소스 글자를 견주는 시험과 달리, 줄을 고쳐 써도 동작이 같으면 통과하고 동작이 바뀌면 실패한다.
 *
 * 한계
 * - `drawTree` 는 한 번 그린 것만 본다. 눌러서 바뀐 상태(useState)는 다시 그려지지 않는다 — 누른 뒤에는 넘겨받은 동작이 불렸는지,
 *   요청이 나갔는지 같은 바깥 결과를 본다. 누른 뒤 달라진 화면까지 보려면 `drawSteps` 를 쓴다(새 부품이 뜨는 변화는 못 본다 — 아래).
 * - 어느 쪽도 요청의 답이 온 뒤의 화면은 다시 그리지 못한다. 답을 받아 이어지는 흐름은 화면 밖 함수로 빼서 잰다(`lawLinkFindFlow.test.ts`).
 * - forwardRef·memo·Provider 는 펼치지 않고 자식만 따라간다. QueryClientProvider·Router 처럼 값을 내려 주는 것은 `wrap` 으로 바깥에 씌운다
 *   (나무 안에 두면 그 값이 아직 내려오지 않은 채 부품이 불린다).
 */

/** 화면 요소 하나 — 태그, 넘겨받은 속성(동작 포함), 자식 */
export type El = { tag: string; props: Record<string, unknown>; children: TreeNode[] };
export type TreeNode = El | string;

function build(node: ReactNode): TreeNode[] {
  if (node === null || node === undefined || typeof node === 'boolean') return [];
  if (typeof node === 'string' || typeof node === 'number') return [String(node)];
  if (Array.isArray(node)) return (node as ReactNode[]).flatMap((child) => build(child));
  if (!isValidElement(node)) return [];
  const { type, props } = node as ReactElement<Record<string, unknown> & { children?: ReactNode }>;
  if (typeof type === 'string') return [{ tag: type, props, children: build(props.children) }];
  // 함수 부품은 그리는 중에 직접 불러 펼친다 — 훅은 이 한 번의 그리기 안에서 차례대로 불려 그대로 돈다
  if (typeof type === 'function' && !(type.prototype as { isReactComponent?: unknown } | undefined)?.isReactComponent) {
    return build((type as (p: unknown) => ReactNode)(props));
  }
  return build(props.children);
}

type Wrap = (inner: ReactElement) => ReactElement;

/** 화면을 한 번 그려 요소 나무를 돌려준다. `wrap` — 값을 내려 주는 것(QueryClientProvider, Router)을 바깥에 씌운다 */
export function drawTree(node: ReactElement, wrap: Wrap = (inner) => inner): TreeNode[] {
  return drawSteps(node, [], wrap);
}

/**
 * 누른 뒤 달라진 화면까지 본다. `steps` 의 함수를 차례로, 그때 그린 나무를 주어 부른다 — 그 함수가 누른 단추가 상태(useState)를 바꾸면
 * 그 상태로 다시 그려 다음 함수에 넘긴다. 마지막 함수까지 부른 뒤의 화면을 돌려준다.
 *
 * 그리는 중에 바뀐 상태는 React 가 같은 부품을 곧바로 다시 그려 반영한다 — 그 길을 쓴다. 그래서 다시 그릴 때 훅을 쓰는 부품이 새로
 * 생기거나 사라지면 안 된다(React 가 '앞보다 훅이 많다'며 멈춘다). 고른 것이 바뀌는 것처럼 같은 부품이 다른 값으로 그려지는 변화는 볼 수
 * 있고, 누르면 다른 창이 뜨는 변화는 볼 수 없다 — 그런 줄은 흐름 함수의 시험과 소스 고정으로 지킨다.
 */
export function drawSteps(node: ReactElement, steps: ((tree: TreeNode[]) => void)[], wrap: Wrap = (inner) => inner): TreeNode[] {
  let tree: TreeNode[] = [];
  let done = 0;
  const Probe = () => {
    tree = build(node);
    if (done < steps.length) steps[done++](tree);
    return null;
  };
  renderToStaticMarkup(wrap(createElement(Probe)));
  // 상태를 바꾸지 않은 누름 뒤에는 다시 그려지지 않는다 — 그 뒤의 함수는 불리지 않았다
  if (done < steps.length) throw new Error(`${done}번째 누름이 화면을 바꾸지 않아 그 뒤 ${steps.length - done}개를 부르지 못했다`);
  return tree;
}

/** 요소와 그 아래의 글을 이어 붙인 것 — 아이콘처럼 글이 없는 것은 빠진다 */
export function textOf(node: TreeNode | TreeNode[]): string {
  if (typeof node === 'string') return node;
  return (Array.isArray(node) ? node : node.children).map((child) => textOf(child)).join('');
}

/** 조건에 맞는 요소 모두 — 그린 순서대로 */
export function findAll(nodes: TreeNode[], match: (el: El) => boolean): El[] {
  return nodes.flatMap((node) => (typeof node === 'string' ? [] : [...(match(node) ? [node] : []), ...findAll(node.children, match)]));
}

const only = (found: El[], what: string): El => {
  if (found.length !== 1) throw new Error(`${what}: ${found.length}개 (하나여야 한다)`);
  return found[0];
};

/** 글이 꼭 그것인 단추 하나 */
export const buttonOf = (nodes: TreeNode[], text: string): El =>
  only(
    findAll(nodes, (el) => el.tag === 'button' && textOf(el) === text),
    `단추 '${text}'`,
  );

/** `data-testid` 가 그것인 요소 하나 */
export const byTestId = (nodes: TreeNode[], id: string): El =>
  only(
    findAll(nodes, (el) => el.props['data-testid'] === id),
    `data-testid="${id}"`,
  );

export const isDisabled = (el: El): boolean => el.props.disabled === true;

const fire = (el: El, handler: 'onClick' | 'onChange'): void => {
  // 막힌 단추·칸은 브라우저에서 눌리지 않는다 — 그런 것을 누르려는 시험은 틀린 시험이다
  if (isDisabled(el)) throw new Error(`막혀 있어 누를 수 없다: <${el.tag}> ${textOf(el)}`);
  const fn = el.props[handler];
  if (typeof fn !== 'function') throw new Error(`${handler} 가 없다: <${el.tag}> ${textOf(el)}`);
  (fn as (event: unknown) => void)({ target: el, currentTarget: el, preventDefault: () => undefined, stopPropagation: () => undefined });
};

/** 단추를 누른다 */
export const press = (el: El): void => fire(el, 'onClick');
/** 체크 칸·입력 칸을 바꾼다 */
export const change = (el: El): void => fire(el, 'onChange');
