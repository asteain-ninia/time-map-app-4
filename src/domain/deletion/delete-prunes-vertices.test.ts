// 地物を消した後の錨の頂点表には、残る地物が引く頂点の体だけがある（B40）。
//
// 引かれていない体を残すと保存データが太るだけでなく、その古い写しが「同じ年に同じ頂点の座標が食い違う」と
// 読み込みの検査に言われる（隣がその頂点を動かしても、誰も引いていない写しは動かないので）。
//
//   npx vitest run src/domain/deletion/delete-prunes-vertices.test.ts

import { describe, expect, it, vi } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { createEditProposal } from '../consistency/types';
import { buildSnapshot } from '../editing/edit-flow';
import { applyEditProposal } from '../editing/apply-proposal';
import { coord, fid, territory, vid } from '../editing/fixtures';
import { createAggregateFeature, createLeafFeature, type Feature } from '../feature';
import { asAnchorId } from '../ids';
import { checkConsistency, INCONSISTENCY, type Inconsistency } from '../persistence/consistency';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import {
  PARSE_OUTCOME,
  manifestToProject,
  parseManifest,
  serialize,
  type DomainProject,
  type FeatureHistory,
} from '../persistence/index';
import { applyRepair, REPAIR_OPTION } from '../persistence/repair';
import { createShape } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { deleteFeatureFromHistories } from './bundle';

const calendar = getCalendar('gregorian');
const ATTRS = createBasicAttributes('test', 0, 9999);
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const T = timePointYear(1000);

function body(id: string, lon: number, lat: number): Vertex {
  return createVertex(vid(id), coord(lon, lat));
}

function leaf(id: string, parent: string | undefined, vertexIds: readonly string[]): Feature {
  return createLeafFeature(
    fid(id),
    ATTRS,
    COLOR,
    createShape([territory(`r-${id}`, vertexIds)]),
    parent === undefined ? {} : { parentId: fid(parent) },
  );
}

function historyOf(owner: string, features: readonly Feature[], vertices: readonly Vertex[]): FeatureHistory {
  return {
    featureId: fid(owner),
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}`), {
            features,
            vertices: createVertexStore(vertices),
          }),
          T,
          null,
        ),
      ],
    },
  };
}

/**
 * 集約地物 F の下に a・b、外に c がある。a と b は s を、a と c は x を共有する。b の表には、b が参照しない頂点 x
 * とどこからも参照されない old の体が余っている（錨の表に余りがあるファイル）。
 */
function world(): DomainProject {
  const a = leaf('a', 'F', ['s', 'x', 'a1']);
  const b = leaf('b', 'F', ['s', 'b1', 'b2']);
  const c = leaf('c', undefined, ['x', 'c1', 'c2']);
  const f = createAggregateFeature(fid('F'), ATTRS, COLOR);
  return {
    histories: [
      historyOf('F', [f], []),
      historyOf('a', [a], [body('s', 0, 0), body('x', 0, 10), body('a1', -10, 5)]),
      historyOf('b', [b], [body('s', 0, 0), body('b1', 10, 0), body('b2', 10, -10), body('x', 0, 10), body('old', 40, 40)]),
      historyOf('c', [c], [body('x', 0, 10), body('c1', 10, 20), body('c2', 0, 20)]),
    ],
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function bodiesOf(p: DomainProject, owner: string): readonly string[] {
  const h = p.histories.find((x) => x.featureId === fid(owner))!;
  const r = resolveAt(h.series, T, calendar);
  if (r.kind !== 'present') throw new Error('居ない');
  return [...r.entry.anchor.snapshot.vertices.byId.keys()].map(String).sort();
}

function reopen(p: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(p))) as unknown);
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  return manifestToProject(parsed.manifest);
}

describe('地物を消した後の錨の表に、引かれない頂点の体を残さない（B40）', () => {
  it('消した地物の歴史は無くなり、残る地物の錨の表は、その地物が引く頂点だけになる', () => {
    const before = world();
    expect(bodiesOf(before, 'b')).toEqual(['b1', 'b2', 'old', 's', 'x']);
    const done = deleteFeatureFromHistories(before.histories, fid('a'), calendar);
    expect(done).not.toBeNull();
    const after: DomainProject = { ...before, histories: done!.histories };
    expect(after.histories.map((h) => h.featureId)).toEqual(['F', 'b', 'c'].map(fid));
    // a と共有していた s は、b が引くので残る。
    expect(bodiesOf(after, 'b')).toEqual(['b1', 'b2', 's']);
    // c の錨は c が引く頂点をそのまま持つ。
    expect(bodiesOf(after, 'c')).toEqual(['c1', 'c2', 'x']);
  });

  it('消したあと隣が共有していた頂点を動かしても、保存して開き直して検査が何も言わない', () => {
    const before = world();
    const done = deleteFeatureFromHistories(before.histories, fid('a'), calendar)!;
    const deleted: DomainProject = { ...before, histories: done.histories };

    const c = leaf('c', undefined, ['x', 'c1', 'c2']);
    const moved = applyEditProposal(
      deleted,
      createEditProposal(
        fid('c'),
        T,
        buildSnapshot({ feature: c, vertices: [body('x', 3, 13), body('c1', 10, 20), body('c2', 0, 20)] }),
      ),
      calendar,
    );

    expect(checkConsistency(reopen(moved), calendar).inconsistencies).toEqual([]);
  });

  it('修復の「読み込みから除外」でも、除外した地物の歴史は無くなり、残る地物の錨は変わらない', () => {
    const before = world();
    const inc: Inconsistency = {
      kind: INCONSISTENCY.RingHierarchyInvalid,
      featureIds: [fid('a')],
      featureNames: [],
    };
    const after = applyRepair(before, inc, REPAIR_OPTION.DropRingHierarchyFeature, calendar);
    expect(after.histories.map((h) => h.featureId)).toEqual(['F', 'b', 'c'].map(fid));
    expect(bodiesOf(after, 'c')).toEqual(['c1', 'c2', 'x']);
  });
});

describe('触らない錨（B177）', () => {
  const survivor = (store: readonly Vertex[]) => {
    const keep = historyOf('k', [leaf('k', undefined, ['k0', 'k1', 'k2'])], store);
    const gone = historyOf('g', [leaf('g', undefined, ['g0', 'g1', 'g2'])], [body('g0', 0, 0), body('g1', 1, 0), body('g2', 0, 1)]);
    return { keep, after: () => deleteFeatureFromHistories([gone, keep], fid('g'), calendar)?.histories[0] };
  };
  const cited = [body('k0', 5, 5), body('k1', 6, 5), body('k2', 5, 6)];

  it('頂点の表が引く順のとおりなら、表を引き直さずに同じ系列を返す', () => {
    const { keep, after } = survivor(cited);
    const { byId } = keep.series.entries[0]!.anchor.snapshot.vertices;
    const get = vi.spyOn(byId, 'get');
    expect(after()).toBe(keep);
    expect(get).not.toHaveBeenCalled();
  });

  it('誰も引かない頂点がある表は、地物が引く頂点だけの表にする', () => {
    const vertices = survivor([...cited, body('orphan', 9, 9)]).after()?.series.entries[0]?.anchor.snapshot.vertices;
    expect([...(vertices?.byId.values() ?? [])]).toEqual(cited);
  });

  // 実データでは、参照順と並び順が異なる表を持つ歴史の錨が 772 本のうち 580 本前後あり、関係の無い
  // 地物を 1 つ消すたびに、その全部が並び順だけ違う別の記録に置き換わっていた（B1513）。
  it('並びだけが引く順と違う表は、抜ける頂点が無いので、同じ系列をそのまま返す', () => {
    const { keep, after } = survivor([...cited].reverse());
    expect(after()).toBe(keep);
  });

  it('同じ頂点を 2 度引く地物の表も、抜ける頂点が無ければ同じ系列をそのまま返す', () => {
    const twice = historyOf('k', [leaf('k', undefined, ['k0', 'k1', 'k2', 'k1'])], [...cited].reverse());
    const gone = historyOf('g', [leaf('g', undefined, ['g0', 'g1', 'g2'])], [body('g0', 0, 0), body('g1', 1, 0), body('g2', 0, 1)]);
    expect(deleteFeatureFromHistories([gone, twice], fid('g'), calendar)?.histories[0]).toBe(twice);
  });

  it('上位領域を消されて所属だけが外れる地物は、頂点の表を元の並びのまま持つ', () => {
    const table = [...cited].reverse();
    const child = historyOf('k', [leaf('k', 'P', ['k0', 'k1', 'k2'])], table);
    const parent = historyOf('P', [createAggregateFeature(fid('P'), ATTRS, COLOR)], []);
    const after = deleteFeatureFromHistories([parent, child], fid('P'), calendar)?.histories[0];
    const snapshot = after?.series.entries[0]?.anchor.snapshot;
    expect(snapshot?.features[0]).toBeDefined();
    expect(snapshot?.features[0]?.parentId).toBeUndefined();
    expect(snapshot?.vertices).toBe(child.series.entries[0]!.anchor.snapshot.vertices);
  });
});
