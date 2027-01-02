// 残す側の面が多いとき、合わせて全部覆われるかの判定が、引き算を繰り返さないこと（B728）。
//
// 判定は、残す側の面を 1 枚ずつ引き、覆われなければ始める面を替えて繰り返すので、引き算が面の数の 2 乗まで増える。
// 広さだけで必ず残ると言えるときは引かない。時間ではなく、引き算の回数で見る。
import { beforeEach, describe, expect, it, vi } from 'vitest';

const work = vi.hoisted(() => ({ differences: 0, planarCuts: 0 }));
vi.mock('../domain/world-ring/world-area-ops', async (original) => {
  const real = await original<typeof import('../domain/world-ring/world-area-ops')>();
  return {
    ...real,
    combineWorldAreasSteps: (...args: Parameters<typeof real.combineWorldAreasSteps>) => {
      if (args[0] === 'difference') work.differences += 1;
      return real.combineWorldAreasSteps(...args);
    },
  };
});

vi.mock('../domain/promotion/subtract-across-seam', async (original) => {
  const real = await original<typeof import('../domain/promotion/subtract-across-seam')>();
  return {
    ...real,
    subtractAcrossSeam: (...args: Parameters<typeof real.subtractAcrossSeam>) => {
      work.planarCuts += 1;
      return real.subtractAcrossSeam(...args);
    },
  };
});

import { conflictIdFor, type ResolutionRow } from '../domain/consistency/index';
import { asRingId, asVertexId } from '../domain/ids';
import type { DomainRoot } from './consistency-context';
import { applyResolutionAt } from './consistency-resolution';
import { F, project, Y } from './fixtures-vanish-shape';
import { box, circle, face, N, oneYear, type RingSpec } from './fixtures-world-circling';
import { featureByIdAt } from './live-lookup';

/** `target` に対し、`kept` をすべて残して削る行を順に適用する。最初の行の区切りの数も返す。 */
function trimAll(target: RingSpec, kept: readonly RingSpec[]): { root: DomainRoot | undefined; firstSteps: number } {
  let root: DomainRoot | undefined = project([face('A', target), ...kept.map((k, i) => face(`K${String(i)}`, k))].map((f) => oneYear(f)));
  const rows = kept.map((_, i): ResolutionRow => {
    const [a, b] = [F(`K${String(i)}`), F('A')];
    const id = conflictIdFor(a, b);
    return {
      conflict: {
        id, kind: 'terminal-overlap', slices: [Y(1000)], overlap: [],
        time: { kind: 'range', from: Y(1000), spans: [{ from: Y(1000), until: null }] },
        a: { featureId: a, displayName: 'K' }, b: { featureId: b, displayName: 'A' },
      },
      resolution: { conflictId: id, priorityFeatureId: a, adjustFeatureId: b },
    };
  });
  const start = root;
  let n = 0;
  const apply = applyResolutionAt({
    getRoot: () => start,
    nextVertexId: () => asVertexId(`nv${String((n += 1))}`),
    nextRingId: () => asRingId(`nr${String((n += 1))}`),
  }, Y(1000));
  let firstSteps = 0;
  for (const [i, { conflict, resolution }] of rows.entries()) {
    if (root === undefined) break;
    const steps = apply.steps(root, conflict, resolution, rows);
    let step = steps.next();
    for (; step.done !== true; step = steps.next()) if (i === 0) firstSteps += 1;
    root = step.value;
  }
  return { root, firstSteps };
}
const remains = (root: DomainRoot | undefined): boolean => {
  expect(root).toBeDefined();
  return featureByIdAt(root!, Y(1000), F('A')) !== undefined;
};
/** 北緯 60 度から北の土地を、経度 30 度ごとに分けた 12 枚。`south` と `north` は南と北の端。 */
const sectors = (south = 60, north = 90): RingSpec[] =>
  Array.from({ length: 12 }, (_, i) => box(-180 + i * 30, south, -150 + i * 30, north));

describe('合わせて全部覆われるかの判定の、引き算の回数', () => {
  beforeEach(() => {
    work.differences = 0;
    work.planarCuts = 0;
  });

  // 残りがいつも一周の輪郭を持つように、極までは届かせない。
  it('残す側の面の広さの合計が足りなければ、判定では 1 度も引かず、行ごとの引き算だけを行う', () => {
    const kept = sectors(60, 80).slice(0, 9);
    expect(remains(trimAll(circle(60, N), kept).root)).toBe(true);
    expect(work.differences).toBe(kept.length);
  });

  it('広さの合計は足りるが大きく残るときは、1 通りだけ引いて、始める面を替えて繰り返さない', () => {
    // 南へはみ出す分で、合計は北の土地より広い。
    const kept = sectors(20, 80).slice(0, 9);
    expect(remains(trimAll(circle(60, N), kept).root)).toBe(true);
    expect(work.differences).toBeGreaterThan(kept.length);
    expect(work.differences).toBeLessThanOrEqual(2 * kept.length);
  });

  // 残す側の面は南へ長くはみ出すので、面積の合計は削る面より大きい。10 枚目の位置が空いている。
  const strips = (): RingSpec[] => Array.from({ length: 9 }, (_, i) => box(i * 4, -30, i * 4 + 4, 10));
  it.each([
    ['', []],
    ['（自分と交わる輪郭で、広さを測れない面が混じる）', [{ at: [[0, -30], [4, -30], [4, 5], [2, 5], [2, -5], [6, -5], [6, 2], [0, 2]] }]],
  ] as const)('平らな面どうしで、どの面とも重ならない所が広く残るなら、判定では 1 度も引かない%s', (_name, crossed) => {
    const kept: RingSpec[] = [...strips(), ...crossed.map((k) => ({ at: k.at.map(([x, y]) => [x, y] as const) }))];
    expect(remains(trimAll(box(0, 0, 40, 10), kept).root)).toBe(true);
    expect(work.planarCuts).toBeLessThanOrEqual(kept.length);
  });

  it('判定の途中で、残す側の面 1 枚ごとに区切る', () => {
    const kept = sectors(20, 80).slice(0, 9);
    expect(trimAll(circle(60, N), kept).firstSteps).toBeGreaterThan(2 * kept.length);
  });
});

describe('引き算を省いても、判定の答えは変わらない', () => {
  it('ちょうど全部覆われる面は、存在しなくなる', () => {
    expect(remains(trimAll(circle(60, N), sectors()).root)).toBe(false);
  });

  it.each([1, 3, 1000])('幅が %d 目盛り足りなければ、残る', (cells) => {
    const kept = sectors();
    kept[4] = box(-60, 60, -30 - cells * 1e-7, 90);
    expect(remains(trimAll(circle(60, N), kept).root)).toBe(true);
  });

  it('極の角が経線にそろっていない面は、読み方で広さが変わるので、広さで決めずに引いて確かめる', () => {
    const lat = 65.4809486;
    const kept: RingSpec[] = [
      { at: [[-180, lat], [-64.676108, lat], [-64.1321227, 90], [-180, 90]] },
      { at: [[108.5074476, 63.3855101], [180, 63.3855101], [180, 90], [107.8882441, 90]] },
      { at: [[-64.676108, 63.5847017], [108.5074476, 63.5847017], [107.8882441, 90], [-64.1321227, 90]] },
    ];
    expect(remains(trimAll(circle(lat, N), kept).root)).toBe(false);
  });
});
