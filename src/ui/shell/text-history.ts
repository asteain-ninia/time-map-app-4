// 文字と数値の欄の、Ctrl+Z・Ctrl+Y（B499・B507）。
//
// ブラウザの文字の取り消しは画面全体で 1 本なので、いまの欄に戻す文字が無いと、前に書き替えた別の欄（年の欄など）の
// 値を戻す。欄に戻す文字が残っているかはブラウザに訊けないので、打った文字の履歴を欄ごとにここで持ち、ブラウザの
// 取り消しはどこでも使わない（{@link attachTextHistory} が 1 か所で止める）。
//
// - 続けて打った文字は 1 回で戻す。打つと消すの切り替わり・カーソルの移動・改行・貼り付け・変換の 1 回ごとに区切る。
//   数値の欄はカーソルの位置を読めないので、カーソルや選択を動かす打鍵とポインタの押下で区切る。
// - 日本語の変換の途中では何もしない。
// - 矢印キーや上下のボタンで変えた数値は打った文字ではないので、履歴に数えない。
// - 欄の値をプログラムが書き替えたら、履歴を捨てる。値が同じまま中身の相手が替わる欄（右サイドバーで別の地物を
//   選んだとき、年を確定したときなど）は、囲む要素の `data-text-history-key` の値を変えて捨てる。

import { isTextEntryElement } from './focus-guard';

/** 値を変えると、中の欄の履歴を捨てる印。 */
const KEY_ATTRIBUTE = 'data-text-history-key';
/** この印の付いた要素の中の欄は、どれか 1 つにでも履歴があれば、全部「履歴あり」と答える。 */
const GROUP_ATTRIBUTE = 'data-text-history-group';
/** 1 つの欄で覚えておく回数の上限。 */
const MAX_STEPS = 200;
/**
 * カーソルを移動するキー。上下の矢印キーは数値を変更するキーであり、値が変わったときの `input` イベントで
 * 履歴が区切られるため含めない。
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
  /** 日本語の変換の途中か。変換中の取り消しの合図には `isComposing` が載らないので、自分で覚える。 */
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

/**
 * この欄が日本語の変換中かどうか。キー入力に変換中のフラグが載らない環境でも判定できるよう、保持している値で
 * 返す。
 */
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
  // 変換を取り消したときなど、入力前と同じ状態はスキップする。数値として解釈できない文字は値が空に見えるため、
  // スキップしない。
  while (next !== undefined && next.value === field.value && !field.validity.badInput) next = from.pop();
  if (next === undefined) return false;
  to.push(stateOf(field));
  history.run = null;
  stepping = true;
  try {
    // React は要素自身の `value` への代入を変更と見なさないので、元の書き込み口から書く。
    const prototype = field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    Object.getOwnPropertyDescriptor(prototype, 'value')?.set?.call(field, next.value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  } finally {
    stepping = false;
  }
  if (next.start !== null && next.end !== null) field.setSelectionRange(next.start, next.end);
  history.last = stateOf(field);
  // 複数行の入力欄では、戻した位置が見えるまでスクロールする。フォーカスを設定し直すとブラウザが
  // カーソル位置までスクロールする。1 行の入力欄はフォーカスが外れると確定・取りやめを
  // 行うものがあるため、設定し直さない。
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

/** `doc` の全部の欄の打鍵を覚え始め、ブラウザの文字の取り消しを止める。戻り値で外す。 */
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
      // Ctrl+Z・Ctrl+Y は `useShortcuts` が先に処理する。ここに到達するのは、元に戻す履歴がない入力欄での
      // Ctrl+Z・Ctrl+Y と、Alt+Backspace などの別のキー入力である。イベントの送信先（`e.target`）は使わない。
      // Chromium は、フォーカスのある入力欄ではなく、ブラウザが元に戻そうとしている文字を含む入力欄（直前に
      // 編集した別の欄）へイベントを送るためである（crbug.com/326117120）。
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
    // 打鍵・貼り付け・削除は種類の付いた `InputEvent`、矢印キーと上下のボタンは種類の無い `Event` で届く。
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
  /** 数値の欄でカーソルか選択が動きうる操作。次の文字から新しい 1 回分にする。 */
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
