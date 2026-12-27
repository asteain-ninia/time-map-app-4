// 確定（提案を記録へ書く処理）の土台。決まった id の歴史の錨と 1 本の錨の系列を作る・書く先の歴史を引く・1 地物の記録を
// 見ている年で書き換える・頂点の表を付け替えて剪定する・後の年の錨へ書き換えを古い順に配る、を持つ。
//
// 確定の本体（`apply-proposal.ts`・`apply-add-proposal.ts`・`apply-carve-proposal.ts`・`apply-merge-proposal.ts`・
// `apply-affiliation-proposal.ts`）と、その共通の部品（`vertex-track-follow.ts`・`vertex-remap-snap.ts`・
// `shared-edge-insert.ts`・`parent-settle.ts`・`recolor-at-time.ts`）が使う。このファイルはそのどれも読み込まない
// （層の一番下）。どの関数も純粋で、渡された `root`・`histories` を書き換えずに新しい値を返す（技術方針 R9）。

import { createAnchor, createAnchorSnapshot, type Anchor, type AnchorSnapshot } from '../anchor';
import {
  createAnchorEntry,
  applyPastEdit,
  withEntrySnapshot,
  type AnchorEntry,
  type AnchorSeries,
  type Resolution,
} from '../anchor-series';
import { compare as compareTime } from '../time/normalized';
import type { Calendar } from '../time/calendar';
import type { TimePoint } from '../time/time-point';
import type { FeatureId, VertexId } from '../ids';
import { pruneVertexStore, referencedVertexIds, type Feature } from '../feature';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { deriveAnchorId } from '../anchor-id';
import { findHistoryIn, recordInSeriesAt } from './containing-history';

// --- snapshot → anchor helpers ----------------------------------------------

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

/**
 * `applyPastEdit` が渡す、書く年に効いている錨の写し。効いている錨が無ければ（書く年が系列の始まりより前・
 * 終わりより後・間の空いた区間）空の写し（呼ぶたびに新しく作る）。
 */
export function snapshotOrEmpty(effective: Resolution): AnchorSnapshot {
  return effective.kind === 'present'
    ? effective.entry.anchor.snapshot
    : createAnchorSnapshot([], createVertexStore([]));
}

/** `anchor` を `anchorTime` から `end` まで（null は終わり無し）効かせる 1 本の錨の系列。 */
export function singleAnchorSeries(anchor: Anchor, anchorTime: TimePoint, end: TimePoint | null = null): AnchorSeries {
  return { entries: [createAnchorEntry(anchor, anchorTime, end)] };
}

export function withHistories(
  root: DomainProject,
  histories: readonly FeatureHistory[],
): DomainProject {
  // Spread to preserve ALL of root's fields — including the optional
  // DomainProject.uiSettings (FR-109/110). Rebuilding as an explicit
  // { histories, settings, baseMap } literal silently DROPS uiSettings, so any
  // committed edit/add/split on a loaded project that carries persisted UI
  // settings would lose them on the next save. Mirrors repair.ts's deliberate
  // spread; only `histories` is replaced.
  return { ...root, histories };
}

// --- split / drill: 形を変える地物の自分の歴史 ---------------------------------

/**
 * 分割・穴あけ・競合の解決の削りで形を変える地物 `featureId` の **自分の歴史** の、`at` の錨だけを `reshape` で書き換えた
 * 歴史の並び（B58-4b。記録の置き場は自分の歴史の錨の 1 通り。技術方針 §6.15）。`at` に始まる錨があればその錨を、無ければ
 * `at` に効いている錨の写しを挿して書く（`applyPastEdit`。前の年の形は変えない。FR-55）。`pool` は確定の頂点の体の全部で、
 * 書いた錨にはその錨の地物が引くものだけを残す。純粋。
 *
 * - `at` に `featureId` が居なければ undefined（何も書かない）。確定の口（`applyProposal`）は時刻の関門
 *   （`ui/consistency-binding.ts` の `checkTimeOverExisting`）より前に試しの確定を作るので、その年に居ない地物を
 *   分ける提案もここへ来る。ここで投げると、関門の「その年には居ない」の断りが「内部エラー」の断りに変わる。
 *   居ない地物の形を作って足す枝は持たない（試しの確定は関門が捨て、確定まで進まない）。
 * - 書く先は {@link findHistoryIn} が引く `featureId` 自身の歴史だけ。ファイルを開くときに記録は自分の歴史の
 *   錨へ揃い、どの確定もほかの地物の歴史の錨へ書かない（`ui/own-series-after-commits.property.test.tsx`）。
 */
export function reshapeInOwnHistory(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  at: TimePoint,
  reshape: (feature: Feature) => Feature,
  pool: readonly Vertex[],
  calendar: Calendar,
): FeatureHistory[] | undefined {
  const found = findHistoryIn(histories, featureId);
  const before = found === undefined ? undefined : recordInSeriesAt(found.history.series, featureId, at, calendar)?.feature;
  if (found === undefined || before === undefined) return undefined;
  const series = applyPastEdit(
    found.history.series,
    at,
    (effective) => {
      // その年に効いている錨の写しから、形を変える地物だけを差し替える。写しは 1 つの単位で置き換える（FR-59）。
      const base = snapshotOrEmpty(effective);
      const after = reshape(before);
      const features = base.features.map((f) => (f.id === featureId ? after : f));
      // 書き出したスナップショットの地物が参照する頂点だけを残す。`pool` は確定時の全頂点で、新しく作成された
      // 地物だけが参照する頂点も含まれている。すべてを書き込むと、その頂点のコピーが残り、あとで新しく作成した
      // 地物の側だけを動かしたときに不整合が起き、開くと同じ頂点の座標が食い違っていると報告される（第11波 データ
      // 整合 HIGH #1・#2。新しく作成した地物の側と対称の剪定）。切り口・外周の共有頂点は書き換えた形も参照するため
      // 残り、両側が同じ座標データを持つ。
      const vertices = pruneVertexStore(createVertexStore([...base.vertices.byId.values(), ...pool]), features);
      return anchorFor(features, vertices, featureId, at);
    },
    calendar,
  );
  return histories.map((h, i) => (i === found.index ? { featureId, series } : h));
}

/**
 * Build the remapped snapshot's vertex store: overlay the re-minted vertex bodies onto the
 * base store so every new id a repointed feature now cites resolves to a body, then PRUNE
 * to exactly what the repointed `features` reference (referencedVertexIds — the single
 * source of truth 波7/10/11 established, 教訓 5.30). The new bodies are the canonical
 * coordinate source for the re-minted shared vertices.
 *
 * WHY the prune (実機報告「結合後 .gimoza が 3.5× 肥大」の剪定欠落根治): pruning to referenced
 * both drops the old bodies that were repointed away (削除は参照掃除まで, 教訓 5.21) AND drops
 * the UNRELATED bodies `splitVertices` carries. For a MERGE the caller passes the WHOLE
 * re-minted after-state store as `splitVertices` (~95k vertices at the derle scale), so
 * without this prune every matching NEIGHBOUR snapshot baked in the full ~95k store — a
 * leaf referencing 3 vertices stored 95,517 (実測), ballooning the saved file 25× AND
 * seeding the very orphan bodies that raise a spurious VertexCoordinateDivergence (第7波).
 * Mirrors the sibling create / split-inheritor / drill paths that already pruneVertexStore
 * their snapshots (single真実源へ合流). `base` is already lean (loaded snapshots reference
 * exactly what they store — 実測 maxGap=0), so the prune can only drop these orphans.
 */
export function remapVertexStore(
  base: VertexStore,
  splitVertices: readonly Vertex[],
  features: readonly Feature[],
): VertexStore {
  // 元の錨にない id の頂点データだけを追加する（新しい id が頂点データを持つようにするため）。元の
  // 錨にある id の頂点データはその錨の記録のままにする。`splitVertices` には座標の変わらない元の頂点
  // データも混じる（B136 で使い回すようになった）ため、上書きすると、より新しい年の錨で別の座標へ
  // 動いている記録を分けた年の座標へ巻き戻してしまう（GPT の再審査 1。隣が共有する 2 点のうち片方だけ
  // 付け替える錨で、もう片方が戻った）。
  const byId = new Map(base.byId);
  for (const v of splitVertices) if (!byId.has(v.id)) byId.set(v.id, v);
  return pruneVertexStore({ byId }, features);
}

/**
 * Rewrite `featureId`'s after-state into the history snapshot effective at
 * `anchorTime`, carrying `extraVertices` (the merge's new bodies) so every reference
 * resolves. Past-edits in place, preserving siblings; appends the feature when the
 * effective snapshot did not already hold it. Pure.
 */
export function rewriteFeatureSnapshotAtTime(
  histories: readonly FeatureHistory[],
  featureId: FeatureId,
  after: Feature,
  extraVertices: readonly Vertex[],
  anchorTime: TimePoint,
  calendar: Calendar,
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
      // Prune to exactly what the rewritten features reference (referencedVertexIds —
      // single source of truth 波7/10/11, 教訓 5.30). `extraVertices` is the merge's whole
      // re-minted store (~95k at the derle scale); without this prune a SURVIVED (reparented)
      // feature's snapshot baked in the full store = the .gimoza 肥大 + divergence hazard, the
      // same 剪定欠落 the sibling create path already guards (applyMergeProposal step 3).
      const store = pruneVertexStore(
        createVertexStore([...base.vertices.byId.values(), ...extraVertices]),
        features,
      );
      return anchorFor(features, store, history.featureId, anchorTime);
    },
    calendar,
  );
  return histories.map((h, i) =>
    i === index ? { featureId: history.featureId, series: updatedSeries } : h,
  );
}

/** {@link carryIntoLaterAnchors} の 1 錨ぶんの書き換えが「ここで打ち切る」と言うための印。 */
export const STOP_CARRYING = Symbol('stop-carrying');

/**
 * **T より後ろの錨へ、同じ書き換えを古い順に引き継ぐ**歩き方（増分 8A の手直しで辺に足した
 * 頂点のために作り、統合の手直しで分割の切り口・頂点の付け替えにも使う。継ぎ目の検証 2-3）。
 *
 * - 開始が T より後ろ（`until` があればそれより前）の錨だけを、古い順に `rewrite` へ渡す。
 * - `rewrite` は新しい写し（書き換える）・`null`（この錨は変えずに次へ）・{@link STOP_CARRYING}
 *   （この錨から先へは持ち込まない ―― 記録された歴史でその辺・頂点が変わった）を返す。
 * - 錨の開始・終わり・id は変えない（写しだけ差し替える）。変化が無ければ同じ系列を返す。
 *
 * 純関数。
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

/**
 * Build the effective snapshot's feature list after an edit: replace the touched
 * feature with its after-state when present; remove it when the snapshot is a
 * deletion (no surviving feature); append it when (defensively) the base snapshot
 * did not already contain it. Pure — returns a new array.
 */
export function computeEditedFeatures(
  baseFeatures: readonly Feature[],
  featureId: FeatureId,
  after: Feature | undefined,
): readonly Feature[] {
  if (after === undefined) {
    // Deletion: drop the touched feature, keep every sibling.
    return baseFeatures.filter((f) => f.id !== featureId);
  }
  return baseFeatures.some((f) => f.id === featureId)
    ? baseFeatures.map((f) => (f.id === featureId ? after : f))
    : [...baseFeatures, after];
}

/**
 * 編集前のスナップショットで `featureId` が参照していて、編集後のスナップショットのどの地物も参照しない頂点の id
 * （確定時に頂点表から座標データを削除する頂点。通常編集の確定 `apply-proposal.ts` の `applyEditProposal` と、頂点の
 * 削除をより新しい年の歴史の錨へ引き継ぐ `vertex-delete-carry.ts` が使う）。以前からどの地物も参照していない座標
 * データは数えない（この編集が作ったものではない）。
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
