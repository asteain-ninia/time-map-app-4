// UI layer (U32 / property panel): the anchor section (FR-84).
//
// 歴史の錨の一覧はリスト表示だけとする（FR-60）。
// 地物の存在期間の確認は、画面下の時間軸が担う。

import { useEffect, useRef } from 'react';

import type { AnchorEntry } from '../../domain/anchor-series';
import type { AnchorId, FeatureId } from '../../domain/ids';
import type { Calendar } from '../../domain/time/calendar';
import type { TimePoint } from '../../domain/time/time-point';

import type { AnchorRow } from './anchor-diff';
import { AnchorList, type IntervalEditing } from './AnchorList';
import type { AnchorDeleteDescription, AnchorIntervalEditIntent } from './contracts';
import { PROPERTY_STRINGS } from './messages';

export interface AnchorSectionProps {
  /** 錨表に出す行（錨とその「前の錨」の組、B2）。 */
  readonly rows: readonly AnchorRow[];
  /**
   * 差分の文を作る相手（増分 2 の中身 5）。集約地物の下位領域を選んでいるときは **その子の
   * id** で、`series` は親のものになる（設計書 §C.6「集約地物の下位領域の錨」）。
   */
  readonly featureIdForDiff: FeatureId;
  /** 既定で出す範囲（現在時刻の前後）を決めるための現在時刻。 */
  readonly currentTime: TimePoint;
  readonly calendar: Calendar;
  readonly selectedAnchorId: AnchorId | null;
  readonly onSelectAnchor: (entry: AnchorEntry) => void;
  /** 選んでいる歴史の錨の存続期間を直す口。直せるとき（鍵が開いていて、口が繋がっている）だけ渡す。 */
  readonly intervalEditing?: IntervalEditing;
  /** 錨を消す前の板の中身を尋ねる口（一緒に終わる集約地物 B78、消した後のこの地物 1-3）。 */
  readonly describeAnchorDelete?: (
    intent: AnchorIntervalEditIntent,
    deletedStart: TimePoint,
  ) => AnchorDeleteDescription;
  /** 「板が出ている」と名乗る口（司令塔の決定 (13)）。錨の削除の確認へ渡す。 */
  readonly onModalChange?: (open: boolean) => void;
  /** 上位領域の表示名を根から引く落とし先（バグ狩り #5）。 */
  readonly resolveParentName?: (featureId: FeatureId) => string | null;
  /**
   * 「この錨の開始年（終了年）の欄を開いて焦点を置いて」の合図（時刻レールの右クリックと、終了年の文の横の
   * ［存続期間を編集］）。番号が変わるたびに節を開き、下の錨表へそのまま渡す。
   */
  readonly openIntervalEditor?: IntervalEditorSignal | null;
  /** 合図のとおりに欄を開いた。合図を出した側は、ここで合図を消す。 */
  readonly onIntervalEditorOpened?: () => void;
}

/** 存続期間の欄を開く合図。`field` は焦点を置く欄、`n` は押されるたびに増える。 */
export interface IntervalEditorSignal {
  readonly anchorId: AnchorId;
  readonly field: 'start' | 'end';
  readonly n: number;
}

export function AnchorSection(props: AnchorSectionProps): JSX.Element {
  const {
    rows,
    featureIdForDiff,
    currentTime,
    calendar,
    selectedAnchorId,
    onSelectAnchor,
  } = props;

  // 合図が来たら節を開く（初期は畳んである）。
  const detailsRef = useRef<HTMLDetailsElement | null>(null);
  const signalN = props.openIntervalEditor?.n ?? 0;
  useEffect(() => {
    if (signalN === 0) return;
    if (detailsRef.current !== null) detailsRef.current.open = true;
  }, [signalN]);

  return (
    /* 増分 2 の手直し D2 / 設計書 §C.6: 節は畳める。初期は折りたたみ。畳んだままでも
       本数が読めるように、見出しに本数を添える（「▸ 歴史の錨 1 本」）。 */
    <details className="anchor-section" data-testid="anchor-section" ref={detailsRef}>
      <summary data-testid="anchor-section-summary">
        {PROPERTY_STRINGS.anchorSectionTitle} {PROPERTY_STRINGS.anchorCount(rows.length)}
      </summary>

      <AnchorList
        rows={rows}
        featureIdForDiff={featureIdForDiff}
        currentTime={currentTime}
        calendar={calendar}
        selectedAnchorId={selectedAnchorId}
        onSelectAnchor={onSelectAnchor}
        {...(props.intervalEditing ? { intervalEditing: props.intervalEditing } : {})}
        {...(props.describeAnchorDelete
          ? { describeAnchorDelete: props.describeAnchorDelete }
          : {})}
        {...(props.onModalChange ? { onModalChange: props.onModalChange } : {})}
        {...(props.resolveParentName ? { resolveParentName: props.resolveParentName } : {})}
        {...(props.openIntervalEditor ? { openIntervalEditor: props.openIntervalEditor } : {})}
        {...(props.onIntervalEditorOpened ? { onIntervalEditorOpened: props.onIntervalEditorOpened } : {})}
      />
    </details>
  );
}
