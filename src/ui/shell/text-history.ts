// 文字と数値の欄の Ctrl+Z・Ctrl+Y。
//
// ブラウザの取り消しは画面全体で 1 本なので、いまの欄に戻す文字が無いと別の欄の値を戻してしまう。
// そのため欄ごとに履歴を持ち、ブラウザの取り消しは止める（{@link attachTextHistory}）。
//
// - 続けて打った文字は 1 回で戻す。打つと消すの切り替わり・カーソルの移動・改行・貼り付け・変換の 1
//   回ごとに区切る。数値の欄はカーソルの位置を読めないので、カーソルを動かすキーとポインタの押下で
//   区切る。
// - 日本語の変換の途中では何もしない。
// - 矢印キーや上下のボタンで変えた数値は、履歴に数えない。
// - 欄の値をプログラムが書き替えたら履歴を捨てる。値が同じまま対象が替わる欄は、囲む要素の
//   `data-text-history-key` を変えて捨てる。

import { isTextEntryElement } from './focus-guard';

/** 値を変えると、中の欄の履歴を捨てる印。 */
const KEY_ATTRIBUTE = 'data-text-history-key';
/** この印の付いた要素の中の欄は、どれか 1 つにでも履歴があれば、すべて「履歴あり」を返す。 */
const GROUP_ATTRIBUTE = 'data-text-history-group';
/** 1 つの欄で覚えておく回数の上限。 */
const MAX_STEPS = 200;
/**
 * カーソルを移動するキー。上下の矢印は数値を変えるキーで、`input` イベントのほうで区切るので
 * 含めない。
 */
const CARET_KEYS: ReadonlySet<string> = new Set(['ArrowLeft', 'ArrowRight', 'Home', 'End']);

type TextField = HTMLInputElement | HTMLTextAreaElement;

interface FieldState {
  readonly value: string;
  /** 選んでいる範囲。数値の欄では読めないので null。 */
  readonly start: number | null;
  readonly end: number | null;
}

interface FieldHistory {
  readonly key: string | null;
  readonly undo: FieldState[];
  readonly redo: FieldState[];
  /** 続けて打っている文字の種類。null なら次の文字から新しい 1 回分。 */
  run: 'insert' | 'delete' | 'compose' | null;
  /**
   * 日本語の変換の途中か。変換中の取り消しのイベントには `isComposing` が付かないので、別に
   * 保持する。
   */
  composing: boolean;
  /** 最後に見た欄の姿。値がこれと違えば、プログラムが書き替えている。 */
  last: FieldState;
}

const histories = new WeakMap<TextField, FieldHistory>();
/** 履歴から書き戻している最中か（自分の `input` を打鍵と数えない）。 */
let stepping = false;

export type TextHistoryStep = 'undo' | 'redo';

/** `target` が文字か数値を打つ欄なら返す（選ぶだけの欄は含まない）。 */
export function textFieldOf(target: EventTarget | null): TextField | null {
  if (!(target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement)) return null;
  return isTextEntryElement(target) ? target : null;
}

function stateOf(field: TextField): FieldState {
  return { value: field.value, start: field.selectionStart, end: field.selectionEnd };
}

function historyOf(field: TextField): FieldHistory {
  const key = field.closest(`[${KEY_ATTRIBUTE}]`)?.getAttribute(KEY_ATTRIBUTE) ?? null;
  const known = histories.get(field);
  if (known !== undefined && known.key === key && known.last.value === field.value) return known;
  const fresh: FieldHistory = { key, undo: [], redo: [], run: null, composing: false, last: stateOf(field) };
  histories.set(field, fresh);
  return fresh;
}

/** この欄が日本語の変換中か。 */
export function isComposingIn(field: TextField): boolean {
  return historyOf(field).composing;
}

/** この欄（印のある組の中なら、組のどれかの欄）に、戻すかやり直す文字が残っているか。 */
export function hasTextHistory(field: TextField): boolean {
  const group = field.closest(`[${GROUP_ATTRIBUTE}]`);
  const fields = group === null ? [field] : [...group.querySelectorAll('input, textarea')];
  return fields.some((each) => {
    const known = textFieldOf(each);
    if (known === null) return false;
    const { undo, redo } = historyOf(known);
    return undo.length > 0 || redo.length > 0;
  });
}

/** 打った文字を 1 回分戻す／やり直す。戻すものが無ければ false。 */
export function stepTextHistory(field: TextField, step: TextHistoryStep): boolean {
  if (field.readOnly || field.disabled) return false;
  const history = historyOf(field);
  const [from, to] = step === 'undo' ? [history.undo, history.redo] : [history.redo, history.undo];
  let next = from.pop();
  // 入力前と同じ状態は飛ばす。数値として読めない文字は値が空に見えるので、飛ばさない。
  while (next !== undefined && next.value === field.value && !field.validity.badInput) next = from.pop();
  if (next === undefined) return false;
  to.push(stateOf(field));
  history.run = null;
  stepping = true;
  try {
    // React は要素の `value` への代入を変更とみなさないので、プロトタイプの setter で書く。
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, next.value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  } finally {
    stepping = false;
  }
  if (next.start !== null && next.end !== null) field.setSelectionRange(next.start, next.end);
  history.last = stateOf(field);
  // 複数行の欄では、フォーカスを設定し直して、戻した位置までスクロールさせる。1 行の欄は、
  // フォーカスが外れると確定するものがあるので行わない。
  if (field instanceof HTMLTextAreaElement && field.ownerDocument.activeElement === field) {
    field.blur();
    field.focus();
  }
  return true;
}

function runOf(e: InputEvent): FieldHistory['run'] {
  if (e.isComposing || e.inputType.includes('Composition')) return 'compose';
  if (e.inputType === 'insertText' || e.inputType === 'insertLineBreak') return 'insert';
  if (e.inputType === 'deleteContentBackward' || e.inputType === 'deleteContentForward') return 'delete';
  return null;
}

/** `doc` 内のすべての入力欄のキー入力を記録し始め、ブラウザ標準の文字の取り消しを止める。戻り値の関数で解除する。 */
export function attachTextHistory(doc: Document): () => void {
  const onFocusIn = (e: FocusEvent): void => {
    const field = textFieldOf(e.target);
    if (field !== null) Object.assign(historyOf(field), { run: null, composing: false });
  };
  const onComposition = (e: CompositionEvent): void => {
    const field = textFieldOf(e.target);
    if (field !== null) Object.assign(historyOf(field), { run: null, composing: e.type === 'compositionstart' });
  };
  const onBeforeInput = (e: InputEvent): void => {
    if (e.inputType === 'historyUndo' || e.inputType === 'historyRedo') {
      // ここへ来るのは、元に戻す履歴の無い欄での Ctrl+Z・Ctrl+Y と、Alt+Backspace など。`e.target`
      // は使わない。Chromium は、フォーカスのある欄ではなく、直前に編集した別の欄へイベントを送る
      // （crbug.com/326117120）。
      e.preventDefault();
      const field = textFieldOf(doc.activeElement);
      if (field !== null && !isComposingIn(field)) stepTextHistory(field, e.inputType === 'historyUndo' ? 'undo' : 'redo');
      return;
    }
    const field = textFieldOf(e.target);
    if (field === null) return;
    const history = historyOf(field);
    const now = stateOf(field);
    const moved = now.start !== history.last.start || now.end !== history.last.end;
    if (moved && runOf(e) !== 'compose') history.run = null;
    history.last = now;
  };
  const onInput = (e: Event): void => {
    const field = textFieldOf(e.target);
    if (field === null || stepping) return;
    const history = histories.get(field);
    if (history === undefined) return;
    // 文字の入力は種類の付いた `InputEvent`、矢印キーと上下のボタンは種類の無い `Event` で届く。
    const typed = e instanceof InputEvent && e.inputType !== '';
    const run = typed ? runOf(e) : null;
    const breaksLine = e instanceof InputEvent && e.inputType === 'insertLineBreak';
    if (typed && (run === null || run !== history.run || breaksLine)) {
      history.undo.push(history.last);
      if (history.undo.length > MAX_STEPS) history.undo.shift();
    }
    history.run = run;
    history.redo.length = 0;
    history.last = stateOf(field);
  };
  /** 数値の入力欄でカーソルまたは選択範囲が動く可能性がある操作。次の文字から新しい入力のまとまりにする。 */
  const breakUnreadableRun = (target: EventTarget | null): void => {
    const field = textFieldOf(target);
    if (field === null || field.selectionStart !== null) return;
    const history = historyOf(field);
    if (!history.composing) history.run = null;
  };
  const onKeyDown = (e: KeyboardEvent): void => {
    const selectsAll = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a';
    if (selectsAll || CARET_KEYS.has(e.key)) breakUnreadableRun(e.target);
  };
  const onPointerDown = (e: PointerEvent): void => breakUnreadableRun(e.target);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('pointerdown', onPointerDown, true);
  doc.addEventListener('focusin', onFocusIn);
  doc.addEventListener('compositionstart', onComposition, true);
  doc.addEventListener('compositionend', onComposition, true);
  doc.addEventListener('beforeinput', onBeforeInput, true);
  doc.addEventListener('input', onInput);
  return () => {
    doc.removeEventListener('keydown', onKeyDown, true);
    doc.removeEventListener('pointerdown', onPointerDown, true);
    doc.removeEventListener('focusin', onFocusIn);
    doc.removeEventListener('compositionstart', onComposition, true);
    doc.removeEventListener('compositionend', onComposition, true);
    doc.removeEventListener('beforeinput', onBeforeInput, true);
    doc.removeEventListener('input', onInput);
  };
}
