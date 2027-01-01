// 確定（提案を記録へ書く処理）の土台。歴史の錨と系列を作る、書く先の歴史を引く、見ている年の記録を
// 書き換える、頂点の表をそろえる、より新しい錨へ配る。
//
// ほかの確定のファイルは読み込まない（一番下の層）。どの関数も、渡された値を書き換えずに新しい値を
// 返す。

import { createAnchor, createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  applyPastEdit,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
  type Resolution,
} from '../anchor-series';
import type { WriteReason } from '../anchor-write-reason';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import { pruneVertexStore, referencedVertexIds, type Feature } from '../feature';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { deriveAnchorId } from '../anchor-id';
import { findHistoryIn, recordInSeriesAt } from './containing-history';

export function anchorFor(
  features: readonly Feature[],
  vertices: VertexStore,
  featureId: FeatureId,
  anchorTime: TimePoint,
): Anchor {
  return createAnchor(
    deriveAnchorId(featureId, anchorTime),
    createAnchorSnapshot(features, vertices),
  );
}

/** 書く年に効いている錨の記録。無ければ空の記録。 */
export function snapshotOrEmpty(effective: Resolution): AnchorSnapshot {
  return effective.kind === 'present'
    ? effective.entry.anchor.snapshot
    : createAnchorSnapshot([], createVertexStore([]));
}

/** `anchor` を `anchorTime` から `end` まで（null は終わりなし）効かせる、錨 1 つの系列。 */
export function singleAnchorSeries(anchor: Anchor, anchorTime: TimePoint, end: TimePoint | null = null): AnchorSeries {
  return { entries: [createAnchorEntry(anchor, anchorTime, end)] };
}

export function withHistories(
  root: DomainProject,
  histories: readonly FeatureHistory[],
): DomainProject {
  // 欄を 1 つずつ書くと、省略できる欄（`snapMarks` など）を落とすので、広げて写す。
  return { ...root, histories };
}

/**
 * 地物 `featureId` 自身の歴史の、`at` の錨だけを `reshape` で書き換える。`at` に始まる錨が
 * 無ければ、効いている錨を写して挿す。より古い年の形は変えない。`pool` は確定の全部の頂点で、
 * 錨にはその錨の地物が引くものだけを残す。
 *
 * `at` に地物が存在しなければ undefined。存在するかの検査（`checkTimeOverExisting`）より前に
 * 試しの確定を作るので、存在しない地物の提案もここへ来る。例外にすると、「その年には
 * 存在しない」の断りが「内部エラー」に変わる。
 *
 * `reason` は書き込む理由（ユーザーが形を変える地物か、アプリが削る面か）。
 */
export function reshapeInOwnHistory(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  reshape: (feature: Feature) => Feature,
  pool: readonly Vertex[],
  calendar: Calendar,
  reason: WriteReason,
): FeatureHistory[] | undefined {
  const found = findHistoryIn(histories, featureId);
  const before = found === undefined ? undefined : recordInSeriesAt(found.history.series, featureId, at, calendar)?.feature;
  if (found === undefined || before === undefined) return undefined;
  const series = applyPastEdit(
    found.history.series,
    at,
    (effective) => {
      // 形を変える地物だけを差し替える。
      const base = snapshotOrEmpty(effective);
      const after = reshape(before);
      const features = base.features.map((f) => (f.id === featureId ? after : f));
      // 錨の地物が参照する頂点だけを残す。全部を入れると、新しい地物だけが参照する頂点のコピーが
      // 残り、後でその地物を動かしたときに座標が食い違う。
      const vertices = pruneVertexStore(createVertexStore([...base.vertices.byId.values(), ...pool]), features);
      return anchorFor(features, vertices, featureId, at);
    },
    calendar,
    reason,
  );
  return histories.map((h, i) => (i === found.index ? { featureId, series } : h));
}

/**
 * 付け替えた後の錨の頂点の表を作る。新しい頂点を足し、`features` が参照するものだけに絞る。
 * 絞らないと、結合では全部の頂点が隣の錨ごとに入り、ファイルが大きくなる上に、座標の食い違いの
 * 元になる。
 */
export function remapVertexStore(
  base: VertexStore,
  splitVertices: readonly Vertex[],
  features: readonly Feature[],
): VertexStore {
  // 元の錨に無い番号の頂点だけを足す。元の錨にある番号は、その錨の座標のままにする。
  // `splitVertices` には元の頂点も混ざるので、上書きすると、より新しい年に動いた座標が、
  // 分割した年の座標へ戻る。
  const byId = new Map(base.byId);
  for (const v of splitVertices) if (!byId.has(v.id)) byId.set(v.id, v);
  return pruneVertexStore({ byId }, features);
}

/**
 * 地物を、`anchorTime` に効いている錨の記録に書く。錨に無ければ足す。`extraVertices` は、
 * 新しい形が引く頂点。`reason` は書き込む理由。
 */
export function rewriteFeatureSnapshotAtTime(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  after: Feature,
  extraVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
  reason: WriteReason,
): readonly FeatureHistory[] {
  const found = findHistoryIn(histories, featureId);
  if (found === undefined) return histories;
  const { index, history } = found;
  const updatedSeries = applyPastEdit(
    history.series,
    anchorTime,
    (effective): Anchor => {
      const base = snapshotOrEmpty(effective);
      const features = computeEditedFeatures(base.features, featureId, after);
      // 地物が参照する頂点だけに絞る。`extraVertices` には結合の全部の頂点が入っている。
      const store = pruneVertexStore(
        createVertexStore([...base.vertices.byId.values(), ...extraVertices]),
        features,
      );
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
    reason,
  );
  return histories.map((h, i) =>
    i === index ? { featureId: history.featureId, series: updatedSeries } : h,
  );
}

/** {@link carryIntoLaterAnchors} の書き換えを、ここで打ち切る印。 */
export const STOP_CARRYING = Symbol('stop-carrying');

/**
 * T より後に始まる錨（`until` があればそれより前）へ、古い順に同じ書き換えを当てる。
 *
 * `rewrite` は、新しい記録（書き換える）・`null`（変えずに
 * 次へ）・{@link STOP_CARRYING}（ここから先へは当てない）のどれかを返す。錨の開始・終わり・ID は
 * 変えない。変化が無ければ同じ系列を返す。
 */
export function carryIntoLaterAnchors(
  series: AnchorSeries,
  anchorTime: TimePoint,
  until: TimePoint | null,
  calendar: Calendar,
  rewrite: (snapshot: AnchorSnapshot, entry: AnchorEntry) => AnchorSnapshot | null | typeof STOP_CARRYING,
): AnchorSeries {
  let carrying = true;
  const entries = series.entries.map((entry) => {
    if (!carrying) return entry;
    if (compareTime(entry.start, anchorTime, calendar) <= 0) return entry;
    if (until !== null && compareTime(entry.start, until, calendar) >= 0) {
      carrying = false;
      return entry;
    }
    const next = rewrite(entry.anchor.snapshot, entry);
    if (next === STOP_CARRYING) {
      carrying = false;
      return entry;
    }
    return next === null ? entry : withEntrySnapshot(entry, next);
  });
  return entries.some((e, i) => e !== series.entries[i]) ? { entries } : series;
}

/** 編集の後の、錨の地物の並び。対象を差し替え、削除なら外し、無ければ足す。 */
export function computeEditedFeatures(
  baseFeatures: readonly Feature[],
  featureId: FeatureId,
  after: Feature | undefined,
): readonly Feature[] {
  if (after === undefined) {
    return baseFeatures.filter((f) => f.id !== featureId);
  }
  return baseFeatures.some((f) => f.id === featureId)
    ? baseFeatures.map((f) => (f.id === featureId ? after : f))
    : [...baseFeatures, after];
}

/**
 * 編集前に `featureId` が参照していて、編集後はどの地物も参照しない頂点。頂点の表から削除する。
 * 前からどの地物も参照していない頂点は対象にしない。
 */
export function citationsDropped(
  before: readonly Feature[],
  after: readonly Feature[],
  featureId: FeatureId,
): ReadonlySet<VertexId> {
  const edited = before.find((f) => f.id === featureId);
  if (edited === undefined) return new Set();
  const dropped = new Set(referencedVertexIds(edited));
  if (dropped.size === 0) return dropped;
  for (const f of after) for (const id of referencedVertexIds(f)) dropped.delete(id);
  return dropped;
}
