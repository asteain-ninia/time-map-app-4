// フォーカスのある部品がキーボードを使うときに、アプリのショートカットを止めるための判定。
//
// 止めないと、入力欄の Delete が地物を消し、Ctrl+Z が文字でなく編集を取り消す。

/** 判定に使う、フォーカスのある要素の情報。 */
export interface EditableTargetDescriptor {
  /** 大文字のタグ名（'INPUT' など）。 */
  readonly tagName: string;
  /** `<input type>`。INPUT でないか、指定が無ければ null。 */
  readonly inputType: string | null;
  /** 要素か祖先が contenteditable か。 */
  readonly isContentEditable: boolean;
  /**
   * 未確定の入力が無いことが、入力欄に示されているか（`data-pristine="true"`）。真のときだけ、取り
   * 消しなどの少数のキーを通す。
   */
  readonly pristine: boolean;
  /**
   * ショートカットを通してよいことが、部品に示されているか（`data-global-shortcuts="true"`）。
   * 時間軸のスライダーが使う。文字入力欄に付いていても無効にする。
   */
  readonly globalShortcuts?: boolean | undefined;
}

/** 文字を打つ `<input type>`。 */
const TEXT_INPUT_TYPES: ReadonlySet<string> = new Set([
  'text',
  'number',
  'search',
  'url',
  'email',
  'tel',
  'password',
]);

/** 文字を編集する要素か。 */
export function isEditableTarget(target: EditableTargetDescriptor | null): boolean {
  if (target === null) return false;
  if (target.isContentEditable) return true;
  switch (target.tagName) {
    case 'TEXTAREA':
    case 'SELECT':
      return true;
    case 'INPUT':
      // type の無い `<input>` は文字の欄。
      return target.inputType === null || TEXT_INPUT_TYPES.has(target.inputType.toLowerCase());
    default:
      return false;
  }
}

/**
 * 文字は入力しないが、キー操作を自分で使う部品。ショートカットを止めないと、スライダーの操作中の
 * Delete で地物が消える。
 */
const SHORTCUT_BLOCKING_INPUT_TYPES: ReadonlySet<string> = new Set(['range']);

/** アプリのショートカットを止める部品か。 */
export function blocksGlobalShortcuts(target: EditableTargetDescriptor | null): boolean {
  if (target === null) return false;
  // 文字の欄は、通してよいと示していても止める。
  if (isEditableTarget(target)) return true;
  if (target.tagName !== 'INPUT') return false;
  if (target.globalShortcuts === true) return false;
  return (
    target.inputType !== null &&
    SHORTCUT_BLOCKING_INPUT_TYPES.has(target.inputType.toLowerCase())
  );
}

/**
 * スライダーがショートカットを止めているか。文字入力欄と違い、スライダーは Delete や Ctrl+Z を
 * 自分で使わないため、止めた理由を知らせる必要がある。
 */
export function isShortcutBlockingSlider(target: EditableTargetDescriptor | null): boolean {
  return blocksGlobalShortcuts(target) && !isEditableTarget(target);
}

/**
 * フォーカスがあるときに、スペースキーで押される部品。再生のショートカットも通すと、1 回で 2 つの
 * 操作が動く。
 */
const SPACE_ACTIVATED_INPUT_TYPES: ReadonlySet<string> = new Set([
  'button',
  'submit',
  'reset',
  'checkbox',
  'radio',
  'file',
  'color',
]);

export function consumesSpaceNatively(target: EditableTargetDescriptor | null): boolean {
  if (target === null) return false;
  switch (target.tagName) {
    case 'BUTTON':
    case 'A':
    case 'SUMMARY':
      return true;
    case 'INPUT':
      return (
        target.inputType !== null &&
        SPACE_ACTIVATED_INPUT_TYPES.has(target.inputType.toLowerCase())
      );
    default:
      return false;
  }
}

/**
 * キーイベントから、フォーカスのある要素の情報を取得する。`e.target` が要素でなければ
 * `document.activeElement` を確認する。要素が無ければ null。
 */
export function editableTargetFromEvent(e: KeyboardEvent): EditableTargetDescriptor | null {
  const raw =
    e.target instanceof Element
      ? e.target
      : typeof document !== 'undefined'
        ? document.activeElement
        : null;
  if (!(raw instanceof Element)) return null;
  const inputType =
    raw instanceof HTMLInputElement ? raw.getAttribute('type') : null;
  return {
    tagName: raw.tagName,
    inputType,
    isContentEditable: readContentEditable(raw),
    pristine: raw.getAttribute('data-pristine') === 'true',
    globalShortcuts: raw.getAttribute('data-global-shortcuts') === 'true',
  };
}

/** 要素が文字を打つ欄か。 */
export function isTextEntryElement(el: Element): boolean {
  const inputType = el instanceof HTMLInputElement ? el.getAttribute('type') : null;
  return isEditableTarget({
    tagName: el.tagName,
    inputType,
    isContentEditable: readContentEditable(el),
    pristine: false,
  });
}

/** 属性も見るのは、jsdom に `isContentEditable` が無いため。 */
function readContentEditable(el: Element): boolean {
  if (el instanceof HTMLElement && el.isContentEditable) return true;
  const attr = el.getAttribute('contenteditable');
  if (attr === null) return false;
  const value = attr.toLowerCase();
  return value === '' || value === 'true' || value === 'plaintext-only';
}
