// B703: 壊れた由来の表を開いても、表示だけをまとめる。番号の異なる同名の地物はまとめない。
import { cleanup, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { ORIGIN_KIND, originEventsOf, type FeatureOrigin, type OriginKind } from '../domain/feature-origin';
import { asFeatureId as f } from '../domain/ids';
import { serialize, type DomainProject } from '../domain/persistence';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../domain/time/time-point';
import { buildTmap } from '../shell/io/tmap';
import { loadTmapBytes } from '../shell/io/load';

import { buildEmptyProject } from './file-ops/save-context';
import { mountApp } from './fixtures-app-bench';
import { box, hist } from './merge/fixtures-merge-result-series';
import { originText } from './property/origin-text';
import type { SessionStore } from './state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
  return { ...actual, createSessionStore: (options: never) => {
    const store = actual.createSessionStore(options);
    captured.stores.push(store);
    return store;
  } };
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); captured.stores.length = 0; });

const CAL = getCalendar('gregorian');
const source = (id: string, name = '控え') => ({ id: f(id), name });
const origin = (featureId: string, kind: OriginKind, sources: FeatureOrigin['sources']): FeatureOrigin =>
  ({ featureId: f(featureId), kind, sources });
const { Merge, Split, Drill } = ORIGIN_KIND;
const rectangle = (id: string, x: number, year: number, name: string) =>
  hist(id, [[year, box(id, x, 8, 0, id, name)]]);
function material(origins: readonly FeatureOrigin[]): DomainProject {
  return { ...buildEmptyProject(), histories: [
    rectangle('a', 0, 1000, '同名'), rectangle('b', 10, 1000, '同名'),
    rectangle('c', 20, 1000, '別名'), rectangle('r', 30, 1500, '結果'),
    rectangle('s', 40, 1500, '結果'), rectangle('t', 50, 1600, '後年'),
  ], origins };
}
const lines = (p: DomainProject, id: string) => originEventsOf(p, f(id), CAL).map(originText);
const events = (p: DomainProject, id: string) => originEventsOf(p, f(id), CAL).map(e => [e.side, e.kind, e.at.year, e.names]);

describe('B703: 由来を表示するときだけ番号でまとめる', () => {
  it('同じ結果の重複行と、行内の同じ元の番号を1回だけ読む', () => {
    const p = material([origin('r', Merge, [source('a'), source('a'), source('b')]),
      origin('r', Merge, [source('a'), source('c')])]);
    const before = serialize(p);
    expect(events(p, 'r')).toEqual([['result', Merge, 1500, ['同名', '同名', '別名']]]);
    expect(events(p, 'a')).toEqual([['source', Merge, 1500, ['結果']]]);
    expect(events(p, 'b')).toEqual([['source', Merge, 1500, ['結果']]]);
    expect(events(p, 'c')).toEqual([['source', Merge, 1500, ['結果']]]);
    expect(serialize(p)).toEqual(before);
  });
  it('同じ結果を何度書いても1件、同じ名前の別の結果は残し、年・操作を混ぜない', () => {
    const p = material([origin('r', Split, [source('a')]), origin('r', Split, [source('a')]),
      origin('s', Split, [source('a')]), origin('t', Split, [source('a')]),
      origin('r', Drill, [source('a')])]);
    expect(events(p, 'a')).toEqual([
      ['source', Split, 1500, ['結果', '結果']], ['source', Drill, 1500, ['結果']],
      ['source', Split, 1600, ['後年']],
    ]);
    expect(events(p, 'r')).toEqual([['result', Split, 1500, ['同名']], ['result', Drill, 1500, ['同名']]]);
  });
  it('同じ年でも日が違う行はまとめない。同じ日なら時刻の表記が違っても従来どおりまとめる', () => {
    const p = material([origin('r', Split, [source('a')]), origin('s', Split, [source('a')]),
      origin('t', Split, [source('a')])]);
    const dated = { ...p, histories: p.histories.map(h => h.featureId !== f('s') && h.featureId !== f('t') ? h : {
      ...h, series: { entries: h.series.entries.map(e => ({
        ...e, start: timePointYearMonthDay(1500, h.featureId === f('s') ? 1 : 2, 1),
      })) },
    }) };
    expect(originEventsOf(dated, f('a'), CAL).map(e => [e.at, e.names])).toEqual([
      [timePointYear(1500), ['結果', '結果']], [timePointYearMonthDay(1500, 2, 1), ['後年']],
    ]);
  });
  it('元が全ての年にいない場合は最初の記録名を読み、別番号の同名・無名も残す', () => {
    const p = material([origin('r', Merge, [source('gone', '旧名'), source('gone', '後の控え'),
      source('gone2', '旧名'), source('gone3', '')]), origin('r', Merge, [source('gone2', '別の控え')])]);
    expect(events(p, 'r')).toEqual([['result', Merge, 1500, ['旧名', '旧名', '']]]);
  });
  it('できた地物が存在しない行を飛ばす。普通の分割・穴あけの両側も変えない', () => {
    const p = material([origin('gone', Merge, [source('a')]), origin('r', Split, [source('a')]),
      origin('s', Drill, [source('r')])]);
    expect(events(p, 'a')).toEqual([['source', Split, 1500, ['結果']]]);
    expect(events(p, 'r')).toEqual([['result', Split, 1500, ['同名']], ['source', Drill, 1500, ['結果']]]);
    expect(lines(p, 'gone')).toEqual([]);
  });
  it('ZIPを開いたAppの分割・結合欄で、両側の行と記録を確かめる', async () => {
    const p = material([origin('r', Merge, [source('a'), source('a'), source('b')]),
      origin('r', Merge, [source('a'), source('c')])]);
    const manifest = serialize(p);
    const loaded = loadTmapBytes('/tmp/b703.gimoza', buildTmap({ manifest, baseMapImage: new Uint8Array() }));
    if (!loaded.ok) throw new Error(loaded.reason);
    expect(loaded.manifest).toEqual(manifest);
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, p);
    // mountApp の初回の開く操作は通常のIPCの形を使う。もう一度、実ZIPから読んだ記録を渡す。
    app.api.next = async () => loaded;
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await app.moveTo(1550);
    await app.tap('map-input-layer', 34, 4);
    expect(app.text('app-active-feature')).toBe('r');
    const visible = () => screen.getAllByTestId('origin-line').map(e => e.textContent);
    expect(visible()).toEqual(['1500年に「同名」、「同名」、「別名」を結合']);
    await app.tap('map-input-layer', 4, 4);
    expect(app.text('app-active-feature')).toBe('a');
    expect(visible()).toEqual(['1500年に結合して「結果」を作成']);
    await app.moveTo(1600);
    expect(visible()).toEqual(['1500年に結合して「結果」を作成']);
    expect(serialize(app.store.getState().domain).origins).toEqual(manifest.origins);
  });
});
