// 地物一覧。階層の木を仮想スクロールで出し、行の中で名前と種別を直せる。
//
// 表示条件で隠した地物も行は消さず 🚫 を付ける。消すと、隠したことを取り消す場所が無くなる。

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
import { compare } from '../../domain/time/normalized';
import { selectActiveFeature } from '../../domain/selection';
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
  ledgerWindow,
  renderedRowIndexes,
  revealSelectedRow,
  scrollTopForRow,
  type LedgerRow,
} from './ledger';
import { LEDGER_COMMAND, type LedgerCommandStore } from './ledger-commands';
import { LEDGER_MATCH, ledgerSearch, matchLedgerSearch } from './search';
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

/** その場編集の結果。null なら成功、文字列なら断った理由。 */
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
  /** 年を移る口。省略すると店の `setCurrentTime` を直接呼ぶ。 */
  readonly onMoveTime?: MoveTime;
  /** 別の行を選ぶ前に、右の欄の打ちかけへの返事を待つ。 */
  readonly askBeforeRowSelect?: (featureId: FeatureId, proceed: () => void, validate: () => boolean) => boolean;
  /** その場編集（名前・種別）。合成ルートが `recordCommand` の 1 本へ繋ぐ。 */
  readonly onQuickEdit?: LedgerQuickEdit;
  /** 断った理由を出す先。`null` を渡すと取り下げる。 */
  readonly onRefusal?: (
    message: string | null,
    actions?: readonly OptionBarAction[],
  ) => void;
  /**
   * 成功時のメッセージを状態行に出すためのコールバック。`onRefusal(null)` は状態行の古い断りを
   * 消さないので、やり直して成功したらこちらで上書きする。
   */
  readonly onResult?: (message: string) => void;
  /** 絞り込み欄へフォーカスを移す要求（Ctrl+F）を受け取る口。 */
  readonly filterFocus?: LedgerFilterFocusStore;
  /** キーボードやメニューからの指示（F2）を受け取る口。 */
  readonly commands?: LedgerCommandStore;
  /** 一覧の行の右クリック。地図と同じメニューを開く。 */
  readonly onRowContextMenu?: (featureId: FeatureId, clientX: number, clientY: number) => void;
  /** その場編集の入力途中の内容を、文書を入れ替える前の確認に数えるための口。 */
  readonly draftStatus?: LedgerDraftStatusStore;
  /** 状態行。通史の行から年を動かせなかった理由を出す。 */
  readonly statusMessages?: StatusMessageStore;
}

/** 行の 👁 が押されたときに何をするか。 */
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
 * 個別の非表示は戻し、種別で隠れているものはその種別の非表示を外す。点・線・面と深さは 1 件だけ
 * 戻せないので、断って「表示 ▾」へ案内する。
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

function MemoMatch({ id }: { readonly id: string }): JSX.Element {
  return (
    <span className="ledger__memo-match" data-testid={`ledger-memo-match-${id}`} title={LEDGER_STRINGS.memoMatchTitle}>
      {LEDGER_STRINGS.memoMatch}
    </span>
  );
}

function LedgerRowView(props: {
  readonly row: LedgerRow;
  /** 窓の外でも描き続ける行（編集中）の、窓の上端からの位置（px）。窓の中の行は null。 */
  readonly pinnedTop: number | null;
  readonly active: boolean;
  readonly marked: boolean;
  /** 印をつけ外しする。 */
  readonly onToggleMark: () => void;
  /** 印を付けられない理由（`null` なら付けられる）。 */
  readonly markDisabledReason: string | null;
  readonly onContextMenu?: ((clientX: number, clientY: number) => void) | undefined;
  /** その場編集の欄と、その最初の値。編集していなければ null。 */
  readonly editing: { readonly field: 'name' | 'kindLabel'; readonly initialValue: string } | null;
  /** 行をクリックした。`markToggle`（Ctrl/⌘ ＋クリック）なら、選ばずに印を付け外しする。 */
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
              e.preventDefault();
              props.onContextMenu?.(e.clientX, e.clientY);
            }
      }
    >
      <input
        type="checkbox"
        className="ledger__mark"
        data-testid={`ledger-mark-${id}`}
        aria-label={LEDGER_STRINGS.markAria(row.name)}
        checked={marked}
        // 行の中の要素は Tab の順に入れない。一覧で Tab の止まる位置は 1 つで、中は矢印キーで動く。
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
          data-testid={`feature-list-item-${id}`}
          aria-pressed={active}
          title={row.qualifier === null ? row.name : `${row.name} ${row.qualifier}`}
          onClick={(e) => onSelect(e.ctrlKey || e.metaKey)}
          onDoubleClick={() => onStartEdit('name')}
        >
          <span className="ledger__name-text">{row.name}</span>
          {row.qualifier !== null && (
            <span className="ledger__qualifier" data-testid={`ledger-qualifier-${id}`}>
              {row.qualifier}
            </span>
          )}
          {row.memoMatch && <MemoMatch id={id} />}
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
 * その場編集の入力欄。Enter で確定、Escape でやめる。
 *
 * ほかの場所を押してフォーカスが外れたときは、入力が消えた理由を出すので `onCancel` と分ける
 * （`onBlurAway`）。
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
  /** 日本語変換の Enter・Escape を、確定・やめると取り違えない。 */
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

// ボタンを取り除く直前に、フォーカスがそこにあるかを確かめる。取り除いた後では、別の場所で外れた
// 場合と区別できない。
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
   * その場編集の下書き。始めたときの年・編集ロック・ツールを一緒に持ち、変わったら捨てる。
   * 持たないと、ある年で打った名前が、移った先の年へ保存される。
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

  // Ctrl+F（メニューの「地物を検索」）の行き先。
  useEffect(() => {
    if (filterFocus === undefined) return;
    return filterFocus.subscribe(() => {
      const el = filterInputRef.current;
      if (el === null) return;
      el.focus();
      el.select();
    });
  }, [filterFocus]);

  // 母集団は、その年に存在する地物の全部。
  //
  // `featuresAt` は 1 回だけ呼ぶ。母集団と親子関係を別々に作ると、時刻を動かすたびに同じ走査が 2 回
  // 走る。
  const { ledgerFeatures, forest, hiddenCount } = useMemo(() => {
    const root = getRoot();
    const time = getTime();
    const all = featuresAt(root, time);
    const resolution = resolveDisplayFor(root, time, displayControl);
    // まとめて 1 回の走査で求める。1 件ずつ問い合わせると件数の 2 乗になる。
    const hiddenReasons = hiddenReasonsUnderFilter(resolution, filter, all);
    // 代表点を出すのは同名の地物だけ。全件だと毎回すべての頂点を走る。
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
    // domain と currentTime は作り直すきっかけで、中身は getRoot / getTime から読む。
  }, [getRoot, getTime, domain, currentTime, filter, displayControl]);

  /** いまの年に居る地物の id。 */
  const currentIds = useMemo(() => new Set(ledgerFeatures.map((f) => f.id)), [ledgerFeatures]);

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

  // 押せるかどうかは、その歴史の錨の年で決める。現在時刻で決めると、いま存在しない地物の年へ
  // 飛べない。
  const historyRows = useMemo(() => {
    if (ledger.mode !== LEDGER_MODE.History) return { rows: [], total: 0, hiddenCount: 0 };
    const root = getRoot();
    const query = ledgerSearch(ledger.query);
    let total = 0;
    let hiddenCount = 0;
    const out: {
      readonly key: string;
      readonly anchorId: string;
      readonly featureId: FeatureId;
      readonly label: string;
      readonly memoMatch: boolean;
      readonly hidden: boolean;
      readonly start: TimePoint;
    }[] = [];
    // 同じ年の歴史の錨が並ぶので、年ごとに 1 回だけ判定する。1 本ごとに判定すると、
    // 通史を開いただけで固まる。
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
        // 形の無い年の行は、名前を記録から引く。
        const name =
          owner !== undefined
            ? featureDisplayName(owner)
            : (featureDisplayNameIn(root.histories, history.featureId, entry.start, calendar, latestNames) ??
              idToString(history.featureId));
        const label = LEDGER_STRINGS.historyRowLabel(formatTimePoint(entry.start), name);
        total += 1;
        // 通史の年付き見出しの検索は B983 の裁定どおり残す。メモはその錨の記録から読む。
        const match = matchLedgerSearch(query, label, owner?.kindLabel ?? '', owner?.detailDocument ?? '', owner);
        if (match === LEDGER_MATCH.None) continue;
        const hidden = hiddenAt(entry.start).get(history.featureId) !== undefined;
        if (hidden) hiddenCount += 1;
        out.push({
          key: `${history.featureId as unknown as string}:${entry.anchor.id as unknown as string}`,
          anchorId: entry.anchor.id as unknown as string,
          featureId: history.featureId,
          label,
          memoMatch: match === LEDGER_MATCH.Memo,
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
   * 表示中の全部に印を付ける／外す。絞り込み中は一致した地物だけが対象で、絞り込みに一致した地物の
   * 親として残る行や、選択のために残る行は含めない。
   */
  // ボタンの可否と、実際に印を付け外しする母集合を一致させる。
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

  // 表示領域の高さを測る。レイアウトの無い環境では 0 のまま。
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

  // 行が減ったら、スクロール位置も詰める。詰めないと行の無い所を指して、一瞬何も出ない。
  useLayoutEffect(() => {
    const el = scrollerRef.current;
    const max = Math.max(0, rowCount * LEDGER_ROW_HEIGHT - viewportHeight);
    if (el !== null && el.scrollTop > max) el.scrollTop = max;
    setScrollTop((prev) => (prev > max ? max : prev));
  }, [rowCount, viewportHeight]);

  // 絞り込みの条件が変わったら先頭へ戻す。戻さないと、一致した先頭の行が窓の外に隠れる。
  const queryRef = useRef(ledger.query);
  useLayoutEffect(() => {
    if (queryRef.current === ledger.query) return;
    queryRef.current = ledger.query;
    const el = scrollerRef.current;
    if (el !== null) el.scrollTop = 0;
    setScrollTop(0);
  }, [ledger.query]);

  // プロジェクトを開き直したら先頭へ戻す。
  const loadNonceRef = useRef(projectLoadNonce);
  useLayoutEffect(() => {
    if (loadNonceRef.current === projectLoadNonce) return;
    loadNonceRef.current = projectLoadNonce;
    const el = scrollerRef.current;
    if (el !== null) el.scrollTop = 0;
    setScrollTop(0);
    setEditing(null);
  }, [projectLoadNonce]);

  // 通史の矢印キーはフォーカスだけを動かす。年と選択を変えるのはボタンを押したとき。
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
    // この操作の描画で 1 回だけ試す。後から手でスクロールしたときまで持ち越さない。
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

  // 描画ごとに変わる値を読むハンドラーは、`useCallback` でなく `useLatestHandler` で作る。
  // `useCallback` を並べると、前の描画の行が残り続ける。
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

  // 確認の間は選択を動かさず、答えの後に動かす。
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

  // 閉じた親の下にある地物を選んだら、親を開いて行を出す。
  //
  // 選択と一覧の見せ方の組につき 1 回だけ開く。行が出ていた組も 1 回と数える。数えないと、利用者が
  // 親を閉じたときに開き直してしまう。所属変更で移した先は `open-moved-destinations.ts` が開く。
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

  // 選択行を表示範囲に入れるのは選択が変わったときだけ。行を組み直すたびに入れると、離れた行の👁を
  // 押しただけで一覧が選択行へスクロールする。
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

  /** 閲覧モードの断りに、編集ロックを解除するボタンを添える。 */
  const unlockAction = useCallback(
    (): readonly OptionBarAction[] => [
      {
        id: 'ledger-unlock',
        label: LEDGER_STRINGS.unlockLabel,
        onClick: () => {
          const state = store.getState();
          // B1304: 別の入口ですでに解除されていれば、道具や選択を外さない。
          if (state.mode === EDIT_MODE.View) state.setMode(EDIT_MODE.Edit);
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
        onRefusal?.(LEDGER_STRINGS.editRefusedViewOnly, unlockAction());
        return;
      }
      // 選択はその年に存在しない地物にも残るので、入力欄を開く前に確かめて断る。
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
      // 入力欄は行の中に出るので、行が一覧に無ければ先に出す。
      if (currentIds.has(featureId)) {
        if (s.ledger.mode === LEDGER_MODE.History) s.setLedgerMode(LEDGER_MODE.Current);
        if (!built.rows.some((r) => r.featureId === featureId)) openPathTo(featureId);
      }
      // 名前は表示名でなく記録の名前から始める ―― 名前が無いときの id を記録させない。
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

  // 入力途中の内容を、文書を入れ替える前の確認対象に含める。値が変わるたびに新しいオブジェクトを
  // 作るので、確認の後に打ち直すと確認結果を使い回せない。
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

  // 確認ダイアログが閉じたら、残した入力欄へフォーカスを戻す。
  useEffect(() => {
    if (draftStatus === undefined) return;
    return draftStatus.subscribeRelease(() => {
      queueMicrotask(() => focusEditInput({ preventScroll: true }));
    });
  }, [draftStatus, focusEditInput]);

  // 文書が差し替わったら、入力途中の内容を理由を出さずに消す。確認で捨てると答えた直後に、
  // 下の理由文を出さないため。
  useEffect(() => {
    if (draftStatus === undefined) return;
    return draftStatus.subscribeDiscard(() => {
      setEditing(null);
    });
  }, [draftStatus]);

  /**
   * 年・編集ロック・ツールが変わったか、対象の行が無くなったら、下書きを捨てて理由を出す。
   * 表示範囲の外へ出ただけの行は数えない。1 行の入力なので確認ダイアログは出さない。
   */
  useEffect(() => {
    if (editing === null) return;
    const changed =
      // 年は値で比べる。`TimePoint` は同じ年でも毎回新しいオブジェクトになる。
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
      // 何も変えていなければ確定しない。名前の無い地物の空の欄も、断らずに閉じる。
      if (unchanged) {
        onRefusal?.(null);
        return;
      }
      // 空の名前は断る。空だと一覧に id が出て、名前を引けなかった場合と区別できない。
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

  // フォーカスは行でなくスクロールコンテナに置き、いまの行は `aria-activedescendant` で伝える。仮想
  // スクロールでは、表示範囲の外の行が DOM に無い。
  const moveTo = useLatestHandler(
    (index: number): void => {
      const row = built.rows[index];
      if (row === undefined) return;
      const list = scrollerRef.current;
      list?.focus();
      // 選択行が表示範囲の外でも、Home・End や矢印で同じ行へ移れるようにする。違う行なら、選択が
      // 確定して行が並び直してから送る。
      if (list !== null && row.featureId === activeFeature) {
        list.scrollTop = scrollTopForRow(index, list.scrollTop, list.clientHeight);
      }
      selectRow(row.featureId);
    },
  );

  /** 入力欄を閉じたら一覧へフォーカスを戻す。 */
  const refocusListAfterEdit = useCallback((): void => {
    queueMicrotask(() => {
      const active = document.activeElement;
      if (active === null || active === document.body) scrollerRef.current?.focus();
    });
  }, []);

  const onListKeyDown = useLatestHandler(
    (e: React.KeyboardEvent<HTMLDivElement>): void => {
      // 入力欄の中で押したキーもここへ届く。拾うと、文字の入力中に Home で一覧へ飛んで入力が消える。
      const target = e.target as HTMLElement | null;
      if (target !== null && isTextEntryElement(target)) return;
      // 修飾キー付きはアプリのショートカットのもの。ここでも処理すると 1 回で 2 つ動く。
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
          // 開いていない行では親へ上がる。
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
          // Tabで移った子のボタンのEnterは、そのボタンの既定の押下に任せる。
          if (row === undefined || target !== scrollerRef.current) return;
          e.preventDefault();
          selectRow(row.featureId);
          return;
        }
        // 行の中のボタンは Tab で止まらないので、その操作のキーをここに置く。スペースで印の切り替え、
        // メニューキーと Shift+F10 で右クリックと同じメニュー。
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
          // 通ったことを状態行へ書いて、古い断りを上書きする。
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
  // 通史・現在存在しない地物・木を畳んだだけの一致行は「絞り込みで隠れた」に含めない。
  const hiddenMarkedCount = useMemo(() => {
    if (isHistory || ledger.query.trim() === '' || ledger.marked.size === 0) return 0;
    const shownIds = new Set(built.rows.map((row) => row.featureId));
    return ledgerFeatures.filter(({ id }) => ledger.marked.has(id) && !built.matchedIds.has(id) && !shownIds.has(id)).length;
  }, [isHistory, ledger.query, ledger.marked, built, ledgerFeatures]);
  const shown = isHistory ? historyRows.rows.length : built.matchCount;
  const filtering = ledger.query.trim() !== '';
  const selectionOutsideFilter =
    !isHistory && built.rows.some((r) => r.featureId === activeFeature && !r.matchesFilter);
  // 状態行は隠れた行があるときだけ出す。通史では、各行の年で隠れているものを数える。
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

      {/* 印が 1 件でもあるときだけ出す。常に出すと、800×600 で一覧の行が 1 行も入らない。 */}
      {ledger.marked.size > 0 && (
        <div className="ledger__marks" data-testid="ledger-marks">
          <span data-testid="ledger-marked-count">
            {hiddenMarkedCount > 0
              ? LEDGER_STRINGS.markedCountFiltered(ledger.marked.size, hiddenMarkedCount)
              : LEDGER_STRINGS.markedCount(ledger.marked.size)}
          </span>
          {/* 通史の行には印の欄が無いので出さない。 */}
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
        aria-label={LEDGER_STRINGS.listAria}
        aria-activedescendant={activeRow && ledgerRowId(activeRow.featureId)}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        onKeyDown={(e) => {
          // 通史の ↓ は全体が見えている先頭の行へ、↑ はそのすぐ上の行へ移る。行の中の矢印キーは
          // 行側が先に処理する。1px 未満の端数は境界とみなす。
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
                      // Tab で止まるのは一覧の 1 か所だけにし、行へは矢印で移る。
                      tabIndex={-1}
                      onKeyDown={(e) => historyArrow(e, win.startIndex + i)}
                      disabled={row.hidden}
                      {...(row.hidden
                        ? { title: LEDGER_STRINGS.historyRowHiddenTitle }
                        : {})}
                      onClick={() => {
                        if (row.hidden) return;
                        // 年を先に動かし、選択と視点はその続きとして渡す。下書きの確認で年が
                        // 止まったら、どちらも動かない。時間軸の範囲の外の年なら、年は動かさず
                        // 選ぶだけにする。
                        const sameTime = compare(store.getState().currentTime, row.start,
                          getCalendar(getRoot().settings.calendarId)) === 0;
                        const selectAfterApproval = (focus: boolean): void => {
                          const live = store.getState();
                          live.requestSelection(selectActiveFeature(live.selection, row.featureId),
                            focus ? () => onFocusFeatureCamera?.(row.featureId) : undefined);
                        };
                        moveToHistoryRow(
                          row.start,
                          () => sameTime ? selectAfterApproval(true) : selectFeature(row.featureId),
                          () => selectAfterApproval(false),
                        );
                      }}
                    >
                      {/* 省略された名前の全文。行の title は、押せない理由に使っている。 */}
                      <span className="ledger__name-text" title={row.label}>{row.label}</span>
                      {row.memoMatch && <MemoMatch id={row.anchorId} />}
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
                      // メニューバーや確認ダイアログへフォーカスが移っただけでは捨てない。捨てると、
                      // ファイルを開く確認で入力途中の内容を含められない。
                      if (draftStatus?.isHeld()) return;
                      if (
                        next instanceof Element &&
                        next.closest('[role="menubar"], [aria-modal="true"]') !== null
                      ) return;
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
