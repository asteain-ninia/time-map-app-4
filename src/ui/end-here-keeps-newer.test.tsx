// ［○年で終了する］は、歴史の錨の途中の年なら、終了年の欄にその年を入力して［保存］するのと同じ記録になる（所有者の
// 裁定 2026-12-27。要件定義書 §4.7 原則 12）。より新しい年の歴史の錨は残り、その年から再び存在する。終了年を解除すると、終了させる
// 前の記録に戻る。歴史の錨の始まる年ちょうどなら、その歴史の錨を削除して 1 つ古い歴史の錨を終わらせる。

import { describe, expect, it } from 'vitest';

import { planEnding } from '../domain/affiliation/interval-edit';
import { resolveAt } from '../domain/anchor-series';
import { createCoordinate } from '../domain/coordinate';
import { aggregate, anchorOf, fid, history, leafTile } from '../domain/deletion/fixtures';
import type { Feature } from '../domain/feature';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import { existenceIndexOf, existenceIntervals } from '../domain/hierarchy/existence';
import { asAnchorId, asRingId, asVertexId, type AnchorId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import type { DomainProject } from '../domain/persistence/serialize';
import { parentExisting, parentNone } from '../domain/affiliation/decision';
import { createEditProposal } from '../domain/consistency/index';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear as Y, timePointYearMonthDay, type TimePoint } from '../domain/time/time-point';
import { createVertex, type Vertex } from '../domain/vertex';

import { createLiveAddBinding, createLiveEditBinding } from './consistency-binding';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { buildEmptyProject } from './file-ops/save-context';
import { withName } from './fixtures-app-bench';
import { featureByIdAt, featuresAt } from './live-lookup';
import { buildEndHereIntent, buildSetEndIntent, type AnchorIntervalEditIntent } from './property/index';
import { removedAnchorChangesText } from './property/removed-anchor-changes';
import { startMove } from './reparent/fixtures-commit-move';

const calendar = getCalendar('gregorian');
let minted = 0;
const access = (root: DomainProject) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`v-new-${String((minted += 1))}`),
  nextRingId: () => asRingId(`r-new-${String((minted += 1))}`),
});

const seriesOf = (root: DomainProject, id: string) => root.histories.find((h) => h.featureId === fid(id))!.series;
function anchorAt(root: DomainProject, id: string, year: number): AnchorId {
  const found = resolveAt(seriesOf(root, id), Y(year), calendar);
  if (found.kind !== 'present') throw new Error(`${id}: ${String(year)} 年に歴史の錨が無い`);
  return found.entry.anchor.id;
}
function edit(root: DomainProject, intent: AnchorIntervalEditIntent): DomainProject {
  const started = createLiveIntervalBinding(access(root)).start(intent);
  if (!started.ok) throw new Error(`始められない: ${JSON.stringify(started)}`);
  if (started.result.status !== 'committed') throw new Error(`確定しない: ${started.result.status}`);
  return started.result.state;
}
const endHere = (root: DomainProject, id: string, year: number): DomainProject =>
  edit(root, buildEndHereIntent(fid(id), anchorAt(root, id, year), Y(year)));
const writeEnd = (root: DomainProject, id: string, anchorYear: number, end: number | null): DomainProject =>
  edit(root, buildSetEndIntent(fid(id), anchorAt(root, id, anchorYear), end === null ? null : Y(end)));
const yearsOf = (root: DomainProject, id: string) =>
  existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map((iv) => [iv.start.year, iv.end?.year ?? null]);
const nameAt = (root: DomainProject, id: string, year: number) => featureByIdAt(root, Y(year), fid(id))?.attributes.name;
/** その年の上位領域。指す地物がその年に存在しなければ最上位と読む（undefined）。 */
const parentAt = (root: DomainProject, id: string, year: number) => {
  const present = featuresAt(root, Y(year));
  const feature = present.find((f) => f.id === fid(id));
  return feature === undefined ? undefined : effectiveParentId(feature, new Set(present.map((f) => f.id)));
};

const project = (histories: DomainProject['histories']): DomainProject => ({ ...buildEmptyProject(), histories });
const moved = (vertices: readonly Vertex[]): readonly Vertex[] =>
  vertices.map((v, i) => i === vertices.length - 1 ? createVertex(v.id, createCoordinate(v.coordinate.lon, v.coordinate.lat + 4)) : v);
const direct = (feature: Feature): Feature => (feature.kind === 'leaf' ? { ...feature, directDomain: true } : feature);

/** 1000 年からの面 A。1200 年に改名し、1400 年に頂点を動かす。 */
function face(): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10);
  return project([history('A', [
    { year: 1000, features: [withName(a.feature, '王国')], vertices: a.vertices },
    { year: 1200, features: [withName(a.feature, '新王国')], vertices: a.vertices },
    { year: 1400, features: [withName(a.feature, '新王国')], vertices: moved(a.vertices) },
  ])]);
}

/** 国 N（州 a・b と直轄領 D）。N は 1200 年に改名する。 */
function country(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'N');
  const b = leafTile('b', 20, 0, 10, 10, 'N');
  const d = leafTile('D', 40, 0, 10, 10, 'N');
  return project([
    history('N', [
      { year: 1000, features: [withName(aggregate('N'), '王国')], vertices: [] },
      { year: 1200, features: [withName(aggregate('N'), '新王国')], vertices: [] },
    ]),
    history('a', [
      { year: 1000, features: [withName(a.feature, '州a')], vertices: a.vertices },
      { year: 1300, features: [withName(a.feature, '新州a')], vertices: a.vertices },
    ]),
    history('b', [{ year: 1000, features: [withName(b.feature, '州b')], vertices: b.vertices }]),
    history('D', [
      { year: 1000, features: [direct(withName(d.feature, '王国 直轄領'))], vertices: d.vertices },
      { year: 1200, features: [direct(withName(d.feature, '新王国 直轄領'))], vertices: d.vertices },
    ]),
  ]);
}

const MATERIALS: readonly (readonly [string, () => DomainProject, string])[] = [
  ['改名と形の変化のある面', face, 'A'],
  ['州と直轄領を持つ国', country, 'N'],
  ['国の州', country, 'a'],
  ['国の直轄領', country, 'D'],
];

describe('［1100年で終了する］', () => {
  it.each(MATERIALS)('%s: 1200 年からの歴史の錨は変わらず、1200 年から再び存在する', (_name, make, id) => {
    const before = make();
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    const after = endHere(before, id, 1100);
    expect(seriesOf(after, id).entries.slice(1)).toEqual(seriesOf(before, id).entries.slice(1));
    const next = seriesOf(before, id).entries[1]!.start.year;
    expect(yearsOf(after, id)).toEqual([[1000, 1100], [next, null]]);
    expect(nameAt(after, id, 1500)).toBe(nameAt(before, id, 1500));
    expect(planEnding(before.histories, fid(id), Y(1100), calendar)?.reappearsAt).toEqual(Y(next));
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it.each(MATERIALS)('%s: 終了年の欄に 1100 年を入力して保存したときと同じ記録になる', (_name, make, id) => {
    const before = make();
    expect(endHere(before, id, 1100).histories).toEqual(writeEnd(before, id, 1000, 1100).histories);
  });

  it.each(MATERIALS)('%s: 終了年を解除すると、終了させる前の記録に戻る', (_name, make, id) => {
    const before = make();
    expect(writeEnd(endHere(before, id, 1100), id, 1000, null).histories).toEqual(before.histories);
  });

  it('国が存在しない 1100〜1200 年だけ、州と直轄領は最上位になる', () => {
    const after = endHere(country(), 'N', 1100);
    for (const id of ['a', 'b', 'D']) {
      expect([1099, 1100, 1199, 1200].map((year) => parentAt(after, id, year)), id).toEqual([fid('N'), undefined, undefined, fid('N')]);
      expect(yearsOf(after, id), id).toEqual([[1000, null]]);
    }
    // 州の記録は国を指したままで、国が存在しない年だけ最上位と読む（B191 段階 4）。
    for (const id of ['a', 'b']) expect(featureByIdAt(after, Y(1150), fid(id))?.parentId, id).toBe(fid('N'));
  });

  it('存在し始めた年では終了できない。終了年の欄は、歴史の錨の開始年と同じ年を受け付けない', () => {
    const root = face();
    const start = (intent: AnchorIntervalEditIntent) => createLiveIntervalBinding(access(root)).start(intent);
    const refused = { ok: false, reason: { code: 'endNotAfterStart' } };
    expect(start(buildEndHereIntent(fid('A'), anchorAt(root, 'A', 1000), Y(1000)))).toEqual(refused);
    expect(planEnding(root.histories, fid('A'), Y(1000), calendar)).toBeNull();
    expect(start(buildSetEndIntent(fid('A'), anchorAt(root, 'A', 1200), Y(1200)))).toEqual(refused);
  });
});

// 所有者の裁定 2026-11-03（B66）と 2026-12-26（B674）は、歴史の錨の始まる年ちょうどで終了できることを前提にしている。
describe('歴史の錨の始まる年ちょうどの［1200年で終了する］', () => {
  it('その年の歴史の錨を削除し、1 つ古い歴史の錨をその年で終わらせる。より新しい歴史の錨は変わらない', () => {
    const before = face();
    const after = endHere(before, 'A', 1200);
    const [first, , last] = seriesOf(before, 'A').entries;
    expect(seriesOf(after, 'A').entries).toEqual([{ ...first, end: Y(1200) }, last]);
    expect(yearsOf(after, 'A')).toEqual([[1000, 1200], [1400, null]]);
    expect(planEnding(before.histories, fid('A'), Y(1200), calendar)).toMatchObject({ reappearsAt: Y(1400) });
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it.each([['国', 'N', 1200], ['州', 'a', 1300], ['直轄領', 'D', 1200]] as const)('%s: より新しい歴史の錨が無ければ、その年から存在しない', (_name, id, year) => {
    const after = endHere(country(), id, year);
    expect(seriesOf(after, id).entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[1000, year]]);
    expect(yearsOf(after, id)).toEqual([[1000, year]]);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('途切れた後に再び現れた年では終了できない', () => {
    const ended = endHere(face(), 'A', 1100);
    expect(planEnding(ended.histories, fid('A'), Y(1200), calendar)).toBeNull();
    expect(createLiveIntervalBinding(access(ended)).start(buildEndHereIntent(fid('A'), anchorAt(ended, 'A', 1200), Y(1200))))
      .toEqual({ ok: false, reason: { code: 'endNotAfterStart' } });
  });

  it('月日つきの歴史の錨は、その月日で終わる', () => {
    const a = leafTile('A', 0, 0, 10, 10);
    const june = timePointYearMonthDay(1200, 6, 1);
    const entry = (id: string, start: TimePoint) => ({ anchor: anchorOf(id, [a.feature], a.vertices), start, end: null });
    const root = project([{ featureId: fid('A'), series: { entries: [entry('A-1', Y(1000)), entry('A-2', june)] } }]);
    const after = edit(root, buildEndHereIntent(fid('A'), asAnchorId('A-2'), june));
    expect(seriesOf(after, 'A').entries).toEqual([{ ...seriesOf(root, 'A').entries[0], end: june }]);
  });

  it('終了年を解除すると、1 つ古い歴史の錨の姿が次の歴史の錨まで続く（削除した歴史の錨は戻らない）', () => {
    const back = writeEnd(endHere(face(), 'A', 1200), 'A', 1000, null);
    expect(seriesOf(back, 'A').entries.map((e) => e.start.year)).toEqual([1000, 1400]);
    expect([1199, 1200, 1400].map((year) => nameAt(back, 'A', year))).toEqual(['王国', '王国', '新王国']);
  });

  it('国の州 2 件を同じ 1500 年に順に終了できる（2 件目に、1500 年に作られた同じ内容の歴史の錨があっても）', () => {
    const [a, b] = [leafTile('a', 0, 0, 10, 10, 'N'), leafTile('b', 10, 0, 10, 10, 'N')];
    const before = project([
      history('N', [{ year: 1000, features: [withName(aggregate('N'), '国')], vertices: [] }]),
      history('a', [{ year: 1000, features: [withName(a.feature, '州a')], vertices: a.vertices }]),
      history('b', [1000, 1500].map((year) => ({ year, features: [withName(b.feature, '州b')], vertices: b.vertices }))),
    ]);
    const first = endHere(before, 'a', 1500);
    const both = endHere(first, 'b', 1500);
    for (const id of ['N', 'a', 'b']) expect(yearsOf(both, id), id).toEqual([[1000, 1500]]);
    expect(checkConsistency(both, calendar).inconsistencies).toEqual([]);
  });
});

describe('終了してからほかの編集を挟んで、終了年を解除する', () => {
  const rename = (root: DomainProject, id: string, year: number, name: string): DomainProject => {
    const feature = featureByIdAt(root, Y(year), fid(id))!;
    const found = resolveAt(seriesOf(root, id), Y(year), calendar);
    if (found.kind !== 'present') throw new Error('記録が無い');
    const done = createLiveEditBinding(access(root), '名前').startProcess(
      createEditProposal(fid(id), Y(year), { feature: withName(feature, name), vertices: [...found.entry.anchor.snapshot.vertices.byId.values()] }),
    );
    if (done.status !== 'committed') throw new Error(done.status);
    return done.state;
  };
  const release = (root: DomainProject): DomainProject => writeEnd(root, 'N', 1000, null);

  it('終わっている間に州を改名: 州の改名は残り、所属は国に戻る', () => {
    const before = country();
    const back = release(rename(endHere(before, 'N', 1100), 'b', 1150, '自由州b'));
    expect([1100, 1150, 1199, 1200].map((year) => [nameAt(back, 'b', year), parentAt(back, 'b', year)])).toEqual([
      ['州b', fid('N')], ['自由州b', fid('N')], ['自由州b', fid('N')], ['自由州b', fid('N')],
    ]);
    for (const id of ['N', 'a', 'D']) expect(seriesOf(back, id), id).toEqual(seriesOf(before, id));
    expect(checkConsistency(back, calendar).inconsistencies).toEqual([]);
  });

  it('再び現れた後の年に国を改名: その歴史の錨も残る', () => {
    const before = country();
    const edited = rename(before, 'N', 1600, '共和国');
    expect(release(rename(endHere(before, 'N', 1100), 'N', 1600, '共和国')).histories).toEqual(edited.histories);
  });

  it('終わっている間に州を最上位へ: その州だけ、選んだとおり最上位のまま', () => {
    const before = country();
    const free = startMove(endHere(before, 'N', 1100), Y(1150), [fid('b')], parentNone);
    if (free.status !== 'committed') throw new Error(free.status);
    const back = release(free.state);
    expect([1100, 1150, 1300].map((year) => parentAt(back, 'b', year))).toEqual([fid('N'), undefined, undefined]);
    for (const id of ['N', 'a', 'D']) expect(seriesOf(back, id), id).toEqual(seriesOf(before, id));
  });

  it('再び現れた後に州を足す: 解除しても、足した州と国の記録はそのまま', () => {
    const c = leafTile('c', 60, 0, 10, 10, undefined);
    const base = country();
    const before = project([...base.histories, history('c', [{ year: 1000, features: [withName(c.feature, 'c')], vertices: c.vertices }])]);
    const joined = startMove(endHere(before, 'N', 1100), Y(1500), [fid('c')], parentExisting(fid('N')));
    const direct = startMove(before, Y(1500), [fid('c')], parentExisting(fid('N')));
    if (joined.status !== 'committed' || direct.status !== 'committed') throw new Error('移せない');
    expect(release(joined.state).histories).toEqual(direct.state.histories);
  });

  it('終わっている間の空いた土地に別の面を描いたら、解除で重なりを聞く', () => {
    const ended = endHere(face(), 'A', 1100);
    const x = leafTile('X', 2, 2, 4, 4);
    const added = createLiveAddBinding(access(ended)).startProcess(
      createEditProposal(fid('X'), Y(1120), { feature: x.feature, vertices: x.vertices, sharedCandidateIds: new Map() }),
    );
    // 1200 年に A が再び現れるので、描くときに既に重なりを聞く。
    expect(added.status).toBe('conflicts-pending');
    const until: DomainProject = {
      ...ended,
      histories: [...ended.histories, {
        featureId: fid('X'),
        series: { entries: [{ anchor: anchorOf('anchor-X', [x.feature], x.vertices), start: Y(1120), end: Y(1200) }] },
      }],
    };
    const started = createLiveIntervalBinding(access(until)).start(buildSetEndIntent(fid('A'), anchorAt(until, 'A', 1000), null));
    expect(started.ok && started.result.status).toBe('conflicts-pending');
  });
});

describe('終了年を書いて延ばした国の隣に、面を描く', () => {
  const [S, P, N] = ['S', 'P', 'N'].map(fid) as [ReturnType<typeof fid>, ReturnType<typeof fid>, ReturnType<typeof fid>];
  /** 州 S が 1500 年に終わった国 P を、1800 年まで延ばしたもの。1500 年からの P は、S の形を写した 1 枚の面。 */
  const extended = (): DomainProject => {
    const s = leafTile('S', 0, 0, 10, 10, 'P');
    return writeEnd(project([
      history('S', [{ year: 1000, end: 1500, features: [s.feature], vertices: s.vertices }]),
      history('P', [{ year: 1000, features: [aggregate('P')], vertices: [] }]),
    ]), 'P', 1000, 1800);
  };
  /** P の右の辺の途中に角のある面 N を描く。 */
  const beside = (root: DomainProject, year: number): DomainProject => {
    const n = leafTile('N', 10, 4, 10, 10);
    const done = createLiveAddBinding(access(root)).startProcess(
      createEditProposal(N, Y(year), { feature: n.feature, vertices: n.vertices, sharedCandidateIds: new Map() }),
    );
    if (done.status !== 'committed') throw new Error(done.status);
    return done.state;
  };
  const cornersAt = (root: DomainProject, year: number): number => {
    const f = featureByIdAt(root, Y(year), P);
    return f?.kind === 'leaf' ? f.shape.rings[0]!.vertexIds.length : 0;
  };

  it.each([1200, 1500, 1600])('%s 年に描いても、P の形は直していないので、1500 年の歴史の錨を削除できる', (year) => {
    const drawn = beside(extended(), year);
    expect(cornersAt(drawn, 1700)).toBe(5);
    const root = year === 1600 ? edit(drawn, { op: 'delete', featureId: P, anchorId: anchorAt(drawn, 'P', 1600) } as AnchorIntervalEditIntent) : drawn;
    const { entries } = seriesOf(root, 'P');
    expect(removedAnchorChangesText(root, P, { previous: entries[0]!, entry: entries[1]! }, calendar)).toBeUndefined();
    const after = edit(root, { op: 'delete', featureId: P, anchorId: anchorAt(root, 'P', 1500) } as AnchorIntervalEditIntent);
    expect(yearsOf(after, 'P')).toEqual([[1000, 1500]]);
    expect(featureByIdAt(after, Y(1700), S)).toBeUndefined();
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('足された頂点を辺から外へ動かしてあれば、形を直したと言って断る', () => {
    const drawn = beside(extended(), 1500);
    const face = featureByIdAt(drawn, Y(1500), P)!;
    const mid = seriesOf(drawn, 'P').entries[1]!.anchor.snapshot.vertices.byId;
    const on = [...mid.values()].find((v) => v.coordinate.lon === 10 && v.coordinate.lat === 4)!;
    const done = createLiveEditBinding(access(drawn)).startProcess(
      createEditProposal(P, Y(1500), { feature: face, vertices: [createVertex(on.id, createCoordinate(9, 4))] }),
    );
    if (done.status !== 'committed') throw new Error(done.status);
    const intent = { op: 'delete', featureId: P, anchorId: anchorAt(done.state, 'P', 1500) } as AnchorIntervalEditIntent;
    expect(createLiveIntervalBinding(access(done.state)).start(intent)).toEqual({ ok: false, reason: { code: 'extendedShapeDiffers', at: Y(1500) } });
  });
});
