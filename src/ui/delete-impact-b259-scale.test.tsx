// B259: 約5,000記録の予告においても、下位領域の件数を歴史の錨の数で数えない。時間の測定は環境に
// 依存するため、この検査では同じ入力に対する結果を固定する。
import { describe, expect, it } from 'vitest';
import { aggregate, fid, history, leafTile } from '../domain/deletion/fixtures';
import { describeDeletionImpact } from '../domain/deletion/impact';
import { withParentId } from '../domain/feature';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/serialize';
import { forecastDeleteForRoot } from './delete-forecast';
import { buildDeleteImpactView } from './property/delete-impact';
import { PROPERTY_STRINGS } from './property/messages';

function material(mixed: boolean): DomainProject {
  const tiles: ReturnType<typeof leafTile>[] = [];
  const ids = Array.from({ length: 100 }, (_, i) => `c-${String(i)}`);
  for (let i = 0; i < ids.length; i += 1) {
    tiles.push(leafTile(ids[i]!, (i % 10) * 2, Math.floor(i / 10) * 2, 2, 2, 'P', tiles));
  }
  return {
    settings: DEFAULT_SETTINGS,
    baseMap: DEFAULT_BASEMAP,
    histories: [
      history('P', [{
        year: 1000,
        ...(mixed ? { end: 1025 } : {}),
        features: [aggregate('P')],
        vertices: [],
      }]),
      ...tiles.map((tile, i) => history(ids[i]!, Array.from({ length: 50 }, (_, k) => {
        const feature = { ...tile.feature, attributes: { ...tile.feature.attributes, name: `州${String(i)}-${String(k)}` } };
        const top = withParentId(feature, undefined);
        // 最後の20州はPが終わってからPを指し、実際には下位領域にならない。
        return { year: 1000 + k, features: [mixed && i >= 80 && k < 25 ? top : feature], vertices: tile.vertices };
      }))),
    ],
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

describe('B259: 5,001記録で実在する所属期間の集合を数える', () => {
  it.each([[false, 100], [true, 80]] as const)('混在=%s、下位領域=%s', (mixed, count) => {
    const root = material(mixed);
    expect(root.histories.reduce((n, h) => n + h.series.entries.length, 0)).toBe(5001);
    const { impact, cascade } = forecastDeleteForRoot(root, fid('P'));
    expect(impact.promotedChildIds).toEqual(Array.from({ length: count }, (_, i) => fid(`c-${String(i)}`)));
    const view = buildDeleteImpactView({ impact, cascade, targetName: 'P', nameOf: String });
    expect(view.groups.find((g) => g.testId === 'referenced')?.lines).toEqual([
      PROPERTY_STRINGS.impactPromoted(count, `c-0・c-1 ほか ${String(count - 2)} 件`),
    ]);
  });

  it.each([false, true])('5,000前後の記録が2,500回の途切れに分かれても同じ州を一度だけ数える（後の所属記録のみ: %s）', (withLate) => {
    const c = leafTile('c', 0, 0, 1, 1, 'P');
    const p = aggregate('P');
    const histories = [
      history('P', Array.from({ length: 2500 }, (_, i) => ({
        year: i * 2, end: i * 2 + 1, features: [p], vertices: [],
      }))),
      history('c', Array.from({ length: 2500 }, (_, i) => ({
        year: i * 2, end: i * 2 + 1, features: [c.feature], vertices: c.vertices,
      }))),
    ];
    if (withLate) {
      const late = leafTile('late', 2, 0, 1, 1, 'P');
      histories.push(history('late', [{ year: 5001, features: [late.feature], vertices: late.vertices }]));
    }
    expect(describeDeletionImpact(histories, null, fid('P'), CAL).promotedChildIds).toEqual([fid('c')]);
  });

});
