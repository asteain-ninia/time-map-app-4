// 審査時の確認用テスト（B191 の段階 2・3）。終了する上位領域 P の下へ A を移した後、P が存在しない
// 年に別の所属変更・削除ができるか。
import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../anchor';
import { createAnchorEntry, resolveAt } from '../anchor-series';
import { createBasicAttributes, createColorInfo } from '../attributes';
import { parentCreate, parentExisting, parentNone } from '../affiliation/decision';
import { buildAffiliationProposal, buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createAggregateFeature, createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../ids';
import { checkConsistency } from '../persistence/consistency';
import type { DomainProject, FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';
import { deleteFeatureFromHistories } from '../deletion/bundle';
import { judgeDeletion, type DeleteVerdict } from '../deletion/eligibility';
import { shareCorners } from '../deletion/fixtures';

import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

/** `shareWith` の四角と同じ座標の角は、その頂点を使う（隣と共有頂点でつなぐ）。 */
function square(
  id: string,
  ox: number,
  parentId?: string,
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): { feature: LeafFeature; vertices: Vertex[] } {
  const corners = [
    [ox, 0],
    [ox + 10, 0],
    [ox + 10, 10],
    [ox, 10],
  ];
  const vertices = shareCorners(
    corners.map((c, i) => createVertex(asVertexId(`${id}-v${i}`), { lon: c[0]!, lat: c[1]! })),
    shareWith,
  );
  const ring = createTerritoryRing(asRingId(`${id}-r`), vertices.map((v) => v.id));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(id, 0, 9999),
    color,
    createShape([ring]),
    parentId === undefined ? {} : { parentId: asFeatureId(parentId) },
  );
  return { feature, vertices };
}

function entry(tag: string, features: readonly Feature[], vertices: readonly Vertex[], start: number, end: number | null) {
  return createAnchorEntry(
    createAnchor(asAnchorId(tag), createAnchorSnapshot(features, createVertexStore(vertices))),
    timePointYear(start),
    end === null ? null : timePointYear(end),
  );
}

/**
 * A・B は 3000 年から無期限（B は 3650 年に「この年に歴史の錨を作成」で錨を足した形）。P は子 C を持ち 3400〜3600 年
 * （P・C はそれぞれ自分の歴史の錨を持つ）。
 */
function project(extraAnchor = true): DomainProject {
  const a = square('A', 0);
  const b = square('B', 10, undefined, [a]);
  const c = square('C', 40, 'P');
  const p = createAggregateFeature(asFeatureId('P'), createBasicAttributes('P', 0, 9999), color);
  const hist = (id: string, entries: ReturnType<typeof entry>[]): FeatureHistory => ({
    featureId: asFeatureId(id),
    series: { entries },
  });
  return {
    histories: [
      hist('A', [entry('A-anc', [a.feature], a.vertices, 3000, null)]),
      hist('B', extraAnchor ? [entry('B-anc', [b.feature], b.vertices, 3000, 3650), entry('B-anc2', [b.feature], b.vertices, 3650, null)] : [entry('B-anc', [b.feature], b.vertices, 3000, null)]),
      hist('P', [entry('P-anc', [p], [], 3400, 3600)]),
      hist('C', [entry('C-anc', [c.feature], c.vertices, 3400, 3600)]),
    ],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

function featuresAtYear(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}
function verticesAtYear(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

/** 3500 年に A を、3600 年で終わる P の下へ移した後の根（画面の所属変更と同じ確定）。 */
function movedUnderEndingParent(extraAnchor = true): DomainProject {
  const root = project(extraAnchor);
  const r = buildAffiliationProposal(featuresAtYear(root, 3500), asFeatureId('A'), parentExisting(asFeatureId('P')), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAtYear(root, 3500)),
  });
  if (r.status !== 'proposal') throw new Error(`move refused: ${JSON.stringify(r)}`);
  return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, timePointYear(3500)), calendar);
}

/** `id` の全部の年からの削除の判定（確定と同じ削除の後の記録で見る）。 */
function verdictOf(root: DomainProject, id: string): DeleteVerdict {
  const out = deleteFeatureFromHistories(root.histories, asFeatureId(id), calendar);
  if (out === null) throw new Error(`${id} がどの年にも居ない`);
  return judgeDeletion(root.histories, out.histories, asFeatureId(id), calendar);
}

describe('B191: 終わる上位領域の下へ移した後の、上位領域の居ない年の編集', () => {
  it('前提: 移した後の根は読み込みの検査を通る', () => {
    const next = movedUnderEndingParent();
    expect(checkConsistency(next, calendar).inconsistencies.map((i) => `${i.kind}:${i.detail ?? ''}`)).toEqual([]);
  });

  it('1: P の居ない 3650 年に、B を新しい上位領域の下へ移せる（所属変更が断られない）', () => {
    const next = movedUnderEndingParent();
    const r = buildAffiliationProposalForTargets(
      featuresAtYear(next, 3650),
      [asFeatureId('B')],
      parentCreate({ name: '連邦' }, parentNone),
      {
        idState: createIdGeneratorState(0, 0),
        now: () => 1,
        vertexStore: createVertexStore(verticesAtYear(next, 3650)),
      },
    );
    expect(r.status === 'proposal' ? 'proposal' : JSON.stringify(r)).toBe('proposal');
  });

  it('2: C を全部の年から消せる（削除が断られない）', () => {
    const next = movedUnderEndingParent();
    const verdict = verdictOf(next, 'C');
    expect(verdict.kind === 'allowed' ? 'allowed' : JSON.stringify(verdict)).toBe('allowed');
  });

  it('1c: B の 3650 年の錨が無くても、P の居ない 3650 年に B を新しい上位領域の下へ移せる', () => {
    const next = movedUnderEndingParent(false);
    const r = buildAffiliationProposalForTargets(
      featuresAtYear(next, 3650),
      [asFeatureId('B')],
      parentCreate({ name: '連邦' }, parentNone),
      { idState: createIdGeneratorState(0, 0), now: () => 1, vertexStore: createVertexStore(verticesAtYear(next, 3650)) },
    );
    expect(r.status === 'proposal' ? 'proposal' : JSON.stringify(r)).toBe('proposal');
  });

  it('2c: B の 3650 年の錨が無ければ、C の削除に注意が出ない（P の居ない年に始まる錨が要る）', () => {
    const next = movedUnderEndingParent(false);
    const verdict = verdictOf(next, 'C');
    expect(verdict.kind === 'allowed' ? 'allowed' : JSON.stringify(verdict)).toBe('allowed');
  });

  it('2d: 参照の無い B の削除（手順 2 で無条件に許す）', () => {
    const next = movedUnderEndingParent();
    expect(verdictOf(next, 'B').kind).toBe('allowed');
  });
});
