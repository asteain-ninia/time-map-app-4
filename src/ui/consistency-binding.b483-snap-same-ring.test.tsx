// B483: 共有頂点を、隣の面情報が同じ輪に持つ別の頂点へ吸着する確定は、長さ 0 の辺ができるので断る（FR-32）。
// 画面の吸着の候補はこの組を先に外す。候補を通らずに確定の口へ届いても、「内部エラー」でなく理由の文で断る。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND, createEditProposal } from '../domain/consistency/index';
import { applyAddProposal } from '../domain/editing/apply-add-proposal';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { createLeafFeature } from '../domain/feature';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { createShape, createTerritoryRing } from '../domain/ring';
import { timePointYear } from '../domain/time/time-point';
import { createVertex } from '../domain/vertex';
import { createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { PARTICIPANT_KIND_TEXT, PARTICIPANT_NAME_STRINGS } from './conflict/strings';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { APP_STRINGS } from './shell/strings';

const T = timePointYear(1000);
type Corner = readonly [id: string, lon: number, lat: number];
const piece = (id: string, name: string, corners: readonly Corner[]) => ({
  feature: createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 0, 9999),
    createColorInfo(true, '#111111', '#222222', '#333333'),
    createShape([createTerritoryRing(asRingId(`r-${id}`), corners.map(([v]) => asVertexId(v)))]),
  ),
  vertices: corners.map(([v, lon, lat]) => createVertex(asVertexId(v), { lon, lat })),
});

// A（左）と B（右）は境の頂点 v・t を共有し、B だけが w も持つ。
const A = piece('A', '西の国', [['a0', 0, 10], ['v', 10, 10], ['t', 10, 0], ['a3', 0, 0]]);
const rootWith = (nameOfB: string): DomainRoot =>
  [A, piece('B', nameOfB, [['v', 10, 10], ['w', 20, 10], ['b2', 20, 0], ['t', 10, 0]])].reduce<DomainRoot>(
    (root, { feature, vertices }) =>
      applyAddProposal(root, {
        featureId: feature.id,
        anchorTime: T,
        snapshot: { feature, vertices, sharedCandidateIds: new Map() },
      }),
    {
      histories: [],
      settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
      baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    },
  );

describe('B483: 隣の面情報が両方の頂点を持つ吸着の断り', () => {
  it.each([
    ['東の国', '東の国'],
    ['', PARTICIPANT_NAME_STRINGS.unnamed(PARTICIPANT_KIND_TEXT.kindLeaf)],
  ])('A の v を、B も持つ w へ吸着する（B の名前「%s」）: 理由の文で断り、内部の id も「内部処理」も出さない', (nameOfB, called) => {
    const root = rootWith(nameOfB);
    const snapshot: FeatureSnapshot = {
      feature: A.feature,
      vertices: [createVertex(asVertexId('v'), { lon: 20, lat: 11 })],
      sharePair: { dragged: asVertexId('v'), target: asVertexId('w') },
    };
    const result = createLiveShapeEditBinding({ getRoot: () => root }, UI_COMMAND_LABEL.VertexMove).startProcess(
      createEditProposal(A.feature.id, T, snapshot),
    );
    expect(result).toMatchObject({
      status: PROCESS_STATUS.Rejected,
      kind: REJECTION_KIND.ConstraintViolation,
      message: APP_STRINGS.snapRefusedSameShape(called),
    });
  });
});
