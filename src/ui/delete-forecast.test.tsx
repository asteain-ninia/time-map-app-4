// 全部の年の削除の確認に出す影響の一覧は、確定と同じ命令の結果から数える（B293）。
//
// 現状.md の B293 の例を、画面と同じ道（`forecastDeleteForRoot` → `buildDeleteImpactView`、確定は
// `createDeleteFeatureCommandForRoot`）で固定する。一部の年だけ消える上位領域の文が、実際に残る年と合うこと
// （B484）も同じ道で固定する。

import { describe, expect, it, vi } from 'vitest';

import { deleteFeatureFromHistories } from '../domain/deletion/index';
import type { FeatureId } from '../domain/ids';

import type { DomainRoot } from './consistency-context';
import { forecastDeleteForRoot } from './delete-forecast';
import { createDeleteFeatureCommandForRoot, tryCreateDeleteFeatureCommandForRoot } from './delete-feature-command';
import { F, Y, aggOf, hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { featureExistsAt } from './live-lookup';
import { PROPERTY_STRINGS, buildDeleteImpactView } from './property/index';

vi.mock('../domain/deletion/index', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../domain/deletion/index')>();
  return { ...actual, deleteFeatureFromHistories: vi.fn(actual.deleteFeatureFromHistories) };
});

const nameOf = (id: FeatureId): string => `${String(id)}の名`;

function autoLines(root: DomainRoot, target: string): readonly string[] {
  const view = buildDeleteImpactView({ ...forecastDeleteForRoot(root, F(target)), targetName: nameOf(F(target)), nameOf });
  return view.groups.find((g) => g.testId === 'auto')?.lines ?? [];
}

/**
 * 上位領域 P の下位領域が年ごとに入れ替わる根。`spans` は下位領域ごとの、P の下に居る区間（終わりの無い区間は
 * null）。P の記録は、下位領域の顔ぶれが変わる年ごとに書く。
 */
function relay(spans: Readonly<Record<string, readonly (readonly [number, number | null])[]>>): DomainRoot {
  const ids = Object.keys(spans);
  const years = [...new Set(ids.flatMap((id) => spans[id]!.flatMap(([s, e]) => (e === null ? [s] : [s, e]))))].sort(
    (x, y) => x - y,
  );
  const childrenAt = (year: number): string[] =>
    ids.filter((id) => spans[id]!.some(([s, e]) => s <= year && (e === null || year < e)));
  return project([
    hist('P', years.map((year) => ({ year, features: [aggOf('P', childrenAt(year))], vertices: [] }))),
    ...ids.map((id, i) => {
      const x = i * 20;
      const ring = [0, 1, 2, 3].map((k) => `${id}${String(k)}`);
      const vertices = verts([[ring[0]!, x, 0], [ring[1]!, x + 10, 0], [ring[2]!, x + 10, 10], [ring[3]!, x, 10]]);
      return hist(
        id,
        spans[id]!.map(([year, end]) => ({
          year,
          ...(end === null ? {} : { end }),
          features: [leafOf(id, ring, { parent: 'P' })],
          vertices,
        })),
      );
    }),
  ]);
}

/** 確定した後の根で、P が居る年・居ない年。 */
function presenceOfP(root: DomainRoot, target: string, years: readonly number[]): readonly boolean[] {
  const after = createDeleteFeatureCommandForRoot(root, F(target))!.execute(root).state;
  return years.map((year) => featureExistsAt(after, Y(year), F('P')));
}

/** A・B を束ねる P、P だけを束ねる U。2999 年に B が最上位へ移る。 */
function parentOfParent(): DomainRoot {
  const a = verts([['a0', 0, 0], ['a1', 10, 0], ['a2', 10, 10], ['a3', 0, 10]]);
  const b = verts([['b0', 20, 0], ['b1', 30, 0], ['b2', 30, 10], ['b3', 20, 10]]);
  const ring = (prefix: string): string[] => [0, 1, 2, 3].map((i) => `${prefix}${String(i)}`);
  return project([
    hist('A', [{ year: 1000, features: [leafOf('A', ring('a'), { parent: 'P' })], vertices: a }]),
    hist('B', [
      { year: 1000, features: [leafOf('B', ring('b'), { parent: 'P' })], vertices: b },
      { year: 2999, features: [leafOf('B', ring('b'))], vertices: b },
    ]),
    hist('P', [
      { year: 1000, features: [aggOf('P', ['A', 'B'], 'U')], vertices: [] },
      { year: 2999, features: [aggOf('P', ['A'], 'U')], vertices: [] },
    ]),
    hist('U', [{ year: 1000, features: [aggOf('U', ['P'])], vertices: [] }]),
  ]);
}

describe('全部の年の削除の確認は、確定と同じ数え方で言う（B293）', () => {
  it('州 A を消す確認は、下位領域を全て失う上位領域 P と、P だけを束ねる上位領域 U の両方を言う', () => {
    const root = parentOfParent();
    expect(autoLines(root, 'A')).toEqual([
      '2 件（Pの名・Uの名）は、下位領域がすべてなくなる年から存在しなくなります（それより古い年の記録は残ります）',
    ]);

    // 確定すると、言ったとおり P も U も 2999 年から居ない。
    const after = createDeleteFeatureCommandForRoot(root, F('A'))!.execute(root).state;
    for (const id of ['P', 'U']) {
      expect(featureExistsAt(after, Y(2998), F(id))).toBe(true);
      expect(featureExistsAt(after, Y(2999), F(id))).toBe(false);
    }
  });

  it('残るのが新しい年だけなら「それより新しい年の記録は残ります」と言う（B484）', () => {
    // A は 1000〜2000 年、B は 2000 年から。A を消すと、P は 1000〜2000 年に居なくなり、2000 年からは居続ける。
    const root = relay({ A: [[1000, 2000]], B: [[2000, null]] });
    expect(autoLines(root, 'A')).toEqual([
      '1 件（Pの名）は、下位領域がすべてなくなる年だけ存在しなくなります（それより新しい年の記録は残ります）',
    ]);
    expect(presenceOfP(root, 'A', [1500, 2500])).toEqual([false, true]);
  });

  it('残るのが古い年と新しい年の両方なら「ほかの年の記録は残ります」と言う（B484）', () => {
    const root = relay({ B: [[1000, 1200]], A: [[1200, 1400]], C: [[1400, null]] });
    expect(autoLines(root, 'A')).toEqual([
      '1 件（Pの名）は、下位領域がすべてなくなる年だけ存在しなくなります（ほかの年の記録は残ります）',
    ]);
    expect(presenceOfP(root, 'A', [1100, 1300, 1500])).toEqual([true, false, true]);
  });

  it('途中の年だけ残るときも「ほかの年の記録は残ります」と言う（B484）', () => {
    const root = relay({ A: [[1000, 1200], [1400, null]], B: [[1200, 1400]] });
    expect(autoLines(root, 'A')).toEqual([
      '1 件（Pの名）は、下位領域がすべてなくなる年だけ存在しなくなります（ほかの年の記録は残ります）',
    ]);
    expect(presenceOfP(root, 'A', [1100, 1300, 1500])).toEqual([false, true, false]);
  });

  it('残るのが古い年だけなら「それより古い年の記録は残ります」と言う（B484）', () => {
    const root = relay({ B: [[1000, 1500]], A: [[1500, null]] });
    expect(autoLines(root, 'A')).toEqual([
      '1 件（Pの名）は、下位領域がすべてなくなる年から存在しなくなります（それより古い年の記録は残ります）',
    ]);
    expect(presenceOfP(root, 'A', [1200, 1700])).toEqual([true, false]);
  });

  it('下位領域の残る上位領域は言わない', () => {
    expect(autoLines(parentOfParent(), 'B')).toEqual([PROPERTY_STRINGS.impactAutoRemovedNone]);
  });

  it('どこにも居ない地物では、一緒に消えるものは無い', () => {
    const forecast = forecastDeleteForRoot(parentOfParent(), F('居ない地物'));
    expect(forecast.cascade).toEqual({ autoRemovedIds: [], partlyRemoved: [] });
  });

  it('命令の構築が断るとき（B295）は、投げずに、一緒に消えるものの群を出さない', () => {
    // 断る記録は見つかっていないので、記録の組み立てを投げさせる。
    const root = parentOfParent();
    vi.mocked(deleteFeatureFromHistories).mockImplementation(() => {
      throw new Error('組み立ての中の不具合');
    });
    const refused = tryCreateDeleteFeatureCommandForRoot(root, F('A')).kind;
    const forecast = forecastDeleteForRoot(root, F('A'));
    vi.mocked(deleteFeatureFromHistories).mockRestore();
    expect(refused).toBe('refused');
    expect(forecast.cascade).toBeNull();
    const view = buildDeleteImpactView({ ...forecast, targetName: 'Aの名', nameOf });
    expect(view.groups.find((g) => g.testId === 'auto')?.lines).toEqual([]);
    // 実行は止めない（確定すると、今までどおり状態行に断りが出る）。
    expect(view.blockedReason).toBeNull();
  });
});
