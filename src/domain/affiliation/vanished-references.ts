// どの年の錨にも居ない地物と、その地物への参照（上位領域としての所属）を扱う純関数。
// 確定の後の掃除は {@link scrubReferencesToVanished}。
//
// 読み込みの検査（`persistence/consistency.ts`）と、確定の側（存続期間の編集 `interval-edit.ts` など）の両方から引く。

import { createAnchorSnapshot } from '../anchor';
import { withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { withVanishedParentDetached, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { cutDormantDirectDomainRecords } from './direct-domain-records';

/**
 * すべての系列のすべての歴史の錨のいずれかに含まれる地物の id。「どの年にも存在しない上位領域」（本当に
 * 壊れた参照）はこの集合で判定する（読み込み時の検査と保存前の検査で同じ関数を使う）。
 */
export function featureIdsInAnyAnchor(histories: readonly FeatureHistory[]): ReadonlySet<FeatureId> {
  const ids = new Set<FeatureId>();
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) ids.add(f.id);
    }
  }
  return ids;
}

/**
 * 消えた地物 `removed` を指す所属を、1 つの地物から外す（教訓 5.21）。直轄領なら
 * 直轄領の印も外す（B349。{@link withVanishedParentDetached}）。
 * 変わらなければ同じ参照を返す。全部の年からの削除（`deletion/bundle.ts`）と {@link scrubReferences} が通る
 * 1 本（教訓 §5.44）。純粋。
 */
export function scrubFeatureReferences(feature: Feature, removed: ReadonlySet<FeatureId>): Feature {
  return feature.parentId !== undefined && removed.has(feature.parentId) ? withVanishedParentDetached(feature) : feature;
}

/** 消えた地物への参照を、残る地物から外す（{@link scrubFeatureReferences}）。純粋。 */
export function scrubReferences(
  features: readonly Feature[],
  removed: ReadonlySet<FeatureId>,
): Feature[] {
  return features.map((f) => scrubFeatureReferences(f, removed));
}

/** 入れ替わった（または無くなった）系列に含まれていて、入れ替わった後の系列には含まれていない地物。 */
function candidatesOfVanish(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
): ReadonlySet<FeatureId> {
  const kept = new Set<FeatureHistory>(after);
  const replacedBefore = before.filter((h) => !kept.has(h));
  if (replacedBefore.length === 0) return new Set();
  const existed = new Set<FeatureHistory>(before);
  const inReplacement = featureIdsInAnyAnchor(after.filter((h) => !existed.has(h)));
  const out = new Set<FeatureId>();
  for (const id of featureIdsInAnyAnchor(replacedBefore)) if (!inReplacement.has(id)) out.add(id);
  return out;
}

/**
 * 確定の前（`before`）にはどこかの年の錨に居て、確定の後（`after`）にはどの年の錨にも居ない地物への参照を、
 * `after` の全部の記録から外す（{@link scrubReferences}）。その地物を指す所属は外れる（その記録は最上位になる）。
 * 消えた地物の直轄領は、印も外れてふつうの面になる（B349）。その地物が集約地物で
 * なかった年の直轄領の記録は、存在しなかった年に面が現れないように、先に切る（{@link cutDormantDirectDomainRecords}）。
 *
 * 上位領域がその年に存在しないだけなら、記録は上位領域を指したまま残り、読む側がその年は最上位と読む（B191。
 * 所有者の答え 2026-12-10「読む側で最上位と読む。錨は増やさない」）。その上位領域が後の確定で **どの年からも**
 * 消えると、残った記録は壊れた参照（読み込みの検査の dangling-parent。保存も止まる）になるので、ここで外す。
 *
 * 地物がどの年からも消えうる確定が最後に通す: 所属変更・結合（空になった上位領域を切る処理）、重なりの解決
 * （全域を失った面と空になった上位領域を切る処理。修復の差し引きも同じ道）、存続期間の編集の
 * 連鎖、形を無くした地物の後始末、全部の年からの削除（`deletion/bundle.ts`。削除の対象と一緒に、記録ごと消える
 * 上位領域への参照）。消えた地物が無い・外す参照が無ければ `after` をそのまま返す（同じ参照）。比べるのは入れ替わった
 * 系列だけなので、何も消えない確定では全部の記録を歩かない。純粋。
 */
export function scrubReferencesToVanished(
  before: readonly FeatureHistory[],
  after: readonly FeatureHistory[],
  calendar: Calendar,
): readonly FeatureHistory[] {
  if (before === after) return after;
  const candidates = candidatesOfVanish(before, after);
  if (candidates.size === 0) return after;
  const alive = featureIdsInAnyAnchor(after);
  const vanished = new Set<FeatureId>([...candidates].filter((id) => !alive.has(id)));
  if (vanished.size === 0) return after;
  let current = after;
  for (const id of vanished) current = cutDormantDirectDomainRecords(before, current, id, calendar);
  let changedAny = false;
  const out = current.map((h) => {
    let changed = false;
    const entries = h.series.entries.map((e): AnchorEntry => {
      const written = e.anchor.snapshot.features;
      const features = scrubReferences(written, vanished);
      if (features.every((f, i) => f === written[i])) return e;
      changed = true;
      return withEntrySnapshot(e, createAnchorSnapshot(features, e.anchor.snapshot.vertices));
    });
    if (!changed) return h;
    changedAny = true;
    return { featureId: h.featureId, series: { entries } };
  });
  return changedAny ? out : current;
}

/**
 * どの年の歴史の錨にも含まれない上位領域（`alive` に無い親）を参照する記録を、すべての系列のすべての錨から、
 * 歴史・錨・地物の順に抽出する（読み込み時の検査の dangling-parent）。同じ組が何度含まれていてもすべて
 * 返すため、重複の除去方法は呼び出し元で決める（保存前の確認は組ごとに 1 件、修復は外す地物の id を
 * 並べるだけ）。純粋関数。
 */
export function recordsWithVanishedParent(
  histories: readonly FeatureHistory[],
  alive: ReadonlySet<FeatureId>,
): { readonly featureId: FeatureId; readonly parentId: FeatureId }[] {
  const out: { featureId: FeatureId; parentId: FeatureId }[] = [];
  for (const h of histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) {
        if (f.parentId !== undefined && !alive.has(f.parentId)) out.push({ featureId: f.id, parentId: f.parentId });
      }
    }
  }
  return out;
}
