// 所属変更の確定の変異検査で、ほかの検査では検出できなかった分岐を、確定した記録で固定する。

import { expect, it } from 'vitest';

import { parentCreate, parentExisting, parentNone, type ParentDecision } from '../affiliation/decision';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { aggregate, fid, history, leafTile } from '../deletion/fixtures';
import { withAttributes, type Feature } from '../feature';
import { existingSliceAt, sliceVertexStore } from '../hierarchy/existence';
import { createIdGeneratorState } from '../id-generator';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../persistence/fixtures';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../persistence/index';
import { collectRawIds } from '../promotion/materialize-over-time';
import { timePointYear } from '../time/time-point';
import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';

const Y = timePointYear;
type Tile = ReturnType<typeof leafTile>;
type Row = readonly [year: number, of: Tile | Feature, end?: number];
const own = (id: string, ...rows: readonly Row[]): FeatureHistory =>
  history(id, rows.map(([year, of, end]) => ({
    year,
    ...(end === undefined ? {} : { end }),
    features: ['vertices' in of ? of.feature : of],
    vertices: 'vertices' in of ? of.vertices : [],
  })));
const project = (...histories: readonly FeatureHistory[]): DomainProject => ({
  histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP,
  uiSettings: DEFAULT_UI_SETTINGS,
});
const domain = (tile: Tile): Tile => ({ ...tile, feature: { ...tile.feature, directDomain: true as const } });

/** 画面と同じ引き方で `target` を移す。`until` は、錨編集で上位領域を写すときの期間の終わり。 */
function reparent(root: DomainProject, year: number, target: string, to: ParentDecision, until?: number): DomainProject {
  const slice = existingSliceAt(root.histories, Y(year), CAL);
  const built = buildAffiliationProposalForTargets(slice.features, [fid(target)], to, {
    idState: createIdGeneratorState(0, 1000),
    now: () => 1,
    vertexStore: sliceVertexStore(slice),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error('所属変更の提案が断られた');
  const proposal = toAffiliationEditProposal(built.proposal, Y(year));
  const snapshot = until === undefined ? proposal.snapshot : { ...proposal.snapshot, onlyUntil: { until: Y(until) } };
  return applyAffiliationProposal(root, { ...proposal, snapshot }, CAL);
}
const rowsOf = (root: DomainProject, id: string) =>
  root.histories.find((h) => h.featureId === fid(id))?.series.entries.map((e) => [
    e.start.year, e.end?.year ?? null, e.anchor.snapshot.features[0]!.parentId,
  ]);

const x = (parent: string) => leafTile('x', 100, 0, 8, 8, parent);

it('新しく作る上位領域を、上位領域が終わった後の直轄領の下に置くと、直轄領に戻る年でその上位領域も終わる', () => {
  const land = domain(leafTile('d', 0, 0, 20, 20, 'P'));
  const root = project(
    own('P', [1000, aggregate('P'), 1200], [1400, aggregate('P')]),
    own('x', [1000, x('P')]),
    own('d', [1000, land], [1600, aggregate('d', 'P')]),
    own('y', [1600, leafTile('y', 0, 0, 20, 20, 'd')]),
    own('t', [1250, leafTile('t', 4, 4, 4, 4), 1400]),
  );
  const after = reparent(root, 1250, 't', parentCreate({ name: 'N' }, parentExisting(fid('d'))));
  const created = after.histories.find((h) => !root.histories.some((b) => b.featureId === h.featureId)
    && h.series.entries.some((e) => e.anchor.snapshot.features.some((f) => f.attributes.name === 'N')))!;
  expect(rowsOf(after, String(created.featureId))).toEqual([[1250, 1400, 'd']]);
  expect(rowsOf(after, 't')).toEqual([[1250, 1400, created.featureId]]);
  expect(rowsOf(after, 'd')!.filter(([year]) => Number(year) >= 1400)).toEqual([[1400, null, 'P'], [1600, null, 'P']]);
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
});

it('直轄領を移すと、上位領域がまだ始まっていない年の記録は残らない', () => {
  const root = project(
    own('P', [1000, aggregate('P')]),
    own('x', [1000, x('P')]),
    own('d', [900, domain(leafTile('d', 0, 0, 20, 20, 'P'))]),
  );
  expect(rowsOf(reparent(root, 1100, 'd', parentNone), 'd')).toEqual([[1000, null, 'P'], [1100, null, undefined]]);
});

it('新しい年の記録と同じ所属にすると、移した地物の新しい年の歴史の錨は残らない', () => {
  const t = (parent?: string) => leafTile('t', 0, 0, 8, 8, parent);
  const root = project(own('Q', [1000, aggregate('Q')]), own('x', [1000, x('Q')]), own('t', [1000, t()], [1500, t('Q')]));
  expect(rowsOf(reparent(root, 1000, 't', parentExisting(fid('Q'))), 't')).toEqual([[1000, null, 'Q']]);
});

it('錨編集で上位領域を写すとき、写した期間より新しい年にある上位領域の歴史の錨は、同じ中身になっても残る', () => {
  const t = (parent?: string) => leafTile('t', 0, 0, 8, 8, parent);
  const land = leafTile('U', 0, 0, 20, 8);
  const union = aggregate('U');
  const root = project(
    own('U', [1000, { ...land, feature: withAttributes(land.feature, union.attributes) }], [1500, union]),
    own('t', [1000, t()], [1500, t('U')]),
    own('d', [1500, domain(leafTile('d', 8, 0, 12, 8, 'U'))]),
  );
  const years = (after: DomainProject) => rowsOf(after, 'U')!.map(([year]) => year);
  expect(years(reparent(root, 1000, 't', parentExisting(fid('U')), 1500))).toEqual([1000, 1500]);
});
