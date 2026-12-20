// 「その地物の歴史の錨」（`governing-series.ts`）。記録の置き場は自分の系列だけ（技術方針 §6.15）なので、
// 下位領域でも自分の系列を返し、ほかの地物の系列は借りない（B58-3a）。
//
// B26（2026-11-03 の所有者の裁定）: 年を動かしても選択を保つので、**選んだまま存在しない年**を
// 見ることがある。その年でも自分の系列を返すので、右の欄が「1000年から始まります」と言える。

import { describe, expect, it } from 'vitest';

import { existenceIndexOf } from '../../domain/hierarchy/existence';
import { asFeatureId } from '../../domain/ids';
import { DEFAULT_BASEMAP, DEFAULT_SETTINGS } from '../../domain/persistence/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { buildSyntheticNestedProject, SYNTHETIC_NEST_PARENT_ID } from '../e2e/synthetic-project';
import { existenceStatusAt } from '../property/existence-status';

import { resolveGoverningSeries } from './governing-series';

const calendar = getCalendar('gregorian');
const base: DomainProject = { histories: [], settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
const child = asFeatureId('syn-nest-child-0');
const parent = asFeatureId(SYNTHETIC_NEST_PARENT_ID);

function ownSeries(root: DomainProject, id: typeof child) {
  return root.histories.find((h) => h.featureId === id)?.series;
}

describe('resolveGoverningSeries', () => {
  it('下位領域は自分の系列（上位領域の系列ではない）と、その年の錨の規模', () => {
    const root = buildSyntheticNestedProject(base, 2, [1000, 1200]);
    const g = resolveGoverningSeries(root, child, timePointYear(1100), calendar);
    expect(g?.series).toBe(ownSeries(root, child));
    expect(g?.recordedAnchorId).toBe(ownSeries(root, child)!.entries[0]!.anchor.id);
    expect(g?.effectiveSize).toEqual({ featureCount: 1, vertexCount: 4 });
  });

  it('上位領域は上位領域の系列', () => {
    const root = buildSyntheticNestedProject(base, 2, [1000, 1200]);
    expect(resolveGoverningSeries(root, parent, timePointYear(1100), calendar)?.series).toBe(
      ownSeries(root, parent),
    );
  });

  it('B26・B60: その地物が居ない年でも同じ系列を返す（規模は言わない）', () => {
    const root = buildSyntheticNestedProject(base, 2, [1000, 1200]);
    const before = resolveGoverningSeries(root, child, timePointYear(500), calendar);
    const during = resolveGoverningSeries(root, child, timePointYear(1100), calendar);
    const later = resolveGoverningSeries(root, child, timePointYear(5000), calendar);
    expect(before?.series).toBe(ownSeries(root, child));
    expect(later?.series).toBe(during?.series);
    expect(before?.effectiveSize).toBeNull();
    expect(before?.recordedAnchorId).toBeNull();
    // 右の欄はこの系列から「1000年から始まります」と言える。
    const status = existenceStatusAt(existenceIndexOf(root.histories, calendar), child, timePointYear(500));
    expect(status).toEqual({ kind: 'not-yet', startsAt: timePointYear(1000), cause: null });
  });

  it('自分の系列が無い地物は null（上位領域の歴史の錨に書かれていても借りない）', () => {
    const root = buildSyntheticNestedProject(base, 2, [1000, 1200]);
    expect(resolveGoverningSeries(root, asFeatureId('nowhere'), timePointYear(1100), calendar)).toBeNull();
    // 開くときに揃えなかった形（自分の系列が無く、上位領域の錨の中にだけ記録がある）を作る。
    const childRecord = ownSeries(root, child)!.entries[0]!.anchor.snapshot.features[0]!;
    const parentEntry = ownSeries(root, parent)!.entries[0]!;
    const unaligned: DomainProject = {
      ...root,
      histories: root.histories
        .filter((h) => h.featureId !== child)
        .map((h) =>
          h.featureId === parent
            ? {
                featureId: parent,
                series: {
                  entries: [
                    {
                      ...parentEntry,
                      anchor: {
                        ...parentEntry.anchor,
                        snapshot: {
                          ...parentEntry.anchor.snapshot,
                          features: [...parentEntry.anchor.snapshot.features, childRecord],
                        },
                      },
                    },
                  ],
                },
              }
            : h,
        ),
    };
    expect(resolveGoverningSeries(unaligned, child, timePointYear(1100), calendar)).toBeNull();
  });
});
