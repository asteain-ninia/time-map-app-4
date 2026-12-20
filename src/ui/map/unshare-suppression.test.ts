import { expect, it } from 'vitest';
import { asVertexId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { rememberUnsharedVertices, suppressedUnshareTarget } from './unshare-suppression';

it('B421: former id only; inclusive distance, seam alignment, then normal snapping', () => {
  const store = {};
  const from = asVertexId('formerly-shared');
  const detached = asVertexId('detached');
  const other = asVertexId('other');
  const epoch = { currentTime: timePointYear(1150), projectLoadNonce: 0, undoRedoNonce: 0 };
  rememberUnsharedVertices(store, epoch, [{ from, detached }]);
  const read = (id: typeof from, lon: number, state = epoch) =>
    suppressedUnshareTarget(store, state, id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: -180, lat: 0 }));
  expect(read(other, 180)).toBeUndefined();
  expect(read(detached, 185)).toBe(from);
  expect(read(detached, 185.01)).toBeUndefined();
  expect(read(detached, 185)).toBeUndefined();
  rememberUnsharedVertices(store, epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, undoRedoNonce: 1 })).toBeUndefined();
  rememberUnsharedVertices(store, epoch, [{ from, detached }]);
  expect(read(detached, 180, { ...epoch, projectLoadNonce: 1 })).toBeUndefined();
});
