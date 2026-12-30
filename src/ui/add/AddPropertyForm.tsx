// U23 — 追加を確定したあとの「新規の姿」の素性欄（FR-76 / FR-97 / FR-77、
// 設計書 §C.2 の 27、N-15 / G-8）。
//
// **置き場所が変わった（増分 3）**。以前は地図の真ん中に浮くフォームで、**いま描いた形を
// 覆っていた**（実測 rect 375,259,431×134 ＝ N-15）。いまは右パネルの素性欄の位置に出す。
// 地図を覆わないので、名前を入れながら形を確かめられる。差し込みは
// {@link AddDraftStore}（道具 → 素性欄の細い口）を通す。
//
// **聞くものが増えた（G-8 / R5）**。以前は名前だけを聞き、年代は `DEFAULT_START_YEAR = 0`
// の固定だった。5080 年で追加しても「開始年 0 / 終了年 0」になるので、**毎回あとから
// プロパティ欄で打ち直す後始末**が要り、実測でタスク全体の 44%（17.2 秒）を占めていた。
// いまは **いま見ている年をそのまま継ぐ**（画面にも出す）。**種別ラベルの欄**も足した
// （R5。実データ 775 件は全件に種別ラベルが入っているのに、追加では付けられなかった）。
//
// 保存ボタンは `data-testid="add-save"` のまま **素性欄の保存ボタン**になる（T-1 の
// 付け替え 2 件のうちの 1 件。役割「追加した地物の値を確定する」は変わらない）。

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

// A sensible default color for a freshly-added feature (FR-97 auto-color on). HB3-13:
// new features default to a slightly TRANSLUCENT fill (DEFAULT_NEW_FEATURE_FILL_OPACITY
// = 0.7) so overlapping 面 stay legible; the selected alpha stays opaque so a selected
// feature pops. The user can edit both opacities later in the property panel (U33).
//
// 自動配色を許可するかは、設定の「新規面の自動配色を既定で有効にする」（FR-109）で決まる
// （バグ狩り 2026-11-08-4 の 1-5。以前は常に許可で固定だった）。外してあれば、同じ手の色
// （この既定の色）のまま自動配色だけを外した状態で生まれる。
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
  /** Show the parent selector (face only; FR-77). */
  readonly showParent: boolean;
  /** The eligible face parents at the current time (FR-77). */
  readonly parentCandidates: readonly ParentCandidate[];
  /** 現在の記録で存在する区間の終わり。上位領域の候補を出すときだけ、添え書きのために読む（B893）。 */
  readonly parentEndAt?: (featureId: FeatureId, at: TimePoint) => ParentEnd | null;
  /**
   * 候補が 1 つに決まるときの既定（決まらなければ null）。増分 3 の手直し B2:
   * 入れ子として通した形が黙って「上位領域なし」で保存されるのを防ぐ。
   */
  readonly defaultParentId: FeatureId | null;
  /**
   * 年代の既定に使う「いま見ている時点」（G-8）。表示文には月日まで含め、飾りの開始年にはその年を
   * 入れる。固定の 0 年は入れない（入れると必ず後始末が必要になる）。
   */
  readonly currentTime: TimePoint;
  /** Choose a parent (null = 親なし / 最上位, FR-39). */
  readonly onChooseParent: (featureId: FeatureId | null) => void;
  /** SAVE — the property-form完了 trigger (教訓 5.7). */
  readonly onSave: (properties: NewFeatureProperties) => void;
  /** Cancel the whole add (教訓 5.2). */
  readonly onCancel: () => void;
  /**
   * 保存中に表示する文（増分 8B の中身 3 / `AddDraftPrompt.busyLabel`）。null・省略なら通常どおり。
   * 指定している間は［保存］の表示がこの文になって押せなくなり、読み上げにも流す。
   */
  readonly busyLabel?: string | null;
  readonly busy?: boolean;
  /** 欄の先頭に出す 1 文（`AddDraftPrompt.note`）。 */
  readonly note?: string | null;
  /** 打ちかけの有無が変わったら呼ぶ（`AddDraftPrompt.onDirtyChange`）。 */
  readonly onDirtyChange?: (dirty: boolean) => void;
  /** 欄の中身が変わった知らせ。`name` は名前の欄の中身。 */
  readonly onFieldsChange?: (name: string) => void;
  /** 名前・種別の欄の最初の中身（`AddDraftPrompt.initialName`。省略時は空）。開いた後は変えても追わない。 */
  readonly initialName?: string;
  readonly initialKindLabel?: string;
  /**
   * 設定の「新規面の自動配色を既定で有効にする」を、保存の瞬間に取得する関数（4 回目の 1-5）。
   * 省略時は「有効」（従来）。値ではなく関数にするのは、フォームが開いている間に設定が変わっても
   * 保存の時点の値を使うため。
   */
  readonly autoColorDefault?: () => boolean;
  /**
   * 設定の既定をこの新規地物に適用するか（B182）。線情報・点情報は自動配色の対象ではないため
   * 偽にし、設定を外しても「自動配色を許可」で作成される。省略時は適用する（面情報）。
   */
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
  // 入力途中（名前か種別に何か入力されている）の有無を、変わったときだけ押し込む側へ知らせる（増分
  // 8B の手直し / 反証 2-2）。1 文字ごとには知らせない。
  const dirty = name.length > 0 || kindLabel.length > 0;
  const onDirtyChange = props.onDirtyChange;
  useEffect(() => {
    onDirtyChange?.(dirty);
  }, [dirty, onDirtyChange]);
  // **上位領域の欄は「選ばれている値」を持つ**（増分 3 の手直し B2）。`defaultValue` だと
  // 部品が載った瞬間の値しか効かない ―― 候補の絞り込みは形を確定した直後の 1 拍あとに
  // 決まるので、既定が届いたときには欄はもう空のままだった（画面と実際の保存値が割れる）。
  const [parentValue, setParentValue] = useState(defaultParentId ?? '');
  const lastDefaultRef = useRef(defaultParentId);
  if (lastDefaultRef.current !== defaultParentId) {
    // 既定が変わったら（＝絞り込みが決まったら）欄も追従する。利用者が自分で選び直した
    // あとは既定が変わらない限り触らない。
    lastDefaultRef.current = defaultParentId;
    setParentValue(defaultParentId ?? '');
  }

  const parentEndAt = props.parentEndAt;
  const parentOptions = useMemo(() => {
    if (!showParent) return [];
    return parentCandidates.map((candidate) => {
      // B362 の不在候補は今までの文のまま。終了年の有無で候補の番号・選べる条件は変えない。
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
    // 走っている間の Enter でもう 1 度送らない（器の側にも関門はある＝二重の守り）。
    if (busy) return;
    // 年代は「いま見ている年」を継ぐ（G-8）。終了年は「継続中」（飾りの 2 欄で、実際の存続は錨が
    // 決める）。以前は開始と終了に同じ年を入れていたので、右の欄の「詳しい属性」だけが
    // 「500年 → 500年」と言って「続く」と食い違った（バグ狩り 2026-11-08-5 の 1-3）。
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
      // どちらかの欄に入力した文字が残っている間は、もう片方の空の欄での Ctrl+Z も地図の取り消しに回さない
      // （B393）。
      data-text-history-group=""
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      // **押しっぱなしの Enter では保存しない**（B488）。繰り返しの打鍵は、この欄が開く前から
      // 押されていた鍵の続きである。形を確定した Enter（面・線・点の追加の Enter、確定のボタンの上の
      // Enter）を押したままにすると、開いたばかりの名前の欄に焦点が入り、繰り返しの打鍵がそのまま
      // 送信になって、名前を入れる前に保存されていた。欄・ボタンのどこに焦点があっても同じなので、
      // 欄ごとでなくここ 1 か所で止める。離して押し直した Enter は今までどおり保存する。
      onKeyDown={(e) => {
        if (e.key === 'Enter' && e.repeat) e.preventDefault();
      }}
    >
      <h2 className="add-property-form__title">{ADD_STRINGS.formTitle}</h2>

      {/* 欄だけを巻き取る。［保存］はこの外に置き、窓が低くても区画の中に残す（B472）。 */}
      <div className="add-property-form__body" data-testid="add-form-body">
        {props.note !== undefined && props.note !== null && (
          <p className="add-property-form__note" data-testid="add-form-note">
            {props.note}
          </p>
        )}
        {/* **欄が「まだ何も打っていない」と自分で名乗る**（`data-pristine`。増分 5 の手直し
            A2）。焦点がこの欄にあるあいだ、Escape は道具が受けて「やめる」になるが、
            **打ちかけがあるときだけ 1 度確認を出す** ―― 打った文字を黙って失わないためで、
            その判定はこの属性 1 本を読む（素性欄の名前欄と同じ作法＝教訓 5.13）。
            名乗りが無いと欄が空でも「打ちかけあり」に倒れ、空欄で Escape を押しても
            板が出る（実装したときに見つかった取りこぼし）。 */}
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

        {/* R5: 種別ラベル。実データは全 775 件が値を持っているのに、追加では付けられなかった。 */}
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

        {/* G-8: 年代は「いま見ている年」を継ぐ。何年に記録されるのかを押す前に見せる
            （黙って 0 年に入れない）。飾りの 2 欄なので読み取り専用で出す（増分 2 の A7）。 */}
        <p className="add-property-form__era" data-testid="add-era">
          {ADD_STRINGS.eraFromCurrent(formatTimePoint(currentTime))}
        </p>
      </div>

      <div className="add-property-form__actions">
        {/* SAVE — property-form完了 trigger (教訓 5.7). Enter also submits. */}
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
 * 素性欄の位置に、入力待ちがあれば **新規の姿**を、無ければ `children`（普段の素性欄）を
 * 出す（設計書 §C.2 の 27）。
 *
 * **購読するのはこの 1 ノードだけ**である。追加の下書きは 60Hz で動く入力から来るので、
 * シェル全体を再レンダーさせない（技術方針 2.3。`OptionBar` と同じ考え方）。
 *
 * **入力待ちの間も `children` は外さず、隠すだけにする**（B415）。以前は新規の姿に
 * 置き換えていたので、右の欄に打ちかけたまま面の追加・分割・穴あけで形を確定すると、
 * 右の欄の部品が外れて打ちかけが確認も知らせもなく消えていた。隠すだけなら打ちかけは
 * 部品の中に残り、名前の入力をやめて戻ればそのまま出る。保存して選択が新しい地物へ
 * 移ったときは、右の欄の「編集対象が変わる → 捨てる前に聞く」がそのまま効く。
 * ファイルを切り替える前の確認も、打ちかけの印が下りないので右の欄の分を数える。
 *
 * 器（`div`）は入力待ちの有無によらず常に出す。器ごと出し入れすると、戻る瞬間に
 * `children` が作り直されて打ちかけが消えるためである。高さは器が受け継ぐ
 * （素性欄は器の高さいっぱいに広がる作り。`shell.css` の `.add-draft-keep`）。
 *
 * 隠れている間に右の欄の「捨てる前に聞く」確認が立っても、確認は右の欄の外で画面全体を
 * 覆って出る（`PropertyDraftConfirm`）ので、隠したままでよい。
 */
export function AddDraftForm(props: {
  readonly store: AddDraftStore;
  readonly children?: ReactNode;
  /** 設定の「新規面の自動配色を既定で有効にする」を読む口（4 回目の 1-5）。 */
  readonly autoColorDefault?: () => boolean;
  /** 上位領域の候補の終了時点。面の入力欄が開いているときだけ読む（B893）。 */
  readonly parentEndAt?: AddPropertyFormProps['parentEndAt'];
  /** 隠している右サイドバーに未確定の変更があるか。あるときだけ、やめた後に入力していた欄へフォーカスを戻す。 */
  readonly hasUnsavedInput?: () => boolean;
}): JSX.Element {
  const prompt = useSyncExternalStore(
    (onChange) => props.store.subscribe(onChange),
    () => props.store.get(),
    () => props.store.get(),
  );
  // 名前の入力を中止したら、右サイドバーで最後に入力していた欄へフォーカスを戻す（B415）。形を確定するボタンを
  // 押した時点でフォーカスは欄から外れているので、入力したときに記録する。保存したときは戻さない（選択が新しい
  // 地物へ移り、破棄の確認が出るため）。未確定の変更が無いときも戻さない（欄にフォーカスがあると、地図のキー入力が
  // 効かないため）。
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

/**
 * 素性欄の位置に「新規の姿」を表示するための関数（設計書 §C.2 の 27）。入力待ちが無ければ `null`
 * を返すので、呼び出し側は「あれば新規の姿、無ければ普段の素性欄」と書ける。
 */
export function addPromptToFormProps(prompt: AddDraftPrompt): AddPropertyFormProps {
  return {
    // 上位領域を聞くのは面だけ。**既定の上位領域を決める側と同じ述語**を見る
    // （2026-09-06、2 回目の手直し。片方だけ落ちていたのが調査 8 の事故）。
    //
    // **押し込む側が明示したときはそれに従う**（司令塔の決定 (5)）。ナイフの非継承側と
    // 穴あけの新地物は面だが、上位領域はドメインが元の地物から引き継ぐので聞かない。
    showParent: prompt.showParent ?? parentSelectableFor(prompt.tool),
    // 自動配色の既定が効くかは道具の種類で決める（B182）。分割・穴あけの新しい片は
    // 面なので、上位領域を聞かない形でも設定が効く。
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
