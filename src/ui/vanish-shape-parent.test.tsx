// H2（バグ狩り 6 回目）: 下位領域の形を無くす（頂点の削除で 3 点未満にする・穴・飛び地の道具で最後の外周を削除する）と、
// その年から下位領域は居なくなる。下位領域を全て失った上位領域は、記録を切らず、
// 下位領域が居ない間だけ存在しないと読む（FR-35。問 2 の段 Q2-8）。押す前の確認もそれを表示する。
import { describe, expect, it } from 'vitest';

import {
  F,
  VanishApp,
  Y,
  aggOf,
  calendar,
  childIdsAt,
  existing,
  existsIn,
  hist,
  issues,
  leafOf,
  preSave,
  reopen,
  project,
  standingChildIdsAt,
  starts,
  verts,
} from './fixtures-vanish-shape';
import { eachInOwnSeries } from '../domain/deletion/fixtures';
import { NEVER_EXISTS_DETAIL } from '../domain/persistence/consistency';
import { projectsEqual } from '../domain/persistence/serialize';

import { PROPERTY_STRINGS } from './property/messages';
import { REPARENT_STRINGS, REPARENT_TEXT } from './reparent/strings';
import { formatTimePoint } from './timeline/time-display';
import { sliceDeleteEmptiedNotice } from './vertex-delete';

const A5 = () => verts([['a0', 0, 0], ['s0', 10, 0], ['s1', 10, 10], ['a3', 0, 10], ['a4', 0, 5]]);
const S = () => verts([['s0', 10, 0], ['s1', 10, 10]]);
const Bx = () => verts([['b1', 20, 0], ['b2', 20, 10]]);
const Qx = () => verts([['q0', 30, 0], ['q1', 40, 0], ['q2', 40, 10]]);
const la = (p?: string) => leafOf('A', ['a0', 's0', 's1', 'a3', 'a4'], p === undefined ? {} : { parent: p });
const lb = (p?: string) => leafOf('B', ['s0', 'b1', 'b2', 's1'], p === undefined ? {} : { parent: p });
const lq = (p?: string) => leafOf('Q', ['q0', 'q1', 'q2'], p === undefined ? {} : { parent: p });
/** 国 P（州 A・B）を P の錨に並べて書いた形（{@link aligned} が州ごとの歴史の錨へ写す）。 */
const inP = (year: number) => ({
  year,
  features: [aggOf('P'), la('P'), lb('P')],
  vertices: [...A5(), ...Bx()],
});
/** 国 P（州 B だけ）を P の錨に並べて書いた形。 */
const onlyB = (year: number) => ({ year, features: [aggOf('P'), lb('P')], vertices: [...S(), ...Bx()] });
/** 材料のプロジェクト。どの地物も自分の歴史の錨を持つ形（ファイルを開いた後の形。B58）にする。 */
const aligned = (histories: Parameters<typeof project>[0]) => project(eachInOwnSeries(histories, calendar));
const dropB = (app: VanishApp, year: number) =>
  expect(app.deleteVertices('B', year, ['b1', 'b2'])).toEqual({ status: 'committed', plan: 'delete-feature' });

/** 確定のあと: 検査も保存の前の確認も何も言わず、保存して開き直しても同じ。取り消し・やり直しで行き来する。 */
function expectClean(app: VanishApp, before: VanishApp['root']): void {
  expect(issues(app.root)).toEqual([]);
  expect(preSave(app.root)).toEqual([]);
  const reopened = reopen(app.root);
  expect(issues(reopened)).toEqual([]);
  expect(projectsEqual(reopened, app.root)).toBe(true);
  const after = app.root;
  app.undo();
  expect(app.root).toBe(before);
  app.redo();
  expect(app.root).toBe(after);
}

describe('H2: 下位領域の形を無くすと、上位領域の下位領域でなくなる', () => {
  it('錨と錨の間の年（1200 年）に無くすと、後の錨（1500 年）で B が再び現れ、一覧にも戻る', () => {
    const app = new VanishApp(aligned([hist('P', [inP(1000), inP(1500)])]));
    const before = app.root;
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['A', 'B']);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expect(standingChildIdsAt(app.root, 'P', 1500)).toEqual(['A', 'B']);
    expectClean(app, before);
  });

  it('穴・飛び地の道具で最後の外周を削除する入口も同じ', () => {
    const app = new VanishApp(aligned([hist('P', [inP(1000), inP(1500)])]));
    const before = app.root;
    expect(app.deleteLastOuter('B', 1200)).toBe('committed');
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expect(standingChildIdsAt(app.root, 'P', 1500)).toEqual(['A', 'B']);
    expectClean(app, before);
  });

  it('自分の歴史を持つ州 B（錨のある年の後で無くす）', () => {
    const app = new VanishApp(
      aligned([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        hist('A', [{ year: 1000, features: [la('P')], vertices: A5() }]),
        hist('B', [{ year: 1000, features: [lb('P')], vertices: [...S(), ...Bx()] }]),
      ]),
    );
    expect(issues(app.root)).toEqual([]);
    const before = app.root;
    dropB(app, 1200);
    expect(starts(app.root, 'B')).toEqual(['1000', '1200']);
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['A', 'B']);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expectClean(app, before);
  });

  it('自分の歴史が錨 1 本の州 B を、その錨の年に無くす（B の歴史は残らない）', () => {
    const app = new VanishApp(
      aligned([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        hist('A', [{ year: 1000, features: [la('P')], vertices: A5() }]),
        hist('B', [{ year: 1000, features: [lb('P')], vertices: [...S(), ...Bx()] }]),
      ]),
    );
    const before = app.root;
    dropB(app, 1000);
    expect(starts(app.root, 'B')).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['A']);
    expectClean(app, before);
  });

  it('国 P（州 A・B）が連合 U の下に居ても、P の一覧から B だけが外れ、U の一覧は変わらない', () => {
    const app = new VanishApp(
      aligned([
        hist('U', [
          {
            year: 1000,
            features: [aggOf('U'), aggOf('P', 'U'), la('P'), lb('P')],
            vertices: [...A5(), ...Bx()],
          },
        ]),
      ]),
    );
    expect(issues(app.root)).toEqual([]);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'U', 1200)).toEqual(['P']);
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['A', 'B']);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expectClean(app, before);
  });

  it('直轄領の形を無くすと、上位領域の土地が減るだけで、ほかの下位領域は残る', () => {
    const app = new VanishApp(
      aligned([
        hist('P', [
          {
            year: 1000,
            features: [
              aggOf('P'),
              la('P'),
              leafOf('B', ['s0', 'b1', 'b2', 's1'], { parent: 'P', directDomain: true }),
            ],
            vertices: [...A5(), ...Bx()],
          },
        ]),
      ]),
    );
    expect(issues(app.root)).toEqual([]);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expectClean(app, before);
  });
});

describe('H2: 最後の下位領域を無くすと、上位領域はその年から自動で消える（FR-35）', () => {
  it('州 A・B を順に無くすと、2 件目で国 P も消える。板はそれを予告する', () => {
    const app = new VanishApp(aligned([hist('P', [inP(1000)])]));
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('A'), Y(1200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年'),
    ]);
    expect(app.deleteVertices('A', 1200, ['a0', 'a3', 'a4']).status).toBe('committed');
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['A', 'B']);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toBeNull();
    expect(existsIn(app.root, 'P')).toEqual(['1000-1200']);
    expectClean(app, before);
  });

  it('自分の歴史を持つ州 B が唯一の下位領域', () => {
    const app = new VanishApp(
      aligned([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        hist('B', [{ year: 1000, features: [lb('P')], vertices: [...S(), ...Bx()] }]),
      ]),
    );
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年'),
    ]);
    dropB(app, 1200);
    expect(existsIn(app.root, 'P')).toEqual(['1000-1200']);
    expectClean(app, before);
  });

  it('入れ子: 連合 U ＞ 国 P ＞ 州 B だけなら、P も U も消える', () => {
    const app = new VanishApp(
      aligned([
        hist('U', [
          {
            year: 1000,
            features: [aggOf('U'), aggOf('P', 'U'), lb('P')],
            vertices: [...S(), ...Bx()],
          },
        ]),
      ]),
    );
    expect(issues(app.root)).toEqual([]);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved(['Pの名', 'Uの名'].join(REPARENT_TEXT.nameSeparator), 'この年'),
    ]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'U', 1000)).toEqual(['P']);
    expect(standingChildIdsAt(app.root, 'U', 1200)).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1200)).toBeNull();
    expectClean(app, before);
  });

  it('入れ子: 連合 U にほかの国 Q が居れば、P だけ消えて U の一覧から外れる', () => {
    const app = new VanishApp(
      aligned([
        hist('U', [
          {
            year: 1000,
            features: [aggOf('U'), aggOf('P', 'U'), lb('P'), lq('U')],
            vertices: [...S(), ...Bx(), ...Qx()],
          },
        ]),
      ]),
    );
    expect(issues(app.root)).toEqual([]);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年'),
    ]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'U', 1000)).toEqual(['P', 'Q']);
    expect(standingChildIdsAt(app.root, 'U', 1200)).toEqual(['Q']);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toBeNull();
    expectClean(app, before);
  });

  it('連合 U の下に空の集約地物 Q の記録があっても、P が消えると U も消える', () => {
    const app = new VanishApp(
      aligned([
        hist('U', [
          {
            year: 1000,
            features: [aggOf('U'), aggOf('P', 'U'), aggOf('Q', 'U'), lb('P')],
            vertices: [...S(), ...Bx()],
          },
        ]),
      ]),
    );
    // Q は前から壊れた記録（画面では、自分の歴史の P の開始年を前へ動かすなどで作れる。B74）。
    const broken = issues(app.root);
    expect(broken).toEqual([`shape-preservation/${NEVER_EXISTS_DETAIL.Aggregate}[Q]@`]);
    expect(sliceDeleteEmptiedNotice(app.root, F('B'), Y(1200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved(['Pの名', 'Uの名'].join(REPARENT_TEXT.nameSeparator), 'この年'),
    ]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'U', 1200)).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1200)).toBeNull();
    expect(childIdsAt(app.root, 'Q', 1200)).toEqual([]);
    expect(issues(app.root).filter((i) => !i.startsWith(`shape-preservation/${NEVER_EXISTS_DETAIL.Aggregate}[Q]`))).toEqual([]);
  });

  it('後の年の錨（1500 年）で州 B がまた現れると、P は B が居ない間だけ消え、1500 年に戻る', () => {
    const app = new VanishApp(aligned([hist('P', [onlyB(1000), onlyB(1500)])]));
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年'),
      REPARENT_STRINGS.previewEmptiedReturns('Pの名', formatTimePoint(Y(1500))),
    ]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['B']);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1500)).toEqual(['B']);
    expectClean(app, before);
  });

  it('一度戻ってまた消える上位領域は、戻る年と再び消える年の両方を言う（B339）', () => {
    // 集約地物 P の下位領域 A・B。A は 2501 年から P の下、3500 年に最上位へ移る記録を持つ。
    // 2500 年に B の形を無くすと、P は 2500 年に消え、2501 年に戻り、3500 年からまた消える。
    const app = new VanishApp(
      aligned([
        hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
        hist('A', [
          { year: 2501, features: [la('P')], vertices: A5() },
          { year: 3500, features: [la()], vertices: A5() },
        ]),
        hist('B', [{ year: 1000, features: [lb('P')], vertices: [...S(), ...Bx()] }]),
      ]),
    );
    expect(sliceDeleteEmptiedNotice(app.root, F('B'), Y(2500), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年'),
      REPARENT_STRINGS.previewEmptiedReturns('Pの名', formatTimePoint(Y(2501))),
      '「Pの名」は再び下位領域をすべて失うため、3500年から存在しなくなります。',
    ]);
  });

  it('穴・飛び地の道具で、唯一の下位領域の最後の外周を削除しても同じ', () => {
    const app = new VanishApp(aligned([hist('P', [onlyB(1000)])]));
    const before = app.root;
    expect(app.deleteLastOuter('B', 1200)).toBe('committed');
    expect(existsIn(app.root, 'P')).toEqual(['1000-1200']);
    expectClean(app, before);
  });
});

describe('H2 の審査の指摘: 確定の年には兄弟が居るが、兄弟が先に居なくなった後の年だけ下位領域が 0 になる', () => {
  /** 国 P（州 A・B。どれも自分の歴史を持つ）。`bLater` があれば B は 1800 年の錨も持つ。`inU` なら P は連合 U の下。 */
  const ownAB = (opts: { readonly bLater?: boolean; readonly inU?: boolean } = {}) =>
    aligned([
      ...(opts.inU === true ? [hist('U', [{ year: 1000, features: [aggOf('U')], vertices: [] }])] : []),
      hist('P', [{ year: 1000, features: [aggOf('P', opts.inU === true ? 'U' : undefined)], vertices: [] }]),
      hist('A', [{ year: 1000, features: [la('P')], vertices: A5() }]),
      hist('B', [
        { year: 1000, features: [lb('P')], vertices: [...S(), ...Bx()] },
        ...(opts.bLater === true ? [{ year: 1800, features: [lb('P')], vertices: [...S(), ...Bx()] }] : []),
      ]),
    ]);
  /** 1500 年に A の形を無くす（P は B が残るので残る）。 */
  const afterA = (app: VanishApp) => {
    expect(app.deleteVertices('A', 1500, ['a0', 'a3', 'a4']).status).toBe('committed');
    expect(issues(app.root)).toEqual([]);
  };
  const endsLine = (name: string, year: number) => PROPERTY_STRINGS.endHereImpactCascaded(name, formatTimePoint(Y(year)));
  const returnsLine = (name: string, year: number) =>
    PROPERTY_STRINGS.endHereImpactCascadedReturns(name, formatTimePoint(Y(year)));

  it('後ろが全部空: 1200 年に B を無くすと、P は 1500 年から消える。確認はそれを言う', () => {
    const app = new VanishApp(ownAB());
    afterA(app);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([endsLine('Pの名', 1500)]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expect(standingChildIdsAt(app.root, 'P', 1500)).toBeNull();
    expect(existsIn(app.root, 'P')).toEqual(['1000-1500']);
    expectClean(app, before);
  });

  it('途中だけ空: B が 1800 年の錨で戻るなら、P は 1500〜1800 年だけ消え、1800 年に戻る', () => {
    const app = new VanishApp(ownAB({ bLater: true }));
    afterA(app);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([
      endsLine('Pの名', 1500),
      returnsLine('Pの名', 1800),
    ]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'P', 1200)).toEqual(['A']);
    expect(standingChildIdsAt(app.root, 'P', 1500)).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1800)).toEqual(['B']);
    expectClean(app, before);
  });

  it('入れ子: 連合 U ＞ 国 P なら、U も 1500 年から消える', () => {
    const app = new VanishApp(ownAB({ inU: true }));
    afterA(app);
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1200), calendar)).toEqual([
      endsLine('Pの名', 1500),
      endsLine('Uの名', 1500),
    ]);
    dropB(app, 1200);
    expect(standingChildIdsAt(app.root, 'U', 1200)).toEqual(['P']);
    expect(standingChildIdsAt(app.root, 'U', 1500)).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1500)).toBeNull();
    expectClean(app, before);
  });
});

describe('H4 の下位領域の形: 形を無くした州の前の錨を削除すると、上位領域の下位領域でもなくなる', () => {
  const own = (children: readonly string[]) =>
    aligned([
      hist('P', [{ year: 1000, features: [aggOf('P')], vertices: [] }]),
      ...(children.includes('A') ? [hist('A', [{ year: 1000, features: [la('P')], vertices: A5() }])] : []),
      hist('B', [{ year: 1000, features: [lb('P')], vertices: [...S(), ...Bx()] }]),
    ]);

  it('ほかの州 A が居れば、P は残り、どの年の一覧からも B が外れる', () => {
    const app = new VanishApp(own(['A', 'B']));
    dropB(app, 1200);
    const before = app.root;
    expect(app.deleteAnchor('B', 1000)).toBe('committed');
    expect(starts(app.root, 'B')).toBeNull();
    expect(standingChildIdsAt(app.root, 'P', 1000)).toEqual(['A']);
    expectClean(app, before);
  });

  it('B が唯一の下位領域なら、P もどの年にも居なくなる', () => {
    const app = new VanishApp(own(['B']));
    dropB(app, 1200);
    expect(existsIn(app.root, 'P')).toEqual(['1000-1200']);
    const before = app.root;
    expect(app.deleteAnchor('B', 1000)).toBe('committed');
    expect(starts(app.root, 'B')).toBeNull();
    expect(starts(app.root, 'P')).toBeNull();
    expectClean(app, before);
  });
});

describe('形を無くして一緒に存在しなくなった上位領域は、記録を切らず、州が戻る年に存在する（問 2 の段 Q2-8）', () => {
  /** 連合 U ＞ 国 P ＞ 州 B だけ。 */
  const nested = () =>
    aligned([
      hist('U', [
        { year: 1000, features: [aggOf('U'), aggOf('P', 'U'), lb('P')], vertices: [...S(), ...Bx()] },
      ]),
    ]);

  it('州の形を無くしても、国と連合の記録は終わらない。その年から存在しないと読む', () => {
    const app = new VanishApp(nested());
    const before = app.root;
    dropB(app, 1200);
    expect(starts(app.root, 'P')).toEqual(['1000']);
    expect(starts(app.root, 'U')).toEqual(['1000']);
    expect(existing(app.root, 1100)).toEqual(['B', 'P', 'U']);
    expect(existing(app.root, 1200)).toEqual([]);
    expectClean(app, before);
  });

  it('州の内容の無い歴史の錨を削除すると、国と連合がその年から存在し、記録は形を無くす前と同じになる', () => {
    const app = new VanishApp(nested());
    const original = app.root;
    dropB(app, 1200);
    const before = app.root;
    expect(app.deleteAnchor('B', 1200)).toBe('committed');
    expect(existing(app.root, 1200)).toEqual(['B', 'P', 'U']);
    expect(projectsEqual(app.root, original)).toBe(true);
    expectClean(app, before);
  });

  it('州の内容の無い歴史の錨の開始年を後ろへ動かすと、国と連合は動かした年まで存在する', () => {
    const app = new VanishApp(nested());
    dropB(app, 1200);
    const before = app.root;
    expect(app.changeStart('B', 1200, 1300)).toBe('committed');
    expect(existing(app.root, 1250)).toEqual(['B', 'P', 'U']);
    expect(existing(app.root, 1300)).toEqual([]);
    expectClean(app, before);
  });

  it('ただ 1 つの州の、ただ 1 本の歴史の錨の年に形を無くすと、国と連合の記録も無くなる。確認はそれを言う（B576）', () => {
    const app = new VanishApp(nested());
    const before = app.root;
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1000), calendar)).toEqual([
      '集約地物「Pの名・Uの名」は下位領域がすべてなくなるため、どの年にも存在しなくなり、記録も同時に削除されます。',
    ]);
    dropB(app, 1000);
    expect(app.root.histories).toEqual([]);
    expectClean(app, before);
  });

  it('州 B が後の年に国 P の上位領域になっていても、形を無くす州 B 自身を、存在しなくなる上位領域に数えない（B736）', () => {
    const own = [...S(), ...Bx()];
    const app = new VanishApp(project([
      hist('P', [
        { year: 1000, end: 1100, features: [aggOf('P')], vertices: [] },
        { year: 1300, features: [aggOf('P', 'B')], vertices: [] },
      ]),
      hist('B', [
        { year: 1000, end: 1100, features: [lb('P')], vertices: own },
        { year: 1300, features: [aggOf('B')], vertices: [] },
      ]),
      hist('A', [{ year: 1300, features: [la('P')], vertices: A5() }]),
      hist('D', [{ year: 1300, features: [leafOf('D', ['s0', 'b1', 'b2', 's1'], { parent: 'B', directDomain: true })], vertices: own }]),
    ]));
    const before = app.root;
    expect(issues(before)).toEqual([]);
    expect(sliceDeleteEmptiedNotice(before, F('B'), Y(1000), calendar)).toEqual([
      REPARENT_STRINGS.previewAutoRemoved('Pの名', 'この年'),
      REPARENT_STRINGS.previewEmptiedReturns('Pの名', formatTimePoint(Y(1300))),
    ]);
    dropB(app, 1000);
    expect(existing(app.root, 1000)).toEqual([]);
    expect(existing(app.root, 1300)).toEqual(existing(before, 1300));
    expectClean(app, before);
  });
});
