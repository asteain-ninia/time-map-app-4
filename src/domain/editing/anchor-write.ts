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
import { idToString, type FeatureId, type VertexId } from '../ids';
import { pruneVertexStore, referencedVertexIds, type Feature } from '../feature';
import { createVertexStore, type Vertex, type VertexStore } from '../vertex';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { deriveAnchorId } from '../anchor-id';
import { findHistoryContainingIn, snapshotAtTimeContains } from './containing-history';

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

/**
 * `featureId` の歴史のうち、`anchorTime` に効いている錨がその地物を載せているものを引く（確定が書く先）。記録の置き場は
 * 自分の歴史の錨の 1 通り（B58。開くときに揃い、どの確定もほかの地物の歴史の錨へ書かない）なので、見るのは
 * `featureId` を持ち主とする歴史だけ。
 *
 * TIME-CORRECTNESS (Codex U44 true-positive, duplicate-owner histories): the lookup
 * MUST return the history that actually carries the feature AT `anchorTime`, not merely
 * the first history keyed by the id. If a project (corrupt / hand-edited / legacy file)
 * holds two histories for the same featureId over DISJOINT periods, an edit at the later
 * period must land in the later history — never blindly in the first (earlier) one. So:
 *   1. Prefer an own-keyed history that is EFFECTIVE-CONTAINING at the time (common case:
 *      a single owner history that spans the edit time → returned immediately).
 *   2. Otherwise scan the other own-keyed histories (duplicate owners) for one whose
 *      effective snapshot contains the feature at the time.
 *   3. Only if none is effective-containing fall back to the first own-keyed history (so
 *      an edit at a time the feature is absent everywhere still has a defined target — the
 *      orchestrator's checkTime gate normally rejects this, and applyPastEdit then inserts
 *      a fresh anchor in that owner's series rather than throwing).
 * Returns the first match within each tier. Pure.
 */
export function findHistoryContaining(
  root: DomainProject,
  featureId: FeatureId,
  anchorTime: TimePoint,
  calendar: Calendar,
): { readonly index: number; readonly history: FeatureHistory } | undefined {
  return findHistoryContainingIn(root.histories, featureId, anchorTime, calendar);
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
 * - 書く先は {@link findHistoryContainingIn} が引く `featureId` 自身の歴史だけ。ファイルを開くときに記録は自分の歴史の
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
  const found = findHistoryContainingIn(histories, featureId, at, calendar);
  if (found === undefined || !snapshotAtTimeContains(found.history, featureId, at, calendar)) return undefined;
  const series = applyPastEdit(
    found.history.series,
    at,
    (effective) => {
      // その年に効いている錨の写しから、形を変える地物だけを差し替える。写しは 1 つの単位で置き換える（FR-59）。
      const base = effective.kind === 'present' ? effective.entry.anchor.snapshot : undefined;
      const before = base?.features.find((f) => f.id === featureId);
      if (base === undefined || before === undefined) {
        // 上で、この歴史が `at` にこの地物を載せていることを確かめてある。
        throw new Error(`U44: ${idToString(featureId)} vanished from its own history at the edit time`);
      }
      const after = reshape(before);
      const features = base.features.map((f) => (f.id === featureId ? after : f));
      // 書いた写しの地物が引く頂点だけを残す。`pool` は確定の頂点の全部で、新しくできた地物だけが引く頂点も入って
      // いる。全部を焼き込むと、その頂点の写しが残り、後で新しくできた地物の側だけを動かしたときに食い違い、開くと
      // 同じ頂点の座標の食い違いと言われる（第11波 データ整合 HIGH #1・#2。新しくできた地物の側と対称の剪定）。
      // 切り口・外周の共有の頂点は書き換えた形も引くので残り、両側が同じ体を持つ。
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
  // 元の錨に無い id の体だけを足す（新しい id が体を持つように）。元の錨にある id の体はその錨の
  // 記録のまま: `splitVertices` には座標の変わらない元の頂点の体も混じる（B136 で使い回すようになった）
  // ので、上書きすると、後ろの錨でその頂点が別の座標へ動いている記録を分けた年の座標へ巻き戻して
  // しまう（GPT の再審査 1。隣が共有する 2 点のうち片方だけ付け替える錨で、もう片方が戻った）。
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
  const found = findHistoryContainingIn(histories, featureId, anchorTime, calendar);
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
 * 編集の前の写しで `featureId` が引いていて、編集の後の写しのどの地物も引かない頂点の id（確定が頂点表から体を落とす頂点。
 * 通常編集の確定 `apply-proposal.ts` の `applyEditProposal` と、頂点の削除をより新しい年の歴史の錨へ引き継ぐ
 * `vertex-delete-carry.ts` が使う）。前からどの地物も引いていない体は数えない（この編集が作ったものではない）。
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
