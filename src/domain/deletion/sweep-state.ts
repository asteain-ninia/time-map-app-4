// U31 deletion — 削除の見方（DeletionState）全体を掃除する 1 か所（所有者の裁定 2026-09-07）。
//
// 錨ごとの掃除結果を返す。`bundling` があれば、**その錨が始まる時刻の全系列の束**を
// 1 回だけ掃除し（同じ時刻に始まる錨は束を共有する）、結果から錨自身の範囲を切り出す。
// 無ければ従来どおり錨 1 枚で掃除する。実行（command.ts）・影響の一覧（impact.ts）・
// 判定（eligibility.ts）は全部ここを通るので、見せる影響と実際に起きることがずれない
// （教訓 5.26 / 5.30）。

import { FEATURE_KIND, type Feature } from '../feature';
import { scrubFeatureReferences, scrubReferences } from '../affiliation/vanished-references';
import type { FeatureId } from '../ids';

import type { DeletionState } from './state';
import { sweepAndPruneAnchor, type AnchorSweepResult } from './sweep';

/** 束 1 つを掃除した結果: 地物ごとの掃除後の地物（消えたら null）と、生き残り全部。 */
interface BundleSweep {
  readonly byFeature: ReadonlyMap<Feature, Feature | null>;
  readonly survivors: readonly Feature[];
}

/** {@link sweepDeletionState} の結果。 */
export interface DeletionStateSweep {
  /** `state.anchors` と同じ並びの、錨ごとの掃除結果（錨自身の地物に限る）。 */
  readonly perAnchor: readonly AnchorSweepResult[];
  /**
   * 束ごとの掃除後の全地物（束を使わない錨しか無ければ空）。削除後の階層の検査が
   * 「その時刻の世界」を見るのに使う。存在しない地物は載せず、下位領域の一覧からも外してある（錨へ書き戻すのは
   * `perAnchor`）。
   */
  readonly bundleSurvivors: readonly (readonly Feature[] | undefined)[];
  /**
   * 錨の始まりの時刻では子が居ない（削除の前から居ない、または全部失う）が、その錨の区間の途中で子が居るので
   * **連鎖剪定しなかった**集約地物（増分 7 の手直し 2 回目）。始まりの時刻の世界では子の居ない
   * 集約地物として残るので、削除の判定（eligibility）はこれらの「子が居ない」を削除が作った
   * 違反としては数えない（削除の前からある形）。
   */
  readonly keptAggregateIds: ReadonlySet<FeatureId>;
}

function sweepBundle(
  features: readonly Feature[],
  targets: ReadonlySet<FeatureId>,
  keep?: ReadonlySet<FeatureId>,
): BundleSweep {
  const swept = sweepAndPruneAnchor(features, targets, {
    sweepAbsentTargets: true,
    ...(keep === undefined ? {} : { keep }),
  });
  // sweepAndPruneAnchor は順序を保ち、取り除いた id の地物だけを落とす（同じ id の写しが
  // 複数あっても全部落ちる）。元の並びを辿れば地物ごとの対応が取り戻せる。
  const removed = new Set<FeatureId>(swept.removedIds);
  const byFeature = new Map<Feature, Feature | null>();
  let cursor = 0;
  for (const f of features) {
    if (removed.has(f.id)) {
      byFeature.set(f, null);
      continue;
    }
    byFeature.set(f, swept.features[cursor] ?? null);
    cursor += 1;
  }
  return { byFeature, survivors: swept.features };
}

/** 削除の見方の全錨を、`targets` について掃除＋連鎖剪定する（純粋）。 */
export function sweepDeletionState(
  state: DeletionState,
  targets: ReadonlySet<FeatureId>,
): DeletionStateSweep {
  const bundling = state.bundling;
  const cache = new Map<number, BundleSweep>();
  // 束ごとに、そこへ載っている錨の番号（区間の途中の束を引くのに使う）。
  const anchorsOfBundle = new Map<number, number[]>();
  bundling?.slots.forEach((slot, index) => {
    if (slot === undefined) return;
    const list = anchorsOfBundle.get(slot.bundle);
    if (list === undefined) anchorsOfBundle.set(slot.bundle, [index]);
    else list.push(index);
  });
  // 区間の途中の束の掃除（保護なしの素の掃除。束の地物の列の同一性で覚える）。
  const interiorCache = new Map<readonly Feature[], BundleSweep>();
  const interiorSweep = (features: readonly Feature[]): BundleSweep => {
    const hit = interiorCache.get(features);
    if (hit !== undefined) return hit;
    const done = sweepBundle(features, targets);
    interiorCache.set(features, done);
    return done;
  };
  const keptAggregateIds = new Set<FeatureId>();
  const bundleSweep = (k: number): BundleSweep | undefined => {
    const hit = cache.get(k);
    if (hit !== undefined) return hit;
    const bundle = bundling?.bundles[k];
    if (bundle === undefined) return undefined;
    let done = sweepBundle(bundle.features, targets);
    // **区間の途中で子が居る集約地物は剪定しない**（増分 7 の手直し 2 回目 / 反証 #3・GPT #3）。
    // 束は錨の始まりの時刻で組むので、始まりの時刻に子が居なくても途中から子が入る
    // 集約地物（開始年を前へ直した連邦など）が、関係の無い削除で系列ごと消えていた。
    // 錨 1 枚は丸ごと残すか消すかしか選べないので、区間のどこかで子が居れば残す
    // （途中から子の居ない殻が残る逆の形は、割られていない錨でだけ起きる。今のアプリは作らず、
    // 開くときの修復で割られる。`ui/file-ops/delete-empty-aggregate-shell.test.ts`）。
    const interior = bundling?.interior;
    if (interior !== undefined) {
      const keep = new Set<FeatureId>();
      for (const index of anchorsOfBundle.get(k) ?? []) {
        const slot = bundling?.slots[index];
        if (slot === undefined) continue;
        for (let j = slot.from; j < slot.to; j += 1) {
          const original = (bundle.recorded ?? bundle.features)[j];
          if (original === undefined || original.kind !== FEATURE_KIND.Aggregate) continue;
          // undefined は、始まりの時刻に存在しない集約地物（剪定はしないが、途中で存在するなら残した側に数える）。
          const after = done.byFeature.get(original);
          if (targets.has(original.id) || (after !== null && after !== undefined)) continue;
          const alive = interior(index).some((features) =>
            interiorSweep(features).survivors.some((f) => f.id === original.id),
          );
          if (!alive) continue;
          keptAggregateIds.add(original.id);
          if (after === null) keep.add(original.id);
        }
      }
      if (keep.size > 0) done = sweepBundle(bundle.features, targets, keep);
    }
    cache.set(k, done);
    return done;
  };

  // 削除の前はどこかの年に存在し、後はどの年にも存在しない集約地物。存在しない年の記録も残さない。集約地物が存在し
  // 始めるのは必ずどれかの錨の始まりなので、束だけを見れば足りる。
  const gone = new Set<FeatureId>();
  if (bundling?.bundles.some((b) => b.recorded !== undefined) === true) {
    const survivors = new Set<FeatureId>();
    bundling.bundles.forEach((b, k) => {
      for (const f of b.features) if (f.kind === FEATURE_KIND.Aggregate) gone.add(f.id);
      for (const f of bundleSweep(k)?.survivors ?? []) survivors.add(f.id);
    });
    for (const id of survivors) gone.delete(id);
  }

  const perAnchor: AnchorSweepResult[] = state.anchors.map((anchor, index) => {
    const slot = bundling?.slots[index];
    const sweep = slot === undefined ? undefined : bundleSweep(slot.bundle);
    const bundle = slot === undefined ? undefined : bundling?.bundles[slot.bundle];
    if (slot === undefined || sweep === undefined || bundle === undefined) {
      // 束に載らない錨は錨 1 枚で掃除する（ただし対象への参照は居なくても掃除する）。
      return sweepAndPruneAnchor(anchor.snapshot.features, targets, {
        sweepAbsentTargets: bundling !== undefined,
      });
    }
    const features: Feature[] = [];
    const removedIds = new Set<FeatureId>();
    const editedIds = new Set<FeatureId>();
    for (let j = slot.from; j < slot.to; j += 1) {
      const original = (bundle.recorded ?? bundle.features)[j];
      if (original === undefined) continue;
      let after = sweep.byFeature.get(original);
      if (after === undefined) {
        // 断面に出なかった錨にも、削除対象への参照の掃除は届かせる。その区間に元から存在しない集約地物は剪定しない。
        const interior = original.kind === FEATURE_KIND.Aggregate ? bundling?.interior?.(index) ?? [] : [];
        const lostLater =
          interior.some((slice) => slice.some((f) => f.id === original.id)) &&
          !interior.some((slice) => interiorSweep(slice).survivors.some((f) => f.id === original.id));
        after = targets.has(original.id) || gone.has(original.id) || lostLater ? null : scrubFeatureReferences(original, targets);
      }
      if (after === null) {
        removedIds.add(original.id);
        continue;
      }
      if (after !== original) editedIds.add(after.id);
      features.push(after);
    }
    return { features, removedIds, editedIds };
  });

  const bundleSurvivors = (bundling?.bundles ?? []).map((bundle, k) => {
    const survivors = cache.get(k)?.survivors;
    if (survivors === undefined || bundle.recorded === undefined) return survivors;
    const existing = new Set<FeatureId>(bundle.features.map((f) => f.id));
    const absent = new Set<FeatureId>(bundle.recorded.map((f) => f.id).filter((id) => !existing.has(id)));
    return scrubReferences(survivors, absent);
  });
  return { perAnchor, bundleSurvivors, keptAggregateIds };
}
