// B728: 記録への書き戻し前の差の覚えは、逐次計算の輪の順・向き・始点・座標と同じでなければならない。
import { expect, it, vi } from 'vitest';
import { finishProcessSteps } from '../finish-steps';
import { storedCoordinate } from '../geo/seam';
import { POLE_SIDE } from '../ring';
import { prepareGroupedLandCuts, prepareGroupedWorldCuts, subtractWorldLandGrouped } from './grouped-subtraction';
import * as land from './world-land';
import { circlingRing, ordinaryRing, WHOLE_WORLD_RING, type WorldArea } from './world-ring';

const c = (lon: number, lat: number) => storedCoordinate({ lon, lat });
const box = (x: number, y: number, w = 3, h = 4): WorldArea => [{
  outer: ordinaryRing([c(x, y), c(x + w, y), c(x + w, y + h), c(x, y + h)]),
  holes: [],
}];
const cap = (north: boolean): WorldArea => [{
  outer: circlingRing([c(-120, north ? 5 : -5), c(0, north ? 2 : -2), c(120, north ? 7 : -7)],
    north ? POLE_SIDE.North : POLE_SIDE.South),
  holes: [],
}];
const prepare = (subject: WorldArea, clips: readonly WorldArea[], size = 3) =>
  finishProcessSteps(prepareGroupedWorldCuts(subject, clips, size));

it('180種の離れた穴: 元の行順で全途中結果の座標と輪の順を完全に照合する', () => {
  let count = 0;
  for (let seed = 1; seed <= 180; seed += 1) {
    let random = seed;
    const r = () => {
      random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
      return random / 4294967296;
    };
    const north = seed % 2 === 0;
    const sign = north ? 1 : -1;
    const subject: WorldArea = seed % 3 === 0 ? [{ outer: WHOLE_WORLD_RING, holes: [] }] : [{
      outer: circlingRing(Array.from({ length: 16 }, (_, j) => c(-178 + j * 22.5, sign * (5 + 2 * r()))),
        north ? POLE_SIDE.North : POLE_SIDE.South),
      holes: [],
    }];
    const clips = Array.from({ length: 2 + seed % 9 }, (_, j): WorldArea => {
      const x = -150 + j % 3 * 35 + (seed % 5 === 0 ? 0 : r() * 2);
      const y = sign * (20 + Math.floor(j / 3) * 20 + r() * 2);
      const n = 5 + j % 7;
      return [{
        outer: ordinaryRing(Array.from({ length: n }, (_, k) => {
          const t = k * Math.PI * 2 / n;
          const radius = 1 + 0.45 * (k % 2);
          return c(x + radius * 3 * Math.cos(t), y + radius * 2 * Math.sin(t));
        })),
        holes: [],
      }];
    });
    if (seed % 3 === 1) clips.reverse();
    if (seed % 3 === 2) clips.push(clips.shift()!);
    const cache = prepare(subject, clips, 2 + seed % 5);
    expect(cache, 'seed ' + String(seed)).toBeDefined();
    let before = subject;
    for (const clip of clips) {
      const stock = land.subtractWorldLand(before, clip);
      const cached = cache!.next(before, clip);
      expect(cached, 'seed ' + String(seed)).toEqual(stock);
      if (stock.kind !== 'ok') throw Error('対象の穴を引けない');
      before = stock.area;
      count += 1;
    }
  }
  expect(count).toBe(1080);
}, 60_000);

it('同じ西端が並んでも緯度方向に離れた穴だけを元の順で引ける', () => {
  const subject = cap(true);
  const clips = Array.from({ length: 24 }, (_, j) => box(-150 + j % 6 * 42, 20 + Math.floor(j / 6) * 10));
  clips.reverse();
  const spy = vi.spyOn(land, 'subtractWorldLandSteps');
  try {
    const cache = prepare(subject, clips, 3)!;
    expect(cache).toBeDefined();
    expect(spy.mock.calls).toHaveLength(8);
    expect(spy.mock.calls.every(([before]) => before === subject)).toBe(true);
    let before = subject;
    for (const clip of clips) {
      const result = cache.next(before, clip);
      if (result?.kind !== 'ok') throw Error('途中で覚えが失われた');
      before = result.area;
    }
    expect(spy.mock.calls).toHaveLength(8);
    expect(before[0]!.holes).toHaveLength(24);
  } finally {
    spy.mockRestore();
  }
});

it('順番・元の点・海岸・記録済みの穴が変われば覚えを使わない', () => {
  const subject = cap(true);
  const clips = [box(-150, 25), box(0, 25), box(100, 25)];
  const wrongOrder = prepare(subject, clips)!;
  expect(wrongOrder.next(subject, clips[1]!)).toBeUndefined();
  expect(wrongOrder.next(subject, clips[0]!)).toBeUndefined();

  const changed = prepare(subject, clips)!;
  const first = changed.next(subject, clips[0]!);
  if (first?.kind !== 'ok') throw Error('最初の差を引けない');
  const moved = first.area.map(({ outer, holes }) => ({
    outer, holes: holes.map((hole) => ordinaryRing([...hole.points.slice(1), hole.points[0]!])),
  }));
  expect(changed.next(moved, clips[1]!)).toBeUndefined();
  expect(changed.next(first.area, clips[1]!)).toBeUndefined();
  expect(prepare(first.area, clips.slice(1))).toBeUndefined();

  const wavy: WorldArea = [{
    outer: circlingRing([c(-160, 5), c(-10, 2), c(-40, 6), c(90, 7)], POLE_SIDE.North), holes: [],
  }];
  expect(prepare(wavy, clips)).toBeUndefined();
  const outside: WorldArea = [{
    outer: circlingRing([c(-120, 5), { lon: 0, lat: 2.0000000000123 }, c(120, 7)], POLE_SIDE.North),
    holes: [],
  }];
  expect(prepare(outside, clips)).toBeUndefined();
});

it.each([
  [box(178, 25, 4), box(10, 25)],
  [box(0, 25), box(3, 25)],
  [box(0, 25), box(1, 25)],
  [box(-1, 3), box(10, 25)],
  [box(0, 85, 3, 5), box(10, 25)],
])('継ぎ目・接触・重なり・海岸・極の近くでは覚えを作らない', (...clips) => {
  expect(prepare(cap(true), clips)).toBeUndefined();
});

it('平らな土地に変わった後で、同じ球の入力を渡し直しても失効した覚えは使わない', () => {
  const subject = { kind: 'world', shape: cap(true) } as const;
  const clips = Array.from({ length: 8 }, (_, i) => ({ kind: 'world' as const, shape: box(-150 + i * 35, 30) }));
  const cache = finishProcessSteps(prepareGroupedLandCuts(subject, clips))!;
  expect(cache).toBeDefined();
  expect(cache.next({ kind: 'planar', shape: [] }, clips[0]!)).toBeUndefined();
  expect(cache.next(subject, clips[0]!)).toBeUndefined();
});

it('辺の途中の点を戻す輪、逆回りと始点を変えた輪でも逐次と同じ実座標を返す', () => {
  const subject: WorldArea = [{
    outer: circlingRing([c(-120, 5), c(-60, 5), c(0, 5), c(120, 5)], POLE_SIDE.North),
    holes: [],
  }];
  const clips = Array.from({ length: 8 }, (_, i): WorldArea => {
    const x = -140 + i * 35;
    const points = [c(x, 30), c(x + 1, 30), c(x + 2, 30), c(x + 2, 32), c(x, 32)];
    if (i % 2 === 0) points.reverse();
    points.push(points.shift()!);
    return [{ outer: ordinaryRing(points), holes: [] }];
  });
  const cache = prepare(subject, clips, 3)!;
  expect(cache).toBeDefined();
  let before = subject;
  for (const clip of clips) {
    const stock = land.subtractWorldLand(before, clip);
    expect(cache.next(before, clip)).toEqual(stock);
    if (stock.kind !== 'ok') throw Error('差を引けない');
    before = stock.area;
  }
  expect(before[0]!.holes.every((hole) => hole.points.length === 5)).toBe(true);
});

it('頂点の多い海岸線の束は小さく区切る', () => {
  const subject = {
    kind: 'world' as const,
    shape: [{
      outer: circlingRing(Array.from({ length: 2000 }, (_, i) => {
        const lon = -179 + i * 360 / 2000;
        return c(lon, 4 + Math.sin(lon * Math.PI / 180));
      }), POLE_SIDE.North),
      holes: [],
    }],
  };
  const clips = Array.from({ length: 12 }, (_, i) => ({ kind: 'world' as const, shape: box(-150 + i * 25, 30) }));
  const spy = vi.spyOn(land, 'subtractWorldLandSteps');
  try {
    const cache = finishProcessSteps(prepareGroupedLandCuts(subject, clips));
    expect(cache).toBeDefined();
    expect(spy.mock.calls.map(([, clip]) => clip.length)).toEqual([6, 6]);
  } finally {
    spy.mockRestore();
  }
});

it('準備後に同じ目盛りへ丸まる別の実座標が渡されたら覚えを使わない', () => {
  const subject = cap(true);
  const clips = [box(-150, 25), box(0, 25), box(100, 25)];
  const different = (area: WorldArea): WorldArea => area.map(({ outer, holes }) => ({
    outer: { ...outer, points: outer.points.map((p, i) => i === 0 ? { ...p, lat: p.lat + 1e-9 } : p) }, holes,
  }));
  const changed = different(clips[0]!);
  expect(storedCoordinate(changed[0]!.outer.points[0]!)).toEqual(clips[0]![0]!.outer.points[0]);
  expect(prepare(subject, clips)!.next(subject, changed)).toBeUndefined();
  const cache = prepare(subject, clips)!;
  const first = cache.next(subject, clips[0]!);
  if (first?.kind !== 'ok') throw Error('最初の差がない');
  const changedHole = first.area.map(({ outer, holes }) => ({
    outer, holes: holes.map((hole) => ({ ...hole, points: hole.points.map((p, i) => i === 0 ? { ...p, lat: p.lat + 1e-9 } : p) })),
  }));
  expect(cache.next(changedHole, clips[1]!)).toBeUndefined();
  expect(cache.next(first.area, clips[1]!)).toBeUndefined();
});

it('細いくびれの近接検査は、向き・開始点・格子の余裕幅の境界によらず決まる', () => {
  const subject = cap(true);
  const withNeck = (ticks: number, reverse: boolean, start: number): WorldArea => {
    const ring = [c(20, 20), c(30, 20), c(30, 30), c(26, 30), c(25, 20 + ticks / 1e7), c(24, 30), c(20, 30)];
    if (reverse) ring.reverse();
    return [{ outer: ordinaryRing([...ring.slice(start), ...ring.slice(0, start)]), holes: [] }];
  };
  for (const reverse of [false, true]) {
    for (const start of [0, 2, 4, 6]) {
      for (const ticks of [1, 2, 9, 10]) {
        expect(prepare(subject, [box(-40, 30), withNeck(ticks, reverse, start), box(50, 30)])).toBeUndefined();
      }
      const clips = [box(-40, 30), withNeck(11, reverse, start), box(50, 30)];
      const cache = prepare(subject, clips);
      expect(cache).toBeDefined();
      let before = subject;
      for (const clip of clips) {
        const single = land.subtractWorldLand(before, clip);
        expect(cache!.next(before, clip)).toEqual(single);
        if (single.kind !== 'ok') throw Error('差がない');
        before = single.area;
      }
    }
  }
});

it('審査の最初の三角形も含め、くびれの幅・極・始点を替えて逐次を反証する', () => {
  let compared = 0;
  let skipped = 0;
  for (const sign of [1, -1]) {
    const subject: WorldArea = [{ outer: circlingRing([c(0, 0)], sign === 1 ? POLE_SIDE.North : POLE_SIDE.South), holes: [] }];
    for (const ticks of [1, 2, 5, 10, 11, 12, 20, 50]) {
      for (let variant = 0; variant < 4; variant++) {
        const raw = [[20, 20], [30, 20], [30, 30], [26, 30], [25, 20 + ticks / 1e7], [24, 30], [20, 30]] as const;
        const neck = raw.map(([lon, lat]) => c(lon, sign * lat));
        if (variant % 2 === 1) neck.reverse();
        neck.push(...neck.splice(0, variant));
        const triangle: WorldArea = [{ outer: ordinaryRing([c(-0.000001, sign * 20), c(10, sign * 21), c(10, sign * 21.1)]), holes: [] }];
        const clips = [triangle, [{ outer: ordinaryRing(neck), holes: [] }], ...[40, 60, 80, 100, 120, 140].map((x) => box(x, sign * 30))];
        const cache = prepare(subject, clips, 8);
        if (ticks <= 10) expect(cache).toBeUndefined();
        let before = subject;
        for (const clip of clips) {
          const single = land.subtractWorldLand(before, clip);
          expect(single.kind).toBe('ok');
          if (single.kind !== 'ok') throw Error('逐次で引けない');
          if (cache !== undefined) expect(cache.next(before, clip)).toEqual(single);
          before = single.area;
        }
        expect(subtractWorldLandGrouped(subject, clips, 8)).toEqual({ kind: 'ok', area: before });
        if (cache === undefined) skipped++; else compared++;
      }
    }
  }
  expect(skipped).toBeGreaterThanOrEqual(32);
  expect(compared).toBeGreaterThan(0);
  console.log(JSON.stringify({ compared, skipped }));
}, 60_000);
