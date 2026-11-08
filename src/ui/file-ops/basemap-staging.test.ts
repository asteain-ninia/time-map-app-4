// 背景地図の置き場（4 回目の 1-4 の GPT の審査）: 捨てたあとに終わった処理は登録しない。

import { describe, expect, it } from 'vitest';

import { BasemapStaging } from './basemap-staging';

const META = { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 };
const item = { source: 's', meta: META, bytes: new Uint8Array([1]) };

describe('BasemapStaging', () => {
  it('選び始めたあとに捨てられたら、遅れて終わった処理は登録しない', () => {
    const s = new BasemapStaging();
    const ticket = s.begin();
    s.discard();
    s.stage(item, ticket);
    expect(s.has()).toBe(false);
  });

  it('捨てられていなければ登録する', () => {
    const s = new BasemapStaging();
    s.stage(item, s.begin());
    expect(s.has()).toBe(true);
  });

  it('新しく選び直したら、前の処理の登録は無効', () => {
    const s = new BasemapStaging();
    const first = s.begin();
    const second = s.begin();
    s.stage(item, first);
    expect(s.has()).toBe(false);
    s.stage(item, second);
    expect(s.has()).toBe(true);
  });
});
