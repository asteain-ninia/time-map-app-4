// 歴史の錨の一覧と、選んでいる歴史の錨の存続期間の欄。並びは渡された系列のまま使い、並べ直さない。
//
// - 行には、その年に何が変わったかを書く。前後 2 つの写しを比べて求め（{@link diffSentence}）、
//   記録には何も足さない。2,000 頂点を超える地物もあるので、画面に出ている行だけ計算し、錨の
//   id をキーにして使い回す。
// - 行の高さは固定で、見えている行だけを DOM に置く（仮想スクロール）。既定では、見ている年の前後
//   12 本ずつを出し、［全部見る］で全件に広げる。
// - 存続期間の欄は、選んでいる歴史の錨の分だけを一覧の下に出す。行の中に置くと行の高さが変わり、
//   仮想スクロールが成り立たない。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { TimeInterval } from '../../domain/affiliation/series-intervals';
import type { AnchorEntry } from '../../domain/anchor-series';
import type { AnchorId, FeatureId } from '../../domain/ids';
import { visibleFeatureName } from '../../domain/feature';
import type { Calendar } from '../../domain/time/calendar';
import { compare } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';

import { ImpactConfirmDialog, type ImpactGroup } from '../shell/ImpactConfirmDialog';
import { isTextEntryElement } from '../shell/focus-guard';
import { formatThisTime, formatTimePoint } from '../timeline/time-display';
import { YearMonthDayInput } from '../timeline/YearMonthDayInput';

import { diffSentence, featureInSnapshot, type AnchorRow } from './anchor-diff';
import type { IntervalEditorSignal } from './AnchorSection';
import type { AnchorDeleteDescription, AnchorIntervalEditIntent, ImmediateIntervalIntent } from './contracts';
import { ANCHOR_EDIT_STRINGS } from './anchor-edit-strings';
import { directDomainInputsGroup } from './direct-domain-inputs-impact';
import { promotedChildrenGroup } from './promoted-children-impact';
import { cascadedImpactLines, type CascadedImpact } from './end-here-impact';
import type { AnchorDeleteOutcome } from './existence-status';
import type { IntervalDraft, IntervalReading } from './interval-draft';
import { buildDeleteAnchorIntent } from './interval-edit';
import { PROPERTY_STRINGS } from './messages';

/** 行の高さ（px）。CSS の `.anchor-list__row` と同じ値にする。 */
export const ANCHOR_ROW_HEIGHT = 28;
/** 窓に見せる行数（＝スクロール枠の高さ / 行の高さ）。 */
export const ANCHOR_VISIBLE_ROWS = 12;
/** 窓の外に余分に作る行数（スクロール中の空白を防ぐ）。 */
export const ANCHOR_OVERSCAN_ROWS = 2;
/** 既定で出す範囲（現在時刻の前後この本数）。［全部見る］で解除する。 */
export const ANCHOR_NEIGHBOUR_COUNT = 12;

/** 見ている年の前後 {@link ANCHOR_NEIGHBOUR_COUNT} 本ずつを切り出す。 */
export function neighbourWindow(
  rows: readonly AnchorRow[],
  currentTime: TimePoint,
  calendar: Calendar,
  neighbours: number = ANCHOR_NEIGHBOUR_COUNT,
): { readonly rows: readonly AnchorRow[]; readonly offset: number } {
  if (rows.length <= neighbours * 2 + 1) return { rows, offset: 0 };
  // 開始年が表示中の年以前である最後の歴史の錨を中心にする。無ければ先頭にする。行は開始年の
  // 昇順なので二分探索で探す。5 万本あると、年を動かすたびの線形探索は重い。
  let center = 0;
  let lo = 0;
  let hi = rows.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const r = rows[mid];
    if (r === undefined) break;
    if (compare(r.entry.start, currentTime, calendar) <= 0) {
      center = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  const start = Math.max(0, Math.min(center - neighbours, rows.length - (neighbours * 2 + 1)));
  const end = Math.min(rows.length, start + neighbours * 2 + 1);
  return { rows: rows.slice(start, end), offset: start };
}

/** 仮想スクロールで実際に DOM へ作る範囲。純粋。 */
export function visibleRange(
  total: number,
  scrollTop: number,
  visibleRows: number = ANCHOR_VISIBLE_ROWS,
  overscan: number = ANCHOR_OVERSCAN_ROWS,
): { readonly start: number; readonly end: number } {
  const first = Math.max(0, Math.floor(scrollTop / ANCHOR_ROW_HEIGHT) - overscan);
  const end = Math.min(total, first + visibleRows + overscan * 2);
  return { start: Math.min(first, Math.max(0, end - (visibleRows + overscan * 2))), end };
}

/** 選んでいる歴史の錨の存続期間の編集。入力値は右サイドバーの下書きに保持し、［保存］で確定する。 */
export interface IntervalEditing {
  readonly featureId: FeatureId;
  readonly draft: IntervalDraft;
  readonly reading: IntervalReading;
  readonly onDraftChange: (next: IntervalDraft) => void;
  /** 終了年を変えずに、下位領域も終了するかを選ぶ確認を開く。終了年が指定された集約地物でなければ無い。 */
  readonly onChooseEndChildren?: () => void;
  /** 確認の後に錨を消す。断られたら理由の文を `onRefused` へ渡す（長い計算では後から届く）。 */
  readonly onDeleteAnchor: (intent: ImmediateIntervalIntent, onRefused: (message: string) => void) => void;
  /** ［この錨を削除］が断られた理由を、いつも見えている保存の列に出す。null で消す。 */
  readonly onDeleteRefusal: (message: string | null) => void;
  /**
   * 開始・終了の欄に打った文字の、Ctrl+Z の履歴のキー。変わったら履歴を捨てる。名前などの欄の
   * キーとは別。
   */
  readonly textHistoryKey: string;
  /** この錨にほかの錨の項目を写す確認の画面を開く。未設定ならボタンを出さない。 */
  readonly onEditItems?: (featureId: FeatureId, anchorId: AnchorId) => void;
}

export interface AnchorListProps {
  /** 出す行（歴史の錨と、その 1 つ前の歴史の錨の組）。組は `anchorRowsOf` が決める。 */
  readonly rows: readonly AnchorRow[];
  /**
   * 差分の文を作る対象（選んでいる地物の id。行はその地物の系列から来る）。
   */
  readonly featureIdForDiff: FeatureId;
  /** 既定の母数（現在時刻の前後）を決めるための現在時刻。 */
  readonly currentTime: TimePoint;
  readonly calendar: Calendar;
  readonly selectedAnchorId: AnchorId | null;
  readonly onSelectAnchor: (entry: AnchorEntry) => void;
  /** 選んでいる歴史の錨の存続期間を直す関数。渡されたときだけ、編集の欄を出す。 */
  readonly intervalEditing?: IntervalEditing;
  /** 歴史の錨を削除する前の確認に表示する内容（一緒に終わる集約地物と、削除後のこの地物の状態）を求める。 */
  readonly describeAnchorDelete?: (
    intent: AnchorIntervalEditIntent,
    deletedStart: TimePoint,
  ) => AnchorDeleteDescription;
  /** 削除の確認が開いているかを知らせる。知らせないと、確認の間に Ctrl+Z や Delete が背後で動く。 */
  readonly onModalChange?: (open: boolean) => void;
  /**
   * 上位領域の名前を、歴史の錨の時点の記録から引く。所属を変えた直後は、歴史の錨の写しに新しい上位領域が
   * 入っていないので、写しから引けないときに使う。
   */
  readonly resolveParentName?: (featureId: FeatureId, at: TimePoint) => string | null;
  /** 開始年か終了年の欄を開いてフォーカスを移す合図（`AnchorSection`）。 */
  readonly openIntervalEditor?: IntervalEditorSignal | null;
}

export function AnchorList(props: AnchorListProps): JSX.Element {
  const {
    rows,
    featureIdForDiff,
    currentTime,
    calendar,
    selectedAnchorId,
    onSelectAnchor,
    intervalEditing,
    resolveParentName,
  } = props;

  const [expanded, setExpanded] = useState(false);
  const [scrollTop, setScrollTop] = useState(0);
  const listRef = useRef<HTMLUListElement | null>(null);
  // いまのスクロール位置。state を effect の依存に入れると、利用者がスクロールするたびに
  // 自動スクロールが割り込む。
  const scrollTopRef = useRef(0);
  scrollTopRef.current = scrollTop;
  // 差分の文は錨 ID をキーにして、表示された行だけをキャッシュする。子自身の行が同じでも親の名前は
  // 変わりうる。
  const diffCache = useMemo(() => new Map<AnchorId, string>(), [rows, featureIdForDiff, resolveParentName]);

  const all = rows;
  const window_ = useMemo(
    () => (expanded ? { rows: all, offset: 0 } : neighbourWindow(all, currentTime, calendar)),
    [expanded, all, currentTime, calendar],
  );
  const dataset = window_.rows;
  const range = visibleRange(dataset.length, scrollTop);

  const sentenceFor = useCallback(
    (indexInDataset: number): string => {
      const row = dataset[indexInDataset];
      if (row === undefined) return '';
      const cached = diffCache.get(row.entry.anchor.id);
      if (cached !== undefined) return cached;
      // 上位領域の名前は、前と後で別の写しから引く。
      const sentence = diffSentence(row.previous, row.entry, featureIdForDiff, {
        before: (id) =>
          row.previous === null
            ? PROPERTY_STRINGS.unknownParentName
            : parentNameIn(row.previous, id, resolveParentName),
        after: (id) => parentNameIn(row.entry, id, resolveParentName),
      });
      diffCache.set(row.entry.anchor.id, sentence);
      return sentence;
    },
    [dataset, featureIdForDiff, resolveParentName, diffCache],
  );

  // 選んでいる歴史の錨が見えていないときだけ、その行を枠の真ん中へスクロールする。前後 12 本ずつの
  // 25 行に対して枠は 12 行なので、動かさないと、開いた直後に見えない。
  const selectedIndex = useMemo(
    () =>
      selectedAnchorId === null
        ? -1
        : dataset.findIndex((r) => r.entry.anchor.id === selectedAnchorId),
    [dataset, selectedAnchorId],
  );
  useEffect(() => {
    if (selectedIndex < 0) return;
    const firstVisible = Math.floor(scrollTopRef.current / ANCHOR_ROW_HEIGHT);
    const lastVisible = firstVisible + ANCHOR_VISIBLE_ROWS - 1;
    if (selectedIndex >= firstVisible && selectedIndex <= lastVisible) return;
    const centred = Math.round(selectedIndex - (ANCHOR_VISIBLE_ROWS - 1) / 2);
    const maxRow = Math.max(0, dataset.length - ANCHOR_VISIBLE_ROWS);
    const next = Math.max(0, Math.min(centred, maxRow)) * ANCHOR_ROW_HEIGHT;
    setScrollTop(next);
    if (listRef.current !== null) listRef.current.scrollTop = next;
  }, [selectedIndex, dataset.length]);

  /**
   * 矢印キー・Home・End で選択を移動する。DOM にあるのは表示されている行だけなので、次の行の要素を
   * 探さず、インデックスで移動する。
   */
  const moveSelection = useCallback(
    (to: number): void => {
      const clamped = Math.max(0, Math.min(to, dataset.length - 1));
      const row = dataset[clamped];
      if (row === undefined) return;
      onSelectAnchor(row.entry);
    },
    [dataset, onSelectAnchor],
  );

  /**
   * Home と End は全件の先頭・末尾へ移動する。前後 12 本ずつに絞っているときは、［全部見る］と同じ
   * 状態に広げてから移動する。絞った範囲の端で止まると、いちばん古い歴史の錨へ着いたと
   * 誤解するおそれがある。
   */
  const moveToEnd = useCallback(
    (which: 'first' | 'last'): void => {
      const row = which === 'first' ? all[0] : all[all.length - 1];
      if (row === undefined) return;
      if (all.length > dataset.length) {
        setExpanded(true);
        setScrollTop(0);
      }
      onSelectAnchor(row.entry);
    },
    [all, dataset.length, onSelectAnchor],
  );

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLUListElement>): void => {
      const from = selectedIndex < 0 ? 0 : selectedIndex;
      switch (e.key) {
        case 'ArrowDown':
          moveSelection(selectedIndex < 0 ? 0 : from + 1);
          break;
        case 'ArrowUp':
          moveSelection(selectedIndex < 0 ? dataset.length - 1 : from - 1);
          break;
        case 'Home':
          moveToEnd('first');
          break;
        case 'End':
          moveToEnd('last');
          break;
        default:
          return;
      }
      e.preventDefault();
    },
    [selectedIndex, dataset.length, moveSelection, moveToEnd],
  );

  if (all.length === 0) {
    return (
      <p className="anchor-list__empty" data-testid="anchor-list-empty">
        {PROPERTY_STRINGS.anchorListEmpty}
      </p>
    );
  }

  const soleAnchor = all.length <= 1;
  const selectedEntry =
    selectedAnchorId === null
      ? null
      : (all.find((r) => r.entry.anchor.id === selectedAnchorId)?.entry ?? null);
  const hidden = all.length - dataset.length;

  return (
    <div
      className="anchor-list-view"
      onKeyDown={(e) => {
        // ここで受けないと、Delete がアプリ全体の処理へ届き、地物全体の削除の確認が開く。
        // 既定の動作は止めないので、入力欄では文字を消せる。入力欄の外では、削除のしかたを
        // 案内する。編集できないときはアプリ全体の処理へ渡し、断りの文を出させる。
        //
        // 削除の確認も React の木ではこの中にあるので、確認の間の Delete には何もしない。
        if (e.key !== 'Delete' || intervalEditing === undefined) return;
        e.stopPropagation();
        const target = e.target as Element;
        if (target.closest('[role="alertdialog"]') !== null) return;
        if (!isTextEntryElement(target)) intervalEditing.onDeleteRefusal(PROPERTY_STRINGS.anchorDeleteKeyHint);
      }}
    >
      <div className="anchor-list__toolbar">
        <span className="anchor-list__count" data-testid="anchor-list-count">
          {PROPERTY_STRINGS.anchorCount(all.length)}
        </span>
        {hidden > 0 && !expanded && (
          <button
            type="button"
            className="anchor-list__expand"
            data-testid="anchor-list-expand"
            onClick={() => {
              setExpanded(true);
              setScrollTop(0);
            }}
          >
            {PROPERTY_STRINGS.anchorShowAll(hidden)}
          </button>
        )}
        {expanded && (
          <button
            type="button"
            className="anchor-list__expand"
            data-testid="anchor-list-collapse"
            onClick={() => {
              setExpanded(false);
              setScrollTop(0);
            }}
          >
            {PROPERTY_STRINGS.anchorShowNearby}
          </button>
        )}
      </div>

      <ul
        className="anchor-list"
        data-testid="anchor-list"
        role="listbox"
        aria-label={PROPERTY_STRINGS.anchorSectionTitle}
        ref={listRef}
        // フォーカスはいつもこの枠が持ち、いまの行は `aria-activedescendant` で伝える。行のボタンに
        // 置くと、その行が表示の範囲から出たときに DOM ごと消えてフォーカスが body へ移り、
        // 矢印キーが効かなくなる。
        tabIndex={0}
        aria-activedescendant={
          selectedAnchorId === null ? undefined : anchorRowDomId(selectedAnchorId)
        }
        onKeyDown={onKeyDown}
        // 行が少ないときに、空の箱を出さない。
        style={{
          height: `${
            ANCHOR_ROW_HEIGHT * Math.max(1, Math.min(ANCHOR_VISIBLE_ROWS, dataset.length))
          }px`,
        }}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {/* 上下の余白で全件分の高さを作り、スクロールバーを実際の件数に合わせる。listbox の子は
           option でなければならないので、余白と入れ物の li は role="presentation" にする。 */}
        <li
          className="anchor-list__spacer"
          role="presentation"
          aria-hidden="true"
          style={{ height: `${range.start * ANCHOR_ROW_HEIGHT}px` }}
        />
        {dataset.slice(range.start, range.end).map((row, i) => {
          const entry = row.entry;
          const indexInDataset = range.start + i;
          const selected = entry.anchor.id === selectedAnchorId;
          return (
            <li key={entry.anchor.id} className="anchor-list__item" role="presentation">
              <button
                type="button"
                role="option"
                id={anchorRowDomId(entry.anchor.id)}
                aria-selected={selected}
                // フォーカスは枠が持つので、Tab の順路から外す。
                tabIndex={-1}
                data-testid={`anchor-row-${entry.anchor.id}`}
                className={[
                  'anchor-list__row',
                  ...(entry.secondary ? ['anchor-list__row--secondary'] : []),
                  ...(selected ? ['anchor-list__row--selected'] : []),
                ].join(' ')}
                title={sentenceFor(indexInDataset)}
                onClick={() => {
                  onSelectAnchor(entry);
                  // クリックでフォーカスが行へ移るので、枠へ戻す。
                  listRef.current?.focus();
                }}
              >
                <span className="anchor-list__time">{formatTimePoint(entry.start)}</span>
                {entry.secondary && (
                  <span
                    className="anchor-list__secondary"
                    data-testid={`anchor-secondary-${entry.anchor.id}`}
                    title={PROPERTY_STRINGS.secondaryAnchorHint}
                  >
                    {PROPERTY_STRINGS.secondaryAnchorTag}
                  </span>
                )}
                <span className="anchor-list__diff" data-testid={`anchor-diff-${entry.anchor.id}`}>
                  {sentenceFor(indexInDataset)}
                </span>
                {entry.end !== null && (
                  <span
                    className="anchor-list__end"
                    title={PROPERTY_STRINGS.anchorEndsAt(formatTimePoint(entry.end))}
                  >
                    {PROPERTY_STRINGS.anchorEndsAt(formatTimePoint(entry.end))}
                  </span>
                )}
                {selected && (
                  <span className="anchor-list__badge" data-testid="anchor-edit-badge">
                    {PROPERTY_STRINGS.editTargetBadge}
                  </span>
                )}
              </button>
            </li>
          );
        })}
        <li
          className="anchor-list__spacer"
          role="presentation"
          aria-hidden="true"
          style={{ height: `${Math.max(0, dataset.length - range.end) * ANCHOR_ROW_HEIGHT}px` }}
        />
      </ul>

      {/* 名前や形も写すので、「存続期間を編集」の欄の外に置く。写し元の無い最後の
         1 本では出さない。 */}
      {intervalEditing?.onEditItems !== undefined && selectedEntry !== null && !soleAnchor && (
        <button
          type="button"
          className="anchor-list__edit-items"
          data-testid={`anchor-edit-open-${selectedEntry.anchor.id}`}
          onClick={() => intervalEditing.onEditItems?.(intervalEditing.featureId, selectedEntry.anchor.id)}
        >
          {ANCHOR_EDIT_STRINGS.openButton}
        </button>
      )}

      {intervalEditing !== undefined && selectedEntry !== null && intervalEditing.draft.anchorId === selectedEntry.anchor.id && (
        // 欄の値は右サイドバーの下書きが持つので、保存で年が変わっても作り直さない。
        // 開いた欄とフォーカスが残る。
        <AnchorIntervalEditor
          key={selectedEntry.anchor.id}
          entry={selectedEntry}
          editing={intervalEditing}
          soleAnchor={soleAnchor}
          {...(props.describeAnchorDelete
            ? { describeAnchorDelete: props.describeAnchorDelete }
            : {})}
          {...(props.onModalChange ? { onModalChange: props.onModalChange } : {})}
          openSignal={
            props.openIntervalEditor?.anchorId === selectedEntry.anchor.id ? props.openIntervalEditor : null
          }
        />
      )}
    </div>
  );
}

/** 歴史の錨を消す前の確認の中身。右サイドバーと、時間軸の右クリック「この錨を消す」が使う。 */
export function anchorDeleteImpactView(
  start: TimePoint,
  cascaded: readonly CascadedImpact[] = [],
  outcome: AnchorDeleteOutcome | null = null,
  directDomainLines: readonly string[] = [],
  promotedLines: readonly string[] = [],
  removedAnchorChanges?: string,
): {
  readonly title: string;
  readonly groups: readonly ImpactGroup[];
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly note: string;
} {
  return {
    title: PROPERTY_STRINGS.anchorDeleteTitle(formatTimePoint(start)),
    groups: [
      {
        testId: 'gone',
        heading: PROPERTY_STRINGS.impactHeadingGone,
        lines: [
          PROPERTY_STRINGS.anchorDeleteLineRecord(formatTimePoint(start), removedAnchorChanges),
          ...anchorDeleteOutcomeLines(start, outcome),
        ],
      },
      promotedChildrenGroup(promotedLines),
      // 下位領域を全て失う集約地物が、一緒に終わるか、どの年にも存在しなくなるときは、
      // 先に知らせる。
      {
        testId: 'cascaded',
        heading: PROPERTY_STRINGS.endHereImpactHeadingCascaded,
        lines: cascadedImpactLines(cascaded),
      },
      directDomainInputsGroup(directDomainLines),
    ],
    confirmLabel: PROPERTY_STRINGS.anchorDeleteConfirm,
    cancelLabel: PROPERTY_STRINGS.impactCancel,
    note: PROPERTY_STRINGS.impactUndoNote,
  };
}

/**
 * 歴史の錨を削除した後にこの地物がどうなるかを説明する文。最初の歴史の錨や、1 つ前の記録が先に
 * 終わっている歴史の錨では、1 つ前の状態は続かない。そのため、削除の前後で存在する年を比較した結果
 * （`anchorDeleteOutcomeAcross`）に応じて文言を変える。結果が分からなければ、続くとも消えるとも
 * 書かない。`start` は削除する歴史の錨の年。
 */
function anchorDeleteOutcomeLines(start: TimePoint, outcome: AnchorDeleteOutcome | null): readonly string[] {
  const label = (t: TimePoint | null): string | null => (t === null ? null : formatTimePoint(t));
  const ranges = (intervals: readonly TimeInterval[]): string =>
    intervals
      .map((iv) => PROPERTY_STRINGS.anchorDeleteRange(formatTimePoint(iv.start), label(iv.end)))
      .join(PROPERTY_STRINGS.existenceRunSeparator);
  if (outcome === null) return [];
  switch (outcome.kind) {
    case 'unchanged':
      return [
        PROPERTY_STRINGS.anchorDeleteLineUnchanged(
          formatTimePoint(start),
          outcome.cause === null ? null : PROPERTY_STRINGS.derivedAbsenceCause(outcome.cause, false),
        ),
      ];
    case 'gone':
      return [PROPERTY_STRINGS.anchorDeleteLineGone];
    case 'starts-later':
      return [PROPERTY_STRINGS.anchorDeleteLineFirst(formatTimePoint(outcome.startsAt))];
    case 'absent':
      return [PROPERTY_STRINGS.anchorDeleteLineGap(formatThisTime(start), label(outcome.reappearsAt))];
    case 'absent-by-reading':
      return [
        PROPERTY_STRINGS.anchorDeleteLineAbsentByReading(
          formatThisTime(start),
          PROPERTY_STRINGS.derivedAbsenceCause(outcome.cause, false),
          label(outcome.reappearsAt),
        ),
      ];
    case 'changed':
      return [
        ...(outcome.lost.length > 0 ? [PROPERTY_STRINGS.anchorDeleteLineLost(ranges(outcome.lost))] : []),
        ...(outcome.gained.length > 0 ? [PROPERTY_STRINGS.anchorDeleteLineGained(ranges(outcome.gained))] : []),
      ];
    case 'previous-continues':
      return [
        outcome.staysAggregate === true
          ? PROPERTY_STRINGS.anchorDeleteLineStaysAggregate(formatThisTime(start))
          : PROPERTY_STRINGS.anchorDeleteLineFallback(formatThisTime(start)),
        // 消す記録の終わりは 1 つ前の記録が引き継ぐ。終わりの年が変わるときだけ前後を示す。
        ...(outcome.keptEnd !== null ? [PROPERTY_STRINGS.anchorDeleteLineEndKept(formatTimePoint(outcome.keptEnd))] : []),
        ...(outcome.endChange !== null
          ? [PROPERTY_STRINGS.anchorDeleteLineEndChanged(label(outcome.endChange.before), label(outcome.endChange.after))]
          : []),
      ];
  }
}

/** 行の DOM の id。`aria-activedescendant` が指す。画面には出ない。 */
export function anchorRowDomId(anchorId: AnchorId): string {
  return `anchor-row-${anchorId}`;
}

/**
 * 上位領域の名前を写しから引き、無ければその時点の記録から引く。どちらにも無くても、内部の
 * id は出さない。
 */
function parentNameIn(
  entry: AnchorEntry,
  parentId: FeatureId,
  fallback?: (featureId: FeatureId, at: TimePoint) => string | null,
): string {
  const parent = featureInSnapshot(entry.anchor.snapshot, parentId);
  if (parent !== null) return visibleFeatureName(parent) ?? PROPERTY_STRINGS.unnamedFeature;
  const fromRoot = fallback?.(parentId, entry.start);
  return fromRoot === undefined || fromRoot === null || fromRoot === ''
    ? PROPERTY_STRINGS.unknownParentName
    : fromRoot;
}

/** 外側の「歴史の錨」の節ごと開く。畳んだ `<details>` の中身はフォーカスを受け取れない。 */
function openWithAncestors(details: HTMLDetailsElement): void {
  for (
    let el: HTMLDetailsElement | null = details;
    el !== null;
    el = el.parentElement?.closest('details') ?? null
  ) {
    el.open = true;
  }
}

/**
 * 選んでいる歴史の錨の存続期間の欄。開始と終了は［保存］で確定する。［この錨を削除］だけは、
 * 確認の後にその場で確定する。最後の 1 本は消せない。
 */
function AnchorIntervalEditor(props: {
  readonly entry: AnchorEntry;
  readonly editing: IntervalEditing;
  readonly soleAnchor: boolean;
  readonly describeAnchorDelete?: (
    intent: AnchorIntervalEditIntent,
    deletedStart: TimePoint,
  ) => AnchorDeleteDescription;
  readonly onModalChange?: (open: boolean) => void;
  /** 番号が変わるたびに欄を開いて、指された欄へフォーカスを移す。 */
  readonly openSignal: IntervalEditorSignal | null;
}): JSX.Element {
  const { entry, editing, soleAnchor, onModalChange } = props;
  const { featureId, draft, reading, onDraftChange, onDeleteRefusal } = editing;
  const anchorId = entry.anchor.id;

  // 時間軸の右クリック「この錨の開始年を変える」と、終了年の文の横の［存続期間を編集］から
  // 呼ばれる。欄を開き、その年の入力欄へフォーカスを移す。
  const intervalRef = useRef<HTMLDetailsElement | null>(null);
  const signalN = props.openSignal?.n ?? 0;
  const signalField = props.openSignal?.field ?? 'start';
  useEffect(() => {
    if (signalN === 0) return;
    const details = intervalRef.current;
    if (details === null) return;
    // 子の effect は親より先に動く。外側の節を `AnchorSection` の effect で開くようにすると、この
    // 時点ではまだ折りたたまれていてフォーカスを置けない。
    openWithAncestors(details);
    // 錨 id は CSS セレクタに使えない文字を含みうるので、属性値で照合する。
    const head = `anchor-interval-${signalField}-${String(anchorId)}`;
    const byTestId = (id: string): HTMLElement | undefined =>
      [...details.querySelectorAll<HTMLElement>('input, button')].find((el) => el.getAttribute('data-testid') === id);
    const field = byTestId(`${head}-year`);
    if (field instanceof HTMLInputElement && !field.disabled) {
      field.focus();
      field.select();
      return;
    }
    // ［継続中にする］を押した後は年の欄に入力できないので、入力できるようにするボタンへ
    // フォーカスを移す。
    byTestId(`${head}-specify`)?.focus();
  }, [signalN, signalField, anchorId]);

  // 未確定の入力があるまま欄が作り直されたときは、開いて見せる。
  const changedAtMount = useRef(reading.changed).current;
  useEffect(() => {
    if (changedAtMount && intervalRef.current !== null) openWithAncestors(intervalRef.current);
  }, [changedAtMount]);

  // 拒否された理由はこの歴史の錨に対するものなので、欄が閉じるときに消す。長い計算の後で返ってきた
  // 理由も、欄が閉じていれば表示しない。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onDeleteRefusal(null);
    };
  }, [onDeleteRefusal]);
  /**
   * 歴史の錨を削除すると、その年から次の歴史の錨まで 1 つ前の状態に戻るため、削除前に確認する。値は
   * ボタンを押したときに求めた影響で、null なら確認は閉じている。
   */
  const [confirmingDelete, setConfirmingDelete] = useState<AnchorDeleteDescription | null>(null);

  return (
    <details
      className="anchor-interval"
      data-testid={`anchor-interval-${anchorId}`}
      ref={intervalRef}
    >
      <summary data-testid={`anchor-interval-summary-${anchorId}`}>
        {PROPERTY_STRINGS.intervalEditTitle}
      </summary>

      <p className="anchor-interval__hint">{PROPERTY_STRINGS.intervalGranularityHint}</p>
      <p className="anchor-interval__hint">{PROPERTY_STRINGS.savedTogetherHint}</p>

      <div data-text-history-key={editing.textHistoryKey}>
        <YearMonthDayInput
          title={PROPERTY_STRINGS.intervalStartTitle}
          value={draft.start}
          error={reading.startError}
          testId={`anchor-interval-start-${anchorId}`}
          // 開始の欄に「継続中」は無いので、null は来ない。
          onChange={(start) => start !== null && onDraftChange({ ...draft, start })}
        />

        <YearMonthDayInput
          title={PROPERTY_STRINGS.intervalEndTitle}
          value={draft.end}
          error={reading.endError}
          openEnded={{
            state: PROPERTY_STRINGS.openEndLabel,
            specify: PROPERTY_STRINGS.intervalSpecifyEndLabel,
            clear: PROPERTY_STRINGS.intervalClearEndLabel,
          }}
          testId={`anchor-interval-end-${anchorId}`}
          onChange={(end) => onDraftChange({ ...draft, end })}
        />
      </div>

      {/* 年を書き換えている間は、［保存］の確認で選ぶ。 */}
      {editing.onChooseEndChildren !== undefined && !reading.changed && (
        <button
          type="button"
          className="anchor-list__edit-items"
          data-testid={`anchor-interval-end-children-${anchorId}`}
          onClick={editing.onChooseEndChildren}
        >
          {PROPERTY_STRINGS.endChildrenButton}
        </button>
      )}

      <button
        type="button"
        className="anchor-interval__delete"
        data-testid={`anchor-interval-delete-${anchorId}`}
        disabled={soleAnchor}
        title={soleAnchor ? PROPERTY_STRINGS.intervalDeleteSoleReason : undefined}
        onClick={() => {
          const description = props.describeAnchorDelete?.(buildDeleteAnchorIntent(featureId, anchorId), entry.start) ?? {
            cascaded: [],
            outcome: null,
          };
          // 確定で必ず断られる歴史の錨では、確認を開かずに同じ断りの文を出す。記録が変わらない、
          // 下位領域の無い集約地物になる、上位領域がこの地物の下位になる、のどれか。
          if (description.refusal !== undefined) {
            onDeleteRefusal(description.refusal);
            return;
          }
          setConfirmingDelete(description);
        }}
      >
        {PROPERTY_STRINGS.intervalDeleteLabel}
      </button>
      {/* ボタンが押せないだけでは理由が分からないので、最後の 1 本を消せない理由を文で出す。 */}
      {soleAnchor && (
        <p className="anchor-interval__note" data-testid={`anchor-interval-delete-reason-${anchorId}`}>
          {PROPERTY_STRINGS.intervalDeleteSoleReason}
        </p>
      )}

      {confirmingDelete !== null && (
        <ImpactConfirmDialog
          testIdPrefix="anchor-delete-impact"
          {...anchorDeleteImpactView(
            entry.start, confirmingDelete.cascaded, confirmingDelete.outcome, confirmingDelete.directDomainLines,
            confirmingDelete.promotedLines, confirmingDelete.removedAnchorChanges,
          )}
          onConfirm={() => {
            setConfirmingDelete(null);
            if (confirmingDelete.approvalStillCurrent?.() === false) return;
            onDeleteRefusal(null);
            editing.onDeleteAnchor(buildDeleteAnchorIntent(featureId, anchorId), (message) => {
              if (mountedRef.current) onDeleteRefusal(message);
            });
          }}
          onCancel={() => setConfirmingDelete(null)}
          {...(onModalChange ? { onModalChange } : {})}
        />
      )}

    </details>
  );
}
