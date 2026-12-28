// 背景地図の置き場（4 回目の 1-4 の GPT の審査）: 捨てたあとに終わった処理は登録しない。

import { describe, expect, it } from 'vitest';

import { BasemapStaging, displayedBaseMapInput } from './basemap-staging';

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

  it('保存を待つ間の選び直しと、遅れて届く画像を見分ける', () => {
    const staging = new BasemapStaging();
    const first = staging.begin();
    staging.stage(item, first);
    const ready = staging.readSaveRevision();
    expect(staging.peek()).toBe(item);
    expect(staging.readSaveRevision()).toBe(ready);
    const second = staging.begin();
    const reading = staging.readSaveRevision();
    expect(reading).not.toBe(ready);
    expect(staging.peek()).toBe(item);
    staging.stage({ ...item }, first);
    expect(staging.readSaveRevision()).toBe(reading);
    staging.stage({ ...item }, second);
    const replaced = staging.readSaveRevision();
    expect(replaced).not.toBe(reading);
    staging.take();
    const consumed = staging.readSaveRevision();
    expect(consumed).not.toBe(replaced);
    staging.discard();
    expect(staging.readSaveRevision()).not.toBe(consumed);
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

// B180 の残り: 選んだ画像は、設定を開いているあいだだけ地図に表示する。表示するのは
// 仮置きしているあいだだけで、ストア・保存用のバイトには触らない（表示用の読み取り処理が「仮置き
// データ、無ければ確定済みデータ」を参照する）。
describe('B180: 置いてある背景地図を、表示の読み口が優先して読む', () => {
  const committed = { source: '', meta: META };
  const committedBytes = new Uint8Array([9]);
  const other = { source: 't', meta: META, bytes: new Uint8Array([2]) };

  it('置いていなければ、確定済みの参照とバイトを読む', () => {
    const s = new BasemapStaging();
    expect(displayedBaseMapInput(committed, committedBytes, s.peek())).toEqual({
      source: '',
      meta: META,
      bytes: committedBytes,
    });
  });

  it('置いたら、置いたものの参照・範囲・バイトの 3 つを読む（読んでも置いたものは残る）', () => {
    const s = new BasemapStaging();
    s.stage(item, s.begin());
    const shown = displayedBaseMapInput(committed, committedBytes, s.peek());
    expect(shown.source).toBe('s');
    expect(shown.bytes).toBe(item.bytes);
    expect(s.has()).toBe(true);
  });

  it('選び直したら、最後に選んだものを読む', () => {
    const s = new BasemapStaging();
    s.stage(item, s.begin());
    s.stage(other, s.begin());
    expect(displayedBaseMapInput(committed, committedBytes, s.peek()).bytes).toBe(other.bytes);
  });

  it('捨てたら、確定済みへ戻る', () => {
    const s = new BasemapStaging();
    s.stage(item, s.begin());
    s.discard();
    expect(displayedBaseMapInput(committed, committedBytes, s.peek()).bytes).toBe(committedBytes);
  });

  it('置いた・捨てた・取り出したときに、描き直しの合図を出す（何も変わらないときは出さない）', () => {
    const s = new BasemapStaging();
    const seen: (Uint8Array | null)[] = [];
    const stop = s.subscribe(() => seen.push(s.peek()?.bytes ?? null));
    s.discard(); // 置いていない
    const stale = s.begin();
    s.begin();
    s.stage(item, stale); // 古い回
    expect(seen).toEqual([]);
    s.stage(item, s.begin());
    s.discard();
    s.stage(other, s.begin());
    s.take();
    expect(seen).toEqual([item.bytes, null, other.bytes, null]);
    stop();
    s.stage(item, s.begin());
    expect(seen).toHaveLength(4);
  });
});
