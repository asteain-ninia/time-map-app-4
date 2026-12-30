// 所属変更で、**後の年の形から直轄領を作れない**ときの断り（申し送り 2026-11-22 §3 の 6。所有者の答え
// 「専用の言い方にする（何を直せばよいかが分かる文に）」）。
//
// 行き先が形を持つ末端なら、確定は行き先を「確定の年から後の、子を持つ年」で集約地物 ＋ 直轄領に作り替える。後の年の形が
// 解けないと確定できないが、直す前はどの年のどの地物かを言わない「内部エラー」の断りだった。
//
// **そうなる入力は、画面の操作からは見つかっていない。** ここでは、後の年の記録が頂点を 1 つ失っている壊れた
// データ（読み込みの検査が止める形）で断る経路を通す。確定は画面と同じ道（所属変更の提案
// `buildAffiliationProposalForTargets` → 本物の束ね `createLiveAffiliationBinding`）を通す。
//
//   npx vitest run src/ui/reparent/later-direct-domain-refusal.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../../domain/anchor';
import { createAnchorEntry, resolveAt } from '../../domain/anchor-series';
import { parentExisting } from '../../domain/affiliation/decision';
import { AffiliationDirectDomainError } from '../../domain/affiliation/direct-domain-refusal';
import { msgAffiliationLaterDirectDomain } from '../../domain/affiliation/messages';
import { buildAffiliationProposalForTargets } from '../../domain/affiliation/proposal';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import {
  MSG_INTERNAL_ERROR,
  PROCESS_STATUS,
  REJECTION_KIND,
  type ProcessResult,
} from '../../domain/consistency/index';
import { toAffiliationEditProposal } from '../../domain/editing/apply-affiliation-proposal';
import { FEATURE_KIND, createLeafFeature, type Feature, type LeafFeature } from '../../domain/feature';
import { shareCorners } from '../../domain/deletion/fixtures';
import { createIdGeneratorState } from '../../domain/id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { checkConsistency, type DomainProject, type FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../../domain/vertex';
import { createLiveAffiliationBinding } from '../consistency-binding';
import { rejectionOfThrow } from '../rejection-of-throw';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const Y = (y: number) => timePointYear(y);
const KINGDOM = asFeatureId('K');
const PROVINCE = asFeatureId('C1');

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/**
 * 四角い面。`dropLastVertex` が真の場合、形状が参照する頂点の 1 つを頂点の格納先に入れない（壊れたデータ）。
 * `shareWith` の面と同じ座標の角には、その面の頂点を使う（隣と共有頂点でつなぐ）。
 */
function square(
  id: string,
  name: string,
  lon: number,
  lat: number,
  size: number,
  dropLastVertex = false,
  shareWith: readonly { readonly vertices: readonly Vertex[] }[] = [],
): Face {
  const corners: ReadonlyArray<readonly [number, number]> = [
    [lon, lat],
    [lon + size, lat],
    [lon + size, lat + size],
    [lon, lat + size],
  ];
  const vertices = shareCorners(
    corners.map(([x, y], i) => createVertex(asVertexId(`v-${id}-${String(i)}`), { lon: x, lat: y })),
    shareWith,
  );
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 0),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices: dropLastVertex ? vertices.slice(0, 3) : vertices };
}

function history(owner: string, entries: ReadonlyArray<{ readonly year: number; readonly face: Face }>): FeatureHistory {
  return {
    featureId: asFeatureId(owner),
    series: {
      entries: entries.map((e) =>
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${owner}-${String(e.year)}`), {
            features: [e.face.feature],
            vertices: createVertexStore(e.face.vertices),
          }),
          Y(e.year),
        ),
      ),
    },
  };
}

/** 王国（州を持たない面。0 年と 3600 年に記録）と、その東隣の州（0 年から。王国の東の辺を共有する）。 */
function project(kingdomAt3600: Face): DomainProject {
  return {
    histories: [
      history('K', [
        { year: 0, face: square('K', '王国', 0, 0, 30) },
        { year: 3600, face: kingdomAt3600 },
      ]),
      history('C1', [{ year: 0, face: square('C1', '東州', 30, 0, 30, false, [square('K', '王国', 0, 0, 30)]) }]),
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

function featuresAt(root: DomainProject, year: number): Feature[] {
  const out: Feature[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.features);
  }
  return out;
}

function verticesAt(root: DomainProject, year: number): Vertex[] {
  const out: Vertex[] = [];
  for (const h of root.histories) {
    const r = resolveAt(h.series, Y(year), calendar);
    if (r.kind === 'present') out.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return out;
}

/** 画面と同じ道で、3200 年に州を王国の下へ移す確定。 */
function reparentAt3200(root: DomainProject, parent: FeatureId = KINGDOM): ProcessResult<DomainProject> {
  const r = buildAffiliationProposalForTargets(featuresAt(root, 3200), [PROVINCE], parentExisting(parent), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: createVertexStore(verticesAt(root, 3200)),
  });
  if (r.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(r)}`);
  let n = 0;
  return createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`nv-${String((n += 1))}`),
    nextRingId: () => asRingId(`nr-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(r.proposal, Y(3200)));
}

const EXPECTED =
  '3600年の「王国」から下位領域の分を除いた直轄領を作成できなかったため、所属変更を確定しませんでした。3600年に移動し、「王国」とその下位領域にする地物の形を修正するか、別の上位領域を選んでからやり直してください。';

describe('所属変更: 後の年の形から直轄領を作れないときの断り', () => {
  it('3600 年の王国の記録が頂点を失っていると、3200 年の所属変更は年と地物の名前を言って断る（内部エラーではない）', () => {
    const root = project(square('K', '王国', 0, 0, 30, true));
    const result = reparentAt3200(root);
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    expect(result.kind).toBe(REJECTION_KIND.ConstraintViolation);
    expect(result.message).toBe(EXPECTED);
    expect(result.message).not.toBe(MSG_INTERNAL_ERROR);
  });

  it('文の言う直し方が効く: 3600 年の王国の形を直せば、同じ所属変更が確定する', () => {
    const result = reparentAt3200(project(square('K', '王国', 0, 0, 30)));
    expect(result.status).toBe(PROCESS_STATUS.Committed);
    if (result.status !== PROCESS_STATUS.Committed) return;
    for (const year of [3200, 3600]) {
      expect(featuresAt(result.state, year).find((f) => f.id === KINGDOM)?.kind).toBe(FEATURE_KIND.Aggregate);
      expect(featuresAt(result.state, year).find((f) => f.id === PROVINCE)?.parentId).toBe(KINGDOM);
    }
    expect(checkConsistency(result.state, calendar).inconsistencies).toEqual([]);
  });

  it('文は年と名前を入れる 1 本（文言の表）から作る', () => {
    expect(msgAffiliationLaterDirectDomain('3600年', '王国')).toBe(EXPECTED);
  });

  it('守りは、この断りだけを文に変える。ほかの例外は今までどおり内部エラーの断り', () => {
    const refusal = rejectionOfThrow(new AffiliationDirectDomainError(KINGDOM, '王国', Y(3600), 'original'));
    expect(refusal.kind).toBe(REJECTION_KIND.ConstraintViolation);
    expect(refusal.message).toBe(EXPECTED);
    const other = rejectionOfThrow(new Error('boom'));
    expect(other.kind).toBe(REJECTION_KIND.Internal);
    expect(other.message).toBe(MSG_INTERNAL_ERROR);
    expect(other.detail).toBe('boom');
  });
});
