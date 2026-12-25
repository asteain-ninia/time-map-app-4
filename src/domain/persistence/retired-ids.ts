// 記録から無くなった地物の番号の覚え（`DomainProject.retiredFeatureIds`。B640）。
//
// 作業リスト（`ui/discovery/bundle.ts`）は、全部の年から削除した地物の番号も持ち続ける（並びと通し番号を動かさないため）。
// 採番は記録にある番号だけを避けるので、無くなった番号を覚えておかないと、後から作った無関係な地物に同じ番号が付き、
// 作業リストの一員として出る。番号が無くなる道は、確定・取り消し・やり直し（{@link withRetiredFeatureIds}）と、作業リストの
// あるファイルを開くとき（{@link retireAbsentFeatureIds}）。採番の側は `collectRawIds` が読んで避ける。
//
// 覚えは記録と一緒に渡るので、採番は今までどおり、渡された記録だけで決まる。純粋。

import type { FeatureId } from '../ids';
import type { DomainProject, FeatureHistory } from './serialize';

function forEachFeatureId(history: FeatureHistory, visit: (id: FeatureId) => void): void {
  visit(history.featureId);
  for (const entry of history.series.entries) for (const f of entry.anchor.snapshot.features) visit(f.id);
}

/** `ids` のうち `project` のどの年にも居ない地物の番号を、無くなった番号に足す。足すものが無ければ `project` を返す。 */
export function retireAbsentFeatureIds(project: DomainProject, ids: Iterable<FeatureId>): DomainProject {
  const absent = new Set(ids);
  for (const id of project.retiredFeatureIds ?? []) absent.delete(id);
  for (const history of project.histories) {
    if (absent.size === 0) return project;
    forEachFeatureId(history, (id) => absent.delete(id));
  }
  return absent.size === 0 ? project : { ...project, retiredFeatureIds: [...(project.retiredFeatureIds ?? []), ...absent] };
}

/**
 * 確定・取り消し・やり直しで `before` から `after` へ移った記録に、それまでに無くなった番号と、いま無くなった番号を持たせる。
 * 取り消しとやり直しは覚えの古い記録へ戻るので、前の覚えも引き継ぐ。
 */
export function withRetiredFeatureIds(before: DomainProject, after: DomainProject): DomainProject {
  const kept = new Set(after.histories);
  const gone = new Set<FeatureId>(before.retiredFeatureIds);
  for (const history of before.histories) if (!kept.has(history)) forEachFeatureId(history, (id) => gone.add(id));
  return retireAbsentFeatureIds(after, gone);
}
