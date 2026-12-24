// 変異検査で見つかった検査の穴: forEachHeldVertex・setVertices・sameSnapMark の直接の検査と、
// vertexNamesOver・renameInSnapMarks の年の境目。
import { describe, expect, it } from 'vitest';
import { createCoordinate } from './coordinate';
import type { RenamedSpan } from './editing/shape-neutral-vertex';
import { asVertexId, type VertexId } from './ids';
import { renameInSnapMarks, sameSnapMark, vertexNamesOver, type SnapMark } from './snap-mark';
import { getCalendar } from './time/calendar';
import { timePointYear as Y } from './time/time-point';
import { createVertex, createVertexStore, forEachHeldVertex, getVertex, setVertices } from './vertex';

const calendar = getCalendar('gregorian');
const vertex = (id: string) => createVertex(asVertexId(id), createCoordinate(0, 0));
const mark = (at: number, from: string, to: string, trackedBefore?: number | null): SnapMark => ({
  at: Y(at),
  from: asVertexId(from),
  to: asVertexId(to),
  ...(trackedBefore === undefined ? {} : { trackedBefore: trackedBefore === null ? null : Y(trackedBefore) }),
});

describe('forEachHeldVertex', () => {
  it('両方にある id だけを、表の値と頂点の体で呼ぶ（頂点の表が小さい側）', () => {
    const store = createVertexStore([vertex('a'), vertex('b'), vertex('c')]);
    const byId = new Map<VertexId, string | undefined>([
      [asVertexId('b'), 'B'],
      [asVertexId('c'), undefined],
      [asVertexId('d'), 'D'],
      [asVertexId('a'), 'A'],
    ]);
    const seen: string[] = [];
    forEachHeldVertex(store, byId, (value, held) => seen.push(`${held.id}=${String(value)}`));
    expect(seen).toEqual(['a=A', 'b=B']);
  });

  it('同じ大きさなら頂点の表の順に呼び、visit の中で消した要素は呼ばない', () => {
    const store = createVertexStore([vertex('a'), vertex('b'), vertex('c')]);
    const byId = new Map<VertexId, string>([
      [asVertexId('c'), 'C'],
      [asVertexId('b'), 'B'],
      [asVertexId('a'), 'A'],
    ]);
    const seen: string[] = [];
    forEachHeldVertex(store, byId, (value, held) => {
      seen.push(`${held.id}=${value}`);
      byId.delete(asVertexId('b'));
    });
    expect(seen).toEqual(['a=A', 'c=C']);
  });

  it('表が小さい側では表の順に呼び、頂点の表に無い id は呼ばない', () => {
    const store = createVertexStore([vertex('a'), vertex('b'), vertex('c'), vertex('d')]);
    const byId = new Map<VertexId, string>([
      [asVertexId('c'), 'C'],
      [asVertexId('x'), 'X'],
      [asVertexId('a'), 'A'],
    ]);
    const seen: string[] = [];
    forEachHeldVertex(store, byId, (value, held) => seen.push(`${held.id}=${value}`));
    expect(seen).toEqual(['c=C', 'a=A']);
  });
});

describe('setVertices', () => {
  it('空なら同じ表をそのまま返し、足すときは新しい表で元の表を変えない', () => {
    const store = createVertexStore([vertex('a')]);
    expect(setVertices(store, [])).toBe(store);
    const moved = createVertex(asVertexId('a'), createCoordinate(1, 2));
    const next = setVertices(store, [moved, vertex('b')]);
    expect(next).not.toBe(store);
    expect(getVertex(next, asVertexId('a'))).toBe(moved);
    expect(getVertex(next, asVertexId('b'))?.id).toBe('b');
    expect(getVertex(store, asVertexId('a'))?.coordinate).toEqual({ lon: 0, lat: 0 });
    expect(getVertex(store, asVertexId('b'))).toBeUndefined();
  });
});

describe('sameSnapMark', () => {
  it('年・from・to のどれか1つでも違えば同じでない', () => {
    const base = mark(2000, 'a', 'b');
    expect(sameSnapMark(base, mark(2000, 'a', 'b'), calendar)).toBe(true);
    expect(sameSnapMark(base, mark(2000, 'x', 'b'), calendar)).toBe(false);
    expect(sameSnapMark(base, mark(2000, 'a', 'x'), calendar)).toBe(false);
    expect(sameSnapMark(base, mark(2001, 'a', 'b'), calendar)).toBe(false);
  });

  it('trackedBefore は省略・null・年の区別まで含めて比べる', () => {
    expect(sameSnapMark(mark(2000, 'a', 'b'), mark(2000, 'a', 'b', null), calendar)).toBe(false);
    expect(sameSnapMark(mark(2000, 'a', 'b', null), mark(2000, 'a', 'b', null), calendar)).toBe(true);
    expect(sameSnapMark(mark(2000, 'a', 'b', 1500), mark(2000, 'a', 'b', 1500), calendar)).toBe(true);
    expect(sameSnapMark(mark(2000, 'a', 'b', 1500), mark(2000, 'a', 'b', 1501), calendar)).toBe(false);
    expect(sameSnapMark(mark(2000, 'a', 'b', 1500), mark(2000, 'a', 'b', null), calendar)).toBe(false);
    expect(sameSnapMark(mark(2000, 'a', 'b', null), mark(2000, 'a', 'b', 1500), calendar)).toBe(false);
    expect(sameSnapMark(mark(2000, 'a', 'b'), mark(2000, 'a', 'b', 1500), calendar)).toBe(false);
    expect(sameSnapMark(mark(2000, 'a', 'b', 1500), mark(2000, 'a', 'b'), calendar)).toBe(false);
  });
});

describe('vertexNamesOver の境目', () => {
  it('書き置きの年ちょうどは「at までの書き置き」として前の年側へだけたどる', () => {
    const marks = [mark(1000, 'a', 'b', null)];
    const fromB = vertexNamesOver(marks, new Set([asVertexId('b')]), Y(1000), calendar);
    expect([...fromB(Y(999))].map(String).sort()).toEqual(['a', 'b']);
    expect([...fromB(Y(1000))].map(String)).toEqual(['b']);
    const fromA = vertexNamesOver(marks, new Set([asVertexId('a')]), Y(1000), calendar);
    expect([...fromA(Y(1000))].map(String)).toEqual(['a']);
    expect([...fromA(Y(2000))].map(String)).toEqual(['a']);
  });
});

describe('renameInSnapMarks の境目', () => {
  const pair = { from: asVertexId('d'), to: asVertexId('e') };
  const span = (start: number, end: number | null, renamed: boolean): RenamedSpan => ({
    start: Y(start),
    end: end === null ? null : Y(end),
    renamed,
  });
  const text = (marks: readonly SnapMark[]): string[] =>
    marks.map((m) => {
      const suffix =
        m.trackedBefore === undefined ? '' : m.trackedBefore === null ? '（改名）' : `<${String(m.trackedBefore.year)}`;
      return `${String(m.at.year)}:${m.from}>${m.to}${suffix}`;
    });
  const run = (marks: readonly SnapMark[], spans: readonly RenamedSpan[], toIsNew: boolean): string[] =>
    text(renameInSnapMarks(marks, pair, spans, Y(2000), toIsNew, calendar));

  it('呼び名が e の区間の開始年ちょうどは e へ、終了年ちょうどは d のまま', () => {
    expect(run([mark(1000, 'x', 'd')], [span(1000, 3000, true)], false)).toEqual(['1000:x>e']);
    expect(run([mark(3000, 'x', 'd')], [span(0, 3000, true)], false)).toEqual(['3000:x>d']);
  });

  it('確定の年ちょうどに d から吸着し直した記録の前には e→d を足さない', () => {
    expect(run([mark(2000, 'd', 'g')], [span(0, null, true)], true)).toEqual(['2000:d>g']);
  });

  it('確定の年ちょうどに d へ吸着した記録は残し、後ろに d→e を足す', () => {
    expect(run([mark(2000, 'x', 'd')], [span(0, null, true)], true)).toEqual(['2000:x>d', '2000:d>e（改名）']);
  });

  it('直前まで呼び名が e だった区間が開いていれば、後の吸着し直しの前に e→d を足す', () => {
    expect(run([mark(3000, 'd', 'g')], [span(0, null, true)], true)).toEqual(['3000:e>d<2000', '3000:d>g']);
  });

  it('呼び名が e でなかった区間や、区間が始まる前の年では e→d を足さない', () => {
    expect(run([mark(3000, 'd', 'g')], [span(0, null, false)], true)).toEqual(['3000:d>g']);
    expect(run([mark(3000, 'd', 'g')], [span(4000, null, true)], true)).toEqual(['3000:d>g']);
    expect(run([mark(3000, 'd', 'g')], [span(3000, null, true)], true)).toEqual(['3000:d>g']);
  });
});
