// B589: 所属変更で移した地物の祖先を数える。移した地物そのもの・関係のない地物・その年に存在しない地物は含めない。

import { describe, expect, it } from 'vitest';

import { aggregate, fid, leafTile } from '../../domain/deletion/fixtures';
import { withParentId } from '../../domain/feature';

import { ancestorsOfMoved } from './open-moved-destinations';

const x = withParentId(leafTile('x', 0, 0, 10, 10).feature, fid('p'));
const y = withParentId(leafTile('y', 20, 0, 10, 10).feature, fid('r'));
const top = leafTile('t', 40, 0, 10, 10).feature;
const features = [x, y, top, aggregate('p', ['x'], 'q'), aggregate('q', ['p']), aggregate('r', ['y'])];

describe('B589: 移した地物の祖先', () => {
  it('移した先の上位領域と、その祖先を返す（移した地物は含めない）', () => {
    expect([...ancestorsOfMoved(features, [fid('x')])].sort()).toEqual([fid('p'), fid('q')]);
  });

  it('複数を移したときは、それぞれの祖先を重ねずに返す', () => {
    expect([...ancestorsOfMoved(features, [fid('x'), fid('y'), fid('x')])].sort()).toEqual([
      fid('p'),
      fid('q'),
      fid('r'),
    ]);
  });

  it('上位領域が無い地物と、その年に存在しない地物では、何も返さない', () => {
    expect(ancestorsOfMoved(features, [fid('t'), fid('none')])).toEqual([]);
  });
});
