// 極に点を置いた作図の、仮の線と確定した形（技術方針 §6.27）。仮の線は描画の関数から、確定した形は画面と同じ束ねから取り、
// 乱数の列で比べる。
//
//   npx vitest run src/ui/pole-drafts.test.tsx

import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import {
  ADD_TOOL_KIND,
  confirmShape,
  CONFIRM_STATUS,
  placeVertex as placeAddVertex,
  startSession,
  updatePreview,
  writtenVertices,
  type AddSession,
} from '../domain/add/index';
import { createBasicAttributes } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS, type ProcessResult } from '../domain/consistency/index';
import { createCoordinate } from '../domain/coordinate';
import { FEATURE_KIND, type LeafFeature } from '../domain/feature';
import { storedCoordinate } from '../domain/geo/seam';
import { asFeatureId, asRingId, asVertexId } from '../domain/ids';
import { addRing, placeFirstVertex, placeVertex, RING_ADD_MODE, RING_COMMAND_STATUS, ringPlacementAt, snapshotForLeaf, startDraft, type RingAddDraft } from '../domain/ring-edit/index';
import { resolveWorldArea } from '../domain/world-ring/recorded-shape';
import { worldLandWithinRoundingOf } from '../domain/world-ring/world-land';
import { ordinaryRing, type WorldArea } from '../domain/world-ring/world-ring';
import { buildAddPrimitives } from '../render/add-batch';
import { buildDrillPrimitives } from '../render/drill-batch';
import type { DrawPrimitive } from '../render/map-renderer';
import { buildRingEditPrimitives } from '../render/ring-edit-batch';

import { ADD_STRINGS, shapeRejectionMessage } from './add/strings';
import { createLiveAddBinding, createLiveDrillBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { useDrillTool } from './drill/useDrillTool';
import { shapesAt } from './fixtures-edit-rig';
import { hist, leafOf, project, verts, Y } from './fixtures-vanish-shape';
import { featureByIdAt, verticesAt } from './live-lookup';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';

type LonLat = readonly [number, number];
type Points = readonly (readonly [string, number, number])[];
interface Lonlat { readonly lon: number; readonly lat: number }

let n = 0;
const access = (root: DomainRoot) => ({
  getRoot: () => root,
  nextVertexId: () => asVertexId(`v-${String((n += 1))}`),
  nextRingId: () => asRingId(`r-${String((n += 1))}`),
});
const ids = { nextFeatureId: () => asFeatureId('NEW'), ...access(project([])) };
const committedOr = (result: ProcessResult<DomainRoot>): DomainRoot | string =>
  result.status === PROCESS_STATUS.Committed ? result.state
    : result.status === PROCESS_STATUS.Rejected ? editRejectionMessage(result) : result.status;

/** 頂点の列を、始まりの点と向きによらない形にする。 */
const cycleOf = (points: readonly Lonlat[]): string => {
  // 極の線の途中の点は、対象の面の頂点が線の上にあると増えるので、数えない。
  const pole = ({ lat }: Lonlat): boolean => Math.abs(lat) === 90;
  const turning = points.filter((p, i) => !(pole(p) && pole(points.at(i - 1)!) && pole(points[(i + 1) % points.length]!)));
  const keys = turning.map((p) => {
    const { lon, lat } = storedCoordinate(p);
    return `${String(lon)},${String(lat)}`;
  });
  const back = [...keys].reverse();
  return keys.flatMap((_, i) => [keys, back].map((k) => [...k.slice(i), ...k.slice(0, i)].join(' '))).sort()[0]!;
};
/** 描いた線をつないだ輪。隣の線の始点は前の線の終点である。 */
const outlineOf = (prims: readonly DrawPrimitive[]): string =>
  cycleOf(prims.flatMap((p) => (p.kind === 'line' ? p.points.slice(0, -1) : [])));
const ringsOf = (root: DomainRoot, id: string): string[] => (shapesAt(root, Y(1000)).get(id) ?? []).map(cycleOf);

const addSession = (at: readonly LonLat[]): AddSession =>
  at.reduce((s, [lon, lat]) => placeAddVertex(s, createCoordinate(lon, lat)), startSession(ADD_TOOL_KIND.Face));
/** 仮の線の輪と、確定した輪。確定しなければ × と理由。 */
interface Drawn {
  readonly drawn: string;
  readonly result: string;
}
/** 面を追加する。 */
function addFace(at: readonly LonLat[], checked = true): Drawn {
  const session = addSession(at);
  const drawn = outlineOf(buildAddPrimitives(session));
  const confirmed = confirmShape(session);
  if (checked && confirmed.status === CONFIRM_STATUS.Rejected) return { drawn, result: `×${shapeRejectionMessage(confirmed.rejection)}` };
  const points: Points = writtenVertices(session).map(({ coordinate }, i) => [`p${String(i)}`, coordinate.lon, coordinate.lat]);
  const root = committedOr(createLiveAddBinding(access(project([]))).startProcess(createEditProposal(asFeatureId('A'), Y(1000), {
    feature: leafOf('A', points.map(([v]) => v)), vertices: verts(points), sharedCandidateIds: new Map(),
  })));
  return { drawn, result: typeof root === 'string' ? `×確定: ${root}` : ringsOf(root, 'A').join('|') };
}

/** 北半球と南半球の、経度 -170〜170 度の面。両方の極に触れる。 */
const WIDE: Points = [
  ['a', -171, 90], ['b', -171, 0], ['c', -171, -90], ['d', 0, -90], ['e', 171, -90], ['f', 171, 0], ['g', 171, 90], ['h', 0, 90],
];
const wide = (): DomainRoot => project([hist('T', [{ year: 1000, features: [leafOf('T', WIDE.map(([v]) => v))], vertices: verts(WIDE) }])]);
/** 小さな面。その外から描き始めた輪は飛び地になる。 */
const ISLAND: Points = [['a', 0, 1], ['b', 5, 1], ['c', 5, 5], ['d', 0, 5]];
const island = (): DomainRoot => project([hist('T', [{ year: 1000, features: [leafOf('T', ISLAND.map(([v]) => v))], vertices: verts(ISLAND) }])]);
const targetOf = (root: DomainRoot): LeafFeature => {
  const found = featureByIdAt(root, Y(1000), asFeatureId('T'));
  if (found?.kind !== FEATURE_KIND.Leaf) throw new Error('T');
  return found;
};
/** 穴か飛び地を追加する。 */
function addRingTo(root: DomainRoot, at: readonly LonLat[]): Drawn {
  const target = targetOf(root);
  const store = verticesAt(root, Y(1000));
  const draft = at.reduce((d: RingAddDraft, [lon, lat], i) => {
    const c = createCoordinate(lon, lat);
    return i === 0 ? placeFirstVertex(d, c, ringPlacementAt(target.shape, store, c), null) : placeVertex(d, c, null);
  }, startDraft(target.id, false));
  const drawn = outlineOf(buildRingEditPrimitives(draft));
  const added = addRing(target, draft.mode ?? RING_ADD_MODE.Hole, draft.vertices, store, ids, draft.shares);
  if (added.status === RING_COMMAND_STATUS.Rejected) return { drawn, result: `×${added.reason}` };
  const next = committedOr(createLiveShapeEditBinding(access(root), UI_COMMAND_LABEL.RingAdd).startProcess(
    createEditProposal(target.id, Y(1000), snapshotForLeaf(added.feature, added.vertices, added.reusedVertices))));
  return { drawn, result: typeof next === 'string' ? `×確定: ${next}` : ringsOf(next, 'T').at(-1)! };
}
/** 範囲をくり抜いて新しい面にする。画面のツールの操作を通す。面からはみ出す範囲は、くり抜いた形が仮の線と違うので比べない。 */
function drill(root: DomainRoot, at: readonly LonLat[]): Drawn {
  const outcomes: ProcessResult<DomainRoot>[] = [];
  const { result: tool, unmount } = renderHook(() => useDrillTool<DomainRoot>({
    resolveFeature: (id) => featureByIdAt(root, Y(1000), id), resolveStore: () => verticesAt(root, Y(1000)),
    anchorTime: () => Y(1000), ids,
    startProcess: (edit) => {
      const outcome = createLiveDrillBinding(access(root)).startProcess(edit);
      outcomes.push(outcome);
      return outcome;
    },
    onCommitted: () => undefined,
  }));
  act(() => tool.current.start());
  act(() => tool.current.handleClick(createCoordinate(0, 0), asFeatureId('T')));
  for (const [lon, lat] of at) act(() => tool.current.handleClick(createCoordinate(lon, lat), null));
  const drawn = outlineOf(buildDrillPrimitives({ region: tool.current.region, preview: null }));
  const land = resolveWorldArea(targetOf(root).shape, verticesAt(root, Y(1000)))!;
  const region: WorldArea = [{ outer: ordinaryRing(tool.current.region), holes: [] }];
  act(() => tool.current.confirmRegion());
  act(() => tool.current.save({ attributes: createBasicAttributes('新', 0, 9999), color: targetOf(root).color }));
  const { message } = tool.current;
  unmount();
  const [outcome] = outcomes;
  if (outcome?.status !== PROCESS_STATUS.Committed) return { drawn, result: `×${String(message)}` };
  if (!worldLandWithinRoundingOf(region, land)) return { drawn, result: '×面の外' };
  return { drawn, result: ringsOf(outcome.state, 'NEW').join('|') };
}

function randomOf(seed: number): (count: number) => number {
  let state = seed;
  return (count) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return Math.floor((state / 0x80000000) * count);
  };
}
/** 極の点を 1 つ以上持つ列。北極だけ・両方の極・続けて 2 点の極を混ぜる。 */
function polar(pick: (count: number) => number): LonLat[] {
  const out: LonLat[] = [];
  let lon = pick(30) * 10 - 150;
  const count = 3 + pick(4);
  for (let i = 0; i < count; i += 1) {
    lon += pick(12) * 10 - 40;
    const lat = pick(3) === 0 ? (pick(4) === 0 ? -90 : 90) : pick(16) * 5 + 7;
    out.push([lon, lat]);
  }
  if (!out.some(([, lat]) => Math.abs(lat) === 90)) out[pick(count)] = [lon, 90];
  return out;
}

describe('仮の線は、確定した形と一致する', () => {
  it.each([
    ['面', (at: readonly LonLat[]) => addFace(at)],
    ['穴', (at: readonly LonLat[]) => addRingTo(wide(), at)],
    ['飛び地', (at: readonly LonLat[]) => addRingTo(island(), at)],
    ['穴あけ', (at: readonly LonLat[]) => drill(wide(), at)],
  ] as const)('%s', (_, run) => {
    const pick = randomOf(11);
    let committed = 0;
    for (let i = 0; i < 400; i += 1) {
      const at = polar(pick);
      const { drawn, result } = run(at);
      if (result.startsWith('×')) continue;
      committed += 1;
      expect(drawn, JSON.stringify(at)).toBe(result);
    }
    expect(committed).toBeGreaterThan(30);
  });
});

it('面の追加の確かめと確定の手続きは、同じ形を断る', () => {
  const pick = randomOf(23);
  let refused = 0;
  for (let i = 0; i < 400; i += 1) {
    const at = polar(pick);
    const [checked, unchecked] = [addFace(at), addFace(at, false)];
    expect(checked.result.startsWith('×'), JSON.stringify(at)).toBe(unchecked.result.startsWith('×'));
    if (checked.result.startsWith('×')) refused += 1;
  }
  expect(refused).toBeGreaterThan(100);
});

describe('極に点がある輪郭の読み方', () => {
  it('置いた点だけでは世界を一周する並びも、極に点があれば、極を通って閉じる普通の面になる', () => {
    const { drawn, result } = addFace([[0, 60], [130, 60], [-100, 90]]);
    expect(result).toBe(cycleOf([{ lon: 0, lat: 60 }, { lon: 130, lat: 60 }, { lon: 130, lat: 90 }, { lon: 0, lat: 90 }]));
    expect(drawn).toBe(result);
  });

  it.each([
    ['北極と南極が隣り合う', [[0, 90], [20, -90], [60, 0]], 'poles', [[0, 90], [10, 5], [20, -90], [60, 0]]],
    ['幅がちょうど半周の', [[0, 60], [0, 90], [180, 90], [180, 60]], 'long', [[0, 60], [0, 90], [180, 90], [180, 60], [90, 60]]],
  ] as const)('%s形は、面・穴・穴あけで同じ理由を言い、案内のとおりにすると確定できる', (_, at, why, followed) => {
    const [message, reason] = {
      poles: [ADD_STRINGS.polesAdjacentRefused, 'poles-adjacent'],
      long: [ADD_STRINGS.longEdgeRefused, 'long-edge'],
    }[why];
    expect(addFace(at).result).toBe(`×${message!}`);
    expect(addRingTo(wide(), at).result).toBe(`×${reason!}`);
    expect(drill(wide(), at).result).toBe(`×${message!}`);
    const { drawn, result } = addFace(followed);
    expect(result).toBe(drawn);
  });

  it('両方の極に触れ、極に置いた点の経度では閉じない並びは、面の追加では狭いほうの土地になり、穴・穴あけでは断る', () => {
    const at = [[0, 10], [90, 10], [-180, 90], [180, 20], [270, 20], [-180, -90]] as const;
    const { drawn, result } = addFace(at);
    expect(result).toBe(cycleOf([[0, 10], [90, 10], [90, 90], [-45, 90], [180, 90], [180, 20], [-90, 20], [-90, -90], [0, -90]]
      .map(([lon, lat]) => ({ lon: lon!, lat: lat! }))));
    expect(drawn).toBe(result);
    expect(addRingTo(wide(), at).result).toBe('×poles-unclosed');
    expect(drill(wide(), at).result).toBe(`×${ADD_STRINGS.polesUnclosedRefused}`);
  });

  it('両側が同じ広さの面と、同じ極に 2 度触れて世界を一周する面は断る', () => {
    const refused = `×${ADD_STRINGS.polesUnclosedRefused}`;
    for (const pole of [0, 90, -90, 180]) {
      expect(addFace([[0, 40], [0, -40], [pole, -90], [180, -40], [180, 40], [pole, 90]]).result, String(pole)).toBe(refused);
    }
    // 同じ極に 2 度触れる輪は、土地の側を選ぶ対象にしない。
    expect(addFace([[0, 10], [90, 10], [-180, 90], [180, 20], [270, 20], [-180, 90]]).result).toBe(refused);
  });
});

describe('カーソルを追う線', () => {
  const lines = (at: readonly LonLat[], cursor: LonLat, snapped?: LonLat): unknown => {
    const c = createCoordinate(...cursor);
    const session = updatePreview(addSession(at), c, snapped === undefined ? null
      : { coordinate: createCoordinate(...snapped), sharedCandidateId: asFeatureId('B') });
    return buildAddPrimitives(session).flatMap((p) => (p.kind === 'line' ? [p.points.map(({ lon, lat }) => [lon, lat])] : [])).at(-1);
  };
  it('極へは最後の点の経線に沿い、極からはカーソルの点の経線に沿う', () => {
    expect(lines([[0, 60], [30, 60]], [50, 90])).toEqual([[30, 60], [30, 90]]);
    expect(lines([[0, 60], [30, 60], [50, 90]], [70, 60])).toEqual([[30, 90], [70, 90], [70, 60]]);
  });
  it('極の頂点へ吸着する予告が出ている間は、極まで引く', () => {
    expect(lines([[0, 60], [30, 60]], [50, 88], [50, 90])).toEqual([[30, 60], [30, 90]]);
    expect(lines([[0, 60], [30, 60]], [50, 78], [50, 80])).toEqual([[30, 60], [50, 78]]);
  });
});
