// 形を確定した後に、右サイドバーに出す新しい地物の入力欄。地図を覆わないので、名前を入れながら形を
// 確かめられる。表示する中身は {@link AddDraftStore} から受け取る。

import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';

import {
  createBasicAttributes,
  createColorInfo,
  withFillOpacity,
  DECORATIVE_OPEN_END_YEAR,
  DEFAULT_NEW_FEATURE_FILL_OPACITY,
  type BasicAttributes,
  type ColorInfo,
} from '../../domain/attributes';
import {
  autoColorDefaultAppliesFor,
  parentSelectableFor,
  type ParentCandidate,
} from '../../domain/add/index';
import type { NewFeatureProperties } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';

import type { AddDraftPrompt, AddDraftStore } from './add-draft-store';
import { ADD_STRINGS } from './strings';

// 新しい地物の既定の色。塗りは重なった面が見えるように少し透かし、選択表示色は透かさない。
// 自動配色を許すかは、設定で決まる。
function defaultColorFor(autoColorEnabled: boolean): ColorInfo {
  return withFillOpacity(
    createColorInfo(autoColorEnabled, '#90caf9', '#ffb300', '#0d47a1'),
    DEFAULT_NEW_FEATURE_FILL_OPACITY,
  );
}

/** 上位領域が終わる時点と、下位領域も一緒に終わるか。 */
export interface ParentEnd {
  readonly at: TimePoint;
  readonly withChildren: boolean;
}

export interface AddPropertyFormProps {
  /** 上位領域の欄を出すか（面だけ。FR-77）。 */
  readonly showParent: boolean;
  /** いま見ている年の、上位領域の候補。 */
  readonly parentCandidates: readonly ParentCandidate[];
  /** 現在の記録で存在する区間の終わり。上位領域の候補を出すときだけ、添え書きのために読む。 */
  readonly parentEndAt?: (featureId: FeatureId, at: TimePoint) => ParentEnd | null;
  /** 上位領域の既定。決まらなければ null。 */
  readonly defaultParentId: FeatureId | null;
  /** いま見ている時点。画面には月日まで出し、表示用の開始年にはその年を入れる。 */
  readonly currentTime: TimePoint;
  /** 上位領域を選んだ。null は最上位。 */
  readonly onChooseParent: (featureId: FeatureId | null) => void;
  /** ［保存］を押した。 */
  readonly onSave: (properties: NewFeatureProperties) => void;
  /** 追加をやめる。 */
  readonly onCancel: () => void;
  /** 保存中に［保存］に出す文。指定している間は、ボタンを押せない。 */
  readonly busyLabel?: string | null;
  readonly busy?: boolean;
  /** 欄の先頭に出す 1 文。 */
  readonly note?: string | null;
  /** 入力があるかどうかが変わったら呼ぶ。 */
  readonly onDirtyChange?: (dirty: boolean) => void;
  /** 欄の中身が変わった知らせ。`name` は名前の欄の中身。 */
  readonly onFieldsChange?: (name: string) => void;
  /** 入力の最初の値との差。履歴操作の前の確認に使う。 */
  readonly onInputModified?: (modified: boolean) => void;
  /** 名前・種別の欄の最初の中身。開いた後は、変えても反映しない。 */
  readonly initialName?: string;
  readonly initialKindLabel?: string;
  /**
   * 自動配色を許可するかどうかの設定を、保存時に取得する関数。省略時は「有効」。フォームを
   * 開いている間に設定が変わることがあるので、値ではなく関数で渡す。
   */
  readonly autoColorDefault?: () => boolean;
  /** 設定の既定をこの地物に適用するか。点と線は自動配色の対象ではないので、偽にする。 */
  readonly applyAutoColorDefault?: boolean;
}

export function AddPropertyForm(props: AddPropertyFormProps): JSX.Element {
  const {
    showParent,
    parentCandidates,
    defaultParentId,
    currentTime,
    onChooseParent,
    onSave,
    onCancel,
  } = props;
  const busyLabel = props.busyLabel ?? null;
  const busy = props.busy === true || busyLabel !== null;
  const [name, setName] = useState(props.initialName ?? '');
  const [kindLabel, setKindLabel] = useState(props.initialKindLabel ?? '');
  const initialText = useRef({ name, kindLabel }).current;
  const onInputModified = props.onInputModified;
  useLayoutEffect(() => () => onInputModified?.(false), [onInputModified]);
  useLayoutEffect(() => {
    onInputModified?.(name !== initialText.name || kindLabel !== initialText.kindLabel);
  }, [name, kindLabel, initialText, onInputModified]);
  // 入力があるかどうかを、変わったときだけ知らせる。
  const dirty = name.length > 0 || kindLabel.length > 0;
  const onDirtyChange = props.onDirtyChange;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // 上位領域の既定値は、欄を表示した後に決まることがある。`defaultValue` では最初の値しか
  // 効かないので、選択中の値を状態として持つ。
  const [parentValue, setParentValue] = useState(defaultParentId ?? '');
  const lastDefaultRef = useRef(defaultParentId);
  if (lastDefaultRef.current !== defaultParentId) {
    // 既定が変わったら、欄も合わせる。
    lastDefaultRef.current = defaultParentId;
    setParentValue(defaultParentId ?? '');
  }

  const parentEndAt = props.parentEndAt;
  const parentOptions = useMemo(() => {
    if (!showParent) return [];
    return parentCandidates.map((candidate) => {
      // その年に存在しない候補には、終了年を付けない。
      const end = candidate.absent === true ? null : parentEndAt?.(candidate.featureId, currentTime) ?? null;
      const label = candidate.absent === true
        ? ADD_STRINGS.parentAbsentNote(candidate.displayName, formatThisTime(currentTime))
        : end === null ? candidate.displayName : ADD_STRINGS.parentEndNote(candidate.displayName, formatTimePoint(end.at), end.withChildren);
      return { featureId: candidate.featureId, label };
    });
  }, [showParent, parentCandidates, parentEndAt, currentTime]);

  const onFieldsChange = props.onFieldsChange;
  useLayoutEffect(() => {
    onFieldsChange?.(name);
  }, [name, kindLabel, parentValue, onFieldsChange]);

  const submit = (): void => {
    // 保存中の Enter で、もう 1 度送らない。
    if (busy) return;
    // 表示用の年は、いま見ている年から「継続中」まで。
    const attributes: BasicAttributes = createBasicAttributes(name, currentTime.year, DECORATIVE_OPEN_END_YEAR);
    const trimmedKind = kindLabel.trim();
    const color = defaultColorFor(
      props.applyAutoColorDefault === false ? true : (props.autoColorDefault?.() ?? true),
    );
    const properties: NewFeatureProperties =
      trimmedKind === ''
        ? { attributes, color }
        : { attributes, color, kindLabel: trimmedKind };
    onSave(properties);
  };

  return (
    <form
      className="add-property-form"
      data-testid="add-property-form"
      // どちらかの欄に入力した文字がある間は、もう片方の空の欄での Ctrl+Z も、地図の取り消しとして
      // 扱わない。
      data-text-history-group=""
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      // 長押しの Enter キーでは保存しない。形を確定した Enter キーを押し続けると、
      // 開いたばかりのこの欄に連続入力が入り、名前を入れる前に保存されてしまう。
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      <h2 className="add-property-form__title">{ADD_STRINGS.formTitle}</h2>

      {/* 欄だけを巻き取る。［保存］はこの外に置き、窓が低くても区画の中に残す。 */}
      <div className="add-property-form__body" data-testid="add-form-body">
        {props.note !== undefined && props.note !== null && (
          <p className="add-property-form__note" data-testid="add-form-note">
            {props.note}
          </p>
        )}
        {/* 入力が無いことを `data-pristine` で示す。Escape でやめるときに確認を出すかを、
           これで決める。 */}
        <label className="add-property-form__field">
          {ADD_STRINGS.fieldName}
          <input
            type="text"
            data-testid="add-name"
            readOnly={busy}
            value={name}
            data-pristine={dirty ? 'false' : 'true'}
            onChange={(e) => setName(e.target.value)}
            autoFocus
          />
        </label>

        <label className="add-property-form__field">
          {ADD_STRINGS.fieldKindLabel}
          <input
            type="text"
            data-testid="add-kind-label"
            readOnly={busy}
            value={kindLabel}
            data-pristine={dirty ? 'false' : 'true'}
            onChange={(e) => setKindLabel(e.target.value)}
            placeholder={ADD_STRINGS.fieldKindLabelHint}
          />
        </label>

        {showParent && (
          <label className="add-property-form__field">
            {ADD_STRINGS.fieldParent}
            <select
              data-testid="add-parent"
              disabled={busy}
              value={parentValue}
              title={parentValue === '' ? ADD_STRINGS.parentNone : parentOptions.find((c) => c.featureId === parentValue)?.label}
              onChange={(e) => {
                setParentValue(e.target.value);
                onChooseParent(e.target.value === '' ? null : (e.target.value as FeatureId));
              }}
            >
              <option value="">{ADD_STRINGS.parentNone}</option>
              {parentOptions.map((c) => (
                <option key={c.featureId} value={c.featureId}>
                  {c.label}
                </option>
              ))}
            </select>
          </label>
        )}

        {/* 何年に記録されるかを、押す前に見せる。 */}
        <p className="add-property-form__era" data-testid="add-era">
          {ADD_STRINGS.eraFromCurrent(formatTimePoint(currentTime))}
        </p>
      </div>

      <div className="add-property-form__actions">
        <button
          type="submit"
          data-testid="add-save"
          disabled={busy}
          aria-busy={busy}
        >
          {busyLabel ?? ADD_STRINGS.save}
        </button>
        <button
          type="button"
          data-testid="add-form-cancel"
          onClick={onCancel}
          disabled={busy}
        >
          {ADD_STRINGS.cancel}
        </button>
      </div>
      {busyLabel !== null && (
        <p
          className="add-property-form__busy"
          role="status"
          data-testid="add-save-busy"
        >
          {busyLabel}
        </p>
      )}
    </form>
  );
}

/**
 * 右サイドバーに、入力待ちがあれば新しい地物の入力欄を、無ければ `children`（ふだんの中身）を
 * 出す。
 *
 * - 入力待ちの間も `children` を外さず、隠すだけにする。外すと、確定していない入力が消える。
 * - 囲む `div` は、入力待ちが無くても必ず出す。出し入れすると、`children` が作り直される。
 * - 隠している間に「捨てる前の確認」が出ても、確認は右サイドバーの外に出るので問題ない。
 * - 描いている間に全体が描き直されないように、入力待ちはここだけで購読する。
 */
export function AddDraftForm(props: {
  readonly store: AddDraftStore;
  readonly children?: ReactNode;
  /** 設定の「新規面の自動配色を既定で有効にする」を読む口（4 回目の 1-5）。 */
  readonly autoColorDefault?: () => boolean;
  /** 上位領域の候補の終了時点。面の入力欄が開いているときだけ読む。 */
  readonly parentEndAt?: AddPropertyFormProps['parentEndAt'];
  /** 隠している右サイドバーに、確定していない変更があるか。 */
  readonly hasUnsavedInput?: () => boolean;
}): JSX.Element {
  const prompt = useSyncExternalStore(
    (onChange) => props.store.subscribe(onChange),
    () => props.store.get(),
    () => props.store.get(),
  );
  // 名前の入力をやめたら、右サイドバーで最後に入力していた欄へフォーカスを戻す。形を確定した時点で
  // フォーカスは外れているので、入力時に記憶しておく。保存したときと、確定していない変更が
  // 無いときは戻さない。欄にフォーカスがあると、地図のキー操作が効かない。
  const lastEditedRef = useRef<HTMLElement | null>(null);
  const savedRef = useRef(false);
  const open = prompt !== null;
  const wasOpenRef = useRef(open);
  const hasUnsavedInput = props.hasUnsavedInput;
  useEffect(() => {
    const closed = wasOpenRef.current && !open;
    wasOpenRef.current = open;
    if (open) savedRef.current = false;
    if (!closed || savedRef.current || hasUnsavedInput?.() !== true) return;
    // ほかの所へフォーカスが移っていれば、奪わない。
    const active = document.activeElement;
    if (active !== null && active !== document.body) return;
    lastEditedRef.current?.focus({ preventScroll: true });
  }, [open, hasUnsavedInput]);
  return (
    <>
      {prompt !== null && (
        <AddPropertyForm
          {...addPromptToFormProps(prompt)}
          onSave={(properties) => {
            savedRef.current = true;
            prompt.onSave(properties);
          }}
          onCancel={() => {
            savedRef.current = false;
            prompt.onCancel();
          }}
          onFieldsChange={props.store.fieldsChanged}
          onInputModified={props.store.inputModified}
          {...(props.parentEndAt !== undefined ? { parentEndAt: props.parentEndAt } : {})}
          {...(props.autoColorDefault !== undefined
            ? { autoColorDefault: props.autoColorDefault }
            : {})}
        />
      )}
      <div
        className="add-draft-keep"
        hidden={prompt !== null}
        onChangeCapture={(e) => {
          if (e.target instanceof HTMLElement) lastEditedRef.current = e.target;
        }}
      >
        {props.children ?? null}
      </div>
    </>
  );
}

/** 入力待ちから、フォームに渡す値を作る。 */
export function addPromptToFormProps(prompt: AddDraftPrompt): AddPropertyFormProps {
  return {
    // 呼び出し側が指定しなければ、面のときだけ上位領域の入力欄を表示する。分割と穴あけでできる
    // 面は、元の地物の上位領域を引き継ぐので表示しない。
    showParent: prompt.showParent ?? parentSelectableFor(prompt.tool),
    // 分割・穴あけでできる地物も面なので、上位領域を聞かなくても、自動配色の設定は効く。
    applyAutoColorDefault: autoColorDefaultAppliesFor(prompt.tool),
    parentCandidates: prompt.parentCandidates,
    defaultParentId: prompt.defaultParentId,
    currentTime: prompt.currentTime,
    onChooseParent: prompt.onChooseParent,
    onSave: prompt.onSave,
    onCancel: prompt.onCancel,
    busyLabel: prompt.busyLabel ?? null,
    busy: prompt.busy ?? false,
    note: prompt.note ?? null,
    ...(prompt.onDirtyChange !== undefined ? { onDirtyChange: prompt.onDirtyChange } : {}),
    ...(prompt.initialName !== undefined ? { initialName: prompt.initialName } : {}),
    ...(prompt.initialKindLabel !== undefined ? { initialKindLabel: prompt.initialKindLabel } : {}),
  };
}
