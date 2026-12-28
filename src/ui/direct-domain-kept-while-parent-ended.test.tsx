// 上位領域を終わらせる・開始年を動かす・歴史の錨を消す編集で、直轄領の記録は切らず、上位領域が終わった年からは最上位の
// 地物、まだ始まっていない年には存在しないと読む（`domain/hierarchy/existence.ts`・`domain/affiliation/interval-edit.ts` の `coreEdit`）。
//
// 1. 往復させると、直轄領の記録が編集の前と同じになる（でたらめな列）。
// 2. 上位領域が終わった年に、直轄領と頂点を共有する元の下位領域を編集しても、境はつながったままで、データ整合性
//    チェックと保存の前の確認は何も言わない。上位領域が戻る年にも食い違った記録を作らない。

import fc from 'fast-check';
import { describe, expect, it } from 'vitest';

import { editFeatureInterval } from '../domain/affiliation/interval-edit';
import { changeStart, deleteAnchor, type AnchorSeries } from '../domain/anchor-series';
import { PROCESS_STATUS, createEditProposal } from '../domain/consistency/index';
import { withName } from '../domain/attributes';
import { isDirectDomainLeaf, withAttributes } from '../domain/feature';
import { asRingId, asVertexId, type FeatureId } from '../domain/ids';
import { CAL } from '../domain/persistence/fixtures';
import { projectsEqual } from '../domain/persistence/serialize';
import { defaultDirectDomainName } from '../domain/promotion/direct-domain';
import { createVertex, getVertex } from '../domain/vertex';
import { applyToEnd } from '../test-support/apply-to-end';
import type { DomainRoot } from './consistency-context';
import { createLiveAddBinding, createLiveEditBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { F, VanishApp, Y, aggOf, hist, issues, leafOf, preSave, project, reopen, starts, verts } from './fixtures-vanish-shape';
import { featuresAt, verticesAt } from './live-lookup';
import { ANCHOR_INTERVAL_OP, type AnchorIntervalEditIntent } from './property/contracts';

// 国 P（1000 年から集約地物）の下に、左の州 H と、右の直轄領 D。境は q–d–p（d は一直線上の頂点）。
const V = verts([
  ['h0', 0, 0], ['q', 10, 0], ['d', 10, 5], ['p', 10, 10], ['h3', 0, 10],
  ['d1', 20, 0], ['d2', 20, 10],
]);
const at = (ids: readonly string[]) => V.filter((v) => ids.includes(String(v.id)));
const H_RING = ['h0', 'q', 'd', 'p', 'h3'];
const D_RING = ['q', 'd1', 'd2', 'p', 'd'];
const country = (order: 'H-D' | 'D-H' = 'H-D'): DomainRoot => {
  const h = hist('H', [{ year: 0, features: [leafOf('H', H_RING, { parent: 'P' })], vertices: at(H_RING) }]);
  const domain = leafOf('D', D_RING, { parent: 'P', directDomain: true });
  const named = withAttributes(domain, withName(domain.attributes, defaultDirectDomainName('Pの名')));
  const d = hist('D', [{ year: 1000, features: [named], vertices: at(D_RING) }]);
  const p = hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]);
  return project(order === 'H-D' ? [p, h, d] : [d, h, p]);
};
const seriesOf = (root: DomainRoot, id: string) => root.histories.find((h) => h.featureId === F(id))?.series;
const existsAt = (root: DomainRoot, id: string, year: number): boolean => featuresAt(root, Y(year)).some((f) => f.id === F(id));

type Edit =
  | { readonly op: 'end'; readonly year: number | null }
  | { readonly op: 'start'; readonly year: number };

/** 国 P の最後の歴史の錨の存続期間を編集する。断られたら null。 */
function edit(root: DomainRoot, e: Edit, id = 'P'): DomainRoot | null {
  const featureId: FeatureId = F(id);
  const anchorId = seriesOf(root, id)!.entries.at(-1)!.anchor.id;
  const intent: AnchorIntervalEditIntent =
    e.op === 'end'
      ? { op: ANCHOR_INTERVAL_OP.SetEnd, featureId, anchorId, newEnd: e.year === null ? null : Y(e.year) }
      : { op: ANCHOR_INTERVAL_OP.ChangeStart, featureId, anchorId, newStart: Y(e.year) };
  const begun = createLiveIntervalBinding({ getRoot: () => root }).start(intent);
  if (!begun.ok) return null;
  if (begun.result.status !== PROCESS_STATUS.Committed) return null;
  expect(projectsEqual(begun.result.command.undo(begun.result.state).state, root)).toBe(true);
  return begun.result.state;
}

const quiet = (root: DomainRoot): void => {
  expect(issues(root)).toEqual([]);
  expect(preSave(root)).toEqual([]);
  expect(issues(reopen(root))).toEqual([]);
};

describe('上位領域の存続期間を編集しても、直轄領の記録は変わらない', () => {
  it('終わらせる・延ばす・縮める・終わりを外す・開始年を動かすをでたらめに重ねても、直轄領は国の始まる年から居て、国の居る年だけ印を持ち、元へ戻すと元の記録になる', () => {
    const editArb: fc.Arbitrary<Edit> = fc.oneof(
      fc.record({ op: fc.constant('end' as const), year: fc.constantFrom(null, 1600, 2000, 2400) }),
      fc.record({ op: fc.constant('start' as const), year: fc.constantFrom(1100, 1300, 1500) }),
    );
    let committed = 0;
    fc.assert(
      fc.property(fc.array(editArb, { minLength: 1, maxLength: 6 }), (edits) => {
        const before = country();
        let root = before;
        for (const e of edits) {
          const next = edit(root, e);
          if (next === null) continue;
          committed += 1;
          root = next;
          expect(seriesOf(root, 'D')).toEqual(seriesOf(before, 'D'));
          const begins = seriesOf(root, 'P')!.entries[0]!.start.year;
          for (const year of [1000, 1100, 1300, 1599, 1600, 1999, 2000, 2399, 2400, 3000]) {
            const d = featuresAt(root, Y(year)).find((f) => f.id === F('D'));
            expect(d !== undefined, `${JSON.stringify(e)} ${String(year)}`).toBe(year >= begins);
            expect(d !== undefined && isDirectDomainLeaf(d), `${JSON.stringify(e)} ${String(year)}`).toBe(existsAt(root, 'P', year));
          }
          quiet(root);
        }
        root = edit(root, { op: 'end', year: null }) ?? root;
        root = edit(root, { op: 'start', year: 1000 }) ?? root;
        expect(projectsEqual(root, before)).toBe(true);
      }),
      { numRuns: 60, seed: 20261225 },
    );
    expect(committed).toBeGreaterThan(60);
  });

  it('空の歴史の錨だけが残る国の歴史の錨を削除すると、直轄領は国の居た年には残らず、国が終わった後の年の最上位の地物は変わらない（B437）', () => {
    const base = country();
    const root: DomainRoot = {
      ...base,
      histories: [
        ...base.histories.filter((h) => h.featureId !== F('P')),
        hist('P', [
          { year: 1000, features: [aggOf('P')], vertices: [] },
          { year: 1500, features: [], vertices: [] },
        ]),
      ],
    };
    expect([1200, 1600].map((year) => featuresAt(root, Y(year)).filter((f) => f.id === F('D')).map(isDirectDomainLeaf))).toEqual([[true], [false]]);
    const app = new VanishApp(root);
    expect(app.deleteAnchor('P', 1000)).toBe('committed');
    expect([1200, 1600].map((year) => existsAt(app.root, 'D', year))).toEqual([false, true]);
    expect([1200, 1600].map((year) => existsAt(app.root, 'H', year))).toEqual([true, true]);
    quiet(app.root);
  });
});

describe('国が 1500 年から始まり、直轄領の記録は 1000 年からある', () => {
  const start = (): DomainRoot => {
    const base = country();
    const shape = base.histories.find((h) => h.featureId === F('D'))!.series.entries[0]!.anchor.snapshot.features[0]!;
    return {
      ...base,
      histories: [
        ...base.histories.filter((h) => h.featureId === F('H')),
        hist('P', [{ year: 1500, features: [aggOf('P')], vertices: [] }]),
        hist('D', [1000, 1500, 1800].map((year) => ({ year, features: [shape], vertices: at(D_RING) }))),
      ],
    };
  };
  const anchorAt = (root: DomainRoot, year: number) =>
    root.histories.find((h) => h.featureId === F('D'))!.series.entries.find((e) => e.start.year === year)!.anchor.id;
  const years = [1200, 1500, 1600, 1700, 1900];

  it.each([
    ['1500 年の歴史の錨の開始年を 1700 年へ動かす', (root: DomainRoot) => (s: AnchorSeries) => changeStart(s, anchorAt(root, 1500), Y(1700), CAL), [1700, 1900]],
    ['1500 年の歴史の錨を削除する', (root: DomainRoot) => (s: AnchorSeries) => deleteAnchor(s, anchorAt(root, 1500), CAL), [1900]],
  ] as const)('%s と、国の居ない年の古い歴史の錨は広がらず、直轄領は新しい開始の年から居る', (_name, op, live) => {
    const root = start();
    expect(years.filter((year) => existsAt(root, 'D', year))).toEqual([1500, 1600, 1700, 1900]);
    const done = editFeatureInterval(root.histories, F('D'), op(root), CAL);
    if (!done.ok) throw new Error(JSON.stringify(done.reason));
    expect(years.filter((year) => existsAt({ ...root, histories: done.histories }, 'D', year))).toEqual(live);
  });

  it('国の居る年の歴史の錨が 1 つだけなら、その削除は断る（国に終わりがあっても同じ）', () => {
    const base = start();
    const root: DomainRoot = {
      ...base,
      histories: base.histories.map((h) => {
        if (h.featureId === F('P')) return { ...h, series: { entries: h.series.entries.map((e) => ({ ...e, end: Y(2000) })) } };
        return h.featureId === F('D') ? { ...h, series: { entries: h.series.entries.slice(0, 2) } } : h;
      }),
    };
    const done = editFeatureInterval(root.histories, F('D'), (s) => deleteAnchor(s, anchorAt(root, 1500), CAL), CAL);
    expect(done).toEqual({ ok: false, reason: { code: 'wouldBeEmpty' } });
  });
});

describe('終わりのある国の直轄領を、重なりの解決で削る', () => {
  it('国の終わりを延ばしても、解いた重なりはもう一度聞かれず、直轄領は削った形のまま続く', () => {
    const root = edit(country(), { op: 'end', year: 2000 })!;
    let n = 0;
    const access = { getRoot: () => root, nextVertexId: () => asVertexId(`av${String((n += 1))}`), nextRingId: () => asRingId(`ar${String((n += 1))}`) };
    const x = leafOf('X', ['x0', 'x1', 'x2', 'x3']);
    const proposal = createEditProposal(F('X'), Y(1500), {
      feature: x,
      vertices: verts([['x0', 18, 8], ['x1', 25, 8], ['x2', 25, 15], ['x3', 18, 15]]),
      sharedCandidateIds: new Map(),
    });
    const binding = createLiveAddBinding(access);
    const asked = binding.startProcess(proposal);
    if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
    const drawn = applyToEnd(binding, proposal)(
      asked.conflicts.map((c) => ({ conflictId: c.id, priorityFeatureId: F('X'), adjustFeatureId: F('D') })),
    );
    if (drawn.status !== PROCESS_STATUS.Committed) throw new Error(drawn.status);
    const shapeAt = (r: DomainRoot, year: number) => {
      const f = featuresAt(r, Y(year)).find((g) => g.id === F('D'));
      return f?.kind === 'leaf' ? f.shape : undefined;
    };
    expect(shapeAt(drawn.state, 1600)).not.toEqual(shapeAt(drawn.state, 1400));
    // 国が終わった年からは、削った形の最上位の地物。
    expect(shapeAt(drawn.state, 2000)).toEqual(shapeAt(drawn.state, 1600));
    const longer = edit(drawn.state, { op: 'end', year: 2400 });
    if (longer === null) throw new Error('確定しなかった');
    const open = edit(longer, { op: 'end', year: null });
    if (open === null) throw new Error('確定しなかった');
    for (const [r, year] of [[longer, 2100], [open, 2100], [open, 3000]] as const) expect(shapeAt(r, year)).toEqual(shapeAt(drawn.state, 1600));
    quiet(open);
  });
});

describe('国が集約地物でない年に、直轄領だった土地へ面情報を描く', () => {
  for (const between of [[], [leafOf('P', ['pa', 'pb', 'pc', 'pd'])]] as const) {
    const gone = between.length === 0;
    it(gone ? '国が終わっていれば最上位の直轄領との重なりを聞き、国が戻る年からは国との重なりを聞く' : '国の形が直轄領の形に戻る年から国との重なりを聞く', () => {
      const base = country();
      const root: DomainRoot = {
        ...base,
        histories: [
          ...base.histories.filter((h) => h.featureId === F('D')),
          hist('P', [
            { year: 1000, features: [aggOf('P')], vertices: [] },
            { year: 1500, features: between, vertices: gone ? [] : verts([['pa', 50, 50], ['pb', 60, 50], ['pc', 60, 60], ['pd', 50, 60]]) },
            { year: 2000, features: [aggOf('P')], vertices: [] },
          ]),
        ],
      };
      expect(existsAt(root, 'D', 1600)).toBe(gone);
      const proposal = createEditProposal(F('X'), Y(1600), {
        feature: leafOf('X', ['x0', 'x1', 'x2', 'x3']),
        vertices: verts([['x0', 12, 2], ['x1', 16, 2], ['x2', 16, 6], ['x3', 12, 6]]),
        sharedCandidateIds: new Map(),
      });
      const asked = createLiveAddBinding({
        getRoot: () => root,
        nextVertexId: () => asVertexId('av'),
        nextRingId: () => asRingId('ar'),
      }).startProcess(proposal);
      if (asked.status !== PROCESS_STATUS.ConflictsPending) throw new Error(asked.status);
      const overlaps = asked.conflicts.flatMap(c => {
        const other = c.a.featureId === F('X') ? c.b : c.a;
        return c.time.kind === 'range' ? c.time.spans.map(s => [s.from.year, other.featureId]) : [];
      });
      expect(overlaps).toEqual(gone ? [[1600, 'D'], [2000, 'P']] : [[2000, 'P']]);
    });
  }
});

describe('国を終わらせた後の年に、直轄領と頂点を共有する州を編集する', () => {
  for (const order of ['H-D', 'D-H'] as const) {
    it(`共有頂点を動かす: 州も直轄領も動かした先の頂点を引き、終わりを外しても変わらない（系列の順 ${order}）`, () => {
      const ended = edit(country(order), { op: 'end', year: 1500 })!;
      const h = featuresAt(ended, Y(1700)).find((f) => f.id === F('H'))!;
      const moved = createLiveEditBinding({ getRoot: () => ended }).startProcess(
        createEditProposal(F('H'), Y(1700), { feature: h, vertices: [createVertex(asVertexId('p'), { lon: 11, lat: 11 })] }),
      );
      if (moved.status !== PROCESS_STATUS.Committed) throw new Error(moved.status);
      const root = moved.state;
      const pAt = (r: DomainRoot, year: number) => getVertex(verticesAt(r, Y(year)), asVertexId('p'))?.coordinate;
      expect(pAt(root, 1600)).toEqual({ lon: 10, lat: 10 });
      expect(pAt(root, 1700)).toEqual({ lon: 11, lat: 11 });
      expect(featuresAt(root, Y(1700)).filter((f) => f.id === F('D')).map(isDirectDomainLeaf)).toEqual([false]);
      quiet(root);

      const back = edit(root, { op: 'end', year: null })!;
      expect(featuresAt(back, Y(1700)).filter((f) => f.id === F('D')).map(isDirectDomainLeaf)).toEqual([true]);
      expect(pAt(back, 1700)).toEqual({ lon: 11, lat: 11 });
      quiet(back);
    });

    it(`共有頂点を削除する: 州から消え、終わりを外しても境がつながったまま（系列の順 ${order}）`, () => {
      const app = new VanishApp(edit(country(order), { op: 'end', year: 1500 })!);
      expect(app.deleteVertices('H', 1700, ['d']).status).toBe('committed');
      expect(starts(app.root, 'H')).toEqual(['0', '1700']);
      quiet(app.root);
      const back = edit(app.root, { op: 'end', year: null })!;
      expect(featuresAt(back, Y(1700)).filter(isDirectDomainLeaf).map((f) => String(f.id))).toEqual(['D']);
      quiet(back);
    });
  }
});
