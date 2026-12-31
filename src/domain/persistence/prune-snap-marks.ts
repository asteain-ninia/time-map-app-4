// 保存するファイルから、もう使わない吸着の記録（`snap-mark.ts`）を落とす。

import { referencedVertexIds } from '../feature';
import type { VertexId } from '../ids';
import type { DomainProject } from './serialize';

/**
 * 使わなくなった吸着の記録を落としたプロジェクト。落とすものが無ければ `project` をそのまま
 * 返す。
 *
 * 吸着の記録は `from` → `to` とたどって読むので、つながった頂点の組ごとに決める。
 * 組の頂点のどれかを、どこかの年の記録が使っていれば、全部残す。
 *
 * 編集の途中では使わない。落とした頂点の id が採番で避けられなくなり、元に戻したときの記録の
 * id と重なることがある。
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
