// 歴史の帯のデータを用意する。歴史の錨を引いて日数に直すのは、選択かプロジェクトが
// 変わったときだけ。数え直すのは、表示範囲か幅が変わったときだけ。今の年では作り直さない。

import { displayedIntervals } from '../../domain/hierarchy/sole-direct-domain';
import { useCallback, useMemo, useRef } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { createSeriesResolver, type AnchorEntry, type AnchorSeries } from '../../domain/anchor-series';
import type { ExistenceIndex } from '../../domain/hierarchy/existence';
import { visibleFeatureName } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { DomainProject } from '../../domain/persistence/index';
import type { Calendar } from '../../domain/time/calendar';
import { normalize } from '../../domain/time/normalized';
import type { TimePoint } from '../../domain/time/time-point';
import type { AnchorLaneStats } from '../e2e/rail-observation';
import { liveExistenceIndex } from '../live-lookup';
import type { SessionStore } from '../state/store';
import {
  EMPTY_LANE_AGGREGATE,
  EMPTY_LANE_SOURCE,
  aggregateAnchorLane,
  laneSourceOf,
  markColumnsOf,
  type AnchorLaneAggregate,
  type AnchorLaneSource,
} from '../time/anchor-lane';
import { resolveGoverningSeries, snapshotSizeOf } from '../time/governing-series';
import type { AnchorSnapshotSize } from '../property/edit-plan';
import { selectedPropertyTarget } from '../property/live-selection-target';
import type { TimeBarView } from '../time/timebar';

export interface AnchorLaneBinding {
  /** レーンの素材（正規化済みの開始と存続期間）。 */
  readonly source: AnchorLaneSource;
  /** 1 パス集計の結果。 */
  readonly aggregate: AnchorLaneAggregate;
  /** レーンが描いている錨（`source.starts` と同じ添字）。 */
  readonly entries: readonly AnchorEntry[];
  /**
   * 歴史の錨の名前（`entries` と同じ順）。歴史の錨は名前を持たないので、中に記録された地物の
   * 名前を引く。無ければ空文字。
   */
  readonly names: readonly string[];
  /** 選んだ地物の歴史の錨。今の年にあるかを見出しで見るために使う。 */
  readonly governingSeries: AnchorSeries | null;
  /**
   * 存在する期間の索引。帯と、見出しの「もう終わっている」の両方が使う。何も選んでいなければ
   * null。
   */
  readonly existenceIndex: ExistenceIndex | null;
  /**
   * `at` に効いている歴史の錨の大きさ（増える保存量の目安）。年で変わるので、値でなく関数で
   * 渡す。
   */
  readonly snapshotSizeAt: (at: TimePoint) => AnchorSnapshotSize | null;
  /** 選んでいる地物の id（無ければ null）。 */
  readonly featureId: FeatureId | null;
  /** 歴史の錨が 1 つだけで、時間軸の左端にあるか。 */
  readonly onlyOrigin: boolean;
  /** テストが読む値（`window.__E2E__.getAnchorLaneStats`）。 */
  readonly stats: () => AnchorLaneStats;
  /** 印の画素位置（観測）。 */
  readonly markPositions: () => readonly number[];
  /** 当たり判定にかかった時間を控える（観測の `lastHitTestMs`）。 */
  readonly recordHitTestMs: (ms: number) => void;
  /** 帯の高さ（px）を控える（テスト用の `laneHeightPx`）。 */
  readonly recordLaneHeight: (px: number) => void;
}

const NO_SNAPSHOT_SIZE = (): AnchorSnapshotSize | null => null;

export function useAnchorLane<S>(
  store: StoreApi<SessionStore<S>>,
  view: TimeBarView,
  calendar: Calendar,
  timelineMin: TimePoint,
  /** プロジェクトを引く関数。無ければ、帯は空。 */
  getRoot?: () => DomainProject,
): AnchorLaneBinding {
  const activeFeature = useStore(store, (s) => {
    if (s.selection.activeFeature !== null || s.selection.vertexIds.size === 0 || getRoot === undefined) {
      return s.selection.activeFeature;
    }
    return selectedPropertyTarget({
      selection: s.selection, domain: getRoot(), currentTime: s.currentTime,
      displayControl: s.displayControl, filter: s.filter,
    });
  });
  // 値は `getRoot()` から取る。ここは、変わったことに気づくために購読する。
  const generation = useStore(store, (s) => s.domain);

  const costs = useRef({
    sourceCount: 0,
    lastSourceMs: 0,
    aggregateCount: 0,
    lastAggregateMs: 0,
    lastHitTestMs: 0,
    laneHeightPx: 0,
  });
  const scratch = useRef<Uint32Array>(new Uint32Array(0));

  /**
   * 依存は、プロジェクトと選択だけ。ここで使うのは歴史の錨だけで、年では変わらない。大きさは
   * `snapshotSizeAt` で渡す。
   */
  const resolved = useMemo(() => {
    void generation;
    const root = getRoot?.();
    if (activeFeature === null || root === undefined) {
      return {
        source: EMPTY_LANE_SOURCE,
        entries: [] as readonly AnchorEntry[],
        names: [] as readonly string[],
        governingSeries: null as AnchorSeries | null,
        existenceIndex: null as ExistenceIndex | null,
        snapshotSizeAt: NO_SNAPSHOT_SIZE,
      };
    }
    const started = performance.now();
    const at = store.getState().currentTime;
    const governing = resolveGoverningSeries(root, activeFeature, at, calendar);
    const existenceIndex = liveExistenceIndex(root, calendar);
    if (governing === null) {
      costs.current.sourceCount += 1;
      costs.current.lastSourceMs = performance.now() - started;
      return {
        source: EMPTY_LANE_SOURCE,
        entries: [] as readonly AnchorEntry[],
        names: [] as readonly string[],
        governingSeries: null as AnchorSeries | null,
        existenceIndex,
        snapshotSizeAt: NO_SNAPSHOT_SIZE,
      };
    }
    const entries = governing.series.entries;
    // 名前は選択が変わったときに 1 回だけ取得する（表示範囲の変化による再集計には含めない）。
    const names = entries.map((e) => {
      const feature = e.anchor.snapshot.features.find((f) => f.id === activeFeature);
      return feature === undefined ? '' : (visibleFeatureName(feature) ?? '');
    });
    // 帯は、地物が存在する期間（地図や一覧と同じ）。印は、記録された歴史の錨を全部出す。
    const source = laneSourceOf(
      entries.map((e) => e.start),
      displayedIntervals(existenceIndex, activeFeature),
      calendar,
    );
    // 始まりの正規化は素材と同じく 1 度だけ。年ごとに引くときは比べるだけにする。
    const resolve = createSeriesResolver(governing.series, calendar);
    costs.current.sourceCount += 1;
    costs.current.lastSourceMs = performance.now() - started;
    return {
      source,
      entries,
      names,
      governingSeries: governing.series,
      existenceIndex,
      snapshotSizeAt: (at: TimePoint) => snapshotSizeOf(resolve(normalize(at, calendar))),
    };
  }, [generation, activeFeature, calendar, store, getRoot]);

  /** 依存は、表示範囲と幅だけ。 */
  const aggregate = useMemo<AnchorLaneAggregate>(() => {
    if (resolved.source.starts.length === 0 || view.pixelLength <= 0) {
      return EMPTY_LANE_AGGREGATE;
    }
    const started = performance.now();
    const result = aggregateAnchorLane(resolved.source, view, scratch.current);
    scratch.current = result.counts;
    costs.current.aggregateCount += 1;
    costs.current.lastAggregateMs = performance.now() - started;
    return result;
  }, [resolved.source, view]);

  /** 時間軸の左端と同じ日かで決める。左端は設定で変わるので、0 年と決めない。 */
  const onlyOrigin = useMemo(() => {
    if (resolved.source.starts.length !== 1) return false;
    const only = resolved.source.starts[0];
    // 帯に切れ目があれば出さない。文が帯に重なり、終わりの印などが読めなくなる。
    if (only !== undefined && resolved.source.runs.some((r) => r.endDay !== null || r.startDay > only)) return false;
    return only !== undefined && only === (normalize(timelineMin, calendar) as number);
  }, [resolved.source, timelineMin, calendar]);

  const stats = useCallback(
    (): AnchorLaneStats => ({
      featureId: (activeFeature as unknown as string | null) ?? '',
      anchorCount: resolved.source.starts.length,
      inView: aggregate.inView,
      width: aggregate.width,
      markCount: aggregate.markCount,
      denseCount: aggregate.denseCount,
      shapeCount: aggregate.shapeCount,
      maxCount: aggregate.maxCount,
      lastAggregateMs: costs.current.lastAggregateMs,
      aggregateCount: costs.current.aggregateCount,
      sourceCount: costs.current.sourceCount,
      lastSourceMs: costs.current.lastSourceMs,
      lastHitTestMs: costs.current.lastHitTestMs,
      laneHeightPx: costs.current.laneHeightPx,
    }),
    [activeFeature, resolved, aggregate],
  );

  const markPositions = useCallback(() => markColumnsOf(aggregate), [aggregate]);

  const recordHitTestMs = useCallback((ms: number) => {
    costs.current.lastHitTestMs = ms;
  }, []);
  const recordLaneHeight = useCallback((px: number) => {
    costs.current.laneHeightPx = px;
  }, []);

  return {
    source: resolved.source,
    aggregate,
    entries: resolved.entries,
    names: resolved.names,
    governingSeries: resolved.governingSeries,
    existenceIndex: resolved.existenceIndex,
    snapshotSizeAt: resolved.snapshotSizeAt,
    featureId: activeFeature,
    onlyOrigin,
    stats,
    markPositions,
    recordHitTestMs,
    recordLaneHeight,
  };
}
