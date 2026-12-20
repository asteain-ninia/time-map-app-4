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
    scope.target(state, id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: -180, lat: 0 }));
  expect(read(other, 180)).toBeUndefined();
  expect(read(detached, 180, epoch, otherTracker)).toBeUndefined();
  expect(read(detached, 185)).toBe(from);
  expect(read(detached, 185.01)).toBeUndefined();
  expect(read(detached, 185)).toBeUndefined();
  tracker.remember(epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, undoRedoNonce: 1 })).toBeUndefined();
  tracker.remember(epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, projectLoadNonce: 1 })).toBeUndefined();
  tracker.remember(epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, currentTime: timePointYear(1151) })).toBeUndefined();
  expect(store.getState().getUnshareSuppression()).toBe(tracker);
  observe();
});
