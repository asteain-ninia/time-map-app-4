// どの年の錨にも居ない地物と、その地物への参照（上位領域としての所属と、集約地物の下位領域の一覧の載り）を扱う純関数。
// 確定の後の掃除は {@link scrubReferencesToVanished}。
//
// 読み込みの検査（`persistence/consistency.ts`）と、確定の側（存続期間の編集 `interval-edit.ts` など）の両方から引く。

import { createAnchorSnapshot } from '../anchor';
import { withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { FEATURE_KIND, withAggregateChildIds, withVanishedParentDetached, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { cutDormantDirectDomainRecords } from './direct-domain-records';

/**
 * 全部の系列の全部の錨のどこかに載っている地物の id。「どの年にも存在しない上位領域」（本当に壊れた参照）は
 * この集合で見る（読み込みの検査と保存の前の検査が同じ 1 本を使う）。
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
 * 消えた地物 `removed` への参照を、1 つの地物から両方向とも外す（教訓 5.21）。消えた地物を指す親を外し（直轄領なら
 * 直轄領の印も外す。B349。{@link withVanishedParentDetached}）、集約地物の下位領域の一覧からも消えた地物を外す。
 * 変わらなければ同じ参照を返す。全部の年からの削除の掃除（`deletion/sweep.ts`）と {@link scrubReferences} が通る
 * 1 本（教訓 §5.44）。純粋。
 */
export function scrubFeatureReferences(feature: Feature, removed: ReadonlySet<FeatureId>): Feature {
  let next = feature;
  if (next.parentId !== undefined && removed.has(next.parentId)) {
    next = withVanishedParentDetached(next);
  }
  if (next.kind === FEATURE_KIND.Aggregate) {
    const kept = next.childIds.filter((cid) => !removed.has(cid));
    if (kept.length !== next.childIds.length) {
      next = withAggregateChildIds(next, kept);
    }
  }
  return next;
}

/** 消えた地物への参照を、残る地物から両方向とも外す（{@link scrubFeatureReferences}）。純粋。 */
export function scrubReferences(
  features: readonly Feature[],
  removed: ReadonlySet<FeatureId>,
): Feature[] {
  return features.map((f) => scrubFeatureReferences(f, removed));
}

/** 入れ替わった（または無くなった）系列に載っていて、入れ替わった後の系列には載っていない地物。 */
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
 * `after` の全部の記録から外す（{@link scrubReferences}）。その地物を指す所属は外れ（その記録は最上位になる）、
 * 集約地物の下位領域の一覧からも外れる。消えた地物の直轄領は、印も外れてふつうの面になる（B349）。その地物が集約地物で
 * なかった年の直轄領の記録は、存在しなかった年に面が現れないように、先に切る（{@link cutDormantDirectDomainRecords}）。
 *
 * 上位領域がその年に存在しないだけなら、記録は上位領域を指したまま残り、読む側がその年は最上位と読む（B191。
 * 所有者の答え 2026-12-10「読む側で最上位と読む。錨は増やさない」）。その上位領域が後の確定で **どの年からも**
 * 消えると、残った記録は壊れた参照（読み込みの検査の dangling-parent。保存も止まる）になるので、ここで外す。
 *
 * 地物がどの年からも消えうる確定が最後に通す: 所属変更・結合（空になった上位領域を切る処理）、重なりの解決
 * （全域を失った面と空になった上位領域を切る処理。修復の差し引きも同じ道）、存続期間の編集の
 * 連鎖、形を無くした地物の後始末、全部の年からの削除（`deletion/bundle.ts`。削除の掃除が上位領域の存在しない年まで
 * 参照を外すのは削除の対象だけで、連鎖で消える集約地物はその集約地物が居る時刻の中でしか外れないため）。消えた地物が無い・外す参照が無ければ `after` をそのまま返す（同じ参照）。比べるのは入れ替わった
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
 * どの年の錨にも居ない上位領域（`alive` に無い親）を指す記録を、全部の系列の全部の錨から、歴史・錨・地物の順に
 * 拾う（読み込みの検査の dangling-parent）。同じ組が何度載っても全部返すので、重複の落とし方は呼び手が決める
 * （保存の前の確認は組ごとに 1 件、修復は外す地物の id を並べるだけ）。純粋。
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
