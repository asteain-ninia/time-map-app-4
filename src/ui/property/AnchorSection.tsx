// 右サイドバーの「歴史の錨」の節。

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
  /** 一覧に出す行（歴史の錨と、その 1 つ前の組）。 */
  readonly rows: readonly AnchorRow[];
  /**
   * 差分の文を作る地物。集約地物の下位領域を選んでいるときは、その下位領域の id で、
   * `series` は上位領域のものになる。
   */
  readonly featureIdForDiff: FeatureId;
  /** 既定で出す範囲（現在時刻の前後）を決めるための現在時刻。 */
  readonly currentTime: TimePoint;
  readonly calendar: Calendar;
  readonly selectedAnchorId: AnchorId | null;
  readonly onSelectAnchor: (entry: AnchorEntry) => void;
  /** 存続期間の編集。編集できるときだけ渡す。 */
  readonly intervalEditing?: IntervalEditing;
  /** 歴史の錨を消す前の確認に出す中身を求める。 */
  readonly describeAnchorDelete?: (
    intent: AnchorIntervalEditIntent,
    deletedStart: TimePoint,
  ) => AnchorDeleteDescription;
  /** 確認が出ていることを知らせる関数。歴史の錨の削除の確認へ渡す。 */
  readonly onModalChange?: (open: boolean) => void;
  /** 上位領域の表示名を錨の時点から引く。 */
  readonly resolveParentName?: (featureId: FeatureId, at: TimePoint) => string | null;
  /** 開始年か終了年の欄を開いてフォーカスを移すための通知。番号が変わるたびにセクションを開き、下の一覧へ渡す。 */
  readonly openIntervalEditor?: IntervalEditorSignal | null;
}

/** 存続期間の欄を開く合図。`field` はフォーカスを移す欄、`n` は押されるたびに増える。 */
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
    /* 初めは畳んでおく。畳んだままでも本数が分かるよう、見出しに添える。 */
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
      />
    </details>
  );
}
