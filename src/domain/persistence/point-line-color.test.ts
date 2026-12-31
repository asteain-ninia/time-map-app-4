// 点情報・線情報の色は境界色と自動配色の許可を持たない（FR-97 / B586）。

import { describe, expect, it } from 'vitest';

import { FEATURE_KIND, type FeatureKind } from '../feature';
import { reopen, richValidProject } from './fixtures';
import { featureSchema } from './schema';
import { serialize } from './serialize';

const POINT_LINE: readonly FeatureKind[] = [FEATURE_KIND.Point, FEATURE_KIND.Line];
const records = serialize(richValidProject()).histories
  .flatMap((h) => h.entries.flatMap((e) => e.anchor.snapshot.features));
const recordOf = (kind: FeatureKind) => {
  const found = records.find((f) => f.kind === kind);
  if (found === undefined) throw new Error(`検査の材料に ${kind} が無い`);
  return found;
};

describe('点情報・線情報の色の記録', () => {
  it.each(Object.values(FEATURE_KIND))('%s: 境界色と自動配色の許可を書くのは面情報だけで、読み直しても変わらない', (kind) => {
    expect('borderColor' in recordOf(kind).color).toBe(!POINT_LINE.includes(kind));
    expect('autoColorEnabled' in recordOf(kind).color).toBe(!POINT_LINE.includes(kind));
    const project = richValidProject();
    expect(serialize(reopen(project))).toEqual(serialize(project));
  });

  it.each(Object.values(FEATURE_KIND))('%s: 境界色と自動配色の許可の有無が種類と合わない記録を断る', (kind) => {
    const record = recordOf(kind);
    const { fillColor, fillOpacity, selectedColor, selectedOpacity } = record.color;
    const common = { fillColor, fillOpacity, selectedColor, selectedOpacity };
    const accepts = (color: object) => featureSchema.safeParse({ ...record, color }).success;
    expect(accepts(common)).toBe(POINT_LINE.includes(kind));
    expect(accepts({ ...common, borderColor: '#708090' })).toBe(false);
    expect(accepts({ ...common, autoColorEnabled: true })).toBe(false);
    expect(accepts({ ...common, autoColorEnabled: true, borderColor: '#708090' })).toBe(!POINT_LINE.includes(kind));
  });
});
