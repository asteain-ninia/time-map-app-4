import { act, renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { parentNone } from '../../domain/affiliation/decision';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import * as leafUnion from '../../domain/merge/leaf-union';
import { propertyInherit } from '../../domain/merge/index';
import { MSG_MERGE_LONG_EDGE, MSG_MERGE_UNION_REJECTED } from '../../domain/merge/messages';
import { previewMergeResultSeries } from '../../domain/merge/result-series';
import { serialize } from '../../domain/persistence/serialize';

import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { F, Y, calendar, hist, project } from '../fixtures-vanish-shape';
import { box, circle, face, N, oneYear, S, type Face, type LonLat } from '../fixtures-world-circling';
import { featuresAt, verticesAt } from '../live-lookup';
import { mergeLaterNotice, NO_MERGE_LATER_NOTICE } from './merge-later-anchors-notice';
import { MERGE_FLOW, useMergeTool } from './useMergeTool';

const at = Y(1000), targets = [F('A'), F('B')];
const notice = (root: DomainRoot) => mergeLaterNotice(root.histories, featuresAt(root, at), targets, at, calendar);
const north = face('A', circle(40, N));
const neighbor = face('B', box(10, 10, 30, 40));
const invalid = face('A', { at: [[0, 40], [0, 50]], side: S });
const wide = face('A', box(-170, -80, 10, 80));
const distant = face('B', box(60, 5, 180, 10));
const pair = (a: Face, b: Face) => project([oneYear(a), oneYear(b)]);
const entry = (f: Face, year: number, end?: number) => ({
  year, ...(end === undefined ? {} : { end }), features: [f.feature], vertices: f.vertices,
});
afterEach(() => vi.restoreAllMocks());

describe('後の年に候補がない結合の予告', () => {
  it.each([
    ['一周する面と隣面', north, neighbor],
    ['普通の面どうし', face('A', box(0, 0, 10, 10)), face('B', box(10, 0, 20, 10))],
  ] as const)('%s は現在年の和を予告で作らない', (_, a, b) => {
    const root = pair(a, b);
    // 計画そのものを求める従来の入口は、現在年の和を調べた上で計画を返す。
    expect(previewMergeResultSeries(root.histories, targets, at, calendar)).toEqual({
      kind: 'ok', steps: [], remaps: [], end: null,
    });
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    expect(notice(root)).toEqual(NO_MERGE_LATER_NOTICE);
    expect(unite.mock.calls.length).toBe(0);
  });

  it('6000点の海岸線とその隣の面でも予告の和を省く', () => {
    const coast: LonLat[] = Array.from({ length: 6000 }, (_, i) => {
      const lon = Math.round((-180 + i * 0.06) * 1e7) / 1e7;
      const lat = Math.round((30 + 2 * Math.sin(lon * Math.PI / 60) + 0.4 * Math.sin(lon * Math.PI / 180 * 37)) * 1e7) / 1e7;
      return [lon, lat] as const;
    });
    const segment = coast.slice(3000, 3126);
    const root = pair(face('A', { at: coast, side: N }), face('B', {
      at: [...segment, [segment.at(-1)![0], -10], [segment[0]![0], -10]],
    }));
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    expect(notice(root)).toEqual(NO_MERGE_LATER_NOTICE);
    expect(unite.mock.calls.length).toBe(0);
  });

  it('無関係な地物の後の錨だけなら現在年の和を省く', () => {
    const other = face('C', box(50, 0, 60, 10));
    const moved = face('C', box(50, 0, 65, 10));
    const root = project([oneYear(north), oneYear(neighbor), hist('C', [entry(other, 1000), entry(moved, 1100)])]);
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    expect(notice(root)).toEqual(NO_MERGE_LATER_NOTICE);
    expect(unite.mock.calls.length).toBe(0);
  });

  it.each([
    ['一周の輪を読めない形', invalid, neighbor, MSG_MERGE_UNION_REJECTED],
    ['経度180度の辺を残す形', wide, distant, MSG_MERGE_LONG_EDGE],
  ] as const)('%s は予告で断らず、実行時にいつもの文で断る', (_, a, b, message) => {
    const root = pair(a, b);
    const saved = serialize(root);
    expect(previewMergeResultSeries(root.histories, targets, at, calendar)).toBeUndefined();
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    expect(notice(root)).toEqual(NO_MERGE_LATER_NOTICE);
    const previewCalls = unite.mock.calls.length;

    let id = 0;
    const ids = {
      nextFeatureId: () => asFeatureId(`f${id++}`),
      nextRingId: () => asRingId(`r${id++}`),
      nextVertexId: () => asVertexId(`v${id++}`),
    };
    const startProcess = vi.fn(createLiveMergeBinding({
      getRoot: () => root, nextVertexId: ids.nextVertexId, nextRingId: ids.nextRingId,
    }).startProcess);
    const tool = renderHook(() => useMergeTool<DomainRoot>({
      onCommitted: () => {},
      resolveFeatures: () => featuresAt(root, at), resolveStore: () => verticesAt(root, at),
      anchorTime: () => at, ids, startProcess,
    }));
    act(() => tool.result.current.start());
    for (const target of targets) act(() => tool.result.current.toggleTarget(target));
    act(() => tool.result.current.confirm());
    expect(tool.result.current.flow).toBe(MERGE_FLOW.Choosing);
    expect(tool.result.current.message).toBeNull();
    act(() => tool.result.current.confirmWith(parentNone, propertyInherit(targets[0]!)));
    expect(tool.result.current.flow).toBe(MERGE_FLOW.Rejected);
    expect(tool.result.current.message).toBe(message);
    expect(startProcess).not.toHaveBeenCalled();
    expect(unite.mock.calls.length).toBeGreaterThan(0);
    expect(serialize(root)).toEqual(saved);
    expect(previewCalls).toBe(0);
  });
});

describe('後の年の候補がある結合の予告', () => {
  it('両者の終わりだけが同じ年にある場合も、現在年を検算して終了の予告を残す', () => {
    const root = project([hist('A', [entry(north, 1000, 1200)]), hist('B', [entry(neighbor, 1000, 1200)])]);
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    expect(notice(root).inheritedLines).toEqual(expect.arrayContaining([expect.stringContaining('1200')]));
    expect(unite.mock.calls.length).toBeGreaterThan(0);
  });

  it('共通の終わりがあっても現在年の和が断られるなら、終わりを言わない', () => {
    const root = project([hist('A', [entry(invalid, 1000, 1200)]), hist('B', [entry(neighbor, 1000, 1200)])]);
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    expect(notice(root)).toEqual(NO_MERGE_LATER_NOTICE);
    expect(unite.mock.calls.length).toBeGreaterThan(0);
  });

  it('後から形が変わって、また現れる主体の予告を残す', () => {
    const changed = face('A', circle(50, N));
    const root = project([
      hist('A', [entry(north, 1000), entry(changed, 1100, 1200), entry(north, 1300)]), oneYear(neighbor),
    ]);
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    const plan = notice(root);
    expect(plan.refusal).toBeUndefined();
    expect(plan.inheritedLines).toEqual(expect.arrayContaining([
      expect.stringContaining('1100'), expect.stringContaining('1200'), expect.stringContaining('1300'),
    ]));
    expect(unite.mock.calls.length).toBeGreaterThan(1);
  });

  it('名前だけの後の錨も候補として調べ、消える錨の予告を残す', () => {
    const renamed: Face = { ...north, feature: { ...north.feature, attributes: { ...north.feature.attributes, name: '後の名' } } };
    const root = project([hist('A', [entry(north, 1000), entry(renamed, 1100)]), oneYear(neighbor)]);
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    const plan = notice(root);
    expect(plan.inheritedLines).toEqual([]);
    expect(plan.laterAnchorLines).toEqual(expect.arrayContaining([expect.stringContaining('1100')]));
    expect(unite.mock.calls.length).toBe(1);
  });

  it('より新しい年だけ形が読めなければ、従来どおり予告で断る', () => {
    const root = project([hist('A', [entry(north, 1000), entry(invalid, 1100)]), oneYear(neighbor)]);
    const unite = vi.spyOn(leafUnion, 'uniteLeafShapes');
    const plan = notice(root);
    expect(plan).toEqual({ refusal: expect.stringContaining('1100'), inheritedLines: [], laterAnchorLines: [] });
    expect(unite.mock.calls.length).toBeGreaterThan(1);
  });
});
