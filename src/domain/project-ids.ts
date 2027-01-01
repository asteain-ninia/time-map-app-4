// プロジェクトで使っている id を集め、それを避けて採番する。
//
// 採番は決定的で、同じ入力からは同じ id になる。

import { FEATURE_KIND } from './feature';
import { createIdGeneratorState, nextRawId } from './id-generator';
import { idToString } from './ids';
import type { DomainProject } from './persistence/serialize';

/** 採番が読むプロジェクトの一部（記録と、採番で避ける番号）。 */
export type HistoriesHolder = Pick<
  DomainProject,
  'histories' | 'snapMarks' | 'selectionRenames' | 'origins'
>;

/** プロジェクトで使っている地物・頂点・輪の id と、別のものに付けてはいけない id を集める。 */
export function collectRawIds(project: HistoriesHolder): Set<string> {
  const ids = new Set<string>();
  for (const history of project.histories) {
    ids.add(idToString(history.featureId));
    for (const entry of history.series.entries) {
      const snap = entry.anchor.snapshot;
      for (const v of snap.vertices.byId.keys()) ids.add(idToString(v));
      for (const f of snap.features) {
        ids.add(idToString(f.id));
        if (f.kind === FEATURE_KIND.Point) ids.add(idToString(f.vertexId));
        else if (f.kind === FEATURE_KIND.Line) {
          for (const vid of f.vertexIds) ids.add(idToString(vid));
        } else if (f.kind === FEATURE_KIND.Leaf) {
          for (const ring of f.shape.rings) {
            ids.add(idToString(ring.id));
            for (const vid of ring.vertexIds) ids.add(idToString(vid));
          }
        }
      }
    }
  }
  // 吸着マークが指す頂点も避ける。頂点が無くなってもマークは残るので、同じ id を別の頂点に
  // 付けると、マークがそれを指してしまう。
  for (const m of project.snapMarks ?? []) {
    ids.add(idToString(m.from));
    ids.add(idToString(m.to));
  }
  // 選択の対応が残っている間も、別の地物・角への同じ番号の再採番を防ぐ。
  for (const m of project.selectionRenames ?? []) {
    ids.add(idToString(m.ownerFeatureId));
    ids.add(idToString(m.from));
    ids.add(idToString(m.to));
  }
  // 由来の記録は、すべての年から削除した地物の番号も持ち続ける。同じ番号を別の地物に付けると、
  // それが元の地物として表示される。
  for (const o of project.origins ?? []) {
    ids.add(idToString(o.featureId));
    for (const s of o.sources) ids.add(idToString(s.id));
  }
  return ids;
}

/**
 * プロジェクトの id を避ける、決定的な採番関数（時刻は 0 で固定）。続けて呼んでも同じ id を
 * 2 度出さない。`alsoAvoid` は、`project` にもう無いが避ける id。
 */
export function deterministicMint(
  project: HistoriesHolder,
  alsoAvoid?: ReadonlySet<string>,
): (prefix: string) => string {
  const reserved = collectRawIds(project);
  if (alsoAvoid !== undefined) for (const id of alsoAvoid) reserved.add(id);
  let gen = createIdGeneratorState();
  const now = (): number => 0;
  return (prefix) => {
    const r = nextRawId(prefix, gen, now, reserved);
    gen = r.state;
    reserved.add(r.value);
    return r.value;
  };
}

/**
 * {@link deterministicMint} を、初めて採番するときに作る。すべての id を集めるので、何も書かない
 * 編集では作らない。
 */
export function lazyMint(project: HistoriesHolder, alsoAvoid?: ReadonlySet<string>): (prefix: string) => string {
  let minted: ((prefix: string) => string) | undefined;
  return (prefix) => {
    minted ??= deterministicMint(project, alsoAvoid);
    return minted(prefix);
  };
}
