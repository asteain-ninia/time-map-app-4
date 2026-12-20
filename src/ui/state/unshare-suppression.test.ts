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
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0, undoRedoNonce: 0 };
  tracker.remember(epoch, [{ from, detached }]);
  const read = (id: typeof from, lon: number, state = epoch, scope = tracker) =>
    scope.targets(state, id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: -180, lat: 0 }));
  expect(read(other, 180)).toEqual([]);
  expect(read(detached, 180, epoch, otherTracker)).toEqual([]);
  expect(read(detached, 185)).toEqual([from]);
  expect(read(detached, 185.01)).toEqual([]);
  expect(read(detached, 185)).toEqual([]);
  tracker.remember(epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, undoRedoNonce: 1 })).toEqual([]);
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
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0, undoRedoNonce: 0 };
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
  expect(read(detached, 1)).toEqual([]);
  expect(read(detached2, 1)).toEqual([from]);
  // 半径を越えて引いたら、その組も解けて普通に吸着する。
  expect(read(from, 8.01)).toEqual([]);
  expect(read(detached2, 1)).toEqual([]);
});

it('B421: a vertex that is detached in one pair and former in another sees both', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0, undoRedoNonce: 0 };
  const a = asVertexId('a');
  const b = asVertexId('b');
  const c = asVertexId('c');
  const positions = new Map([[a, 0], [b, 1], [c, 2]]);
  tracker.remember(epoch, [{ from: b, detached: a }, { from: c, detached: b }]);
  expect(tracker.targets(epoch, b, { lon: 1, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }),
    (counterpart) => ({ lon: positions.get(counterpart)!, lat: 0 }))).toEqual([a, c]);
});
