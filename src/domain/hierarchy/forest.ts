// 上位領域と下位領域の関係の索引。輪になった記録でも、たどる処理は必ず終わる。

import type { Feature } from '../feature';
import type { FeatureId } from '../ids';
import type { HistoriesHolder } from '../project-ids';

import { effectiveParentId } from './effective-parent';

/** ある年の地物の集合を、上位・下位の両方向から参照できるようにした索引。 */
export interface Forest {
  readonly byId: ReadonlyMap<FeatureId, Feature>;
  readonly childrenOf: ReadonlyMap<FeatureId, readonly FeatureId[]>;
  /** 最上位の地物。 */
  readonly rootIds: readonly FeatureId[];
  readonly orderedIds: readonly FeatureId[];
}

/**
 * 地物の集まりから索引を作る。その年に存在しない上位領域を指すものは、最上位とする
 * （{@link effectiveParentId}）。
 */
export function buildForest(features: readonly Feature[]): Forest {
  const byId = new Map<FeatureId, Feature>();
  const orderedIds: FeatureId[] = [];
  for (const f of features) {
    // 同じ id が 2 つあれば後のものを使い、並びには 1 回だけ入れる。2 回入れると、下位領域として
    // 2 回数えてしまう。重複そのものは `checkDuplicateIds` が見つける。
    if (!byId.has(f.id)) orderedIds.push(f.id);
    byId.set(f.id, f);
  }

  const childrenOf = new Map<FeatureId, FeatureId[]>();
  const rootIds: FeatureId[] = [];
  for (const id of orderedIds) {
    const f = byId.get(id);
    if (f === undefined) continue;
    const parentId = effectiveParentId(f, byId);
    if (parentId !== undefined) {
      const bucket = childrenOf.get(parentId);
      if (bucket === undefined) {
        childrenOf.set(parentId, [id]);
      } else {
        bucket.push(id);
      }
    } else {
      rootIds.push(id);
    }
  }

  return { byId, childrenOf, rootIds, orderedIds };
}

/** 直接の下位領域。 */
export function directChildIds(forest: Forest, id: FeatureId): readonly FeatureId[] {
  return forest.childrenOf.get(id) ?? [];
}

/** 下位領域を持つか。`kind` には依らない。 */
export function hasChildren(forest: Forest, id: FeatureId): boolean {
  return directChildIds(forest, id).length > 0;
}

/** 最上位までたどった結果。所属が輪になっていれば `cyclic` が真で、輪の中の id を持つ。 */
export type ParentWalk =
  | { readonly cyclic: false; readonly chain: readonly FeatureId[]; readonly rootId: FeatureId }
  | { readonly cyclic: true; readonly cycle: readonly FeatureId[] };

/** `startId` から最上位までたどる。`chain` は `startId` から始まる順で、最上位も含む。 */
export function walkToRoot(forest: Forest, startId: FeatureId): ParentWalk {
  const visited = new Set<FeatureId>();
  const chain: FeatureId[] = [];
  let current: FeatureId | undefined = startId;

  while (current !== undefined) {
    if (visited.has(current)) {
      const from = chain.indexOf(current);
      const cycle = from >= 0 ? chain.slice(from) : [current];
      return { cyclic: true, cycle };
    }
    visited.add(current);
    chain.push(current);

    const f: Feature | undefined = forest.byId.get(current);
    const parentId: FeatureId | undefined = f === undefined ? undefined : effectiveParentId(f, forest.byId);
    if (parentId === undefined) {
      return { cyclic: false, chain, rootId: current };
    }
    current = parentId;
  }

  // ここには来ない。型を満たすために書く。
  return { cyclic: false, chain: [startId], rootId: startId };
}

/** すべての下位領域（自分は含まない）。並びは、いつも同じになる。 */
export function descendantIds(forest: Forest, id: FeatureId): FeatureId[] {
  const out: FeatureId[] = [];
  const visited = new Set<FeatureId>([id]);
  const stack: FeatureId[] = [...directChildIds(forest, id)];
  stack.reverse();

  while (stack.length > 0) {
    const next = stack.pop();
    if (next === undefined) continue;
    if (visited.has(next)) continue;
    visited.add(next);
    out.push(next);
    const kids = directChildIds(forest, next);
    for (let i = kids.length - 1; i >= 0; i -= 1) {
      const k = kids[i];
      if (k !== undefined && !visited.has(k)) stack.push(k);
    }
  }
  return out;
}

/**
 * どこかの年に `targetId` の子孫として記録されている地物の id。候補の年を拾うためのもので、
 * その年に子孫かどうかは、呼ぶ側が年ごとに確かめる。
 */
export function descendantIdsEver(project: HistoriesHolder, targetId: FeatureId): ReadonlySet<FeatureId> {
  const out = new Set<FeatureId>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const history of project.histories) {
      for (const entry of history.series.entries) {
        for (const f of entry.anchor.snapshot.features) {
          if (f.id === targetId || out.has(f.id) || f.parentId === undefined) continue;
          if (f.parentId === targetId || out.has(f.parentId)) {
            out.add(f.id);
            grew = true;
          }
        }
      }
    }
  }
  return out;
}

/** `id` の下の、下位領域を持たない地物の全部（末端まで。`id` 自身は含まない）。 */
export function leafDescendantIds(forest: Forest, id: FeatureId): FeatureId[] {
  return descendantIds(forest, id).filter((d) => !hasChildren(forest, d));
}
