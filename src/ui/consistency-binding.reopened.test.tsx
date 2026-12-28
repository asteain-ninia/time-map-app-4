// 編集を続けている記録と、保存して開き直した記録は、中身が同じでも頂点と地物の物が違う（B639）。続けている記録では、動いて
// いない頂点は歴史の錨をまたいで同じ物を引き、開き直すと歴史の錨ごとに別の物になる。どちらでも、同じ編集の重なりの検査が
// 同じ歴上点を挙げ、同じ解決が同じ記録を書くことを固定する。
//
//   npx vitest run src/ui/consistency-binding.reopened.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { PROCESS_STATUS, createEditProposal, type Conflict } from '../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { asRingId, asVertexId } from '../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import { manifestToProject, serialize, type FeatureHistory } from '../domain/persistence/serialize';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { applyToEnd } from '../test-support/apply-to-end';
import { createLiveAddBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';

const T = timePointYear(1000);
type Tile = ReturnType<typeof leafTile>;

const history = (id: string, tiles: readonly (readonly [year: number, tile: Tile])[]): FeatureHistory => ({
  featureId: fid(id),
  series: {
    entries: tiles.map(([year, t]) =>
      createAnchorEntry(anchorOf(`${id}-${String(year)}`, [t.feature], t.vertices), timePointYear(year), null),
    ),
  },
});
const root = (histories: readonly FeatureHistory[]): DomainRoot => ({ histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS });
const reopened = (state: DomainRoot): DomainRoot => manifestToProject(serialize(state));
const withCorner = (t: Tile, index: number, lon: number, lat: number): Tile => ({
  feature: t.feature,
  vertices: t.vertices.map((v, i) => (i === index ? createVertex(v.id, { lon, lat }) : v)),
});

/** 面 A（0〜10）と、右の辺を共有する面 B。B の右上の角だけが 1100 年と 1200 年に動く。 */
function neighbours(): { readonly a: Tile; readonly b: readonly Tile[] } {
  const a = leafTile('A', 0, 0, 10, 10);
  const b = leafTile('B', 10, 0, 10, 10, undefined, [a]);
  return { a, b: [b, withCorner(b, 2, 20, 11), withCorner(b, 2, 20, 12)] };
}

function ports(state: DomainRoot) {
  let n = 0;
  const next = (): string => String((n += 1));
  return { getRoot: () => state, nextVertexId: () => asVertexId(`nv-${next()}`), nextRingId: () => asRingId(`nr-${next()}`) };
}

/** A の右下に重なり、B には辺で接するだけの面 N を 1000 年に追加し、N を優先して解く。 */
function addOver(state: DomainRoot): { readonly conflicts: readonly Conflict[]; readonly saved: unknown } {
  const n = leafTile('N', 8, -2, 2, 4);
  const binding = createLiveAddBinding(ports(state));
  const proposal = createEditProposal(fid('N'), T, { feature: n.feature, vertices: n.vertices, sharedCandidateIds: new Map() });
  const pending = binding.startProcess(proposal);
  if (pending.status !== PROCESS_STATUS.ConflictsPending) throw new Error(pending.status);
  const done = applyToEnd(binding, proposal)(
    pending.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: fid('N'), adjustFeatureId: fid('A') })),
  );
  if (done.status !== PROCESS_STATUS.Committed) throw new Error(done.status);
  return { conflicts: pending.conflicts, saved: serialize(done.state) };
}

describe('B639 — 開き直した記録でも、同じ編集の重なりの検査と解決が同じ結果になる', () => {
  it('隣の面の歴史の錨が変わるだけの年を、A の形が変わった年と読まない', () => {
    const { a, b } = neighbours();
    const state = root([history('A', [[1000, a]]), history('B', [[1000, b[0]!], [1100, b[1]!], [1200, b[2]!]])]);
    const kept = addOver(state);
    const opened = addOver(reopened(state));
    expect(kept.conflicts.map((c) => c.slices)).toEqual([[T]]);
    expect(opened.conflicts).toEqual(kept.conflicts);
    expect(opened.saved).toEqual(kept.saved);
  });

  it('A 自身の歴史の錨が、同じ形のまま分かれているときも同じ', () => {
    const { a, b } = neighbours();
    const state = root([history('A', [[1000, a], [1100, a]]), history('B', [[1000, b[0]!], [1100, b[1]!]])]);
    const kept = addOver(state);
    const opened = addOver(reopened(state));
    expect(kept.conflicts.map((c) => c.slices)).toEqual([[T]]);
    expect(opened.conflicts).toEqual(kept.conflicts);
    expect(opened.saved).toEqual(kept.saved);
  });

  it('A の角が本当に動く年は、どちらの記録でも調べる', () => {
    const { a, b } = neighbours();
    const moved = withCorner(a, 0, 0.5, 0);
    const state = root([history('A', [[1000, a], [1100, moved]]), history('B', [[1000, b[0]!]])]);
    const kept = addOver(state);
    const opened = addOver(reopened(state));
    expect(kept.conflicts.map((c) => c.slices)).toEqual([[T, timePointYear(1100)]]);
    expect(opened.conflicts).toEqual(kept.conflicts);
    expect(opened.saved).toEqual(kept.saved);
  });
});
