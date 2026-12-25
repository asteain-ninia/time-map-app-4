// 記録から無くなった地物の番号の覚え（`DomainProject.retiredFeatureIds`。B640）。
//
// 作業リスト（`ui/discovery/bundle.ts`）は、全部の年から削除した地物の番号も持ち続ける（並びと通し番号を動かさないため）。
// 採番は記録にある番号だけを避けるので、作業リストにだけ残った番号を覚えておかないと、後から作った無関係な地物に同じ番号が
// 付き、作業リストの一員として出る。確定・取り消し・やり直しの後と、作業リストのあるファイルを開いたときに求め直し、
// 採番の側は `collectRawIds` が読んで避ける。
//
// 覚えは記録と一緒に渡るので、採番は今までどおり、渡された記録だけで決まる。純粋。

import { sameStringList, type FeatureId } from '../ids';
import type { DomainProject } from './serialize';

/**
 * `held`（作業リストが持つ番号）のうち、どの年にも居ない地物の番号を覚えに持つ `project` を返す。覚えが変わらなければ
 * `project` をそのまま返す（取り消しで戻った記録が、元の記録と同じ物のままになる）。
 */
export function withRetiredFeatureIds(project: DomainProject, held: Iterable<FeatureId>): DomainProject {
  const absent = new Set(held);
  for (const history of project.histories) {
    if (absent.size === 0) break;
    absent.delete(history.featureId);
    for (const entry of history.series.entries) for (const f of entry.anchor.snapshot.features) absent.delete(f.id);
  }
  const { retiredFeatureIds = [], ...records } = project;
  if (sameStringList(retiredFeatureIds, [...absent])) return project;
  return absent.size === 0 ? records : { ...project, retiredFeatureIds: [...absent] };
}
