// UI layer (a11y): **押し続けた Enter・Space を、画面が替わった後の部品へ届かせない**（B879）。
//
// Enter を押している間、ブラウザは keydown を繰り返し送り、フォーカスのあるボタンをそのつど押す。メニューの
// ［バックアップから開く］を少し長く押すと、開いた一覧の先頭の行まで押され、開いていたプロジェクトが
// 入れ替わった。画面ごとに止めると次に足した画面で漏れるので、ダブルクリックの続き（`closed-screen-press.ts`）と
// 同じく、窓の捕捉段の 1 か所で止める。起動のときに `main.tsx` が 1 回だけ張る。
//
// 止めるのは、押し始めた部品と違う部品へ届いた繰り返しだけ。同じボタンを押し続ける操作（年送り）は止めない。
// 押し始めを受けていない繰り返し（OS のファイル選択の画面で押した Enter の続き）も止める。

import { isImeComposingKey } from '../ime-composition';
import { isTextEntryElement } from '../shell/focus-guard';

/** ボタンを押すキー。 */
const PRESS_KEYS: ReadonlySet<string> = new Set(['Enter', ' ']);

/** 窓に見張りを張る。返した関数で外す。 */
export function installHeldPressGuard(view: Window): () => void {
  /** 押しているキーと、押し始めを受けた部品。 */
  const startedOn = new Map<string, EventTarget | null>();

  const onKeyDown = (e: KeyboardEvent): void => {
    if (!PRESS_KEYS.has(e.key) || isImeComposingKey(e, false)) return;
    if (!e.repeat) {
      startedOn.set(e.key, e.target);
      return;
    }
    if (startedOn.get(e.key) === e.target) return;
    // 文字の欄の空白は、ボタンを押すのでなく文字を打つキー。
    if (e.key === ' ' && e.target instanceof Element && isTextEntryElement(e.target)) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  };
  const onKeyUp = (e: KeyboardEvent): void => {
    startedOn.delete(e.key);
  };

  view.addEventListener('keydown', onKeyDown, true);
  view.addEventListener('keyup', onKeyUp, true);
  return () => {
    view.removeEventListener('keydown', onKeyDown, true);
    view.removeEventListener('keyup', onKeyUp, true);
  };
}
