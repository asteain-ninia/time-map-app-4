import { describe, expect, it } from 'vitest';
import { asVertexId } from '../../domain/ids';
import { timePointYear } from '../../domain/time/time-point';
import { createSessionStore, TIME_CHANGE_SOURCE } from './store';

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
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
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
  expect(store.getState().getUnshareSuppression()).toBe(tracker);
  observe();
});

it('B421: dragging the former side is suppressed too, per pair', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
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
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
  const a = asVertexId('a');
  const b = asVertexId('b');
  const c = asVertexId('c');
  const positions = new Map([[a, 0], [b, 1], [c, 2]]);
  tracker.remember(epoch, [{ from: b, detached: a }, { from: c, detached: b }]);
  expect(tracker.targets(epoch, b, { lon: 1, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }),
    (counterpart) => ({ lon: positions.get(counterpart)!, lat: 0 }))).toEqual([a, c]);
});

it('B421: 吸着の距離の外へ出てから取り消した引きでは、抑えが戻る', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  const read = (lon: number) =>
    tracker.targets(epoch, detached, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
  tracker.remember(epoch, [{ from, detached }]);
  // 距離の外へ出た引きを取り消す（Esc）と、抑えは解けたままにならない。
  tracker.beginDrag(epoch);
  expect(read(6)).toEqual([]);
  tracker.settleDrag(epoch, false);
  expect(read(1)).toEqual([from]);
  // 確定した引きでは、距離の外へ出た時点で解けた抑えは戻らない。
  tracker.beginDrag(epoch);
  expect(read(6)).toEqual([]);
  tracker.settleDrag(epoch, true);
  expect(read(1)).toEqual([]);
});

it('B421: 同じ頂点から別々に解除した 2 つの頂点どうしも吸着し合わない', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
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
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  tracker.remember(epoch, [{ from, detached }]);
  expect(tracker.targets(epoch, detached, { lon: 100, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }), () => undefined)).toEqual([from]);
  // 位置が取れるようになっても、組は解けていない。
  expect(tracker.targets(epoch, detached, { lon: 1, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }))).toEqual([from]);
});

it('頂点が新しい番号へ付け替わったら、抑えの組も付け替わる（頂点不変化）', () => {
  const store = createSessionStore({ initialDomain: {} });
  const tracker = store.getState().getUnshareSuppression();
  const epoch = { projectLoadNonce: 0, undoRedoNonce: 0 };
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  const moved = asVertexId('detached-moved');
  tracker.remember(epoch, [{ from, detached }]);
  tracker.rename(epoch, new Map([[detached, moved]]));
  const read = (id: typeof from) =>
    tracker.targets(epoch, id, { lon: 1, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
  expect(read(moved)).toEqual([from]);
  // 元の番号の組も残る（動かした年より古い年に、元の番号の頂点が残る。B506）。
  expect(read(from)).toEqual([detached, moved]);
  expect(read(detached)).toEqual([from]);
});


it('B478: 読み込みで同じ根・同じ年へ戻っても履歴の控えを復活させない', () => {
  const root = { tag: 'root' };
  const store = createSessionStore({ initialDomain: root });
  const state = store.getState();
  const tracker = state.getUnshareSuppression();
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  const read = () => tracker.targets(store.getState(), detached, { lon: 1, lat: 0 }, 5,
    (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
  tracker.remember(state, [{ from, detached }]);
  tracker.checkpoint(state, root);
  expect(read()).toEqual([from]);
  state.reflectLoadedProject(root, {});
  // 同じ根の控えを明示的に戻す経路でも、以前の書類の組は復活しない。
  tracker.restoreForRoot(store.getState(), root);
  expect(read()).toEqual([]);
});

describe('B506: 年を移っても、吸着の距離の外へ離すまでは抑えを保つ', () => {
  const from = asVertexId('former');
  const detached = asVertexId('detached');
  function session(root: object = {}) {
    const store = createSessionStore<object>({ initialDomain: root });
    const tracker = store.getState().getUnshareSuppression();
    const moveTo = (year: number): void =>
      store.getState().setCurrentTime(timePointYear(year), TIME_CHANGE_SOURCE.NumericJump);
    const read = (id = detached, lon = 1) => tracker.targets(store.getState(), id, { lon, lat: 0 }, 5,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 0 }));
    moveTo(1150);
    tracker.remember(store.getState(), [{ from, detached }]);
    tracker.checkpoint(store.getState(), root);
    return { store, tracker, moveTo, read };
  }

  it('別の年へ移っても、戻っても、解除した頂点と元の相手は吸着し合わない', () => {
    const s = session();
    s.moveTo(1300);
    expect(s.read()).toEqual([from]);
    s.moveTo(1150);
    expect(s.read()).toEqual([from]);
    expect(s.read(from)).toEqual([detached]);
    // 吸着の距離の外へ離せば、今までどおり解ける。
    expect(s.read(detached, 6)).toEqual([]);
    expect(s.read()).toEqual([]);
  });

  it('別の年へ移ってから取り消し・やり直しで戻った記録でも、その記録の抑えを戻す', () => {
    const root = { tag: 'unshared' };
    const s = session(root);
    s.moveTo(1300);
    s.tracker.restoreForRoot({ projectLoadNonce: 0, undoRedoNonce: 1 }, { tag: 'before' });
    s.tracker.restoreForRoot(s.store.getState(), root);
    expect(s.read()).toEqual([from]);
  });

  it.each(['解除した側', '元の相手側'] as const)(
    '番号が替わった頂点（%s）を距離の外へ離すと、元の番号の抑えも解け、引きをやめれば全部戻る', (side) => {
      const s = session();
      const [old, counterpart] = side === '解除した側' ? [detached, from] : [from, detached];
      const second = asVertexId('second');
      const third = asVertexId('third');
      s.moveTo(1300);
      s.tracker.rename(s.store.getState(), new Map([[old, second]]));
      s.tracker.rename(s.store.getState(), new Map([[second, third]]));
      // 引きをやめたら、どの番号の抑えも戻る。
      s.tracker.beginDrag(s.store.getState());
      expect(s.read(third, 6)).toEqual([]);
      s.tracker.settleDrag(s.store.getState(), false);
      for (const id of [old, second, third]) expect(s.read(id)).toEqual([counterpart]);
      // 離して確定したら、どの番号の抑えも解ける。
      s.tracker.beginDrag(s.store.getState());
      expect(s.read(third, 6)).toEqual([]);
      s.tracker.settleDrag(s.store.getState(), true);
      s.moveTo(1150);
      for (const id of [old, second, third, counterpart]) expect(s.read(id)).toEqual([]);
    });

  it('新しい年で頂点を動かして番号が替わっても、古い年に残る元の番号の抑えは残る', () => {
    const s = session();
    const moved = asVertexId('detached-moved');
    s.moveTo(1300);
    s.tracker.rename(s.store.getState(), new Map([[detached, moved]]));
    expect(s.read(moved)).toEqual([from]);
    s.moveTo(1150);
    expect(s.read()).toEqual([from]);
    expect(s.read(from)).toEqual(expect.arrayContaining([detached, moved]));
  });
});
