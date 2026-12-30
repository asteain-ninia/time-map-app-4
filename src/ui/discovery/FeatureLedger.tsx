// 地物一覧（内部語では「台帳」。設計書 §C.5 / C4 / FR-111 = R9）。
//
// **これが直すもの**（現状分析 C4 / C5 / C10）:
//   - 775 行のフラットな名前一覧を **階層ツリー＋仮想スクロール** にする（G-7）
//   - 行が [色][展開][名前][種別][錨の本数][👁] を運ぶ（種別 = G-2 の受け口）
//   - **同名が複数あるときだけ**見分けを足す（〈親名〉→ 階層のみち → 通し番号と座標）
//   - **その場編集**（名前・種別）。行を選ぶと素性欄へ行かずに直せる
//   - 「地物を検索」を絞り込み欄へ統合する（E-6。母集団の食い違い N-41 が消える）
//
// **行の高さは 28px 固定・折り返しなし**（設計書 §C.5）。仮想スクロールなので、
// 5,000 行でも DOM に載るのは窓に入るぶん＋前後 2 行だけである。
//
// **母集団は「現在時刻 / 通史」の 2 つのまま**（U-18 の裁定、§N-14 の (A)）。
//
// **表示条件で隠した地物も行は消さない**（増分 4 の手直し B1 / 決定 (2)）。一覧は
// 「探す」ための場所なので、隠したものが消えると **隠したこと自体を取り消せなくなる**
// （設計書 §C.5「設定も解除もこの 1 か所」／ N-40 の再発）。行に 🚫 が付き、同じ
// ボタンで戻せる。地図に描くかどうかの判定そのものは描画・当たり判定と同じ 1 本
// （`hiddenReasonsUnderFilter`）で、ここに別の規則を書かない（教訓 5.29）。

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { featureDisplayNameIn, latestRecordedNames } from '../../domain/editing/containing-history';
import { featureDisplayName, visibleFeatureName } from '../../domain/feature';
import { buildForest, walkToRoot } from '../../domain/hierarchy/forest';
import { idToString, type FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { TimePoint } from '../../domain/time/time-point';
import { getCalendar } from '../../domain/time/calendar';
import { deferredIntentStillCurrent } from '../shell/deferred-intent';
import type { StatusMessageStore } from '../shell/status-message';
import { DEFERRED_INTENT_CHANGED, SIDEBAR_CONTENT_STRINGS } from '../shell/strings';

import { useImeComposition } from '../ime-composition';
import { featureByIdAt, featuresAt, verticesAt } from '../live-lookup';
import { resolveDisplayFor } from '../map/display-resolution-cache';
import { hiddenReasonsUnderFilter } from '../map/filtered-display';
import { isTextEntryElement } from '../shell/focus-guard';
import type { OptionBarAction } from '../shell/option-bar';
import { canEdit } from '../shell/permissions';
import { EDIT_MODE } from '../state/session';
import { type MoveTime, type SessionStore } from '../state/store';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';
import { useRowTimeMove } from '../timeline/useRowTimeMove';
import { useLatestHandler } from '../use-latest-handler';

import { KIND_LABEL_TOGGLE } from './filter-state';
import {
  LEDGER_ROW_HEIGHT,
  buildLedgerRows,
  foldForFilter,
  ledgerWindow,
  renderedRowIndexes,
  revealSelectedRow,
  scrollTopForRow,
  type LedgerRow,
} from './ledger';
import { LEDGER_COMMAND, type LedgerCommandStore } from './ledger-commands';
import {
  anchorCountsOf,
  buildLedgerFeatures,
  duplicateNamedIds,
  representativePoints,
} from './ledger-source';
import type { LedgerDraftStatusStore } from './ledger-draft-status';
import type { LedgerFilterFocusStore } from './ledger-focus';
import { LEDGER_MODE } from './ledger-state';
import { LEDGER_STRINGS } from './strings';
import { HIDDEN_REASON, type HiddenReason } from './visibility';

/** その場編集の結果。null なら通った、文字列なら断られた理由（G-20 / G-23 の共通枠へ）。 */
export type LedgerQuickEdit = (
  featureId: FeatureId,
  patch: { readonly name?: string; readonly kindLabel?: string },
) => string | null;

export interface FeatureLedgerProps<S> {
  readonly store: StoreApi<SessionStore<S>>;
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  /** 行を選んだら視点を合わせる（U-4）。 */
  readonly onFocusFeatureCamera?: (featureId: FeatureId) => void;
  /** 年を移る口（B541）。省略すると店の `setCurrentTime` を直接呼ぶ。 */
  readonly onMoveTime?: MoveTime;
  /** 別の行を選ぶ前に、右の欄の打ちかけへの返事を待つ（B385）。 */
  readonly askBeforeRowSelect?: (featureId: FeatureId, proceed: () => void, validate: () => boolean) => boolean;
  /** その場編集（名前・種別）。合成ルートが `recordCommand` の 1 本へ繋ぐ。 */
  readonly onQuickEdit?: LedgerQuickEdit;
  /**
   * 拒否理由の共通枠（オプションバーの「次の一手」＋状態行）へ出す口。
   * **`null` を渡すと断りを取り下げる**（正しくやり直せたのに理由が残らないように）。
   */
  readonly onRefusal?: (
    message: string | null,
    actions?: readonly OptionBarAction[],
  ) => void;
  /**
   * **通ったことを状態行へ出す口**（2026-09-06、2 回目の手直し）。
   *
   * 断りは状態行に残る規約（K-7）なので、断られた操作をやり直して通っても古い断りが
   * 居座って「直っていない」ように読める。`onRefusal(null)` は「次の一手」を下ろすだけ
   * で状態行には手を出さないので、**通った事実を書いて上書きする**口が別に要る。
   */
  readonly onResult?: (message: string) => void;
  /**
   * 絞り込み欄へフォーカスを移す要求の受け口（Ctrl+F ＝「地物を検索」の行き先。E-6）。**DOM を
   * 名前で探さない**ための最小限のインターフェースである（結合点 #3 の反省）。
   */
  readonly filterFocus?: LedgerFilterFocusStore;
  /**
   * 鍵盤・メニューからの指図（F2）の口（手直し B8）。
   * 合成ルートが `CommandRegistry` に繋ぐ。
   */
  readonly commands?: LedgerCommandStore;
  /**
   * 一覧の行を右クリックしたときのコールバック（設計書 §I.3 の「台帳の行」。増分 5 からの持ち
   * 越し）。合成ルートが **地図と同じ右クリックの仕組み**（`ContextMenuRequest`）へ渡す。メニューの
   * 組み立ても実行も 1 本に統一するため、ここは座標と対象を渡すだけである。未設定ならブラウザの
   * 既定のメニューが表示される（従来どおり）。
   */
  readonly onRowContextMenu?: (featureId: FeatureId, clientX: number, clientY: number) => void;
  /**
   * その場編集の入力途中の状態を、文書の入れ替え前の確認に反映するためのインターフェース（所有者の
   * 決まり2026-12-20）。合成ルートが保持し、ファイル操作の側と共有する。
   */
  readonly draftStatus?: LedgerDraftStatusStore;
  /** 状態行。通史の行から年を動かせなかった理由を出す。 */
  readonly statusMessages?: StatusMessageStore;
}

/** 行の 👁 が押されたときに何をするか（手直し B1）。 */
type EyeAction =
  | { readonly kind: 'hide' }
  | { readonly kind: 'showIndividual' }
  | { readonly kind: 'showKindLabel'; readonly label: string }
  | { readonly kind: 'refuse'; readonly reason: string };

/** その行の 🚫 の説明（何で隠れていて、押すと何が起きるか）。 */
function hiddenTitleOf(reason: HiddenReason, kindLabel: string): string {
  switch (reason) {
    case HIDDEN_REASON.Individual:
      return LEDGER_STRINGS.hiddenTitleIndividual;
    case HIDDEN_REASON.KindLabel:
      return LEDGER_STRINGS.hiddenTitleKindLabel(kindLabel);
    case HIDDEN_REASON.Kind:
      return LEDGER_STRINGS.hiddenTitleKind;
    case HIDDEN_REASON.Depth:
      return LEDGER_STRINGS.hiddenTitleDepth;
  }
}

/**
 * 🚫 を押したときの行き先。
 *
 * **「設定も解除もこの 1 か所」**（設計書 §C.5）。個別に隠したものはそのまま戻し、
 * 種別（札）で隠れているものは **その札の［非表示］を外す**（行のボタンからしか
 * 辿れない利用者が、隠したことを取り消せなくならないように）。点線面・深さは
 * 1 件だけ戻すという意味が無い軸なので、断って「表示 ▾」へ案内する。
 */
function eyeActionOf(reason: HiddenReason | null, kindLabel: string): EyeAction {
  if (reason === null) return { kind: 'hide' };
  switch (reason) {
    case HIDDEN_REASON.Individual:
      return { kind: 'showIndividual' };
    case HIDDEN_REASON.KindLabel:
      return { kind: 'showKindLabel', label: kindLabel };
    case HIDDEN_REASON.Kind:
      return { kind: 'refuse', reason: LEDGER_STRINGS.showRefusedKind };
    case HIDDEN_REASON.Depth:
      return { kind: 'refuse', reason: LEDGER_STRINGS.showRefusedDepth };
  }
}

function ledgerRowId(featureId: FeatureId): string {
  return `ledger-row-${idToString(featureId)}`;
}

/** 一覧の行 1 つぶんの見た目。**28px 固定**なので中身は 1 行に収める。 */
function LedgerRowView(props: {
  readonly row: LedgerRow;
  /** 窓の外でも描き続ける行（編集中）の、窓の上端からの位置（px）。窓の中の行は null。 */
  readonly pinnedTop: number | null;
  readonly active: boolean;
  /** 対象の印が付いているか（`markedFeatures`。増分 7 / 設計書 §D.5）。 */
  readonly marked: boolean;
  /** 印をつけ外しする。 */
  readonly onToggleMark: () => void;
  /**
   * 印を付けられない理由（`null` なら付けられる）。**読み取り専用のときは付けられない**（司令塔の
   * 決定 (11)）―― 印は「まとめて直す相手」なので、直せない状態で付けても次にできることが無い。
   * 灰色にするだけでなく理由を表示する（教訓 5.26）。
   */
  readonly markDisabledReason: string | null;
  /** 行を右クリックした（設計書 §I.3 の「台帳の行」。増分 5 からの送り）。 */
  readonly onContextMenu?: ((clientX: number, clientY: number) => void) | undefined;
  /** その場編集の欄と、その最初の値。編集していなければ null。 */
  readonly editing: { readonly field: 'name' | 'kindLabel'; readonly initialValue: string } | null;
  /**
   * 行をクリックした。`markToggle` が真なら **選ぶのではなく印を付け外しする**（Ctrl/⌘ ＋クリック。
   * 設計書 §C.5 の「☐ 対象チェック（Ctrl+クリック）」/ V8）。
   */
  readonly onSelect: (markToggle: boolean) => void;
  readonly onToggleExpand: () => void;
  readonly onEye: () => void;
  readonly onStartEdit: (field: 'name' | 'kindLabel') => void;
  readonly onCommitEdit: (field: 'name' | 'kindLabel', value: string) => void;
  /** Escape でやめた（利用者が自分でやめたので黙ってよい）。 */
  readonly onCancelEdit: () => void;
  /** 焦点が外れて消えた（利用者から見て理由が無いので、理由を出す）。 */
  readonly onBlurAwayEdit: (next: EventTarget | null) => void;
  /** 打ちかけの値が変わった（入れ替え前の確認に数えるため、親が写しを持つ）。 */
  readonly onEditValueChange: (value: string) => void;
}): JSX.Element {
  const {
    row,
    pinnedTop,
    active,
    marked,
    onToggleMark,
    markDisabledReason,
    editing,
    onSelect,
    onToggleExpand,
    onEye,
    onStartEdit,
    onCommitEdit,
    onCancelEdit,
    onBlurAwayEdit,
    onEditValueChange,
  } = props;
  const id = row.featureId as unknown as string;
  const hiddenTitle =
    row.hiddenReason === null ? null : hiddenTitleOf(row.hiddenReason, row.kindLabel);
  return (
    <div
      className="ledger__row"
      id={ledgerRowId(row.featureId)}
      role="treeitem"
      aria-selected={active}
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      data-testid={`ledger-row-${id}`}
      data-hidden={row.hidden ? 'true' : 'false'}
      data-marked={marked ? 'true' : 'false'}
      style={{
        height: `${String(LEDGER_ROW_HEIGHT)}px`,
        ...(pinnedTop === null
          ? {}
          : { position: 'absolute', top: `${String(pinnedTop)}px`, left: 0, right: 0 }),
      }}
      onContextMenu={
        props.onContextMenu === undefined
          ? undefined
          : (e) => {
              // 台帳の行の右クリック（設計書 §I.3。増分 5 からの引き継ぎ）。ブラウザの既定の
              // メニューは出さず、地図と **同じ 1 本**のメニュー組み立て・実行処理を通す。
              e.preventDefault();
              props.onContextMenu?.(e.clientX, e.clientY);
            }
      }
    >
      {/*
        **対象の印**（`markedFeatures`。増分 7 / 設計書 §D.5・§C.5 の「☐ 対象チェック」）。
        選択（0 か 1 件）とは別概念で、まとめて片付ける相手の集合である。升目は
        「入れると入る」向きなので、ラベルは「対象」で通す。
      */}
      <input
        type="checkbox"
        className="ledger__mark"
        data-testid={`ledger-mark-${id}`}
        aria-label={LEDGER_STRINGS.markAria(row.name)}
        checked={marked}
        // 一覧は Tab キーのフォーカス停止位置を 1 つにし、行の中は矢印キーで移動する（WAI-ARIA の
        // ツリー操作の慣例。バグ狩り 2026-11-08 の 3 回目 1-6）。行の要素は Tab 順序に含めない。
        tabIndex={-1}
        disabled={markDisabledReason !== null}
        title={markDisabledReason ?? undefined}
        onChange={onToggleMark}
        onClick={(e) => e.stopPropagation()}
      />
      <span
        className="ledger__color"
        data-testid={`ledger-color-${id}`}
        style={{ backgroundColor: row.color }}
        aria-hidden="true"
      />
      <span
        className="ledger__indent"
        style={{ width: `${String(row.indent * 12)}px` }}
        aria-hidden="true"
      />
      {row.hasChildren ? (
        <button
          type="button"
          className="ledger__expander"
          tabIndex={-1}
          data-testid={`ledger-expand-${id}`}
          aria-label={
            row.expanded
              ? LEDGER_STRINGS.collapseLabel(row.name)
              : LEDGER_STRINGS.expandLabel(row.name)
          }
          onClick={onToggleExpand}
        >
          {row.expanded ? '▾' : '▸'}
        </button>
      ) : (
        <span className="ledger__expander ledger__expander--leaf" aria-hidden="true" />
      )}

      {editing?.field === 'name' ? (
        <InlineInput
          testid={`ledger-name-input-${id}`}
          ariaLabel={LEDGER_STRINGS.renameAria(row.name)}
          initial={editing.initialValue}
          onCommit={(v) => onCommitEdit('name', v)}
          onCancel={onCancelEdit}
          onBlurAway={onBlurAwayEdit}
          onValueChange={onEditValueChange}
        />
      ) : (
        <button
          type="button"
          className="ledger__name"
          tabIndex={-1}
          // T-1: 役割が同じ testid を持ち越す（一覧の行を選ぶ）。22 本の E2E がこれを使う。
          data-testid={`feature-list-item-${id}`}
          aria-pressed={active}
          title={row.qualifier === null ? row.name : `${row.name} ${row.qualifier}`}
          onClick={(e) => onSelect(e.ctrlKey || e.metaKey)}
          // **読むだけでも同じ理由を出す**（手直し B11）。旧版は編集できないとき
          // ダブルクリックが黙って何もしなかったので、「壊れている」と読めた。
          onDoubleClick={() => onStartEdit('name')}
        >
          <span className="ledger__name-text">{row.name}</span>
          {row.qualifier !== null && (
            <span className="ledger__qualifier" data-testid={`ledger-qualifier-${id}`}>
              {row.qualifier}
            </span>
          )}
          {active && !row.matchesFilter && (
            <span
              className="ledger__outside"
              data-testid={`ledger-outside-filter-${id}`}
              title={LEDGER_STRINGS.outsideFilterTitle}
            >
              {LEDGER_STRINGS.outsideFilterMark}
            </span>
          )}
        </button>
      )}

      {editing?.field === 'kindLabel' ? (
        <InlineInput
          testid={`ledger-kind-input-${id}`}
          ariaLabel={LEDGER_STRINGS.kindLabelAria(row.name)}
          initial={editing.initialValue}
          onCommit={(v) => onCommitEdit('kindLabel', v)}
          onCancel={onCancelEdit}
          onBlurAway={onBlurAwayEdit}
          onValueChange={onEditValueChange}
        />
      ) : (
        <button
          type="button"
          className="ledger__kind"
          tabIndex={-1}
          data-testid={`ledger-kind-${id}`}
          title={row.kindLabel}
          onClick={() => onStartEdit('kindLabel')}
        >
          {row.kindLabel}
        </button>
      )}

      <span
        className="ledger__anchors"
        data-testid={`ledger-anchors-${id}`}
        title={LEDGER_STRINGS.anchorCountTitle(row.anchorCount)}
      >
        {LEDGER_STRINGS.anchorCount(row.anchorCount)}
      </span>

      <button
        type="button"
        className="ledger__eye"
        tabIndex={-1}
        data-testid={`ledger-eye-${id}`}
        aria-pressed={row.hidden}
        aria-label={
          row.hidden ? LEDGER_STRINGS.showLabel(row.name) : LEDGER_STRINGS.hideLabel(row.name)
        }
        {...(hiddenTitle === null ? {} : { title: hiddenTitle })}
        onClick={onEye}
      >
        {row.hidden ? '🚫' : '👁'}
      </button>
    </div>
  );
}

/**
 * その場編集の入力欄。Enter で確定、Escape でやめる（値は親が確定させる）。
 *
 * **やめ方は 2 通りで、意味が違う**（2026-09-06、2 回目の手直し）。Escape は利用者が
 * 自分でやめたのだから黙ってよい（`onCancel`）。焦点が外れたのは **状態行やモードの
 * ボタンを押しただけ**のことがあり、利用者から見れば打ちかけが理由なく消えるので、
 * 理由を出す側へ流す（`onBlurAway`）。旧版は両方を `onCancel` 1 本に流していた。
 */
export function InlineInput(props: {
  readonly testid: string;
  readonly ariaLabel: string;
  readonly initial: string;
  readonly onCommit: (value: string) => void;
  readonly onCancel: () => void;
  /** 焦点の行き先を渡す。メニューや確認の板へ移っただけなら親は捨てない。 */
  readonly onBlurAway: (next: EventTarget | null) => void;
  readonly onValueChange?: (value: string) => void;
}): JSX.Element {
  const { testid, ariaLabel, initial, onCommit, onCancel, onBlurAway, onValueChange } = props;
  const [value, setValue] = useState(initial);
  const ref = useRef<HTMLInputElement | null>(null);
  /** 日本語変換を確定する Enter・取り消す Escape を、保存・やめると取り違えない（素性欄の 3 欄と同じ）。 */
  const ime = useImeComposition();
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  return (
    <input
      ref={ref}
      type="text"
      className="ledger__inline-input"
      data-testid={testid}
      aria-label={ariaLabel}
      title={LEDGER_STRINGS.renameHint}
      value={value}
      onChange={(e) => {
        setValue(e.target.value);
        onValueChange?.(e.target.value);
      }}
      {...ime.handlers}
      onKeyDown={(e) => {
        if (ime.isComposing(e)) return;
        if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          onCommit(value);
        } else if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          onCancel();
        }
      }}
      onBlur={(e) => {
        ime.reset();
        onBlurAway(e.relatedTarget);
      }}
    />
  );
}

// ボタンを取り除く直前なら、焦点がそこにあるかを確かめられる。取り除いた後では
// 別の場所で焦点が外れた場合と区別できない。
function LedgerButton({
  onFocusedButtonRemoved,
  ...props
}: React.ComponentPropsWithoutRef<'button'> & { readonly onFocusedButtonRemoved: () => void }): JSX.Element {
  const ref = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const button = ref.current;
    return () => {
      if (button === document.activeElement) onFocusedButtonRemoved();
    };
  }, [onFocusedButtonRemoved]);
  return <button ref={ref} {...props} />;
}

export function FeatureLedger<S>(props: FeatureLedgerProps<S>): JSX.Element {
  const {
    store,
    getRoot,
    getTime,
    onFocusFeatureCamera,
    onMoveTime,
    askBeforeRowSelect,
    onQuickEdit,
    onRefusal,
    onResult,
    filterFocus,
    commands,
    onRowContextMenu,
    draftStatus,
    statusMessages,
  } = props;

  // 購読するのは、行の中身が変わりうる入力だけ（教訓 5.6: 根と年は fresh に読む）。
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const filter = useStore(store, (s) => s.filter);
  const displayControl = useStore(store, (s) => s.displayControl);
  const ledger = useStore(store, (s) => s.ledger);
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const projectLoadNonce = useStore(store, (s) => s.projectLoadNonce);

  const editable = canEdit(mode);

  const [scrollTop, setScrollTop] = useState(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  /**
   * その場編集の下書き（増分 4 の手直し G1）。
   *
   * **始めたときの文脈（年・鍵・道具）を一緒に持つ。** 旧版は「どの地物のどの欄か」
   * しか持っていなかったので、**年 A で打ち始めて年 B へ移ってから Enter を押すと、
   * 年 A のつもりで打った名前が年 B へ保存された**（保存は「いま見ている年」に効く）。
   * 文脈が変わったら下書きは捨てる（K-5「一時的 UI 状態は全経路で破棄する」）。
   */
  const [editing, setEditing] = useState<{
    readonly featureId: FeatureId;
    readonly field: 'name' | 'kindLabel';
    readonly startedAt: TimePoint;
    readonly startedMode: string;
    readonly startedTool: string | null;
    /** 始めたときの値と、いまの打ちかけ。値が違えば「失うものがある」。 */
    readonly initialValue: string;
    readonly value: string;
  } | null>(null);

  const scrollerRef = useRef<HTMLDivElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);
  const filterIme = useImeComposition();

  // Ctrl+F（メニューの「地物を検索」）の行き先（E-6）。
  useEffect(() => {
    if (filterFocus === undefined) return;
    return filterFocus.subscribe(() => {
      const el = filterInputRef.current;
      if (el === null) return;
      el.focus();
      el.select();
    });
  }, [filterFocus]);

  // --- 母集団（現在時刻） -----------------------------------------------------
  //
  // **その年に居る地物ぜんぶ**が母集団である（手直し B1 / 決定 (2)）。表示条件で
  // 隠れているものは 🚫 を付けて残す ―― 消すと「隠したことを取り消す」導線が
  // 一覧から消えてしまう（設計書 §C.5「設定も解除もこの 1 か所」）。
  //
  // **`featuresAt` は 1 回だけ呼ぶ**（教訓 5.30 過剰計算の戒め）。母集団と親子関係を
  // 別々の memo で作ると、時刻を動かすたびに O(履歴 × 錨) の走査が 2 回走る
  // （`SidebarContent.test.tsx` の「featuresAt を 1 回だけ」がこれを固定している）。
  const { ledgerFeatures, forest, hiddenCount } = useMemo(() => {
    const root = getRoot();
    const time = getTime();
    const all = featuresAt(root, time);
    const resolution = resolveDisplayFor(root, time, displayControl);
    // 隠れている理由の判定は **描画・当たり判定と同じ 1 つの処理**（教訓 5.29）。まとめて 1 回の
    // 走査で求める（1 件ずつ問い合わせると件数の二乗になる）。
    const hiddenReasons = hiddenReasonsUnderFilter(resolution, filter, all);
    // 代表点は **重複名のものだけ**（実データで 12 件）。全件やると毎回 5 万頂点を走る。
    const dup = duplicateNamedIds(all);
    const points =
      dup.size === 0
        ? new Map<FeatureId, { lon: number; lat: number }>()
        : representativePoints(all, verticesAt(root, time), dup);
    return {
      ledgerFeatures: buildLedgerFeatures({
        features: all,
        anchorCounts: anchorCountsOf(root),
        hiddenReasons,
        points,
      }),
      // 親子関係も母集団と同じ集合で組む（隠した親のところで木が切れない）。
      forest: buildForest(all),
      hiddenCount: hiddenReasons.size,
    };
    // domain / currentTime は購読の門で、中身は getRoot / getTime から fresh に読む。
  }, [getRoot, getTime, domain, currentTime, filter, displayControl]);

  /** いまの年に居る地物の id。 */
  const currentIds = useMemo(() => new Set(ledgerFeatures.map((f) => f.id)), [ledgerFeatures]);

  // --- 行の組み立て -----------------------------------------------------------
  const built = useMemo(
    () =>
      buildLedgerRows({
        features: ledgerFeatures,
        forest,
        expanded: ledger.expanded,
        collapsed: ledger.collapsed,
        revealed: ledger.revealed,
        selected: activeFeature,
        query: ledger.query,
        tree: ledger.tree,
      }),
    [
      ledgerFeatures,
      forest,
      ledger.expanded,
      ledger.collapsed,
      ledger.revealed,
      activeFeature,
      ledger.query,
      ledger.tree,
    ],
  );

  // --- 通史（錨の一覧）--------------------------------------------------------
  //
  // **押せるかどうかは「その錨の年」で決める**（手直し G3）。旧版は現在時刻の表示条件で
  // 判定していたので、**いま存在しない地物の履歴行がすべて押せなかった** ―― 過去に
  // 消えた国や、まだ現れていない国の年へ飛べないという、通史の目的そのものを潰す形に
  // なっていた。行を押すとまずその年へ移るのだから、判定もその年で行う。
  const historyRows = useMemo(() => {
    if (ledger.mode !== LEDGER_MODE.History) return { rows: [], total: 0, hiddenCount: 0 };
    const root = getRoot();
    const query = foldForFilter(ledger.query.trim());
    let total = 0;
    let hiddenCount = 0;
    const out: {
      readonly key: string;
      readonly anchorId: string;
      readonly featureId: FeatureId;
      readonly label: string;
      readonly hidden: boolean;
      readonly start: TimePoint;
    }[] = [];
    // 同じ年の歴史の錨がいくつも並ぶので、**年ごとに 1 回だけ**判定して使い回す（教訓 5.30）。
    // 歴史の錨 1 本ごとに判定し直すと、実データ（履歴 689 本 × 地物 775 件）で 50 万回級の
    // 判定になり、通史の一覧を開いただけで固まる。
    const hiddenCache = new Map<string, ReadonlyMap<FeatureId, unknown>>();
    const hiddenAt = (at: TimePoint): ReadonlyMap<FeatureId, unknown> => {
      const key = formatTimePoint(at);
      const cached = hiddenCache.get(key);
      if (cached !== undefined) return cached;
      const resolved = resolveDisplayFor(root, at, displayControl);
      const map = hiddenReasonsUnderFilter(resolved, filter, resolved.features);
      hiddenCache.set(key, map);
      return map;
    };
    const calendar = getCalendar(root.settings.calendarId);
    let latest: ReadonlyMap<FeatureId, string> | undefined;
    const latestNames = (): ReadonlyMap<FeatureId, string> =>
      (latest ??= latestRecordedNames(root.histories, calendar));
    for (const history of root.histories) {
      for (const entry of history.series.entries) {
        const owner = entry.anchor.snapshot.features.find((f) => f.id === history.featureId);
        // 形の無い年の行は、名前を記録から引く（仮決定 74。B631）。
        const name =
          owner !== undefined
            ? featureDisplayName(owner)
            : (featureDisplayNameIn(root.histories, history.featureId, entry.start, calendar, latestNames) ??
              idToString(history.featureId));
        const label = LEDGER_STRINGS.historyRowLabel(formatTimePoint(entry.start), name);
        total += 1;
        // B704: 通史でも、その錨に記録された種別で同じ絞り込みを使えるようにする。
        if (query !== '' && !foldForFilter(`${label} ${owner?.kindLabel ?? ''}`).includes(query)) continue;
        const hidden = hiddenAt(entry.start).get(history.featureId) !== undefined;
        if (hidden) hiddenCount += 1;
        out.push({
          key: `${history.featureId as unknown as string}:${entry.anchor.id as unknown as string}`,
          anchorId: entry.anchor.id as unknown as string,
          featureId: history.featureId,
          label,
          hidden,
          start: entry.start,
        });
      }
    }
    return { rows: out, total, hiddenCount };
  }, [ledger.mode, ledger.query, getRoot, domain, filter, displayControl]);

  /** どこかの年に記録がある（＝通史の一覧に行がある）。時間軸の範囲では絞らない。 */
  const hasAnyRecord = useMemo(
    () => getRoot().histories.some((history) => history.series.entries.length > 0),
    [getRoot, domain],
  );

  const isHistory = ledger.mode === LEDGER_MODE.History;
  const rowCount = isHistory ? historyRows.rows.length : built.rows.length;

  /**
   * **表示中の全部に印を付ける／外す**。絞り込み中は件数と同じ一致集合に掛ける（B162/B1206）。
   * 道筋として残る親、手で開いた一致しない子、選択のために残る行は結果ではない。
   * 仮想化や木の折り畳みは結果の件数を変えない。絞り込みが無ければ従来どおり一覧に出る行だけ。
   */
  // B1120: ボタンの可否と、実際に印を付け外しする母集合を一致させる。
  const visibleMarkIds = useMemo(
    () => ledger.query.trim() !== ''
      ? [...built.matchedIds]
      : built.rows.filter((r) => !r.keptForSelection).map((r) => r.featureId),
    [built, ledger.query],
  );
  const markAllVisible = useLatestHandler(
    (on: boolean): void => {
      const ids = visibleMarkIds;
      if (ids.length === 0) return;
      const state = store.getState();
      const next = new Set(state.ledger.marked);
      for (const id of ids) {
        if (on) next.add(id);
        else next.delete(id);
      }
      state.setFeatureMarks(next);
      onResult?.(
        on
          ? LEDGER_STRINGS.markAllVisibleDone(ids.length)
          : LEDGER_STRINGS.markAllVisibleCleared(ids.length),
      );
    },
  );
  const win = ledgerWindow(rowCount, scrollTop, viewportHeight);
  /** 編集中の行の添字。編集していないか、一覧に行が無ければ負。 */
  const editingIndex =
    editing === null || isHistory
      ? -1
      : built.rows.findIndex((r) => r.featureId === editing.featureId);
  // 選択はその年に存在しなくても保つ。焦点の参照先は、窓内と編集中の行から決める。
  const renderedRows = isHistory ? [] : renderedRowIndexes(win, editingIndex)
    .map((at) => ({ at, row: built.rows[at]! }));
  const activeRow = renderedRows.find(({ row }) => row.featureId === activeFeature)?.row;

  // 表示領域の高さを測る（レイアウトのある環境だけ実際の値が入る。jsdom では 0 のままなので
  // `ledgerWindow` が先頭数行を返す＝教訓 5.49）。
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    if (el === null) return;
    const measure = (): void => {
      setViewportHeight((prev) => (prev === el.clientHeight ? prev : el.clientHeight));
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => {
      ro.disconnect();
    };
  }, []);

  // **母集団が縮んだら、スクロール位置も一緒に詰める**（手直し G4）。5,000 件の下端を
  // 見ているところで絞り込むと、`scrollTop` が行の総高さを超えたままになり、窓が
  // 「行の無いところ」を指して一瞬まっさらになる（教訓 5.5: 依存する状態は変化時に再検証）。
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const max = Math.max(0, rowCount * LEDGER_ROW_HEIGHT - viewportHeight);
    if (el !== null && el.scrollTop > max) el.scrollTop = max;
    setScrollTop((prev) => (prev > max ? max : prev));
  }, [rowCount, viewportHeight]);

  // **絞り込みの条件が変わったら先頭へ戻す**（バグ狩り 2026-11-08 の 1-7）。上の詰めは
  // 「行の総高さを超えたとき」だけなので、結果が少し残る位置（9 件の途中）では前の位置のまま止まり、
  // 探した名前そのもの（先頭の行）が窓の外に隠れて、絞り込みが効いていないように見えた。
  // 選んでいる行へ寄せるのは選択が変わったときだけ（下の `revealSelectedRow`）で、条件の変更では動かさない。
  const queryRef = useRef(ledger.query);
  useLayoutEffect(() => {
    if (queryRef.current === ledger.query) return;
    queryRef.current = ledger.query;
    const el = scrollerRef.current;
    if (el !== null) el.scrollTop = 0;
    setScrollTop(0);
  }, [ledger.query]);

  // **プロジェクトを開き直したら先頭へ**（手直し B10）。一覧のセッション状態は store が
  // 捨てるが、スクロール位置は画面側の状態なので、印を見て自分で戻す（K-5）。
  const loadNonceRef = useRef(projectLoadNonce);
  useLayoutEffect(() => {
    if (loadNonceRef.current === projectLoadNonce) return;
    loadNonceRef.current = projectLoadNonce;
    const el = scrollerRef.current;
    if (el !== null) el.scrollTop = 0;
    setScrollTop(0);
    setEditing(null);
  }, [projectLoadNonce]);

  // B170: 通史の矢印は **焦点だけ** を動かす。年と選択を変えるのは既存のボタン操作だけ。
  const [historyFocusAttempt, setHistoryFocusAttempt] = useState(0);
  const pendingHistoryFocus = useRef<{
    readonly rows: typeof historyRows.rows;
    readonly index: number;
    readonly origin: HTMLElement;
    readonly loadNonce: number;
  } | null>(null);

  const onFocusedButtonRemoved = useCallback((): void => {
    // 矢印で窓の外へ移るときは、描画を待って行に直接移す。
    if (pendingHistoryFocus.current === null) scrollerRef.current?.focus({ preventScroll: true });
  }, []);

  const historyButtonAt = useCallback((index: number): HTMLButtonElement | null =>
    scrollerRef.current?.querySelector<HTMLButtonElement>(`button[data-history-row-index="${String(index)}"]`) ?? null, []);

  useLayoutEffect(() => {
    const pending = pendingHistoryFocus.current;
    if (pending === null) return;
    pendingHistoryFocus.current = null;
    if (!isHistory || pending.rows !== historyRows.rows || pending.loadNonce !== projectLoadNonce) return;
    const focused = document.activeElement;
    if (focused !== pending.origin && !(focused === document.body && !pending.origin.isConnected)) return;
    historyButtonAt(pending.index)?.focus({ preventScroll: true });
  }, [historyFocusAttempt, isHistory, historyRows.rows, projectLoadNonce, historyButtonAt]);

  const focusHistoryRow = (index: number, origin: HTMLElement): void => {
    const scroller = scrollerRef.current;
    if (scroller === null) return;
    const button = historyButtonAt(index);
    // 仮想窓の外なら先にスクロールして行を描かせる。高さがまだ無い間も窓の起点は移せる。
    const next = viewportHeight === 0 && button === null
      ? index * LEDGER_ROW_HEIGHT
      : scrollTopForRow(index, scroller.scrollTop, viewportHeight);
    pendingHistoryFocus.current = button === null
      ? { rows: historyRows.rows, index, origin, loadNonce: projectLoadNonce }
      : null;
    // スクロールが制限されてもこの操作の描画で一回だけ試す。後から手でスクロールした時まで持ち越さない。
    if (button === null) setHistoryFocusAttempt((attempt) => attempt + 1);
    if (next !== scroller.scrollTop) {
      scroller.scrollTop = next;
      setScrollTop(scroller.scrollTop);
    }
    button?.focus({ preventScroll: true });
  };

  const historyArrow = (event: React.KeyboardEvent<HTMLElement>, originIndex: number): void => {
    if (!isHistory || event.defaultPrevented || filterIme.isComposing(event) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
    if (step === 0 || (originIndex === -1 && step === -1)) return;

    let index = originIndex + step;
    while (index >= 0 && index < historyRows.rows.length && historyRows.rows[index]?.hidden) index += step;
    if (originIndex === -1 && index === historyRows.rows.length) return; // 結果がなければ入力欄のまま。
    event.preventDefault();
    event.stopPropagation();
    if (index >= 0 && index < historyRows.rows.length) focusHistoryRow(index, event.currentTarget);
    else if (index < 0) filterInputRef.current?.focus();
  };

  // --- 選ぶ -------------------------------------------------------------------
  //
  // 描画ごとに変わる値を読むハンドラーは、この部品では `useCallback` でなく `useLatestHandler` で作る。
  // `useCallback` を並べると、前の描画の行が一覧を使うたびに残り続ける（B791）。
  // 確認の答えを待つ選択も、答えた時点の中身で動く（道具を捨てると視点を合わせる可否が変わる）。
  const selectFeature = useLatestHandler(
    (featureId: FeatureId): void => {
      store.getState().setActiveFeature(featureId);
      onFocusFeatureCamera?.(featureId);
    },
  );

  const moveToHistoryRow = useRowTimeMove(
    store,
    getCalendar(getRoot().settings.calendarId),
    statusMessages,
    onMoveTime,
  );

  // 確認の間は選択を動かさず、答えの後に動かす（B385）。
  const selectRow = useLatestHandler(
    (featureId: FeatureId): void => {
      const before = store.getState();
      const proceed = (): void => selectFeature(featureId);
      const validate = (): boolean => deferredIntentStillCurrent(
        before, store.getState(), () => onRefusal?.(DEFERRED_INTENT_CHANGED),
        getCalendar(getRoot().settings.calendarId),
      );
      if (!askBeforeRowSelect?.(featureId, proceed, validate)) proceed();
    },
  );

  // **閉じた親の下に居る地物を選んだら、親を開いて行を出す**（手直し B2）。
  // `expandLedgerPath` は用意されていたのに呼び出し元が 1 つも無く、Ctrl+P で
  // 選んだ地物が **一覧に出てこなかった**（教訓 5.7 の型: 結線されていない完了トリガー）。
  // **選択した地物と一覧の見せ方の 1 組につき 1 回だけ**開く（絞り込みで出ないときに永久に開き続けない）。
  // 見せ方は、絞り込みの語・階層で並べるか。選択か見せ方が変わったときに、行が出ていなければ開く
  // （絞り込みを消した・並びを［一覧］から［階層］へ戻した、で選択した行が閉じた上位領域の下に隠れたとき）。
  // 行が出ていた組も、その 1 回を使ったものとして覚える（B589）。覚えないと、選択している地物の上位領域の
  // 行を利用者が閉じたときや、取り消し・年の移動で閉じた上位領域の下へ移ったときに、ここが開き直す。
  // 所属変更で移した先は、確定の処理が開く（`open-moved-destinations.ts`）。
  const expandedForRef = useRef<string | null>(null);
  const openPathTo = useLatestHandler(
    (featureId: FeatureId): void => {
      const walk = walkToRoot(forest, featureId);
      const chain = walk.cyclic ? walk.cycle : walk.chain;
      store.getState().expandLedgerPath(chain.filter((id) => id !== featureId));
    },
  );
  useEffect(() => {
    if (activeFeature === null || isHistory) {
      expandedForRef.current = null;
      return;
    }
    const shownAs = JSON.stringify([activeFeature, ledger.query, ledger.tree]);
    if (expandedForRef.current === shownAs) return;
    if (!currentIds.has(activeFeature)) return;
    expandedForRef.current = shownAs;
    if (built.rows.some((r) => r.featureId === activeFeature)) return;
    openPathTo(activeFeature);
  }, [
    activeFeature,
    built.rows,
    currentIds,
    openPathTo,
    isHistory,
    ledger.query,
    ledger.tree,
  ]);

  // 自動で行を画面に入れるのは選択が変わったときだけ。鍵盤での移動は moveTo でも扱う。
  // 選んだ行が窓の外だと、
  // 何も動いていないように見えるので入れる。逆に
  // **行を組み直しただけでは動かさない**（2026-09-06、最終手直し）。旧版は依存に
  // `built.rows` を置いて毎回入れ直していたので、離れた行の 👁 を 1 つ押すだけで
  // 一覧が選択行の位置へ跳ね戻った。判断そのものは `revealSelectedRow`（単体検査つき）。
  const revealedForRef = useRef<FeatureId | null>(null);
  useEffect(() => {
    // 通史は別の行の集合なので、戻ってきたら入れ直す（印を落とす）。
    if (isHistory) {
      revealedForRef.current = null;
      return;
    }
    const el = scrollerRef.current;
    const decision = revealSelectedRow({
      activeFeature,
      revealedFor: revealedForRef.current,
      rowIndex: built.rows.findIndex((r) => r.featureId === activeFeature),
      scrollTop: el === null ? 0 : el.scrollTop,
      viewportHeight: el === null ? 0 : el.clientHeight,
    });
    revealedForRef.current = decision.revealedFor;
    if (decision.scrollTop !== null && el !== null) el.scrollTop = decision.scrollTop;
  }, [activeFeature, built.rows, isHistory]);

  // --- その場編集 -------------------------------------------------------------
  /**
   * 「読むだけ」の断りに **次の一手のボタン**を添える（手直し E1 / 設計書 §H.5）。
   * 文だけだと「では何をすればよいか」が残る ―― 鍵を開けるのがその 1 手である。
   */
  const unlockAction = useCallback(
    (): readonly OptionBarAction[] => [
      {
        id: 'ledger-unlock',
        label: LEDGER_STRINGS.unlockLabel,
        onClick: () => {
          store.getState().setMode(EDIT_MODE.Edit);
        },
      },
    ],
    [store],
  );

  const editingRef = useRef(editing);
  editingRef.current = editing;
  /** 編集中の入力欄へ焦点を戻す。 */
  const focusEditInput = useCallback((options?: FocusOptions): void => {
    const current = editingRef.current;
    if (current === null) return;
    const testid = current.field === 'name'
      ? `ledger-name-input-${current.featureId as unknown as string}`
      : `ledger-kind-input-${current.featureId as unknown as string}`;
    scrollerRef.current
      ?.querySelector<HTMLInputElement>(`input[data-testid="${testid}"]`)
      ?.focus(options);
  }, []);

  const startEdit = useLatestHandler(
    (featureId: FeatureId, field: 'name' | 'kindLabel'): void => {
      if (!editable) {
        // **読むだけでも同じ理由を出す**（手直し B11）。黙って何も起きないと、
        // 「読むだけだから」ではなく「壊れている」と読める。
        onRefusal?.(LEDGER_STRINGS.editRefusedViewOnly, unlockAction());
        return;
      }
      // 選択は存在しない年にも残る。入力欄を開いてから破棄するのではなく、その年の地物の有無を
      // 確認し、一覧の保存時と同じ理由で先に止める（B687）。
      const time = getTime();
      const feature = featureByIdAt(getRoot(), time, featureId);
      if (feature === undefined) {
        onRefusal?.(SIDEBAR_CONTENT_STRINGS.quickEditNoTarget(formatThisTime(time)));
        return;
      }
      const s = store.getState();
      // 既に編集中の欄なら、入力した文字を残して焦点だけ戻す。
      if (editingRef.current?.featureId === featureId && editingRef.current.field === field) {
        focusEditInput();
        return;
      }
      // 入力欄は行の中に出るので、行が一覧に無ければ先に表示する（B687）。表示領域外の行は、編集中は
      // 描画し続け、入力欄がフォーカスを取得するときにブラウザがそこまでスクロールする。
      if (currentIds.has(featureId)) {
        if (s.ledger.mode === LEDGER_MODE.History) s.setLedgerMode(LEDGER_MODE.Current);
        if (!built.rows.some((r) => r.featureId === featureId)) openPathTo(featureId);
      }
      // 名前は表示名でなく記録の名前から始める ―― 名前が無いときの id を記録させない（B630）。
      const recordedName = visibleFeatureName(feature);
      const initialValue = (field === 'name' ? recordedName : feature.kindLabel) ?? '';
      setEditing({
        featureId,
        field,
        startedAt: s.currentTime,
        startedMode: s.mode,
        startedTool: s.activeTool === null ? null : (s.activeTool as unknown as string),
        initialValue,
        value: initialValue,
      });
    },
  );

  // **打ちかけを文書の入れ替え前の確認へ入れる**（所有者の決まり 2026-12-20）。
  // 始めたときの値と違うときだけ「失うものがある」と数え、同一性は値が変わる
  // たびに作り直す（確認のあとに打ち直したら、確認を使い回せない）。
  const ledgerDraft = useMemo(
    () =>
      editing !== null && editing.value !== editing.initialValue
        ? { featureId: editing.featureId, field: editing.field, value: editing.value }
        : null,
    [editing],
  );
  useLayoutEffect(() => {
    draftStatus?.set(ledgerDraft);
  }, [draftStatus, ledgerDraft]);
  const editingOpen = editing !== null;
  useLayoutEffect(() => {
    draftStatus?.setOpen(editingOpen);
  }, [draftStatus, editingOpen]);
  useLayoutEffect(() => () => {
    draftStatus?.set(null);
    draftStatus?.setOpen(false);
  }, [draftStatus]);

  // 確認ダイアログが閉じたら、残した入力中の欄へフォーカスを戻す（［キャンセル］で入力中の名前を
  // 残す、の続き。ダイアログがフォーカスを持ったまま終わらせない）。
  useEffect(() => {
    if (draftStatus === undefined) return;
    return draftStatus.subscribeRelease(() => {
      queueMicrotask(() => focusEditInput({ preventScroll: true }));
    });
  }, [draftStatus, focusEditInput]);

  // 文書が差し替わったら、入力中の内容は理由文なしで消す（確認で自分から捨てると答えた直後に、下の
  // 文脈変化の理由文を表示しない。同じ id の地物が新しい文書にも存在して文脈変化の判定が発火しない
  // 場合でも、旧文書の入力中の内容を残さない）。
  useEffect(() => {
    if (draftStatus === undefined) return;
    return draftStatus.subscribeDiscard(() => {
      setEditing(null);
    });
  }, [draftStatus]);

  /**
   * **文脈が変わったら下書きを捨てて、捨てたことを言う**（手直し G1 / K-5）。
   *
   * 捨てる契機は「年が動いた」「鍵が変わった」「道具が変わった」「対象の行が一覧から
   * 消えた」（窓の外へ出ただけの行は数えない。B687）の 4 つ。**確認の板は出さない** ――
   * 素性欄の N-04 は 4 欄ぶんの打ちかけを守る仕掛けで、28px の 1 行の入力にモーダルを重ねるのは釣り合わない。失うのは
   * 打ちかけの数文字だけで、**間違った年へ保存される**という取り返しのつかない側は
   * これで完全に消える。捨てたことは断りの枠に出すので黙って消えることもない。
   */
  useEffect(() => {
    if (editing === null) return;
    const changed =
      // **年は値で比べる**（2026-09-06、2 回目の手直し）。`TimePoint` は object なので
      // `!==` は参照の比較になり、**同じ年のままスライダを 1px 動かしただけ**でも真に
      // なって打ちかけが捨てられていた（スライダが毎回新しい object を作る）。
      // しかも出る理由は「年が変わったので」なので、嘘まで付いていた。
      formatTimePoint(editing.startedAt) !== formatTimePoint(currentTime) ||
      editing.startedMode !== mode ||
      editing.startedTool !== (activeTool === null ? null : (activeTool as unknown as string)) ||
      editingIndex < 0;
    if (!changed) return;
    setEditing(null);
    onRefusal?.(LEDGER_STRINGS.editDiscardedContextChanged);
  }, [editing, currentTime, mode, activeTool, editingIndex, onRefusal]);

  const commitEdit = useLatestHandler(
    (featureId: FeatureId, field: 'name' | 'kindLabel', value: string): void => {
      const unchanged = value === editingRef.current?.initialValue;
      setEditing(null);
      if (!editable) {
        onRefusal?.(LEDGER_STRINGS.editRefusedViewOnly, unlockAction());
        return;
      }
      // 何も変えていなければ確定しない。名前の無い地物の空の欄も、断らずに閉じる（B630）。
      if (unchanged) {
        onRefusal?.(null);
        return;
      }
      // **空の名前は断る**（手直し B11）。名前が空だと一覧が id を出す形になり、
      // 「名前を消した」のか「名前が引けなかった」のか画面から区別が付かない。
      if (field === 'name' && value.trim() === '') {
        onRefusal?.(LEDGER_STRINGS.renameEmpty);
        return;
      }
      if (onQuickEdit === undefined) return;
      const refusal = onQuickEdit(
        featureId,
        field === 'name' ? { name: value } : { kindLabel: value },
      );
      if (refusal !== null) onRefusal?.(refusal);
      else onRefusal?.(null);
    },
  );

  // --- 鍵盤（設計書 §I.2 / 手直し B8）----------------------------------------
  //
  // 増分 2 の錨表と同じ作法にする: **矢印で行を移り、← → で開閉し、Enter で選び、
  // F2 で改名する**。仮想スクロールなので窓の外の行は DOM に無い ―― だから焦点は
  // 行のボタンではなく **スクロールの器**に置き、`aria-activedescendant` で
  // 「いまどの行に居るか」を伝える（器は消えないので、送った先の行が窓の外でも
  // 続けて打鍵できる）。
  const moveTo = useLatestHandler(
    (index: number): void => {
      const row = built.rows[index];
      if (row === undefined) return;
      const list = scrollerRef.current;
      list?.focus();
      // 絞り込みや手動スクロールで選択行が窓から外れても、Home・End や矢印で
      // 同じ行へ移れるようにする。違う行なら選択が確定し、行が並び直してから送る。
      if (list !== null && row.featureId === activeFeature) {
        list.scrollTop = scrollTopForRow(index, list.scrollTop, list.clientHeight);
      }
      selectRow(row.featureId);
    },
  );

  /** その場の欄を Enter／Esc で閉じたら一覧へ焦点を戻す（欄が消えて焦点が失われない。1-8）。 */
  const refocusListAfterEdit = useCallback((): void => {
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) scrollerRef.current?.focus();
    });
  }, []);

  const onListKeyDown = useLatestHandler(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      // **入力欄の中では、器の鍵盤を働かせない**（2026-09-06、2 回目の手直し D-2）。
      //
      // この handler は一覧の器（`.ledger`）に付いていて、中の絞り込み欄・
      // その場編集の入力欄で押した鍵も **浮き上がってここへ届く**。
      // 旧版はそれを見ずに Home/End/↑↓ を横取りしていたので、**文字を打っている最中に
      // Home を押すと行頭へ戻らずに焦点ごと一覧へ飛び、打ちかけが理由もなく消えた**
      // （実測: 絞り込み欄で Home → 焦点が `ledger-scroller`、その場編集では入力欄が
      // 閉じた）。入力欄が焦点を持っているあいだは、その欄のものである。
      const target = e.target as HTMLElement | null;
      if (target !== null && isTextEntryElement(target)) return;
      // **修飾キー付きは大域のショートカットのもの**（D-3）。ここで矢印としても処理すると、1 回押して 2 つの操作が動く。
      if (e.altKey || e.ctrlKey || e.metaKey) return;
      if (e.key === 'F2') {
        const active = store.getState().activeFeature;
        if (active === null) return;
        e.preventDefault();
        startEdit(active, 'name');
        return;
      }
      if (isHistory) return;
      const active = store.getState().activeFeature;
      const at = active === null ? -1 : built.rows.findIndex((r) => r.featureId === active);
      switch (e.key) {
        case 'ArrowDown':
          e.preventDefault();
          moveTo(at < 0 ? 0 : Math.min(at + 1, built.rows.length - 1));
          return;
        case 'ArrowUp':
          e.preventDefault();
          moveTo(at < 0 ? 0 : Math.max(at - 1, 0));
          return;
        case 'Home':
          e.preventDefault();
          moveTo(0);
          return;
        case 'End':
          e.preventDefault();
          moveTo(built.rows.length - 1);
          return;
        case 'ArrowRight': {
          const row = built.rows[at];
          if (row === undefined || !row.hasChildren || row.expanded) return;
          e.preventDefault();
          store.getState().toggleLedgerExpanded(row.featureId, false);
          return;
        }
        case 'ArrowLeft': {
          const row = built.rows[at];
          if (row === undefined) return;
          e.preventDefault();
          if (row.hasChildren && row.expanded) {
            store.getState().toggleLedgerExpanded(row.featureId, true);
            return;
          }
          // 開いていない行では **親へ上がる**（木の作法）。
          for (let i = at - 1; i >= 0; i -= 1) {
            const candidate = built.rows[i];
            if (candidate !== undefined && candidate.indent < row.indent) {
              moveTo(i);
              return;
            }
          }
          return;
        }
        case 'Enter': {
          const row = built.rows[at];
          // B523: Tabで移った子のボタンのEnterは、そのボタンの既定の押下に任せる。
          if (row === undefined || target !== scrollerRef.current) return;
          e.preventDefault();
          selectRow(row.featureId);
          return;
        }
        // 行の部品は Tab キーの移動順から外したので（1-6）、押せなくなる操作のキーボード
        // 処理をここに置く。スペースキー = 対象の印の切り替え（ツリー操作の慣習でスペースキーは
        // 「選ぶ」）。メニューキー・Shift+F10 = 行の右クリックと同じメニュー（隠す・種別・
        // 改名などはそこから操作できる）。
        case ' ': {
          const row = built.rows[at];
          // 行の中のボタンが焦点を持つときは、そのボタンの空白（押す）を奪わない。
          if (row === undefined || !editable || target !== scrollerRef.current) return;
          e.preventDefault();
          store.getState().toggleFeatureMark(row.featureId);
          return;
        }
        case 'ContextMenu':
        case 'F10': {
          if (e.key === 'F10' && !e.shiftKey) return;
          const row = built.rows[at];
          if (row === undefined || onRowContextMenu === undefined || target !== scrollerRef.current) return;
          e.preventDefault();
          const el = document.getElementById(ledgerRowId(row.featureId));
          const rect = (el ?? scrollerRef.current)?.getBoundingClientRect();
          onRowContextMenu(row.featureId, rect?.left ?? 0, (rect?.bottom ?? 0) - 4);
          return;
        }
        default:
          return;
      }
    },
  );

  // メニュー・ショートカットからの指図（F2）。
  useEffect(() => {
    if (commands === undefined) return;
    return commands.subscribe((command) => {
      switch (command) {
        case LEDGER_COMMAND.Rename: {
          const active = store.getState().activeFeature;
          if (active === null) return;
          startEdit(active, 'name');
          return;
        }
      }
    });
  }, [commands, startEdit, store]);

  // --- 👁 / 🚫 ---------------------------------------------------------------
  const onEye = useLatestHandler(
    (row: LedgerRow): void => {
      const action = eyeActionOf(row.hiddenReason, row.kindLabel);
      const s = store.getState();
      switch (action.kind) {
        case 'hide':
          s.setFeatureHidden(row.featureId, true);
          return;
        case 'showIndividual':
          s.setFeatureHidden(row.featureId, false);
          onRefusal?.(null);
          // 通ったことを状態行へ書いて、古い断りを上書きする（2026-09-06）。
          onResult?.(LEDGER_STRINGS.shownAgain(row.name));
          return;
        case 'showKindLabel':
          s.setKindLabelToggle(action.label, KIND_LABEL_TOGGLE.Hide, false);
          onRefusal?.(null);
          onResult?.(LEDGER_STRINGS.kindLabelShownAgain(action.label));
          return;
        case 'refuse':
          onRefusal?.(action.reason);
          return;
      }
    },
  );

  const total = isHistory ? historyRows.total : built.totalCount;
  const shown = isHistory ? historyRows.rows.length : built.matchCount;
  const filtering = ledger.query.trim() !== '';
  const selectionOutsideFilter =
    !isHistory && built.rows.some((r) => r.featureId === activeFeature && !r.matchesFilter);
  // **状態行は隠れた行があるときだけ出す**（手直し A1）。件数は絞り込み欄の右に
  // もう出ているので、隠れた行が無いときは同じ数を 2 か所に置くだけの
  // 行になる。区画が低い窓では、この 1 行が行 1 つぶんの高さに相当する。
  // B1121: 通史の非表示は各錨の時点で決めた行を数える。いまの年の地物数は通史の行数ではない。
  const footerHiddenCount = isHistory ? historyRows.hiddenCount : hiddenCount;
  const showFooter = footerHiddenCount > 0;

  return (
    <div className="ledger" data-testid="unified-list" onKeyDown={onListKeyDown}>
      <div className="ledger__filter">
        <input
          ref={filterInputRef}
          type="search"
          className="ledger__filter-input"
          data-testid="unified-list-filter"
          aria-label={LEDGER_STRINGS.filterAria}
          placeholder={LEDGER_STRINGS.filterPlaceholder}
          value={ledger.query}
          {...filterIme.handlers}
          onKeyDown={(e) => historyArrow(e, -1)}
          onChange={(e) => store.getState().setLedgerQuery(e.target.value)}
        />
        <span className="ledger__count" data-testid="unified-list-count">
          {filtering
            ? LEDGER_STRINGS.countFiltered(shown, total)
            : LEDGER_STRINGS.countAll(total)}
        </span>
      </div>

      <div className="ledger__modes" role="group" aria-label={LEDGER_STRINGS.modeAria}>
        <button
          type="button"
          className="ledger__mode"
          data-testid="list-mode-current"
          aria-pressed={!isHistory}
          onClick={() => store.getState().setLedgerMode(LEDGER_MODE.Current)}
        >
          {LEDGER_STRINGS.modeCurrentLabel}
        </button>
        <button
          type="button"
          className="ledger__mode"
          data-testid="list-mode-history"
          aria-pressed={isHistory}
          onClick={() => store.getState().setLedgerMode(LEDGER_MODE.History)}
        >
          {LEDGER_STRINGS.modeHistoryLabel}
        </button>
        <span className="ledger__modes-gap" aria-hidden="true" />
        <button
          type="button"
          className="ledger__mode"
          data-testid="list-shape-tree"
          aria-pressed={ledger.tree}
          title={LEDGER_STRINGS.treeTitle}
          onClick={() => store.getState().setLedgerTree(true)}
        >
          {LEDGER_STRINGS.treeLabel}
        </button>
        <button
          type="button"
          className="ledger__mode"
          data-testid="list-shape-flat"
          aria-pressed={!ledger.tree}
          title={LEDGER_STRINGS.flatTitle}
          onClick={() => store.getState().setLedgerTree(false)}
        >
          {LEDGER_STRINGS.flatLabel}
        </button>
      </div>

      {/*
        **対象の印の件数と、外す 1 手**（`markedFeatures`。増分 7 / 設計書 §D.5・§C.5）。
        印は 2 件以上になりうる集合なので、**いま何件を相手にしているか**が常に読めないと
        「押したのに 3 件のはずが 2 件だった」が起きる。0 件のときは行そのものを出さない
        （何も相手にしていない状態に説明は要らない）。
      */}
      {/*
        **表示中の全部に印を付ける／外す**（バグ狩り #14 の観察: 400 件へ 1 件ずつ印を
        付けるのに 29 秒かかる）。母集合は「いま一覧に出ている行」＝絞り込みの結果なので、
        「共和国」で絞ってから 1 手で全部に印が付く。読むだけのときは押せない（決定 (11)）。
      */}
      {/* **印が 1 件でもあるときだけ出す**（増分 4 の「どの窓の大きさでも行が見えている」
          を壊さないため）。この帯を常設にすると 800×600 で一覧の行が 1 行も入らなくなる
          ―― 実測で落ちた。「表示中の全部に印」は 1 件目を付けたあとに使う形にしてある。 */}
      {ledger.marked.size > 0 && (
        <div className="ledger__marks" data-testid="ledger-marks">
          <span data-testid="ledger-marked-count">
            {LEDGER_STRINGS.markedCount(ledger.marked.size)}
          </span>
          {/* 通史の行にはチェック欄が無い。通史の絞り込みとは別の、現在時刻の行へ
              チェックを付けてしまわないよう、通史では出さない。 */}
          {!isHistory && (<>
          <LedgerButton
            onFocusedButtonRemoved={onFocusedButtonRemoved}
            type="button"
            data-testid="ledger-marks-all"
            disabled={!editable || visibleMarkIds.length === 0}
            title={editable ? undefined : LEDGER_STRINGS.markReadOnly}
            onClick={() => markAllVisible(true)}
          >
            {LEDGER_STRINGS.markAllVisible}
          </LedgerButton>
          <LedgerButton
            onFocusedButtonRemoved={onFocusedButtonRemoved}
            type="button"
            data-testid="ledger-marks-none"
            disabled={!editable || visibleMarkIds.length === 0}
            title={editable ? undefined : LEDGER_STRINGS.markReadOnly}
            onClick={() => markAllVisible(false)}
          >
            {LEDGER_STRINGS.unmarkAllVisible}
          </LedgerButton>
          </>)}
          <LedgerButton
            onFocusedButtonRemoved={onFocusedButtonRemoved}
            type="button"
            data-testid="ledger-marks-clear"
            onClick={() => store.getState().clearFeatureMarks()}
          >
            {LEDGER_STRINGS.clearMarks}
          </LedgerButton>
        </div>
      )}

      {rowCount === 0 && !filtering && (
        <p className="ledger__empty" data-testid="unified-list-empty">
          {isHistory
            ? LEDGER_STRINGS.emptyAnchors
            : hasAnyRecord
              ? LEDGER_STRINGS.emptyFeaturesAt(formatTimePoint(currentTime))
              : LEDGER_STRINGS.emptyFeatures}
        </p>
      )}
      {shown === 0 && filtering && (
        <p className="ledger__empty" data-testid="unified-list-no-match">
          {LEDGER_STRINGS.noMatch}
        </p>
      )}
      {selectionOutsideFilter && (
        <p className="ledger__empty" data-testid="unified-list-selection-outside-filter">
          {LEDGER_STRINGS.outsideFilterNote}
        </p>
      )}

      <div
        className="ledger__scroller"
        data-testid="ledger-scroller"
        ref={scrollerRef}
        tabIndex={0}
        role="tree"
        aria-label={LEDGER_STRINGS.filterAria}
        aria-activedescendant={activeRow && ledgerRowId(activeRow.featureId)}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          // 通史では、↓ は全体が見えている先頭の行へ、↑ はそのすぐ上の行へ移る（途中で切れて見えている行があれば、
          // その行）。行の中の矢印キー操作は、行側で先に処理する。画面の拡大率による 1px 未満の端数は、行の
          // 境界とみなす。
          if (e.target !== e.currentTarget) return;
          const firstVisible = Math.max(0, Math.ceil((e.currentTarget.scrollTop - 1) / LEDGER_ROW_HEIGHT));
          historyArrow(e, e.key === 'ArrowUp' ? firstVisible : firstVisible - 1);
        }}
      >
        <div
          className="ledger__spacer"
          style={{ height: `${String(win.totalHeight)}px` }}
        >
          <div
            className="ledger__window"
            style={{ transform: `translateY(${String(win.offsetY)}px)` }}
          >
            {isHistory
              ? historyRows.rows.slice(win.startIndex, win.endIndex).map((row, i) => (
                  <div
                    key={row.key}
                    className="ledger__row"
                    style={{ height: `${String(LEDGER_ROW_HEIGHT)}px` }}
                  >
                    <LedgerButton
                      onFocusedButtonRemoved={onFocusedButtonRemoved}
                      type="button"
                      className="ledger__name"
                      data-testid={`event-list-item-${row.anchorId}`}
                      data-history-row-index={win.startIndex + i}
                      // Tab で止まるのは一覧の 1 か所だけにし、行へは矢印で移る（B170）。
                      tabIndex={-1}
                      onKeyDown={(e) => historyArrow(e, win.startIndex + i)}
                      disabled={row.hidden}
                      {...(row.hidden
                        ? { title: LEDGER_STRINGS.historyRowHiddenTitle }
                        : {})}
                      onClick={() => {
                        if (row.hidden) return;
                        // **年を先に動かす**（手直し G3）。いま存在しない地物でも、
                        // その錨の年へ移れば居るので選べる。選択と視点は移動の続きとして
                        // 渡す ―― 下書きの板で年が止まったら、どちらも動かない（B112）。
                        // 時間軸の範囲の外の年なら動かさず、選ぶだけにする。範囲の外だけに存在する地物は
                        // ここからしか選べず、選べないと存続期間を直せない（B533）。
                        moveToHistoryRow(
                          row.start,
                          () => selectFeature(row.featureId),
                          () => store.getState().setActiveFeature(row.featureId),
                        );
                      }}
                    >
                      {/* 省略された名前の全文（B942）。行の title は、押せない理由に使っている。 */}
                      <span className="ledger__name-text" title={row.label}>{row.label}</span>
                    </LedgerButton>
                  </div>
                ))
              : renderedRows.map(({ at, row }) => (
                  <LedgerRowView
                    key={row.featureId as unknown as string}
                    row={row}
                    pinnedTop={
                      at >= win.startIndex && at < win.endIndex
                        ? null
                        : (at - win.startIndex) * LEDGER_ROW_HEIGHT
                    }
                    active={activeRow === row}
                    marked={ledger.marked.has(row.featureId)}
                    markDisabledReason={editable ? null : LEDGER_STRINGS.markReadOnly}
                    onToggleMark={() => store.getState().toggleFeatureMark(row.featureId)}
                    {...(onRowContextMenu === undefined
                      ? {}
                      : {
                          onContextMenu: (x: number, y: number) =>
                            onRowContextMenu(row.featureId, x, y),
                        })}
                    editing={editing?.featureId === row.featureId ? editing : null}
                    onSelect={(markToggle) => {
                      // Ctrl/⌘ ＋クリックは **印のつけ外し**（設計書 §C.5 / V8 の
                      // 「3 件を Ctrl+クリック」）。選択（0 か 1 件）は動かさない。
                      if (markToggle) {
                        if (!editable) {
                          onRefusal?.(LEDGER_STRINGS.markReadOnly, unlockAction());
                          return;
                        }
                        store.getState().toggleFeatureMark(row.featureId);
                        return;
                      }
                      selectRow(row.featureId);
                    }}
                    onToggleExpand={() =>
                      store.getState().toggleLedgerExpanded(row.featureId, row.expanded)
                    }
                    onEye={() => onEye(row)}
                    onStartEdit={(field) => startEdit(row.featureId, field)}
                    onCommitEdit={(field, value) => {
                      commitEdit(row.featureId, field, value);
                      refocusListAfterEdit();
                    }}
                    onCancelEdit={() => {
                      setEditing(null);
                      refocusListAfterEdit();
                    }}
                    onEditValueChange={(value) => {
                      setEditing((prev) =>
                        prev !== null && prev.featureId === row.featureId
                          ? { ...prev, value }
                          : prev,
                      );
                    }}
                    onBlurAwayEdit={(next) => {
                      // メニューバーや確認ダイアログへフォーカスが移っただけでは破棄しない
                      // （所有者の決まり 2026-12-20）。ファイルを開く確認は入力途中の編集内容を
                      // 数えて表示するので、確認ダイアログにフォーカスが移る前に破棄してしまうと、
                      // 数える対象が無くなる。ダイアログが表示されている間（hold）も同じ。
                      if (draftStatus?.isHeld()) return;
                      if (
                        next instanceof Element &&
                        next.closest('[role="menubar"], [aria-modal="true"]') !== null
                      ) return;
                      // **理由を出してから捨てる**（2026-09-06、2 回目の手直し）。
                      // 状態行やモードのボタンを押しただけで焦点が外れる ―― 打ちかけが
                      // 理由もなく消えるのは、年が動いたときと同じ「黙って捨てた」である。
                      setEditing(null);
                      onRefusal?.(LEDGER_STRINGS.editDiscardedBlur);
                    }}
                  />
                ))}
          </div>
        </div>
      </div>

      {showFooter && (
        <p className="ledger__footer" data-testid="ledger-footer">
          {LEDGER_STRINGS.footer(shown, total)}
          {LEDGER_STRINGS.hiddenCount(footerHiddenCount)}
        </p>
      )}
    </div>
  );
}
