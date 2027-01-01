import { fcSeed } from '../../test-setup';
import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { createCoordinate, type WorldCoordinate } from '../coordinate';
import { pointInPolygon, POINT_LOCATION, ringIsCollinear, ringSelfIntersects, SEGMENT_RELATION, segmentsIntersect } from './predicates';

const c = createCoordinate;
type Pair = readonly [WorldCoordinate, WorldCoordinate, WorldCoordinate, WorldCoordinate];
function permutations([a, b, c, d]: Pair): Pair[] {
  return [[a,b,c,d], [b,a,c,d], [a,b,d,c], [b,a,d,c],
    [c,d,a,b], [d,c,a,b], [c,d,b,a], [d,c,b,a]];
}

describe('B224: orientation at tiny finite binary64 scales', () => {
  it.each([-500, -530, -540, -1074])('tiny crossing at binary exponent %s remains proper in all eight orders', exponent => {
    const s = 2 ** exponent;
    const input: Pair = [c(0,0), c(2*s,2*s), c(0,2*s), c(2*s,0)];
    for (const p of permutations(input)) {
      // Exactly at (s,s), but proper intersection output is always on U06's 1e-7 lattice.
      expect(segmentsIntersect(...p)).toEqual({ relation: SEGMENT_RELATION.Proper, point: c(0,0) });
    }
  });

  it('cancelling subnormal products cannot erase the sign of nearly parallel lines', () => {
    const s = 2 ** -570;
    const n = 2 ** 52;
    // Integer coordinates in units of 2^-570: determinants are +/- n,
    // intersection is at (n/2,n/2) in the same units. No approximate oracle.
    const input: Pair = [c(0,0), c(n*s,n*s), c(0,s), c(n*s,(n-1)*s)];
    for (const p of permutations(input)) {
      expect(segmentsIntersect(...p)).toEqual({ relation: SEGMENT_RELATION.Proper, point: c(0,0) });
    }
  });

  it('overlapping boxes of two strictly parallel, offset lines do not imply collinearity', () => {
    const s = 2 ** -540;
    const input: Pair = [c(0,0), c(3*s,3*s), c(0,s), c(3*s,4*s)];
    for (const p of permutations(input)) expect(segmentsIntersect(...p).relation).toBe(SEGMENT_RELATION.Disjoint);
  });

  it('exact collinear overlap, shared endpoint, and different scales are still distinguished', () => {
    const s = Number.MIN_VALUE;
    const overlap: Pair = [c(0,0), c(4*s,4*s), c(s,s), c(3*s,3*s)];
    const touch: Pair = [c(0,0), c(2*s,2*s), c(2*s,2*s), c(4*s,4*s)];
    const mixed: Pair = [c(0,0), c(1,s), c(0,s), c(1,0)];
    for (const p of permutations(overlap)) expect(segmentsIntersect(...p).relation).toBe(SEGMENT_RELATION.Collinear);
    for (const p of permutations(touch)) expect(segmentsIntersect(...p)).toEqual({ relation: SEGMENT_RELATION.Endpoint, point: c(2*s,2*s) });
    for (const p of permutations(mixed)) expect(segmentsIntersect(...p)).toEqual({ relation: SEGMENT_RELATION.Proper, point: c(0.5,0) });
  });

  it('tiny non-collinear and self-crossing rings do not masquerade as straight rings', () => {
    const s = 2 ** -540;
    const line = [c(0,0), c(s,s), c(2*s,2*s)];
    const triangle = [c(0,0), c(2*s,0), c(0,2*s)];
    const bow = [c(0,0), c(2*s,2*s), c(0,2*s), c(2*s,0)];
    expect(ringIsCollinear(line)).toBe(true);
    expect(ringIsCollinear(triangle)).toBe(false);
    expect(ringIsCollinear([...triangle].reverse())).toBe(false);
    expect(ringSelfIntersects(bow)).toBe(true);
  });

  it('a tiny triangle classifies both sides of its diagonal, independent of winding', () => {
    const s = 2 ** -540;
    const triangle = [c(0,0), c(4*s,4*s), c(0,4*s)];
    for (const ring of [triangle, [...triangle].reverse()]) {
      expect(pointInPolygon(c(s,2*s), [ring])).toBe(POINT_LOCATION.Inside);
      expect(pointInPolygon(c(2*s,s), [ring])).toBe(POINT_LOCATION.Outside);
      expect(pointInPolygon(c(2*s,2*s), [ring])).toBe(POINT_LOCATION.Boundary);
    }
  });

  it('independent integer triangle oracle across tiny and ordinary scales, with both windings', () => {
    type IPoint = readonly [number, number];
    const det = (a: IPoint, b: IPoint, p: IPoint): bigint =>
      BigInt(b[0]-a[0])*BigInt(p[1]-a[1]) - BigInt(b[1]-a[1])*BigInt(p[0]-a[0]);
    const point = fc.tuple(fc.integer({min:-32,max:32}), fc.integer({min:-32,max:32}));
    const triangleAndPoint = fc.tuple(point, point, point, point).filter(([a,b,c]) => det(a,b,c) !== 0n);
    fc.assert(fc.property(triangleAndPoint, fc.constantFrom(-1074,-540,-530,-350,-30,0),
      ([a,b,q,p], exponent) => {
        const positive = det(a,b,q)>0n;
        const sides = [det(a,b,p),det(b,q,p),det(q,a,p)];
        const within = sides.every(v => v === 0n || (v>0n) === positive);
        const expected = !within ? POINT_LOCATION.Outside : sides.some(v=>v===0n)
          ? POINT_LOCATION.Boundary : POINT_LOCATION.Inside;
        const s = 2 ** exponent;
        const convert = ([x,y]: IPoint) => c(x*s,y*s);
        const ring = [convert(a),convert(b),convert(q)];
        expect(pointInPolygon(convert(p), [ring])).toBe(expected);
        expect(pointInPolygon(convert(p), [[...ring].reverse()])).toBe(expected);
      }), { numRuns: 600, seed: fcSeed(224030) });
  });

  it('mixed scales cannot flip the sign through subnormal rounding', () => {
    // orient2d(a, b, p) returns +2^-1074 although the exact sign is negative:
    // the latitude differences round in opposite directions and both products
    // land on the subnormal rounding boundary. d sits across the midpoint of
    // a-b from p, so p-d crosses a-b properly (exact integer signs
    // -, +, +, -). Trusting the flipped sign reports disjoint.
    const a = c(2 ** -1021 - 2 ** -1074, 3 * 2 ** -54);
    const b = c(2 ** -1021, 3 * 2 ** -54 + 2 ** -105);
    const p = c(0, 2 ** -106);
    const d = c(2 ** -1020 - 2 ** -1072, 3 * 2 ** -53 - 2 ** -104);
    expect(segmentsIntersect(p, d, a, b).relation).toBe(SEGMENT_RELATION.Proper);
    expect(segmentsIntersect(a, b, p, d).relation).toBe(SEGMENT_RELATION.Proper);
  });

  it('exact-grid controls preserve topology and the intersection lattice', () => {
    const input: Pair = [c(0,0), c(2e-7,2e-7), c(0,2e-7), c(2e-7,0)];
    for (const p of permutations(input)) {
      expect(segmentsIntersect(...p)).toEqual({ relation: SEGMENT_RELATION.Proper, point: c(1e-7,1e-7) });
    }
  });

  it('exact integer determinant oracle for non-touching segments, scales including subnormals', () => {
    type IPoint = readonly [number, number];
    const det = (a: IPoint, b: IPoint, c: IPoint): bigint =>
      BigInt(b[0]-a[0])*BigInt(c[1]-a[1]) - BigInt(b[1]-a[1])*BigInt(c[0]-a[0]);
    const point = fc.tuple(fc.integer({min:-32,max:32}), fc.integer({min:-32,max:32}));
    const properOrDisjoint = fc.tuple(point, point, point, point).filter(([a,b,c,d]) =>
      [det(a,b,c), det(a,b,d), det(c,d,a), det(c,d,b)].every(v => v !== 0n));
    fc.assert(fc.property(properOrDisjoint, fc.constantFrom(-1074,-540,-530,-500,-350,-30),
      ([a,b,p,q], exponent) => {
        const s = 2 ** exponent;
        const convert = ([x,y]: IPoint) => c(x*s,y*s);
        const expected = (det(a,b,p)>0n) !== (det(a,b,q)>0n) &&
          (det(p,q,a)>0n) !== (det(p,q,b)>0n) ? SEGMENT_RELATION.Proper : SEGMENT_RELATION.Disjoint;
        const args: Pair = [convert(a), convert(b), convert(p), convert(q)];
        for (const order of permutations(args)) expect(segmentsIntersect(...order).relation).toBe(expected);
      }), { numRuns: 600, seed: fcSeed(224029) });
  });
});
