// 名前の置き方の計算を、描画の合間に進める順番と、計算し直す条件（FR-86 / NFR 5.1）。

import { afterEach, describe, expect, it, vi } from 'vitest';

import type { GeoMultiPolygon } from '../domain/geometry/types';

import { placeName } from './name-placement';
import { NamePlanner, type NameRequest } from './name-planner';

vi.mock('./name-placement', async (original) => {
  const real = await original<typeof import('./name-placement')>();
  return { ...real, placeName: vi.fn(real.placeName) };
});

const box = (west: number, south: number, east: number, north: number): GeoMultiPolygon => [
  [[{ lon: west, lat: south }, { lon: east, lat: south }, { lon: east, lat: north }, { lon: west, lat: north }]],
];

/** 時計は読むたびに 1ms 進む。予約された処理は `run` で 1 つずつ動かす。 */
function harness() {
  let time = 0;
  let readings = 0;
  let pending: (() => void) | null = null;
  let ready = 0;
  const planner = new NamePlanner({
    schedule: (run) => {
      if (pending !== null) throw new Error('予約が 2 つになった');
      pending = run;
      return () => {
        pending = null;
      };
    },
    now: () => {
      readings += 1;
      return (time += 1);
    },
    onReady: () => {
      ready += 1;
    },
  });
  const run = (): boolean => {
    const next = pending;
    pending = null;
    next?.();
    return next !== null;
  };
  return {
    planner,
    run,
    runAll: (): number => {
      let count = 0;
      while (run()) count += 1;
      return count;
    },
    frame: (requests: readonly NameRequest[], { minFontDeg = 0.1, paused = false } = {}) => {
      planner.beginFrame();
      const placed = requests.map((r) => planner.placementOf(r, minFontDeg));
      planner.endFrame(paused);
      return placed;
    },
    waiting: () => pending !== null,
    readyCount: () => ready,
    readingsOf: (work: () => void): number => {
      const before = readings;
      work();
      return readings - before;
    },
  };
}

const NATION: NameRequest = { id: 'a', shape: box(0, 0, 30, 10), name: 'デーレ国' };

describe('計算の進め方', () => {
  it('初めての名前は描かず、計算が終わったら描き直しを頼む', () => {
    const h = harness();
    expect(h.frame([NATION])).toEqual([null]);
    expect(h.readyCount()).toBe(0);
    h.runAll();
    expect(h.readyCount()).toBe(1);
    expect(h.frame([NATION])[0]?.glyphs).toHaveLength(4);
    expect(h.waiting()).toBe(false);
  });

  it('1 回の枠で全部を計算せず、短く区切る', () => {
    const h = harness();
    h.frame([NATION]);
    expect(h.readingsOf(h.run)).toBeLessThan(12);
    expect(h.waiting()).toBe(true);
    expect(h.runAll()).toBeGreaterThan(3);
  });

  it('大きく見える名前から計算する', () => {
    const h = harness();
    const small: NameRequest = { id: 'b', shape: box(40, 0, 46, 2), name: 'エテ国' };
    h.frame([small, NATION]);
    while (h.readyCount() === 0) h.run();
    const [first, second] = h.frame([small, NATION]);
    expect(second).not.toBeNull();
    expect(first).toBeNull();
  });

  it('引いているあいだは進めず、離したあとの描画で続きを進める', () => {
    const h = harness();
    h.frame([NATION]);
    h.run();
    h.frame([NATION], { paused: true });
    expect(h.waiting()).toBe(false);
    h.frame([NATION]);
    h.runAll();
    expect(h.frame([NATION])[0]).not.toBeNull();
  });

  it('画面から外れた名前の計算はやめる', () => {
    const h = harness();
    h.frame([NATION]);
    h.run();
    h.frame([]);
    h.runAll();
    expect(h.readyCount()).toBe(0);
  });

  it.each([['半角', ' '], ['全角', '\u3000'], ['幅の無い', '\u200b']])('%s空白だけの名前は、計算を頼まない', (_, name) => {
    const h = harness();
    expect(h.frame([{ ...NATION, name }])).toEqual([null]);
    expect(h.waiting()).toBe(false);
  });

  it('片付けたあとは何も動かない', () => {
    const h = harness();
    h.frame([NATION]);
    h.planner.dispose();
    expect(h.waiting()).toBe(false);
  });
});

describe('画面に入る面が多いとき', () => {
  const real = vi.mocked(placeName).getMockImplementation()!;
  afterEach(() => {
    vi.mocked(placeName).mockImplementation(real);
  });
  const nations = (count: number, west: number): NameRequest[] =>
    Array.from({ length: count }, (_, i) => ({ id: String(i), shape: box(west + i / 1000, 0, west + 10 + i / 1000, 10), name: '国' }));
  /** 計算の中身は省き、頼まれた順番と覚え方だけを見る。 */
  const skipPlacing = (): void => {
    const h = harness();
    h.frame([{ ...NATION, name: '国' }]);
    h.runAll();
    const name = h.frame([{ ...NATION, name: '国' }])[0]!;
    // eslint-disable-next-line require-yield
    vi.mocked(placeName).mockImplementation(function* () {
      return { kind: 'placed', name: { ...name }, largestFontDeg: 9 };
    });
  };

  it('5,000 件が見えていても、1 度ずつの計算で終わる', () => {
    skipPlacing();
    const h = harness();
    const many = nations(5000, 0);
    h.frame(many);
    h.runAll();
    const first = h.frame(many);
    expect(first).not.toContain(null);
    expect(h.waiting()).toBe(false);
    expect(h.frame(many).every((placed, i) => placed === first[i])).toBe(true);
    expect(h.waiting()).toBe(false);
  });

  it('5,000 件の形が一度に変わっても、計算が終わるまで前の置き方を描く', () => {
    skipPlacing();
    const h = harness();
    h.frame(nations(5000, 0));
    h.runAll();
    const before = h.frame(nations(5000, 0));
    expect(before).not.toContain(null);
    for (let i = 0; i < 3; i += 1) {
      expect(h.frame(nations(5000, 50)).every((placed, k) => placed === before[k])).toBe(true);
    }
  });

  it('画面から外れた結果は、古いものから忘れる', () => {
    skipPlacing();
    const h = harness();
    for (const west of [0, 50, 100]) {
      h.frame(nations(3000, west));
      h.runAll();
      h.frame(nations(3000, west));
    }
    h.frame(nations(3000, 100));
    expect(h.waiting()).toBe(false);
    h.frame(nations(3000, 0));
    expect(h.waiting()).toBe(true);
  });
});

describe('計算し直す条件', () => {
  it('形と名前が同じなら、作り直した形でも、ほかの地物でも、同じ結果を使う', () => {
    const h = harness();
    h.frame([NATION]);
    h.runAll();
    const [first] = h.frame([NATION]);
    const [again] = h.frame([{ id: 'other', shape: box(0, 0, 30, 10), name: 'デーレ国' }]);
    expect(again).toBe(first);
    expect(h.waiting()).toBe(false);
  });

  it('形が変わったら計算し直し、終わるまでは前の置き方を描く', () => {
    const h = harness();
    h.frame([NATION]);
    h.runAll();
    const [before] = h.frame([NATION]);
    const moved = { ...NATION, shape: box(5, 0, 35, 10) };
    expect(h.frame([moved])[0]).toBe(before);
    h.runAll();
    const [after] = h.frame([moved]);
    expect(after!.at.lon - before!.at.lon).toBeCloseTo(5, 6);
    expect(h.frame([NATION])[0]).toBe(before);
    expect(h.waiting()).toBe(false);
  });

  it('名前が変わったら計算し直し、前の名前は描かない', () => {
    const h = harness();
    h.frame([NATION]);
    h.runAll();
    h.frame([NATION]);
    const renamed = { ...NATION, name: 'デーレ共和国' };
    expect(h.frame([renamed])[0]).toBeNull();
    h.runAll();
    expect(h.frame([renamed])[0]?.glyphs).toHaveLength(6);
  });

  it('小さすぎる土地は計算を頼まず、拡大して届くようになったら頼む', () => {
    const h = harness();
    expect(h.frame([NATION], { minFontDeg: 20 })).toEqual([null]);
    expect(h.waiting()).toBe(false);
    h.frame([NATION], { minFontDeg: 1 });
    expect(h.waiting()).toBe(true);
  });

  it('細すぎて置けない島の集まりは、1 度計算したら頼み直さない', () => {
    const h = harness();
    const shape: GeoMultiPolygon = [0, 3, 6].map((lon) => [
      [[0, 0], [20, 14], [20, 14.0017], [0, 0.0017]].map(([x, lat]) => ({ lon: lon + x!, lat: lat! })),
    ]);
    const needles: NameRequest = { id: 'n', shape, name: 'デーレ国' };
    h.frame([needles], { minFontDeg: 0.05 });
    h.runAll();
    expect(h.frame([needles], { minFontDeg: 0.05 })).toEqual([null]);
    expect(h.waiting()).toBe(false);
    h.frame([needles], { minFontDeg: 0.08 });
    expect(h.waiting()).toBe(false);
  });

  it('置けないのに上限が大きく返っても、小さい字を許すまでは頼み直さない', () => {
    const h = harness();
    // eslint-disable-next-line require-yield
    vi.mocked(placeName).mockImplementationOnce(function* () {
      return { kind: 'tooSmall', largestFontDeg: 9 };
    });
    h.frame([NATION], { minFontDeg: 1 });
    h.runAll();
    h.frame([NATION], { minFontDeg: 1 });
    expect(h.waiting()).toBe(false);
    h.frame([NATION], { minFontDeg: 2 });
    expect(h.waiting()).toBe(false);
    h.frame([NATION], { minFontDeg: 0.5 });
    expect(h.waiting()).toBe(true);
  });

  it('計算して小さすぎると分かった土地は、同じ倍率では頼み直さない', () => {
    const h = harness();
    // 囲む長方形は大きいが、土地は細い L 字。
    const thin: NameRequest = {
      id: 't',
      name: 'エル国',
      shape: [[[[0, 0], [30, 0], [30, 1], [1, 1], [1, 30], [0, 30]].map(([lon, lat]) => ({ lon: lon!, lat: lat! }))]],
    };
    h.frame([thin], { minFontDeg: 5 });
    h.runAll();
    expect(h.frame([thin], { minFontDeg: 5 })).toEqual([null]);
    expect(h.waiting()).toBe(false);
    h.frame([thin], { minFontDeg: 0.2 });
    h.runAll();
    expect(h.frame([thin], { minFontDeg: 0.2 })[0]).not.toBeNull();
  });
});
