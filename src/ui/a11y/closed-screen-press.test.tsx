// B511: 閉じた画面へのダブルクリックの続きを、下の要素へ届かないようにする検査。画面ごとの実際の
// ダブルクリックは e2e/b511-double-click-closed-screen.spec.ts。

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { installClosedScreenPressGuard } from './closed-screen-press';

const TYPES = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click', 'dblclick'] as const;
const ONE_PRESS = ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'];

/** jsdom の代わりの `PointerEvent`（`MouseEvent` の別名）はポインタの番号と種類を持たないので、それらを持たせる。 */
class PointerEventWithPointer extends MouseEvent {
  readonly pointerId: number;
  readonly pointerType: string;
  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.pointerId = init.pointerId ?? 0;
    this.pointerType = init.pointerType ?? '';
  }
}

let uninstall: () => void;
let below: HTMLButtonElement;
let seen: string[];

beforeEach(() => {
  vi.stubGlobal('PointerEvent', PointerEventWithPointer);
  uninstall = installClosedScreenPressGuard(window);
  below = document.createElement('button');
  document.body.append(below);
  seen = [];
  for (const type of TYPES) below.addEventListener(type, () => seen.push(type));
});

afterEach(() => {
  uninstall();
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

/** 画面と背面の覆いを出す。［閉じる］か覆いの click で外れる。 */
function openScreen(): { readonly button: HTMLElement; readonly backdrop: HTMLElement } {
  const root = document.createElement('div');
  root.innerHTML = '<div class="backdrop"></div><div role="dialog" aria-modal="true"><button>閉じる</button></div>';
  document.body.append(root);
  const [backdrop, button] = [root.querySelector<HTMLElement>('.backdrop')!, root.querySelector('button')!];
  for (const el of [backdrop, button]) el.addEventListener('click', () => root.remove());
  return { button, backdrop };
}

/** ブラウザと同じ順の 1 回の押下。`detail` は連打の何回目か（`pointerdown`・`pointerup` は常に 0）。 */
function press(target: Element, detail: number, init: PointerEventInit = {}): MouseEvent {
  const base = { bubbles: true, cancelable: true, composed: true, button: 0, pointerId: 1, pointerType: 'mouse', ...init };
  target.dispatchEvent(new PointerEvent('pointerdown', base));
  const down = new MouseEvent('mousedown', { ...base, detail });
  target.dispatchEvent(down);
  target.dispatchEvent(new PointerEvent('pointerup', base));
  target.dispatchEvent(new MouseEvent('mouseup', { ...base, detail }));
  target.dispatchEvent(new MouseEvent('click', { ...base, detail }));
  if (detail === 2) target.dispatchEvent(new MouseEvent('dblclick', { ...base, detail }));
  return down;
}

describe('閉じた画面への連打の続き', () => {
  it.each(['button', 'backdrop'] as const)('%s で閉じた後の 2 回目と 3 回目は、何も届かず焦点も動かさない', (where) => {
    press(openScreen()[where], 1);
    expect(press(below, 2).defaultPrevented).toBe(true);
    press(below, 3);
    expect(seen).toEqual([]);
  });

  it.each([
    ['覆いの無い吹き出しが外れた', '<div role="dialog"><button>閉じる</button></div>', (el: HTMLElement) => el.remove()],
    ['吹き出しが hidden で隠れた', '<div role="dialog"><button>閉じる</button></div>', (el: HTMLElement) => { el.hidden = true; }],
    ['印を付けた一覧が外れた', '<div data-press-screen><button>閉じる</button></div>', (el: HTMLElement) => el.remove()],
  ] as const)('%s後の 2 回目も届かない', (_name, html, close) => {
    const root = document.createElement('div');
    root.innerHTML = html;
    document.body.append(root);
    const screen = root.firstElementChild as HTMLElement;
    screen.addEventListener('click', () => close(screen));
    press(screen.querySelector('button')!, 1);
    press(below, 2);
    expect(seen).toEqual([]);
    press(below, 1);
    expect(seen).toEqual(ONE_PRESS);
  });

  it('連打の途中で閉じても、その次から止める', () => {
    const { button } = openScreen();
    const root = button.closest('[aria-modal]')!.parentElement!;
    root.addEventListener('click', (e) => e.stopImmediatePropagation(), { capture: true, once: true });
    press(button, 1);
    expect(root.isConnected).toBe(true);
    press(button, 2);
    expect(root.isConnected).toBe(false);
    press(below, 3);
    expect(seen).toEqual([]);
  });

  it('次の画面が同じ場所に出ても、2 回目はその答えにならない。次の普通の 1 回は効く', () => {
    const first = openScreen().button;
    let next: HTMLElement | null = null;
    first.addEventListener('click', () => { next = openScreen().button; });
    press(first, 1);
    press(next!, 2);
    expect(next!.isConnected).toBe(true);
    press(next!, 1);
    expect(next!.isConnected).toBe(false);
  });

  it('画面の中で入れ替わる問い（data-press-screen）が消えたら、残った画面にも届かない', () => {
    const { button } = openScreen();
    const dialog = button.parentElement!;
    dialog.insertAdjacentHTML('beforeend', '<div data-press-screen><button>戻る</button></div>');
    const question = dialog.querySelector('[data-press-screen]')!;
    const back = question.querySelector('button')!;
    back.addEventListener('click', () => question.remove());
    press(back, 1);
    press(button, 2);
    expect(button.isConnected).toBe(true);
  });
});

describe('止めないもの', () => {
  it('閉じた直後の普通の 1 回は、待たずに・同じ順で・1 回ずつ届き、中身も同じ', () => {
    press(openScreen().button, 1, { clientX: 5, clientY: 6 });
    const got = vi.fn();
    below.addEventListener('pointerdown', (e) =>
      got(e.clientX, e.clientY, e.button, e.buttons, e.pointerId, e.pointerType, e.ctrlKey));
    press(below, 1, { clientX: 5, clientY: 6, buttons: 1, pointerId: 7, ctrlKey: true });
    expect(seen).toEqual(ONE_PRESS);
    expect(got.mock.calls).toEqual([[5, 6, 0, 1, 7, 'mouse', true]]);
  });

  it('その 1 回から始まるダブルクリックは、2 回目も届く', () => {
    press(openScreen().button, 1);
    press(below, 1);
    press(below, 2);
    expect(seen).toEqual([...ONE_PRESS, ...ONE_PRESS, 'dblclick']);
  });

  it('閉じずに残る画面の中の連打と、画面と関係ない連打は届く', () => {
    const { button } = openScreen();
    const root = button.closest('[aria-modal]')!.parentElement!;
    root.addEventListener('click', (e) => e.stopPropagation(), true);
    const clicks = vi.fn();
    root.addEventListener('click', clicks, true);
    press(button, 1);
    press(button, 2);
    expect(clicks).toHaveBeenCalledTimes(2);
    press(below, 1);
    press(below, 2);
    expect(seen).toEqual([...ONE_PRESS, ...ONE_PRESS, 'dblclick']);
  });

  it('止めた後に鍵盤で押したボタン（click の detail が 0）は届く', () => {
    press(openScreen().button, 1);
    press(below, 2);
    below.click();
    expect(seen).toEqual(['click']);
  });

  it.each(['touch', 'pen', ''])('すぐ後に mousedown が続かない押下（種類「%s」）の pointerdown は預からず、その場で届く', (pointerType) => {
    press(openScreen().button, 1);
    below.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, pointerType }));
    expect(seen).toEqual(['pointerdown']);
  });

  it.each(['touch', 'pen'])('%s で続けて押しても、離した後に来る mousedown まで全部届き、出し直さない', (pointerType) => {
    press(openScreen().button, 1);
    const init = { bubbles: true, cancelable: true, pointerType };
    below.dispatchEvent(new PointerEvent('pointerdown', init));
    below.dispatchEvent(new PointerEvent('pointerup', init));
    for (const type of ['mousedown', 'mouseup', 'click']) {
      below.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, detail: 2 }));
    }
    expect(seen).toEqual(['pointerdown', 'pointerup', 'mousedown', 'mouseup', 'click']);
  });

  it('外を押した pointerdown で閉じる吹き出しは、連打の 2 回目が外に落ちても、押下と離しが揃って届く', () => {
    const popover = document.createElement('div');
    popover.setAttribute('role', 'dialog');
    popover.innerHTML = '<button>度分秒</button>';
    document.body.append(popover);
    press(popover.querySelector('button')!, 1);
    document.addEventListener('pointerdown', () => { popover.hidden = true; }, { capture: true, once: true });
    press(below, 2);
    expect(popover.hidden).toBe(true);
    expect(seen).toEqual([...ONE_PRESS, 'dblclick']);
  });

  it('出し直した pointerdown を部品が断ったら、本物と同じく mousedown と mouseup は届かない。次の押下は届く', () => {
    press(openScreen().button, 1);
    below.addEventListener('pointerdown', (e) => e.preventDefault(), { once: true });
    press(below, 1);
    expect(seen).toEqual(['pointerdown', 'pointerup', 'click']);
    seen.length = 0;
    press(below, 1);
    expect(seen).toEqual(ONE_PRESS);
  });

  it('止めた押下の途中で別のボタンを押して離しても、どちらも届かない', () => {
    press(openScreen().button, 1);
    const base = { bubbles: true, cancelable: true, pointerType: 'mouse' };
    below.dispatchEvent(new PointerEvent('pointerdown', base));
    below.dispatchEvent(new MouseEvent('mousedown', { ...base, detail: 2 }));
    below.dispatchEvent(new MouseEvent('mousedown', { ...base, button: 2, detail: 1 }));
    below.dispatchEvent(new MouseEvent('mouseup', { ...base, button: 2, detail: 1 }));
    expect(seen).toEqual([]);
  });
});
