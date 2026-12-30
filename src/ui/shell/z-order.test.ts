// U20 pure-logic tests: z-order model — multiple panels + bring-to-front
// (受け入れ基準 5).

import { describe, expect, it } from 'vitest';

import { ZOrder } from './z-order';

const orderOf = (z: ZOrder, ...ids: string[]): number[] => ids.map((id) => z.indexOf(id));

describe('ZOrder (前面化)', () => {
  it('adds panels back-to-front in insertion order', () => {
    const z = new ZOrder();
    z.add('a');
    z.add('b');
    z.add('c');
    expect(orderOf(z, 'a', 'b', 'c')).toEqual([0, 1, 2]);
  });

  it('bringToFront moves a panel to the top, preserving the rest', () => {
    const z = new ZOrder();
    z.add('a');
    z.add('b');
    z.add('c');
    z.bringToFront('a');
    expect(orderOf(z, 'b', 'c', 'a')).toEqual([0, 1, 2]);
  });

  it('add is idempotent', () => {
    const z = new ZOrder();
    z.add('a');
    z.add('a');
    z.add('b');
    expect(orderOf(z, 'a', 'b')).toEqual([0, 1]);
  });

  it('bringToFront on an absent id is a no-op', () => {
    const z = new ZOrder();
    z.add('a');
    z.bringToFront('x');
    expect(orderOf(z, 'a', 'x')).toEqual([0, -1]);
  });
});
