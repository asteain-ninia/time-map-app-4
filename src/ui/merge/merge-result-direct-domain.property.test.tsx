// 性質テスト: 集約地物を含む合体（結合）の結果地物の直轄領（`domain/merge/result-direct-domain.ts`）。世界の作りは
// `fixtures-merge-direct-domain.ts` の先頭。無作為な年に、国 A と国 B（ときどき隣の末端地物 N も）を画面と同じ束ねで合体する。
//
// 確かめる性質（どの時点でも）:
// 1. 結果地物の直轄領は 1 つ以下で、その土地は、続いている主体（合体した年に集約地物だったもの）の自分の土地を合わせたもの。
// 2. 州は、形（座標）も中身も変わらず、主体が居なくなる間だけ結果地物の下に居る。
// 3. 合体の前に同じ番号の角を引いていた 2 つの土地は、合体の後も同じ番号を引く。
// 4. 合体した年より古い年と、結ばない地物の土地は変わらない。
// 5. 直轄領に、前と中身の同じ歴史の錨ができない。データ整合性チェックが新しく何も言わない。元に戻すと元の記録になる。
// 6. 結合のダイアログの予告が、確定した記録に起きたこと（直轄領の形の変化・主体の終わり・結果地物の終わり・主体の戻り）と、
//    ちょうど同じ年・同じ主体を言う。
//
//   npx vitest run src/ui/merge/merge-result-direct-domain.property.test.tsx

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { PROCESS_STATUS } from '../../domain/consistency/index';
import { featureDisplayName, isDirectDomainLeaf, type Feature, type LeafFeature } from '../../domain/feature';
import { alignMultiPolygon, referenceLonForMultiPolygon } from '../../domain/geo/index';
import { existingSliceAt, sliceVertexStore } from '../../domain/hierarchy/existence';
import { resolveLeafShape } from '../../domain/hierarchy/resolve-shape';
import { recordedLaterEvents } from '../../domain/merge/fixtures-later-events';
import { shapeKey } from '../../domain/merge/result-series';
import type { DomainProject } from '../../domain/persistence/index';
import { effectiveStateAt } from '../../domain/promotion/materialize-over-time';
import { periodicUnion } from '../../domain/promotion/periodic-union';
import { netLonLatArea, sameLandAcrossSeam } from '../../domain/promotion/subtract-across-seam';
import type { VertexStore } from '../../domain/vertex';
import { fid } from '../../domain/deletion/fixtures';
import { directDomainWorld, TILE_AREA } from './fixtures-merge-direct-domain';
import { calendar, problems, timeOf, tryMerge } from './fixtures-merge-result-series';
import { mergeLaterNotice } from './merge-later-anchors-notice';
import { MERGE_OPTIONS_STRINGS } from './strings';

const RESULT = 'RES1';
const seen = { merged: 0, united: 0, leafYears: 0, kept: 0, returned: 0, refused: 0 };
const told = { changedRebuilt: 0, changedKept: 0, asLeaf: 0, ended: 0, end: 0, returns: 0 };

interface Slice {
  readonly byId: ReadonlyMap<string, Feature>;
  readonly store: VertexStore;
}
function sliceAt(root: DomainProject, year: number): Slice {
  const slice = existingSliceAt(root.histories, timeOf(year), calendar);
  return { byId: new Map(slice.features.map((f) => [String(f.id), f])), store: sliceVertexStore(slice) };
}
/** 土地（日付変更線をまたいでも途切れない連続の経度で）。 */
function landOf(leaf: LeafFeature, { store }: Slice) {
  const land = resolveLeafShape(leaf.shape, store)!;
  return alignMultiPolygon(land, referenceLonForMultiPolygon(land));
}
/** 角の座標 → 引いている番号。 */
function cornersOf(leaf: LeafFeature, { store }: Slice): ReadonlyMap<string, string> {
  return new Map(
    leaf.shape.rings.flatMap((ring) =>
      ring.vertexIds.map((v): [string, string] => {
        const c = store.byId.get(v)!.coordinate;
        return [`${String(c.lon)},${String(c.lat)}`, String(v)];
      }),
    ),
  );
}
const outline = (leaf: LeafFeature, slice: Slice): string =>
  JSON.stringify(leaf.shape.rings.map((ring) => [ring.kind, ring.vertexIds.map((v) => slice.store.byId.get(v)!.coordinate)]));

function check(seed: number): void {
  const world = directDomainWorld(seed);
  if (world === undefined) return;
  const { root, at, targets, phaseAt, runEnd } = world;
  const known = problems(root);
  const result = tryMerge(root, at, targets);
  if (result.status !== PROCESS_STATUS.Committed) {
    // 断るのは、合わせた形を作れない年があるときだけ。
    expect(result.status === PROCESS_STATUS.Rejected && result.message).toContain('合わせた形を作成できない');
    seen.refused += 1;
    return;
  }
  seen.merged += 1;
  const after = result.state;
  const ending = (['A', 'B'] as const).filter((c) => phaseAt(c, at).kind === 'aggregate');

  for (const year of world.years) {
    const pre = sliceAt(root, year);
    const post = sliceAt(after, year);
    if (year < at) {
      expect([...post.byId.values()]).toEqual([...pre.byId.values()]);
      continue;
    }
    // 1. 直轄領。
    const running = ending.filter((c) => year < runEnd(c));
    const expected = running.map((c) => ({ c, phase: phaseAt(c, year) })).filter(({ phase }) => phase.own.length > 0);
    const directDomains = [...post.byId.values()].filter((f) => isDirectDomainLeaf(f) && String(f.parentId) === RESULT);
    expect(directDomains).toHaveLength(expected.length > 0 ? 1 : 0);
    const heir = new Map<string, string>();
    const [merged] = directDomains as LeafFeature[];
    if (merged !== undefined) {
      const sources = expected.map(({ c, phase }) => pre.byId.get(phase.kind === 'leaf' ? c : phase.directDomainId) as LeafFeature);
      for (const source of sources) heir.set(String(source.id), String(merged.id));
      const land = landOf(merged, post);
      expect(netLonLatArea(land)).toBeCloseTo(TILE_AREA * expected.reduce((n, { phase }) => n + phase.own.length, 0), 6);
      const union = periodicUnion(sources.map((s) => landOf(s, pre)), [], 'record');
      expect(union.kind === 'ok' && sameLandAcrossSeam(land, union.area)).toBe(true);
      if (sources.length > 1) seen.united += 1;
      if (expected.some(({ phase }) => phase.kind === 'leaf')) seen.leafYears += 1;
      if (sources.length === 1 && merged.id === sources[0]!.id) seen.kept += 1;
    }
    // 2・4. ほかの土地。
    for (const [id, was] of pre.byId) {
      if (was.kind !== 'leaf' || heir.has(id)) continue;
      const parent = was.parentId === undefined ? undefined : String(was.parentId);
      const now = post.byId.get(id) as LeafFeature;
      expect(outline(now, post)).toBe(outline(was, pre));
      const moves = running.some((c) => c === parent) || (id === 'N' && targets.includes('N')) || (id === 'B' && !ending.includes('B') && year < runEnd('B'));
      const parentNow = now.parentId === undefined ? undefined : String(now.parentId);
      expect(parentNow).toBe(moves ? RESULT : parent);
      expect({ ...now, shape: null, parentId: null }).toEqual({ ...was, shape: null, parentId: null });
      if (parent !== undefined && !moves) seen.returned += 1;
    }
    // 3. 共有頂点。
    const lands = [...pre.byId.values()].filter((f): f is LeafFeature => f.kind === 'leaf');
    const corners = lands.map((l) => ({
      before: cornersOf(l, pre),
      after: cornersOf(post.byId.get(heir.get(String(l.id)) ?? String(l.id)) as LeafFeature, post),
    }));
    corners.forEach((x, i) => {
      for (const y of corners.slice(i + 1)) {
        for (const [point, vertex] of x.before) {
          if (y.before.get(point) !== vertex) continue;
          const [now, other] = [x.after.get(point), y.after.get(point)];
          if (now !== undefined && other !== undefined) expect(now).toBe(other);
        }
      }
    });
  }

  // 5. 余分な歴史の錨・検査・元に戻す。
  // （番号がそのまま続いただけの直轄領は、前からある記録なので見ない。）
  const before = new Set(root.histories.map((h) => h.featureId));
  for (const { featureId, series } of after.histories) {
    if (before.has(featureId) || String(featureId) === RESULT) continue;
    const contents = series.entries.map(({ anchor }) => {
      const own = anchor.snapshot.features[0] as LeafFeature;
      return JSON.stringify([{ ...own, shape: null }, shapeKey(own.shape, anchor.snapshot.vertices)]);
    });
    series.entries.forEach((_, i) => {
      if (i > 0 && series.entries[i - 1]!.end === null) expect(contents[i]).not.toBe(contents[i - 1]);
    });
  }
  const left = [...known];
  const fresh = problems(after).filter((p) => {
    const i = left.indexOf(p);
    if (i >= 0) left.splice(i, 1);
    return i < 0;
  });
  expect(fresh).toEqual([]);
  expect(result.command.undo(after).state).toBe(root);

  // 6. 予告。
  const recorded = recordedLaterEvents(root.histories, after.histories, at, targets, ending, RESULT, calendar);
  const { features } = effectiveStateAt(root, timeOf(at), calendar);
  const nameOf = (id: string): string => featureDisplayName(features.find((f) => String(f.id) === id)!);
  const lineAt = (year: number, changes: readonly string[]): string => MERGE_OPTIONS_STRINGS.inheritedAt(`${String(year)}年`, changes);
  const childLines = (year: number, children: readonly string[]): string[] => {
    const groups = new Map<string, string[]>();
    for (const child of children) {
      const [kind, id, parent] = child.split(':') as [string, string, string | undefined];
      const key = kind + (parent === undefined ? '' : `:${parent}`);
      const group = groups.get(key);
      if (group === undefined) groups.set(key, [id]);
      else group.push(id);
    }
    const order = ['moved', 'topLevel', 'ended', 'added'];
    const actualName = (id: string): string => {
      const feature = existingSliceAt(root.histories, timeOf(year), calendar).features.find((f) => String(f.id) === id) ??
        existingSliceAt(root.histories, timeOf(year - 1), calendar).features.find((f) => String(f.id) === id);
      return feature === undefined ? nameOf(id) : featureDisplayName(feature);
    };
    return [...groups].sort(([a], [b]) => order.indexOf(a.split(':')[0]!) - order.indexOf(b.split(':')[0]!) || (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, ids]) => {
        const [kind, parent] = key.split(':');
        const names = ids.sort().slice(0, 2).map((id) => `「${actualName(id)}」`).join('') +
          (ids.length > 2 ? ` ほか ${String(ids.length - 2)} 件` : '');
        if (kind === 'moved') return `${names}が「${actualName(parent!)}」の下位領域へ移り、結合後の地物の下位領域から外れます。`;
        if (kind === 'topLevel') return `${names}が最上位の地物になり、結合後の地物の下位領域から外れます。`;
        if (kind === 'ended') return `下位領域${names}が終了します。`;
        return `${names}が結合後の地物の下位領域に加わります。`;
      });
  };
  const lines = [
    ...recorded.events.map(({ year, changed, ended, children }) =>
      lineAt(year, [
        ...changed.map((c) =>
          c.endsWith('~')
            ? MERGE_OPTIONS_STRINGS.inheritedLeafIntoDirectDomain(nameOf(c.slice(0, -1)))
            : MERGE_OPTIONS_STRINGS.inheritedDirectDomainChange(nameOf(c)),
        ),
        ...ended.map((id) => MERGE_OPTIONS_STRINGS.inheritedPartEnds(nameOf(id))),
        ...childLines(year, children),
      ]),
    ),
    ...(recorded.end === null ? [] : [lineAt(recorded.end, [MERGE_OPTIONS_STRINGS.inheritedResultEnds])]),
    ...recorded.returns.map((back) => {
      const [id, year] = back.split('@') as [string, string];
      return MERGE_OPTIONS_STRINGS.inheritedTargetReturns(nameOf(id), `${year}年`);
    }),
  ];
  expect(mergeLaterNotice(root.histories, features, targets.map(fid), timeOf(at), calendar).inheritedLines).toEqual(lines);
  const changed = recorded.events.flatMap((e) => e.changed);
  // 主体の直轄領が、番号のまま結果地物の下に続いたか。
  const kept = root.histories.some(({ featureId }) =>
    after.histories
      .find((h) => h.featureId === featureId)
      ?.series.entries.some(({ anchor }) => anchor.snapshot.features.some((f) => isDirectDomainLeaf(f) && String(f.parentId) === RESULT)),
  );
  if (changed.some((c) => !c.endsWith('~'))) told[kept ? 'changedKept' : 'changedRebuilt'] += 1;
  if (changed.some((c) => c.endsWith('~'))) told.asLeaf += 1;
  if (recorded.events.some((e) => e.ended.length > 0)) told.ended += 1;
  if (recorded.end !== null) told.end += 1;
  if (recorded.returns.length > 0) told.returns += 1;
}

describe('集約地物を含む合体（結合）の結果地物の直轄領', () => {
  // 888563885: 結果地物から外れて戻った主体が、もう一度終了する（2 回目は表示しない）。755854804: 主体の終了と同じ
  // 年に、残る主体の直轄領の形も変わる。
  it.each([888563885, 755854804])('予告が外れやすい例（種 %i）', (seed) => {
    const { merged } = seen;
    check(seed);
    expect(seen.merged).toBe(merged + 1);
  });

  it('どの年も 1 つ以下で、主体の土地を合わせた形になり、州と隣は変わらない', () => {
    fc.assert(fc.property(fc.integer({ min: 1, max: 2_000_000_000 }), check), { numRuns: Number(process.env['DD_RUNS'] ?? 120) });
    // 見たい形が、どれも実際に出ている。
    if (process.env['DD_RUNS'] !== undefined) console.log(JSON.stringify({ seen, told }));
    for (const count of [seen.merged, seen.united, seen.leafYears, seen.kept, seen.returned]) expect(count).toBeGreaterThan(10);
    for (const count of Object.values(told)) expect(count).toBeGreaterThan(0);
  });
});
