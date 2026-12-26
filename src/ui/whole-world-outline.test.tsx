// 点が 0 個の外周（世界の全部）の書き方を、開くときに 1 通りにそろえること（技術方針 §6.27）。
import { describe, expect, it } from 'vitest';

import { canonicalWholeWorld, withCanonicalWholeWorld } from '../domain/editing/whole-world-outline';
import { asRingId } from '../domain/ids';
import { createHoleRing, createShape, createTerritoryRing, type Shape } from '../domain/ring';
import { validateRingHierarchy } from '../domain/ring-hierarchy';
import { createVertexStore } from '../domain/vertex';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { sameWorldLand } from '../domain/world-ring/world-land';
import type { WorldArea } from '../domain/world-ring/world-ring';

import { project } from './fixtures-vanish-shape';
import { box, circle, face, landAt, N, oneYear, S, type Face } from './fixtures-world-circling';

const WHOLE = { at: [], side: N } as const;
const storeOf = (f: Face) => createVertexStore(f.vertices);
const shapeOf = (f: Face): Shape => f.feature.shape;
const canonical = (f: Face): Shape =>
  canonicalWholeWorld(shapeOf(f), (id) => storeOf(f).byId.get(id)?.coordinate);
const rows = (shape: Shape) => shape.rings.map((r) => [String(r.id), r.kind, r.circlingSide, r.vertexIds.length, r.parentRingId]);
const landOf = (shape: Shape, f: Face): WorldArea => resolveWorldArea(shape, storeOf(f))!;

describe('世界の全部の外周の書き方', () => {
  it('正しい形は同じ参照のまま返す', () => {
    for (const f of [
      face('A', WHOLE),
      face('A', WHOLE, [box(0, 0, 10, 10), box(20, 0, 30, 10)]),
      face('A', circle(40, N), [circle(60, N)]),
      face('A', box(0, 0, 10, 10)),
    ]) expect(canonical(f)).toBe(shapeOf(f));
  });

  it('一周の穴が 1 本あれば、その線を外周にし、普通の穴を付け替える', () => {
    const f = face('A', WHOLE, [box(0, 0, 10, 10), circle(50, N)]);
    const shape = canonical(f);
    expect(rows(shape)).toEqual([
      ['h0-A', 'hole', undefined, 4, 'h1-A'],
      ['h1-A', 'territory', S, 3, undefined],
    ]);
    const same = face('B', circle(50, S), [box(0, 0, 10, 10)]);
    expect(sameWorldLand(landOf(shape, f), landOf(shapeOf(same), same))).toBe(true);
    expect(sameWorldLand(landOf(shape, f), landOf(shapeOf(f), f))).toBe(true);
    expect(validateRingHierarchy(shape, storeOf(f)).valid).toBe(true);
  });

  it('一周の穴が 2 本なら、赤道に近いほうを外周にし、もう 1 本は穴のまま残す', () => {
    const f = face('A', WHOLE, [circle(50, N), circle(-30, S)]);
    const shape = canonical(f);
    expect(rows(shape)).toEqual([
      ['h0-A', 'hole', N, 3, 'h1-A'],
      ['h1-A', 'territory', N, 3, undefined],
    ]);
    expect(validateRingHierarchy(shape, storeOf(f)).valid).toBe(true);
  });

  it('外周に替えた穴の中の飛び地は、最上位の領土になる', () => {
    const f = face('A', WHOLE, [circle(50, N)], [circle(70, N)]);
    const nested = createShape(shapeOf(f).rings.map((r) =>
      String(r.id) === 'e0-A' ? createTerritoryRing(r.id, r.vertexIds, asRingId('h0-A'), N) : r));
    const shape = canonicalWholeWorld(nested, (id) => storeOf(f).byId.get(id)?.coordinate);
    expect(rows(shape)).toEqual([['h0-A', 'territory', S, 3, undefined], ['e0-A', 'territory', N, 3, undefined]]);
  });

  it('一周の穴が 2 本で赤道からの遠さが同じなら、南の穴の線を外周にする', () => {
    const f = face('A', WHOLE, [circle(50, N), circle(-50, S)]);
    expect(rows(canonical(f))).toEqual([
      ['h0-A', 'hole', N, 3, 'h1-A'],
      ['h1-A', 'territory', N, 3, undefined],
    ]);
  });

  it('読めない穴や、重なる一周の穴を持つ形は直さない', () => {
    const lost = face('A', WHOLE, [circle(50, N)]);
    expect(canonicalWholeWorld(shapeOf(lost), () => undefined)).toBe(shapeOf(lost));
    // 頂点が 1 つだけ欠けて、残りが読めても直さない。
    const missing = shapeOf(lost).rings[1]!.vertexIds[0]!;
    expect(canonicalWholeWorld(shapeOf(lost), (id) => (id === missing ? undefined : storeOf(lost).byId.get(id)?.coordinate)))
      .toBe(shapeOf(lost));
    const both = face('A', WHOLE, [circle(50, N), circle(60, N)]);
    expect(canonical(both)).toBe(shapeOf(both));
    // 頂点が 0 個の一周の穴を持つ形も直さない。
    const whole = face('A', WHOLE);
    const empty = createShape([...shapeOf(whole).rings, createHoleRing(asRingId('h0-A'), [], shapeOf(whole).rings[0]!.id, N)]);
    expect(canonicalWholeWorld(empty, () => undefined)).toBe(empty);
  });

  it('別の領土の一周の穴は、世界の全部の穴として書き替えない', () => {
    const whole = face('A', WHOLE);
    const other = face('B', box(0, 0, 10, 10), [circle(50, N)]);
    const shape = createShape([...shapeOf(whole).rings, ...shapeOf(other).rings]);
    const store = createVertexStore([...whole.vertices, ...other.vertices]);
    expect(canonicalWholeWorld(shape, (id) => store.byId.get(id)?.coordinate)).toBe(shape);
  });

  it('記録の全部をそろえ、正しい記録は同じ参照のまま残す', () => {
    const good = oneYear(face('G', box(0, 0, 10, 10)));
    const root = project([good, oneYear(face('A', WHOLE, [circle(50, N)]))]);
    const next = withCanonicalWholeWorld(root);
    expect(next.histories[0]).toBe(good);
    expect(landAt(next, 'A')!.map((p) => p.outer.points.length)).toEqual([3]);
    expect(withCanonicalWholeWorld(next)).toBe(next);
  });
});
