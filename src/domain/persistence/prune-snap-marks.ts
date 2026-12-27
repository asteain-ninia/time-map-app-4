// B500: 保存するファイルから、もう使わない吸着の書き置き（`snap-mark.ts`）を落とす。

import { referencedVertexIds } from '../feature';
import type { VertexId } from '../ids';
import type { DomainProject } from './serialize';

/**
 * 地物が全部無くなった頂点の分だけ、吸着の書き置きを落とした記録。落とすものが無ければ `project` をそのまま返す。純粋。
 *
 * 書き置きは `from` → `to` の列としてたどって読むので、1 つずつは決めない。書き置きでつながった頂点の組のどれかを、
 * どこかの年の記録が引いていれば、その組の書き置きは全部残す。どの年の記録も引かない頂点は、存続期間を延ばしても
 * 引かれるようにならないので、組の全部がそうなら読まれることは無い。
 *
 * 編集中の記録には使わない。落とした番号は採番で避けなくなり、元に戻すで戻る記録の番号と重なりうる。
 */
export function pruneOrphanSnapMarks(project: DomainProject): DomainProject {
  const marks = project.snapMarks;
  if (marks === undefined || marks.length === 0) return project;

  const neighbors = new Map<VertexId, VertexId[]>();
  const connect = (a: VertexId, b: VertexId): void => {
    const list = neighbors.get(a);
    if (list === undefined) neighbors.set(a, [b]);
    else list.push(b);
  };
  for (const { from, to } of marks) {
    connect(from, to);
    connect(to, from);
  }

  // 使う頂点から、書き置きでつながった頂点へ広げる。
  const used = new Set<VertexId>();
  const reached: VertexId[] = [];
  const use = (id: VertexId): void => {
    if (used.has(id) || !neighbors.has(id)) return;
    used.add(id);
    reached.push(id);
  };
  for (const history of project.histories) {
    for (const { anchor } of history.series.entries) {
      for (const id of anchor.snapshot.vertices.byId.keys()) use(id);
      for (const feature of anchor.snapshot.features) for (const id of referencedVertexIds(feature)) use(id);
    }
  }
  for (const { from, to } of project.selectionRenames ?? []) {
    use(from);
    use(to);
  }
  for (let id = reached.pop(); id !== undefined; id = reached.pop()) {
    for (const next of neighbors.get(id) ?? []) use(next);
  }

  const kept = marks.filter((mark) => used.has(mark.from));
  return kept.length === marks.length ? project : { ...project, snapMarks: kept };
}
