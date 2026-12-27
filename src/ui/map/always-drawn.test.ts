// 「選択したものは必ず地図に見える」の規則（増分 4 の中身 9 / 設計書 §D.6）。
//
// ここで固定するのは 3 つ:
//   1. 必ず描く集合 ＝ 選択中の地物と **根までの道筋**（親を落とすと、どの国の中に
//      あるのか分からない）
//   3. **重ね順を保ったまま描画列の最後へ**（道筋の中どうしの前後関係は導出どおり）
//   - 何も移すものが無ければ **同じ配列を返す**（描画の memo を無駄に外さない）

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { createLeafFeature } from '../../domain/feature';
import { buildForest } from '../../domain/hierarchy/forest';
import { asFeatureId, type FeatureId } from '../../domain/ids';
import { createShape } from '../../domain/ring';

import { DISPLAY_VERDICT } from '../../domain/display';

import {
  alwaysDrawnIds,
  describeForcedDraw,
  missingAlwaysDrawnDecisions,
  raiseAlwaysDrawn,
} from './always-drawn';

const attrs = createBasicAttributes('X', 0, 100);
const color = createColorInfo(true, '#111111', '#222222', '#333333');
const f = (s: string): FeatureId => asFeatureId(s);

function forestOf(pairs: readonly [string, string | null][]) {
  return buildForest(
    pairs.map(([id, parent]) =>
      parent === null
        ? createLeafFeature(f(id), attrs, color, createShape())
        : createLeafFeature(f(id), attrs, color, createShape(), { parentId: f(parent) }),
    ),
  );
}

describe('必ず描く集合（設計書 §D.6 の規則 1）', () => {
  it('選んでいなければ空', () => {
    expect(alwaysDrawnIds(forestOf([['a', null]]), null).size).toBe(0);
  });

  it('選択中の地物と、根までの道筋が入る', () => {
    const forest = forestOf([
      ['root', null],
      ['mid', 'root'],
      ['leaf', 'mid'],
      ['other', null],
    ]);
    const ids = alwaysDrawnIds(forest, f('leaf'));
    expect([...ids].sort()).toEqual([f('leaf'), f('mid'), f('root')].sort());
    expect(ids.has(f('other'))).toBe(false);
  });

  it('森に居ない地物（点情報・線情報）は自分 1 件だけ', () => {
    const ids = alwaysDrawnIds(forestOf([['a', null]]), f('point-1'));
    expect([...ids]).toEqual([f('point-1')]);
  });

  it('親子が循環していても止まる（教訓 5.28）', () => {
    const ids = alwaysDrawnIds(
      forestOf([
        ['a', 'b'],
        ['b', 'a'],
      ]),
      f('a'),
    );
    expect(ids.size).toBeLessThanOrEqual(2);
  });
});

describe('重ね順（設計書 §D.6 の規則 3）', () => {
  const drawn = [{ id: 'p' }, { id: 'x' }, { id: 'c' }, { id: 'y' }];
  const idOf = (i: { id: string }): FeatureId => f(i.id);

  it('必ず描くものを、順序を保ったまま末尾へまとめて重ねる', () => {
    const out = raiseAlwaysDrawn(drawn, new Set([f('p'), f('c')]), idOf);
    expect(out.map((i) => i.id)).toEqual(['x', 'y', 'p', 'c']);
  });

  it('**道筋の中どうしの前後関係は、集合の並び（根が下、選んだ地物が上）に従う**', () => {
    // 元の描画列の並びは地物の並び順で、深さの順ではない。後から作った上位領域
    // （所属変更の「新しい上位領域を作る」）は下位領域より後ろに並ぶので、元の並びを
    // 保つと上位領域が選んだ地物の上に重なり、選んだ面が隠れた（マニュアルの見本 03・04）。
    const out = raiseAlwaysDrawn(drawn, new Set([f('c'), f('p')]), idOf);
    expect(out.map((i) => i.id).slice(2)).toEqual(['c', 'p']);
  });

  it('必ず描く集合は根から選んだ地物の順に並ぶので、そのまま重ね順になる', () => {
    const forest = forestOf([
      ['leaf', 'mid'],
      ['other', null],
      ['root', null],
      ['mid', 'root'],
    ]);
    const path = alwaysDrawnIds(forest, f('leaf'));
    expect([...path]).toEqual([f('root'), f('mid'), f('leaf')]);
    const list = [{ id: 'leaf' }, { id: 'other' }, { id: 'root' }, { id: 'mid' }];
    expect(raiseAlwaysDrawn(list, path, idOf).map((i) => i.id)).toEqual([
      'other',
      'root',
      'mid',
      'leaf',
    ]);
  });

  it('必ず描くものが無ければ同じ配列をそのまま返す（memo を外さない）', () => {
    expect(raiseAlwaysDrawn(drawn, new Set(), idOf)).toBe(drawn);
    expect(raiseAlwaysDrawn(drawn, new Set([f('zzz')]), idOf)).toBe(drawn);
  });
});

describe('描画列に入っていない道筋の地物（形を別に解いて足すもの）と、塗るか枠線だけか（B128）', () => {
  // root ─ mid ─┬ leaf
  //             └ side
  const forest = forestOf([
    ['leaf', 'mid'],
    ['side', 'mid'],
    ['mid', 'root'],
    ['root', null],
  ]);
  const areas = new Set<FeatureId>([f('root'), f('mid'), f('leaf'), f('side')]);
  const pathTo = (id: string) => alwaysDrawnIds(forest, f(id));
  const keys = (m: ReadonlyMap<FeatureId, unknown>) => [...m.keys()];

  it('深さで畳まれた選択（根だけ描かれている）: 選んだ地物は塗り、途中の上位領域は枠線だけ。根から選んだ地物の順', () => {
    const missing = missingAlwaysDrawnDecisions(pathTo('leaf'), f('leaf'), new Set([f('root')]), null, areas, forest);
    expect(keys(missing.filled)).toEqual([f('leaf')]);
    expect(keys(missing.outlined)).toEqual([f('mid')]);
    for (const d of [...missing.filled.values(), ...missing.outlined.values()]) {
      expect(d.verdict).toBe(DISPLAY_VERDICT.Real);
      expect(d.emphasized).toBe(false);
    }
  });

  it('深さで開いている上位領域（下位領域が描かれている）は、塗らずに枠線だけ', () => {
    const drawn = new Set([f('leaf'), f('side')]);
    const missing = missingAlwaysDrawnDecisions(pathTo('leaf'), f('leaf'), drawn, null, areas, forest);
    expect(keys(missing.filled)).toEqual([]);
    expect(keys(missing.outlined)).toEqual([f('root'), f('mid')]);
  });

  it('深さで開いている集約地物そのものを選んでいるときも、塗らずに枠線だけ', () => {
    const drawn = new Set([f('leaf'), f('side')]);
    const missing = missingAlwaysDrawnDecisions(pathTo('mid'), f('mid'), drawn, null, areas, forest);
    expect(keys(missing.filled)).toEqual([]);
    expect(keys(missing.outlined)).toEqual([f('root'), f('mid')]);
  });

  it('下位領域が全部表示条件で隠れている選んだ集約地物は、開いていない（塗る）', () => {
    const drawn = new Set([f('leaf'), f('side')]);
    const missing = missingAlwaysDrawnDecisions(pathTo('mid'), f('mid'), drawn, new Set(), areas, forest);
    expect(keys(missing.filled)).toEqual([f('mid')]);
    expect(keys(missing.outlined)).toEqual([f('root')]);
  });

  it('描かれている上位領域が表示条件で隠れていれば枠線だけにし、選んだ地物そのものは足さない（B332）', () => {
    const missing = missingAlwaysDrawnDecisions(pathTo('leaf'), f('leaf'), areas, new Set([f('mid')]), areas, forest);
    expect(keys(missing.filled)).toEqual([]);
    expect(keys(missing.outlined)).toEqual([f('root')]);
  });

  it('面情報でないもの（点情報・線情報）は足さない', () => {
    const missing = missingAlwaysDrawnDecisions(new Set([f('pt')]), f('pt'), new Set(), null, areas, forest);
    expect(missing.filled.size + missing.outlined.size).toBe(0);
  });

  it('全部描かれていれば空', () => {
    const missing = missingAlwaysDrawnDecisions(pathTo('leaf'), f('leaf'), areas, null, areas, forest);
    expect(missing.filled.size + missing.outlined.size).toBe(0);
  });
});

describe('状態行の知らせ（設計書 §D.6 の規則 2）', () => {
  it('普通に描かれているときは何も言わない', () => {
    expect(
      describeForcedDraw(new Set([f('a')]), f('a'), 1, () => '出た'),
    ).toBeNull();
  });

  it('描かれていないときだけ、深さを添えて言う', () => {
    expect(
      describeForcedDraw(new Set([f('b')]), f('a'), 1, (d) => `深さ ${String(d)}`),
    ).toBe('深さ 1');
  });

  it('深さが引けないときも黙らない', () => {
    expect(
      describeForcedDraw(new Set(), f('a'), null, (d) => (d === null ? '深さ不明' : 'x')),
    ).toBe('深さ不明');
  });
});
