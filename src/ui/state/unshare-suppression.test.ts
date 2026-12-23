import { expect, it } from 'vitest';
import { asVertexId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { createSessionStore } from './store';

it('B421: former id only; inclusive distance, seam alignment, then normal snapping', () => {
  const store = createSessionStore({ initialDomain: {} });
  const another = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const otherTracker = another.getState().getUnshareSuppression();
  const observe = store.subscribe(() => { throw new Error('suppression is not reactive'); });
  expect(store.getState().getUnshareSuppression()).toBe(tracker);
  const from = asVertexId('formerly-shared');
  const detached = asVertexId('detached');
  const other = asVertexId('other');
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  tracker.remember(epoch, [{ from, detached }]);
  const read = (id: typeof from, lon: number, state = epoch, scope = tracker) =>
    scope.targets(state, id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: -180, lat: 0 }));
  expect(read(other, 180)).toEqual([]);
  expect(read(detached, 180, epoch, otherTracker)).toEqual([]);
  expect(read(detached, 185)).toEqual([from]);
  expect(read(detached, 185.01)).toEqual([]);
  // 引きの間は、一度距離の外へ出た組は解けたまま。
  expect(read(detached, 185)).toEqual([]);
  tracker.remember(epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, projectLoadNonce: 1 })).toEqual([]);
  tracker.remember(epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, currentTime: timePointYear(1151) })).toEqual([]);
  expect(store.getState().getUnshareSuppression()).toBe(tracker);
  observe();
});

it('B421: dragging the former side is suppressed too, per pair', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached-a');
  const detached2 = asVertexId('detached-b');
  const positions = new Map([
    [from, 0], [detached, 0], [detached2, 3],
  ]);
  const read = (id: typeof from, lon: number) =>
    tracker.targets(epoch, id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }),
      (counterpart) => {
        const at = positions.get(counterpart);
        return at === undefined ? undefined : { lon: at, lat: 0 };
      });
  // 同じ相手から 2 回解除した組は、相手を引くときに両方とも候補から外れる。
  tracker.remember(epoch, [{ from, detached }, { from, detached: detached2 }]);
  expect(read(from, 1)).toEqual([detached, detached2]);
  // 半径を越えた組だけ抑えが解ける（detached は 0、detached2 は 3 に居る）。
  expect(read(from, 8)).toEqual([detached2]);
  // from との組は解けても、同じ相手から解除した detached2 との組は残る（B421）。
  expect(read(detached, 1)).toEqual([detached2]);
  expect(read(detached2, 1)).toEqual([detached, from]);
  // 半径を越えて引いたら、その組も解けて普通に吸着する。解除どうしの組は、
  // その組の相手から半径を越えて引くまで残る。
  expect(read(from, 8.01)).toEqual([]);
  expect(read(detached2, 1)).toEqual([detached]);
  expect(read(detached2, 6)).toEqual([]);
  expect(read(detached2, 1)).toEqual([]);
});

it('B421: a vertex that is detached in one pair and former in another sees both', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  const a = asVertexId('a');
  const b = asVertexId('b');
  const c = asVertexId('c');
  const positions = new Map([[a, 0], [b, 1], [c, 2]]);
  tracker.remember(epoch, [{ from: b, detached: a }, { from: c, detached: b }]);
  expect(tracker.targets(epoch, b, { lon: 1, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }),
    (counterpart) => ({ lon: positions.get(counterpart)!, lat: 0 }))).toEqual([a, c]);
});

it('B421・B478: 距離の外へ出た引きは、確定したら新しい番号では解け、取り消した番号では抑えが生きている', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  const moved = asVertexId('detached-moved');
  const read = (id: typeof from, lon: number) =>
    tracker.targets(epoch, id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
  tracker.remember(epoch, [{ from, detached }]);
  // 距離の外へ出た引きを取り消す（Esc）と、抑えは解けたままにならない。
  expect(read(detached, 6)).toEqual([]);
  tracker.settleDrag(epoch);
  expect(read(detached, 1)).toEqual([from]);
  // 確定した引きでは、頂点は新しい番号になり、解けた組はそこへ写らない。
  expect(read(detached, 6)).toEqual([]);
  tracker.rename(epoch, new Map([[detached, moved]]));
  tracker.settleDrag(epoch);
  expect(read(moved, 1)).toEqual([]);
  // 確定を取り消すと頂点は前の番号へ戻り、共有を解除した直後と同じく抑えが効く。
  expect(read(detached, 1)).toEqual([from]);
  // 年が変わってから取り消しても、前の年の抑えはよみがえらない。
  expect(read(detached, 6)).toEqual([]);
  tracker.settleDrag({ ...epoch, currentTime: timePointYear(1151) });
  expect(read(detached, 1)).toEqual([]);
});

it('B421: 同じ頂点から別々に解除した 2 つの頂点どうしも吸着し合わない', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  const from = asVertexId('former');
  const detachedA = asVertexId('detached-a');
  const detachedB = asVertexId('detached-b');
  const read = (id: typeof from) =>
    tracker.targets(epoch, id, { lon: 0, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
  tracker.remember(epoch, [{ from, detached: detachedA }]);
  tracker.remember(epoch, [{ from, detached: detachedB }]);
  expect(read(detachedA)).toEqual(expect.arrayContaining([from, detachedB]));
  expect(read(detachedB)).toEqual(expect.arrayContaining([from, detachedA]));
  expect(read(from)).toEqual(expect.arrayContaining([detachedA, detachedB]));
});

it('B421: 組の相手の位置が取れないときは抑えたままにする', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  tracker.remember(epoch, [{ from, detached }]);
  expect(tracker.targets(epoch, detached, { lon: 100, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }), () => undefined)).toEqual([from]);
  // 位置が取れるようになっても、組は解けていない。
  expect(tracker.targets(epoch, detached, { lon: 1, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }))).toEqual([from]);
});

it('頂点が新しい番号へ付け替わったら、抑えの組も写り、前の番号の組も残る（頂点不変化・B478）', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  const moved = asVertexId('detached-moved');
  tracker.remember(epoch, [{ from, detached }]);
  tracker.rename(epoch, new Map([[detached, moved]]));
  const read = (id: typeof from) =>
    tracker.targets(epoch, id, { lon: 1, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
  expect(read(moved)).toEqual([from]);
  expect(read(from)).toEqual([detached, moved]);
  expect(read(detached)).toEqual([from]);
});
