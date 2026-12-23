import { describe, expect, it } from 'vitest';
import { scrollTargetIntoView, type ScrollBox, type ScrollPoint, type ScrollVisibility } from '../../e2e/__manual__/scroll-target';

const area = { x: 900, y: 300, width: 300, height: 128 };
const inBox = (point: ScrollPoint, box: ScrollBox) =>
  point.x >= box.x && point.x <= box.x + box.width && point.y >= box.y && point.y <= box.y + box.height;

function bench(
  initial: ScrollBox,
  config: { clip?: ScrollBox; maxScroll?: number; initialOffset?: number; intercept?: (point: ScrollPoint, target: ScrollBox) => boolean } = {},
) {
  const visible = config.clip ?? area;
  let offset = config.initialOffset ?? 0;
  let pointer: ScrollPoint = { x: 0, y: 0 };
  const moves: ScrollPoint[] = [];
  const wheels: number[] = [];
  const current = () => ({ ...initial, y: initial.y - offset });
  const run = (visibility: ScrollVisibility = 'whole', maxTurns = 60) =>
    scrollTargetIntoView({
      readBoxes: async () => ({ area: visible, target: current() }),
      move: async point => { pointer = point; moves.push(point); },
      wheel: async delta => {
        wheels.push(delta);
        if (!config.intercept?.(pointer, current())) {
          offset = Math.max(0, Math.min(config.maxScroll ?? 3000, offset + delta));
        }
      },
      pause: async () => {},
    }, { viewport: { width: 1280, height: 800 }, deltaPx: 60, marginPx: 4, maxTurns, visibility });
  return { current, moves, wheels, run };
}

describe('B434: 録画の実入力のホイール計画', () => {
  it('高さ128の本文と高さ140の作業メモは、全部ではなく押す中心を見せて止まる', async () => {
    const b = bench({ x: 900, y: 550, width: 286, height: 140 }, {
      // 内部の入力欄が受け取るホイールでは、外の欄が動かない場合を再現。
      intercept: (p, target) => inBox(p, target),
    });
    await b.run('fit-or-center');
    const target = b.current();
    expect(target.height).toBeGreaterThan(area.height);
    expect(target.y + target.height / 2).toBeGreaterThan(area.y);
    expect(target.y + target.height / 2).toBeLessThan(area.y + area.height);
    expect(b.wheels.length).toBeGreaterThan(0);
    expect(b.wheels.length).toBeLessThan(60);
  });

  it('全体を見せる指定では、入り切らない物を見せたと偽らない', async () => {
    const b = bench({ x: 900, y: 300, width: 286, height: 140 });
    await expect(b.run()).rejects.toThrow('全体を一度には見せられない');
    expect(b.wheels).toHaveLength(0);
  });

  it('末尾で余白4pxを作れない行でも全体が出ていればよい', async () => {
    const b = bench({ x: 920, y: 500, width: 200, height: 24 }, { maxScroll: 96 });
    await b.run();
    expect(b.current().y + b.current().height).toBe(area.y + area.height);
    expect(b.wheels.length).toBeLessThan(60);
  });

  it.each([0,1,2,3,4])('高さ140の物に余裕%dpxしか無くても上下に行き来しない', async gap => {
    const clip = {...area, height:140+gap};
    const b = bench({x:920,y:500,width:200,height:140}, {clip});
    await b.run('fit-or-center', 12);
    expect(b.current().y).toBeGreaterThanOrEqual(clip.y);
    expect(b.current().y+140).toBeLessThanOrEqual(clip.y+clip.height);
    expect(b.wheels.every(w=>w>0)).toBe(true);
  });

  it.each([0,1,2,3,4])('高さ140の物に余裕%dpxで、上へ戻る操作も行き過ぎない', async gap => {
    const clip = {...area,height:140+gap};
    const b = bench({x:920,y:500,width:200,height:140}, {clip,initialOffset:300});
    await b.run('whole',12);
    expect(b.current().y).toBeGreaterThanOrEqual(clip.y);
    expect(b.current().y+140).toBeLessThanOrEqual(clip.y+clip.height);
    expect(b.wheels.every(w=>w<0)).toBe(true);
  });

  it('中心で空回りしたときは欄の中の別の点から実際に巻く', async () => {
    const b = bench({ x: 920, y: 500, width: 200, height: 24 }, {
      intercept: p => p.x > 950 && p.x < 1150,
    });
    await b.run();
    expect(b.moves.length).toBeGreaterThan(1);
    expect(b.current().y).toBeGreaterThanOrEqual(area.y);
    expect(b.current().y + b.current().height).toBeLessThanOrEqual(area.y + area.height);
    expect(b.moves.every(p => inBox(p, area))).toBe(true);
  });

  it('見えている高さを窓の中に限り、実際の押す中心が窓から出たままにしない', async () => {
    const b = bench({ x: 920, y: 855, width: 200, height: 140 }, {
      clip: { x: 900, y: 760, width: 300, height: 128 },
    });
    await b.run('fit-or-center');
    expect(b.current().y + 70).toBeGreaterThan(760);
    expect(b.current().y + 70).toBeLessThan(800);
  });

  it('どの入力も届かない場合は有限回で断る', async () => {
    const b = bench({ x: 920, y: 500, width: 200, height: 24 }, { intercept: () => true });
    await expect(b.run('whole', 6)).rejects.toThrow('6 回巻いても');
    expect(b.wheels).toHaveLength(6);
  });
});
