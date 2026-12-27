// UI layer (U32 / property panel): the anchor LIST view (FR-84) + per-anchor存続期間
// editor (HB3-12, FR-54〜FR-59).
//
// Displays the target feature's anchor series in start-time ascending order — the series
// is taken AS GIVEN from U09 (single source of truth); this component never re-sorts or
// re-validates it (spec §やらないこと).
//
// **増分 2 で 2 つ変えた**（実装計画の中身 5 / 設計書 §C.6 の錨表）。
//
//   1. **行に「その年に何が変わったか」を書く。** 現物の行は「0年 → 継続中」しか言わず、
//      錨が 10 本に育つと同じ見た目の行が 10 行並んで**何が起きたのか読み取れなかった**
//      （現状分析 N-45）。差分は前後 2 本のスナップショットを見比べて計算する
//      （{@link diffSentence}）ので、保存形式には何も足していない。
//   2. **行 28px 固定・仮想スクロール。** 現物は `series.entries.map` で全件を DOM に
//      作っていたので、裁定 2(b) の「1 地物に極めて多くの錨」で破綻する（設計書 §O の
//      B-19 / GPT 5万錨）。既定は**現在時刻の前後 12 本**だけを母数にし、［全部見る］で
//      全件へ広げる。どちらでも DOM に載る行は窓に見えているぶん＋余白だけである。
//
// 差分の文は **画面に載っている行だけ** 計算し、錨 ID を鍵に使い回す（§C.6 の規模規則）。
// 実データには 2,230 頂点の地物があるので、全件ぶんを毎回計算してはいけない。
//
// HB3-12 — 存続期間の編集は **選ばれている錨 1 本ぶんだけ** を一覧の下に出す。行の中に
// 畳んだエディタを埋めると行の高さが可変になり、仮想スクロールが成り立たない。編集した
// い錨を選んでから触る、という手順は「編集対象を選ぶ」という既存の意味とも合う。

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type { TimeInterval } from '../../domain/affiliation/series-intervals';
import type { AnchorEntry } from '../../domain/anchor-series';
import type { AnchorSnapshot } from '../../domain/anchor';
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

/** 行の高さ（px）。CSS の `.anchor-list__row` と**同じ値**を 1 か所で持つ。 */
export const ANCHOR_ROW_HEIGHT = 28;
/** 窓に見せる行数（＝スクロール枠の高さ / 行の高さ）。 */
export const ANCHOR_VISIBLE_ROWS = 12;
/** 窓の外に余分に作る行数（スクロール中の空白を防ぐ）。 */
export const ANCHOR_OVERSCAN_ROWS = 2;
/** 既定で出す範囲（現在時刻の前後この本数）。［全部見る］で解除する。 */
export const ANCHOR_NEIGHBOUR_COUNT = 12;

/** 母数の切り出し（現在時刻の前後 {@link ANCHOR_NEIGHBOUR_COUNT} 本）。純粋。 */
export function neighbourWindow(
  rows: readonly AnchorRow[],
  currentTime: TimePoint,
  calendar: Calendar,
  neighbours: number = ANCHOR_NEIGHBOUR_COUNT,
): { readonly rows: readonly AnchorRow[]; readonly offset: number } {
  if (rows.length <= neighbours * 2 + 1) return { rows, offset: 0 };
  // 現在時刻に最も近い（開始が現在時刻以下で最後の）錨を中心にする。全部が未来なら先頭。
  //
  // **二分探索で探す**（2026-09-07、増分 6 の実測）。行は開始時刻の昇順（系列の不変条件
  // INV-1）なので線形に走る必要はない。5 万錨で **時刻を動かすたびに** 5 万回の
  // `compare`（U02 の正規化を 2 回ずつ通る）が走っていて、1 コマの重さに直に効いていた。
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

/** 選んでいる歴史の錨の存続期間を直す口（B29）。打った内容は右サイドバーの下書きが持ち、［保存］で確定する。 */
export interface IntervalEditing {
  readonly featureId: FeatureId;
  readonly draft: IntervalDraft;
  readonly reading: IntervalReading;
  readonly onDraftChange: (next: IntervalDraft) => void;
  /** 確認の後に錨を消す。断られたら理由の文を `onRefused` へ渡す（長い計算では後から届く）。 */
  readonly onDeleteAnchor: (intent: ImmediateIntervalIntent, onRefused: (message: string) => void) => void;
  /** ［この錨を削除］が断られた理由を、いつも見えている保存の列に出す。null は、出した理由を取り下げる。 */
  readonly onDeleteRefusal: (message: string | null) => void;
  /** 開始・終了の欄に入力した文字の履歴の印。変わったら履歴を捨てる（名前などの欄の印とは別の値）。 */
  readonly textHistoryKey: string;
  /** この錨にほかの錨の項目を写す確認の画面を開く。未配線ならボタンを出さない。 */
  readonly onEditItems?: (featureId: FeatureId, anchorId: AnchorId) => void;
}

export interface AnchorListProps {
  /**
   * 出す行（錨とその「前の錨」の組）。**「前の錨」は呼び出し側の {@link anchorRowsOf} が
   * 1 か所で決める**（増分 2 の手直し B2）。
   */
  readonly rows: readonly AnchorRow[];
  /**
   * 差分の文を作る相手（選んでいる地物の id。行はその地物の系列から来る）。
   */
  readonly featureIdForDiff: FeatureId;
  /** 既定の母数（現在時刻の前後）を決めるための現在時刻。 */
  readonly currentTime: TimePoint;
  /** Calendar used to validate月日 input in the per-anchor存続期間 editor (FR-70, U02). */
  readonly calendar: Calendar;
  /** The currently selected edit-target anchor id, or null. */
  readonly selectedAnchorId: AnchorId | null;
  /** Select an anchor as the edit target (syncs current time to its start). */
  readonly onSelectAnchor: (entry: AnchorEntry) => void;
  /** 選んでいる歴史の錨の存続期間を直す口。渡されたときだけ編集の欄を出す。 */
  readonly intervalEditing?: IntervalEditing;
  /** 錨を消す前の板の中身を尋ねる口（一緒に終わる集約地物 B78、消した後のこの地物 1-3）。 */
  readonly describeAnchorDelete?: (
    intent: AnchorIntervalEditIntent,
    deletedStart: TimePoint,
  ) => AnchorDeleteDescription;
  /**
   * 「板が出ている」と名乗る口（司令塔の決定 (13)）。錨の削除の確認が出ている間、
   * 背後で Ctrl+Z / Delete が走らないようにする。
   */
  readonly onModalChange?: (open: boolean) => void;
  /**
   * 上位領域の表示名を **根から**引く落とし先（バグ狩り #5 / Fable #7）。
   *
   * 差分の文の親名はまず錨のスナップショットから引く（その年の姿を言うため）。だが
   * 所属を変えた直後は、移した地物が **自分の系列**を持ち、そのスナップショットには
   * 自分しか居ない ―― 新しい親はそこに居ないので「別の地物」と出ていた。引けなかった
   * ときだけ根から引き直す。
   */
  readonly resolveParentName?: (featureId: FeatureId) => string | null;
  /** 開始年か終了年の欄を開いて焦点を置く合図（`AnchorSection` の注記）。 */
  readonly openIntervalEditor?: IntervalEditorSignal | null;
  /** 合図のとおりに欄を開いた。 */
  readonly onIntervalEditorOpened?: () => void;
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
  // いまのスクロール位置を effect から読むための写し。state を直接 dep に入れると
  // 「利用者がスクロールするたびに自動スクロールが割り込む」ことになる（C1）。
  const scrollTopRef = useRef(0);
  scrollTopRef.current = scrollTop;
  // 差分の文は錨 ID を鍵に使い回す（§C.6: 見えている行だけ計算する）。行の並びが差し替わったら
  // 捨てる — 同じ錨 ID でも中身が変わりうる（上書き保存はスナップショットを差し替える）。
  const diffCacheRef = useRef<{ rows: readonly AnchorRow[]; cache: Map<AnchorId, string> }>({
    rows,
    cache: new Map(),
  });
  if (diffCacheRef.current.rows !== rows) {
    diffCacheRef.current = { rows, cache: new Map() };
  }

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
      const cached = diffCacheRef.current.cache.get(row.entry.anchor.id);
      if (cached !== undefined) return cached;
      // 「前の錨」は行が持っている（母数を切り出しても前後関係は崩さない、B2）。
      // **親の名前は前後で別のスナップショットから引く**（B4 / GPT#11）。
      const sentence = diffSentence(row.previous, row.entry, featureIdForDiff, {
        before: (id) =>
          row.previous === null
            ? PROPERTY_STRINGS.unknownParentName
            : parentNameIn(row.previous.anchor.snapshot, id, resolveParentName),
        after: (id) => parentNameIn(row.entry.anchor.snapshot, id, resolveParentName),
      });
      diffCacheRef.current.cache.set(row.entry.anchor.id, sentence);
      return sentence;
    },
    [dataset, featureIdForDiff, resolveParentName],
  );

  // --- 選ばれている錨まで自動でスクロールする（C1 / バグ狩り #9 / GPT#10） -------
  //
  // 既定の母数は「現在時刻の前後 12 本」の 25 件で、窓には 12 行しか入らない。だから
  // 中央の錨は 13 行目、末尾なら 25 行目になり、**開いた直後に選択中の錨が見えない**。
  // 見えていないときだけ、その行が窓の真ん中へ来る位置へ動かす（利用者が自分で
  // スクロールした位置とは喧嘩しない）。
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
   * 矢印キー・Home・End で錨を選び替える（C1 / 反証 F8）。**仮想スクロールの窓の外にも
   * 到達できる**ことが要点である。DOM に載っているのは見えている行だけなので、
   * 「次の行の DOM を探して押す」形では窓の外へ出られない。母数の添字で動かす。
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
   * Home / End は **全件の端**へ行く（増分 3。増分 2 の手直しの残り）。
   *
   * 既定の母数は「現在時刻の前後 12 本」に切ってあるので、そのまま Home を押すと
   * 「その窓の先頭」＝ 全体の先頭ではない場所へ飛ぶ。**押した人は「いちばん古い錨へ
   * 行った」と読む**ので、切り取られた窓の端で止まるのは黙って嘘をつくのと同じである。
   * そこで、まだ窓が切れているときは **［全部見る］と同じ状態へ広げてから**端へ飛ぶ。
   * 画面の上の件数表示と［近くのみ表示］ボタンが、広がったことをそのまま示す。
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
        // 一覧の中の Delete を大域へ渡すと、歴史の錨 1 つでなく地物全体の削除の確認が開く（B911）。既定の動きは止めない
        // ので、存続期間の欄では文字を消せる。欄の外では、削除のしかたを言う。編集できないモードでは大域へ渡し、いつもの
        // 断りの文を出す。歴史の錨の削除の確認も React の木ではこの中にあるので、確認の中の Delete には何も言わない。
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
        // 矢印キー・Home・End で選び替える（C1 / 反証 F8）。
        //
        // **焦点は常にこの枠が持つ**（増分 3。増分 2 の手直しの残り）。行のボタンに焦点を
        // 置くと、矢印で選択が動いてその行が仮想スクロールの窓から出た瞬間に **DOM ごと
        // 消えて焦点が body へ落ち**、以後の矢印が効かなくなる。listbox の作法どおり
        // 枠が焦点を持ち、いまどの行かは `aria-activedescendant` で伝える。行のボタンは
        // `tabIndex={-1}` にして Tab の順路から外し、押されたときは焦点を枠へ戻す。
        tabIndex={0}
        aria-activedescendant={
          selectedAnchorId === null ? undefined : anchorRowDomId(selectedAnchorId)
        }
        onKeyDown={onKeyDown}
        // 高さは「見せる行数」と「実際の件数」の小さいほう。錨が 1 本しか無い地物で
        // 336px の空箱を出さない（素性欄はそもそも縦に狭い）。
        style={{
          height: `${
            ANCHOR_ROW_HEIGHT * Math.max(1, Math.min(ANCHOR_VISIBLE_ROWS, dataset.length))
          }px`,
        }}
        onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
      >
        {/* 上下の詰め物で「全件ぶんの高さ」を作る（スクロールバーの長さが実際の件数を表す）。
            listbox の子は option でなければならないので、詰め物と入れ物の li は
            アクセシビリティの木から外す（role="presentation"）。中の button が option
            そのものになる（C1）。 */}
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
                // Tab の順路から外す（焦点は枠が持つ ―― 上の `aria-activedescendant` の注記）。
                tabIndex={-1}
                data-testid={`anchor-row-${entry.anchor.id}`}
                className={
                  selected ? 'anchor-list__row anchor-list__row--selected' : 'anchor-list__row'
                }
                title={sentenceFor(indexInDataset)}
                onClick={() => {
                  onSelectAnchor(entry);
                  // マウスで押すとその行に焦点が移るので、枠へ戻す。戻さないと、
                  // 押したあとの矢印で行が窓の外へ出た瞬間に焦点が body へ落ちる。
                  listRef.current?.focus();
                }}
              >
                <span className="anchor-list__time">{formatTimePoint(entry.start)}</span>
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

      {/* 名前や形も写すので、「存続期間を編集」の欄の外に置く（中に置くと、欄を閉じている間は見えない）。写し元の無い
          最後の 1 本では出さない。 */}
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
        // 選ばれている錨 1 本ぶんだけ。欄の値は右サイドバーの下書きが持つので、保存で年が変わっても作り直さない
        // （開いた欄と焦点が残る）。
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
          {...(props.onIntervalEditorOpened ? { onOpened: props.onIntervalEditorOpened } : {})}
        />
      )}
    </div>
  );
}

/**
 * 錨を消す前の影響の板の中身（N-05 / 設計書 §A.3）。素性欄の錨表と、時刻レールの右クリック
 * 「この錨を消す」（項目 6）が **同じ 1 本**を使う（写しを作らない＝教訓 5.44）。
 */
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
      // 下位領域を全て失う集約地物が一緒に終わる・どの年にも存在しなくなるときは、押す前に言う（B78）。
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
 * 錨を消した後にこの地物がどうなるかの文（バグ狩り 2026-11-08 の 4 回目 1-3）。最初の錨・前の記録が先に
 * 終わっている錨では「1 つ前の姿が続く」が嘘になるので、削除の前後の存在する年を比べた結果
 * （{@link anchorDeleteOutcomeAcross}）で言い分ける。結果が分からなければ、続くとも消えるとも言わない
 * （既定の文へ落とさない。GPT の審査 1）。`start` は消す錨の年。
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
        // 消す記録の終わりは 1 つ前の記録が引き継ぐ（B175）。終わりの年が変わるときだけ前後を言う。
        ...(outcome.keptEnd !== null ? [PROPERTY_STRINGS.anchorDeleteLineEndKept(formatTimePoint(outcome.keptEnd))] : []),
        ...(outcome.endChange !== null
          ? [PROPERTY_STRINGS.anchorDeleteLineEndChanged(label(outcome.endChange.before), label(outcome.endChange.after))]
          : []),
      ];
  }
}

/**
 * 行の DOM id。`aria-activedescendant` が指す先で、**画面には出ない**（内部 id を
 * 出さない U-1 に触れない）。錨 ID をそのまま使うと数字始まりになりうるので接頭辞を付ける。
 */
export function anchorRowDomId(anchorId: AnchorId): string {
  return `anchor-row-${anchorId}`;
}

/**
 * 親の表示名をそのスナップショットから引く。**引けなければ根から引き直す**
 * （バグ狩り #5: 所属を変えた直後は新しい親が自分の錨のスナップショットに居ない）。
 * それでも引けなければ内部 id は出さない（U-1）。
 */
function parentNameIn(
  snapshot: AnchorSnapshot,
  parentId: FeatureId,
  fallback?: (featureId: FeatureId) => string | null,
): string {
  const parent = featureInSnapshot(snapshot, parentId);
  if (parent !== null) return visibleFeatureName(parent) ?? PROPERTY_STRINGS.unnamedFeature;
  const fromRoot = fallback?.(parentId);
  return fromRoot === undefined || fromRoot === null || fromRoot === ''
    ? PROPERTY_STRINGS.unknownParentName
    : fromRoot;
}

/** 畳んだ欄を、外側の節（「歴史の錨」）ごと開く。畳んだ <details> の中身は焦点を持てない。 */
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
 * 選んでいる歴史の錨の存続期間の欄（HB3-12 / FR-70）。開始と終了（継続中にもできる）は［保存］で確定する。
 * ［この錨を削除］だけは、影響の確認の後にその場で確定する（最後の 1 本は消せない。INV-5）。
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
  /** 番号が変わるたびに欄を開いて、名指しされた欄へ焦点を置く。 */
  readonly openSignal: IntervalEditorSignal | null;
  /** 合図のとおりに欄を開いた。 */
  readonly onOpened?: () => void;
}): JSX.Element {
  const { entry, editing, soleAnchor, onModalChange, onOpened } = props;
  const { featureId, draft, reading, onDraftChange, onDeleteRefusal } = editing;
  const anchorId = entry.anchor.id;

  // 時刻レールの右クリック「この錨の開始年を変える」（設計書 §I.3）と、終了年の文の横の［存続期間を編集］。
  // 欄を開いて、その年の入力欄へ焦点を置く ―― 年を変える操作そのものは、この欄が持っているものだけを使う
  // （新しい操作を作らない）。
  const intervalRef = useRef<HTMLDetailsElement | null>(null);
  const signalN = props.openSignal?.n ?? 0;
  const signalField = props.openSignal?.field ?? 'start';
  useEffect(() => {
    if (signalN === 0) return;
    const details = intervalRef.current;
    if (details === null) return;
    // **外側の節（「歴史の錨」）も開く**。子の effect は親より先に走るので、外側の節を
    // 開くのを `AnchorSection` の effect に任せると、ここで焦点を置く時点ではまだ畳まれて
    // いて入力が焦点を受け取れない（畳んだ <details> の中身は焦点を持てない）。
    openWithAncestors(details);
    onOpened?.();
    // 錨 id は CSS の選択子に使えない文字を含みうるので、属性の値で突き合わせる。
    const head = `anchor-interval-${signalField}-${String(anchorId)}`;
    const byTestId = (id: string): HTMLElement | undefined =>
      [...details.querySelectorAll<HTMLElement>('input, button')].find((el) => el.getAttribute('data-testid') === id);
    const field = byTestId(`${head}-year`);
    if (field instanceof HTMLInputElement && !field.disabled) {
      field.focus();
      field.select();
      return;
    }
    // 保存の前に［継続中にする］を押してあると、年の欄は入力できない。入力できるようにするボタンへ焦点を置く。
    byTestId(`${head}-specify`)?.focus();
  }, [signalN, signalField, anchorId, onOpened]);

  // 未確定の入力があるまま欄が作り直された（別の年へ動いてから、入力していた所へ戻った）ときは、開いて見せる。
  const changedAtMount = useRef(reading.changed).current;
  useEffect(() => {
    if (changedAtMount && intervalRef.current !== null) openWithAncestors(intervalRef.current);
  }, [changedAtMount]);

  // 断りはこの歴史の錨についての文なので、欄が閉じる（別の錨を選ぶ・別の地物を選ぶ）ときに取り下げる。長い計算の
  // 後で届いた断りも、そのときには出さない。
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      onDeleteRefusal(null);
    };
  }, [onDeleteRefusal]);
  /**
   * **錨を消す前に確認する**（N-05 / 設計書 §A.3 の「同じ器を錨の削除にも使う」。
   * 増分 7 の中身 7）。旧版は押した瞬間に消えていた ―― 錨は「その年からの姿」の
   * 記録なので、消すと **その年から次の錨まで、前の錨の姿へ戻る**。取り消せるとはいえ、
   * 何が起きるかを言わずに消すのは削除の作法から外れている。
   *
   * 値は押した瞬間に数えた「一緒に終わる集約地物」（B78）。`null` は板が閉じている。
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
          // 確定が必ず断る歴史の錨（消しても記録が変わらない・下位領域の無い集約地物になる・上位領域が
          // この地物の下に居ることになる）は、板を開かずに、確定と同じ断りの文を出す。
          if (description.refusal !== undefined) {
            onDeleteRefusal(description.refusal);
            return;
          }
          setConfirmingDelete(description);
        }}
      >
        {PROPERTY_STRINGS.intervalDeleteLabel}
      </button>
      {/* 最後の 1 本を消せない理由を **画面の文として**出す（Fable #14）。灰色の
          ボタンだけでは「なぜ押せないのか」が読めない（教訓 5.26）。 */}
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
