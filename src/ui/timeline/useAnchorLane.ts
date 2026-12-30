// UI layer (U21 / 時刻レール): 錨レーンの素材と集計を持つ hook（設計書 §F.2）。
//
// **費用の置き場所を 2 つに分けるのがこの hook の役目である。**
//   - 素材（系列を引く・U02 で正規化する）… **選択が変わったとき**と
//     **プロジェクトの世代が変わったとき**だけ。
//   - 集計（`Uint32Array` 1 本への 1 パス）… **表示範囲**と**軸の画素数**が変わったとき。
//
// **現在時刻は依存に入れない**（規則 4）。入れると再生の 1 コマごとに 5 万錨を数え直す
// ことになる。描く系列はその地物の自分の系列（記録の置き場は下位領域も自分の系列だけ＝技術方針
// §6.15）で、年によって変わらないので、年を動かしても引き直さない（B60）。系列を引くのは右の欄と同じ
// `resolveGoverningSeries` の 1 本（教訓 5.44）。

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
import type { TimeBarView } from '../time/timebar';

export interface AnchorLaneBinding {
  /** レーンの素材（正規化済みの開始と存続期間）。 */
  readonly source: AnchorLaneSource;
  /** 1 パス集計の結果。 */
  readonly aggregate: AnchorLaneAggregate;
  /** レーンが描いている錨（`source.starts` と同じ添字）。 */
  readonly entries: readonly AnchorEntry[];
  /**
   * 錨ごとの名前（`entries` と同じ添字。B124）。**錨そのものは名前を持たない**ので、その錨の
   * スナップショットの中の、選んでいる地物の名前を引く。無ければ空文字。
   */
  readonly names: readonly string[];
  /**
   * 描画している系列（選択中の地物自身の系列）。編集時刻バッジが「この年に歴史の錨があるか」を
   * 判定するために使う。
   */
  readonly governingSeries: AnchorSeries | null;
  /**
   * 存在する区間の索引（記録 1 式ごと。`liveExistenceIndex`）。存在の帯（`source.runs`）と、見出しの「もう
   * 終わっている」（`existenceStatusAt`）が同じ読み取り結果から判定する。地物を選んでいない・ルートが無いときは
   * null。
   */
  readonly existenceIndex: ExistenceIndex | null;
  /**
   * `at` の年に有効な歴史の錨 1 本のサイズ（保存ファイルが何 KB 増えるかの目安）。右の欄と同じ値。
   * 値ではなく取得関数で渡す ―― 素材は年を動かしても作り直さないので、値で持つと選んだ年のサイズのまま
   * 残る（B315）。
   */
  readonly snapshotSizeAt: (at: TimePoint) => AnchorSnapshotSize | null;
  /** 選んでいる地物の id（無ければ null）。 */
  readonly featureId: FeatureId | null;
  /** 錨が 1 本だけで、しかも時間軸の左端にあるか（設計書 §H.4 の空状態）。 */
  readonly onlyOrigin: boolean;
  /** 観測（`window.__E2E__.getAnchorLaneStats`）。 */
  readonly stats: () => AnchorLaneStats;
  /** 印の画素位置（観測）。 */
  readonly markPositions: () => readonly number[];
  /** 当たり判定にかかった時間を控える（観測の `lastHitTestMs`）。 */
  readonly recordHitTestMs: (ms: number) => void;
  /** レーンの高さ（px）を控える（観測の `laneHeightPx`）。 */
  readonly recordLaneHeight: (px: number) => void;
}

const NO_SNAPSHOT_SIZE = (): AnchorSnapshotSize | null => null;

export function useAnchorLane<S>(
  store: StoreApi<SessionStore<S>>,
  view: TimeBarView,
  calendar: Calendar,
  timelineMin: TimePoint,
  /**
   * ドメインのルートを取得する関数。**合成ルートだけが型を知っている**（セッションストアの `domain`
   * は総称なので、この hook からは `DomainProject` として扱えない）。渡されないときはレーンを
   * 空のままにする（honest stub。無い機能を有るように見せない）。
   */
  getRoot?: () => DomainProject,
): AnchorLaneBinding {
  const activeFeature = useStore(store, (s) => s.activeFeature);
  // 世代の監視。**値そのものは `getRoot()` から取る**が、`recordCommand` でルートが差し
  // 替わったことを検知するための依存としてここを購読する（教訓 5.5）。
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
   * 素材。**依存は「世代」と「選択」だけ。**
   *
   * `resolveGoverningSeries` は錨の規模を言うために時刻を取るが、**依存には入れない** ―― ここで読むのは
   * 「選択が変わった瞬間の現在時刻」であり、それが §F.2 規則 1 の但し書き「引くのは選択が変わったときだけ」の
   * 意味である。ここで使うのは系列だけで、自分の系列なので年を動かしても変わらない（B60）。年で変わる規模は、
   * 引く口（`snapshotSizeAt`）で渡す。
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
    // 名前は選択が変わったときに 1 回だけ引く（表示範囲の変化＝再集計の契機には乗せない）。
    const names = entries.map((e) => {
      const feature = e.anchor.snapshot.features.find((f) => f.id === activeFeature);
      return feature === undefined ? '' : (visibleFeatureName(feature) ?? '');
    });
    // 存在の帯は、その地物が存在する区間（地図・一覧と同じ読み取り）。歴史の錨の印は記録のまま全部出す。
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

  /** 集計。**依存は表示範囲（ズーム・スクロール）と軸の画素数だけ**（規則 4 の (b)(c)）。 */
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

  /**
   * 「歴史の節目が 0 年にしかない」状態（設計書 §H.4 の空状態。**実データがまさにこれ**）。0 年と
   * 決め打ちせず、**時間軸の左端と同じ日か**で判定する。時間軸の下限は設定で変更できるため、数値を
   * ハードコードすると設定変更時に不整合が起きる。
   */
  const onlyOrigin = useMemo(() => {
    if (resolved.source.starts.length !== 1) return false;
    const only = resolved.source.starts[0];
    // **帯に切れ目があるときは出さない**（バグ狩り 2-3）。案内文が存在の帯の上に重なり、終端の印
    // （決定 (12)）も、下位領域が存在するようになった年から始まる帯の始まりも読めなくなる。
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
