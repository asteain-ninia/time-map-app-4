// どの年にも無くなった地物と、それを指す所属を扱う。読み込みの
// 検査（`persistence/consistency.ts`）と確定の両方が使う。

import { createAnchorSnapshot } from '../anchor';
import { withEntrySnapshot, type AnchorEntry } from '../anchor-series';
import { withVanishedParentDetached, type Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { FeatureHistory } from '../persistence/serialize';
import type { Calendar } from '../time/calendar';

import { cutDormantDirectDomainRecords } from './direct-domain-records';

/** どれかの歴史の錨に載っている地物の id。ここに無い上位領域を指す所属は、壊れている。 */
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
 * 消えた地物 `removed` を指す所属を、1 つの地物から外す。直轄領なら、
 * 印も外す（{@link withVanishedParentDetached}）。変わらなければ、同じ参照を返す。
 */
export function scrubFeatureReferences(feature: Feature, removed: ReadonlySet<FeatureId>): Feature {
  return feature.parentId !== undefined && removed.has(feature.parentId) ? withVanishedParentDetached(feature) : feature;
}

/** 消えた地物を指す所属を、残る地物から外す（{@link scrubFeatureReferences}）。 */
export function scrubReferences(
  features: readonly Feature[],
  removed: ReadonlySet<FeatureId>,
): Feature[] {
  return features.map((f) => scrubFeatureReferences(f, removed));
}

/** 入れ替わったか無くなった系列に載っていて、入れ替わった後の系列には載っていない地物。 */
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
 * 確定の前 `before` にはどこかの年にあり、後 `after` にはどの年にも無い地物を指す所属を、
 * `after` の全部の記録から外す。指していた記録は最上位になり、直轄領は印も外れてふつうの
 * 面になる。存在しなかった年の直轄領の記録は、面が現れないように先に切る
 * （{@link cutDormantDirectDomainRecords}）。
 *
 * 上位領域がその年に存在しないだけなら外さない。読む側が最上位と読む。どの年からも消えると、
 * 読み込みの検査で壊れた参照になり、保存も止まる。
 *
 * 地物が全部の年から消えることのある確定は、どれも最後にこれを通す。比べるのは入れ替わった
 * 系列だけなので、何も消えない確定では、全部の記録を調べない。変わらなければ `after` をそのまま
 * 返す。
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
 * どの歴史の錨にも載っていない上位領域（`alive` に無いもの）を指す記録を、すべての系列から、系列・
 * 歴史の錨・地物の順に取り出す。同じ組もすべて返すので、重複は呼び出し側が除く。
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
