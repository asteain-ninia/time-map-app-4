// 変異検査（2026-12-25）で生き残った、引き算の救済と組み直しの分岐の固定。
//
// 丸めで壊れた差の救済（B463）と共通部分の組み直し（B457）は、実データの形では
// 狙って作りにくい。集合演算の出口を差し替えて「断られた差」「合わない差」を
// 作り、どの条件で救済へ進み、どの条件で進まないかを固定する（§5.41）。
// 面は 10×10（面積 100）、引く形は離れた所に置くので、共通部分は空、
// 残りの面積が 100 のときだけ「面 = 差分 + 共通部分」が合う。

import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createCoordinate, type WorldCoordinate } from '../coordinate';
import {
  BOOLEAN_OP_STATUS,
  INVARIANT_VIOLATION,
  type GeoMultiPolygon,
  type GeoRing,
} from '../geometry/index';

import { subtractAcrossSeam } from './subtract-across-seam';

type OpResult =
  | { readonly status: typeof BOOLEAN_OP_STATUS.Ok; readonly result: GeoMultiPolygon }
  | {
      readonly status: typeof BOOLEAN_OP_STATUS.Rejected;
      readonly violations: readonly { readonly kind: string; readonly ringIndex: number }[];
    };

const c = (lon: number, lat: number): WorldCoordinate => createCoordinate(lon, lat);
const box = (w: number, s: number, e: number, n: number): GeoRing => [
  c(w, s),
  c(e, s),
  c(e, n),
  c(w, n),
];
const SUBJECT: GeoMultiPolygon = [[box(0, 0, 10, 10)]];
const CLIP: GeoMultiPolygon = [[box(20, 0, 30, 10)]];
const HALF: GeoMultiPolygon = [[box(0, 0, 5, 10)]];

const ok = (result: GeoMultiPolygon): OpResult => ({ status: BOOLEAN_OP_STATUS.Ok, result });
const rejected = (
  violations: readonly { readonly kind: string; readonly ringIndex: number }[] = [],
): OpResult => ({ status: BOOLEAN_OP_STATUS.Rejected, violations });
const TOO_FEW_RING0 = [{ kind: INVARIANT_VIOLATION.TooFewVertices, ringIndex: 0 }];

const state = vi.hoisted(() => ({
  difference: null as null | (() => unknown),
  restored: null as null | (() => unknown),
  collapsed: null as null | (() => unknown),
  settled: null as null | (() => unknown),
  settledIntersection: null as null | ((a: unknown, b: unknown) => unknown),
  collapsedCalls: 0,
  settledCalls: 0,
  restoredCalls: 0,
}));

vi.mock('../geometry/index', async (importOriginal) => {
  const real = await importOriginal<typeof import('../geometry/index')>();
  return {
    ...real,
    difference: (...args: unknown[]) =>
      state.difference ? state.difference() : (real.difference as (...a: unknown[]) => unknown)(...args),
    differenceWithClipBoundary: (...args: unknown[]) => {
      state.restoredCalls += 1;
      return state.restored
        ? state.restored()
        : (real.differenceWithClipBoundary as (...a: unknown[]) => unknown)(...args);
    },
    differenceWithCollapsedTrimTriangle: (...args: unknown[]) => {
      state.collapsedCalls += 1;
      return state.collapsed
        ? state.collapsed()
        : (real.differenceWithCollapsedTrimTriangle as (...a: unknown[]) => unknown)(...args);
    },
    settledDifference: (...args: unknown[]) => {
      state.settledCalls += 1;
      return state.settled
        ? state.settled()
        : (real.settledDifference as (...a: unknown[]) => unknown)(...args);
    },
    settledIntersection: (...args: unknown[]) =>
      state.settledIntersection
        ? state.settledIntersection(args[0], args[1])
        : (real.settledIntersection as (...a: unknown[]) => unknown)(...args),
  };
});

const TRIMMING = { allowCollapsedTrimTriangle: true };

beforeEach(() => {
  state.difference = null;
  state.restored = null;
  state.collapsed = null;
  state.settled = null;
  state.settledIntersection = null;
  state.collapsedCalls = 0;
  state.settledCalls = 0;
  state.restoredCalls = 0;
});

describe('丸めで壊れた差の救済（B463）', () => {
  it('削りの確定で、外周が頂点不足で断られた差だけを救済する', () => {
    state.difference = () => rejected(TOO_FEW_RING0);
    state.collapsed = () => ok(SUBJECT);
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], undefined, TRIMMING);
    expect(r.kind).toBe('ok');
    expect(state.collapsedCalls).toBe(1);
  });

  it('削りでない引き算では救済しない', () => {
    state.difference = () => rejected(TOO_FEW_RING0);
    state.collapsed = () => ok(SUBJECT);
    const r = subtractAcrossSeam(SUBJECT, CLIP, []);
    expect(r).toEqual({ kind: 'rejected', stage: 'diff' });
    expect(state.collapsedCalls).toBe(0);
  });

  it('断りの理由が複数・別種・穴の輪なら救済せず、組み直しへ回す', () => {
    state.collapsed = () => ok(SUBJECT);
    state.settled = () => rejected();
    for (const violations of [
      [...TOO_FEW_RING0, { kind: INVARIANT_VIOLATION.TooFewVertices, ringIndex: 1 }],
      [{ kind: 'other', ringIndex: 0 }],
      [{ kind: INVARIANT_VIOLATION.TooFewVertices, ringIndex: 1 }],
    ]) {
      state.difference = () => rejected(violations);
      state.collapsedCalls = 0;
      const r = subtractAcrossSeam(SUBJECT, CLIP, [], undefined, TRIMMING);
      expect(r).toEqual({ kind: 'rejected', stage: 'diff' });
      expect(state.collapsedCalls).toBe(0);
    }
  });
});

describe('共通部分の組み直し（B457）', () => {
  it('削りで差の面積が合わなければ組み直し、合えばその結果を使う', () => {
    state.difference = () => ok(HALF);
    state.settled = () => ok(SUBJECT);
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], undefined, TRIMMING);
    expect(r.kind).toBe('ok');
    expect(state.settledCalls).toBe(1);
  });

  it('削りで差の面積が合っていれば組み直さない', () => {
    state.difference = () => ok(SUBJECT);
    state.settled = () => rejected();
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], undefined, TRIMMING);
    expect(r.kind).toBe('ok');
    expect(state.settledCalls).toBe(0);
  });

  it('削りでない引き算では、面積が合わない差を組み直さず断る', () => {
    state.difference = () => ok(HALF);
    state.settled = () => ok(SUBJECT);
    const r = subtractAcrossSeam(SUBJECT, CLIP, []);
    expect(r).toEqual({ kind: 'rejected', stage: 'add-up' });
    expect(state.settledCalls).toBe(0);
  });

  it('組み直した差も面積が合わなければ断る', () => {
    state.difference = () => ok(HALF);
    state.settled = () => ok(HALF);
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], undefined, TRIMMING);
    expect(r).toEqual({ kind: 'rejected', stage: 'add-up' });
  });

  it('組み直した差が空なら empty', () => {
    state.difference = () => ok(HALF);
    // 共通部分が面全体なら、空の残りで足し算が合う。
    state.settledIntersection = (_a, b) => {
      const clip = b as GeoMultiPolygon;
      return ok(clip[0]?.[0]?.[0]?.lon === 20 ? SUBJECT : []);
    };
    state.settled = () => ok([]);
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], undefined, TRIMMING);
    expect(r.kind).toBe('empty');
  });
});

describe('優先面の元頂点を戻す差', () => {
  it('戻す点が空の列なら、戻す差は試さない', () => {
    state.restored = () => ok(SUBJECT);
    state.difference = () => ok(HALF);
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], []);
    expect(r).toEqual({ kind: 'rejected', stage: 'add-up' });
    expect(state.restoredCalls).toBe(0);
  });

  it('戻した差が空なら、足し算が合っても通常の差を使う', () => {
    state.restored = () => ok([]);
    state.difference = () => ok(SUBJECT);
    // 共通部分が面全体なら、空の残りでも足し算は合う。それでも空は採用しない。
    state.settledIntersection = (_a, b) => {
      const clip = b as GeoMultiPolygon;
      return ok(clip[0]?.[0]?.[0]?.lon === 20 ? SUBJECT : []);
    };
    state.settled = () => ok(SUBJECT);
    const r = subtractAcrossSeam(SUBJECT, CLIP, [], [c(20, 0)], TRIMMING);
    // 通常の差（面全体）は共通部分と合わせて二重になるので、組み直しでも合わず断る。
    expect(r).toEqual({ kind: 'rejected', stage: 'add-up' });
  });
});
