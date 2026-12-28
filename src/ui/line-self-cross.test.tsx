// 線情報は自分と交わってよい（FR-32。所有者の裁定 2026-12-27）。形を作る・変える・写す・読み込む・保存する
// 処理のいずれも、交わりや同じ位置の通り直しを理由に拒否せず、通知も出さない。
import { describe, expect, it } from 'vitest';

import { ADD_TOOL_KIND, confirmShape, placeVertex, startSession, PARENT_UNSET } from '../domain/add/index';
import { assembleAddProposal } from '../domain/add/proposal';
import { CONFIRM_STATUS } from '../domain/add/shape-draft';
import { createAnchor } from '../domain/anchor';
import { createAnchorEntry } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { createEditProposal, PROCESS_STATUS } from '../domain/consistency/index';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import {
  checkConsistency, detectLineZeroLengthEdges, manifestToProject, parseManifest, PARSE_OUTCOME, projectsEqual, serialize, type FeatureHistory,
} from '../domain/persistence/index';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore } from '../domain/vertex';
import { createLiveAddBinding, createLiveAnchorEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { createLiveIntervalBinding } from './consistency-interval-binding';
import { createEditRig, lineOf, shapesAt, type At } from './fixtures-edit-rig';
import { project } from './fixtures-vanish-shape';
import { ANCHOR_INTERVAL_OP, buildChangeStartIntent, buildSetEndIntent } from './property/index';
import { TOOL_ID } from './shell/tools';

const CAL = getCalendar('gregorian');
const YEAR = timePointYear(1000);

function line(id: string, records: readonly (readonly [year: number, points: readonly At[]])[]): FeatureHistory {
  return {
    featureId: asFeatureId(id),
    series: {
      entries: records.map(([year, points], i) => {
        const ids = points.map((_, k) => `${id}${String(year)}-${String(k)}`);
        return createAnchorEntry(
          createAnchor(asAnchorId(`${id}@${String(year)}`), {
            features: [lineOf(id, ids)],
            vertices: createVertexStore(points.map(([lon, lat], k) => createVertex(asVertexId(ids[k]!), { lon, lat }))),
          }),
          timePointYear(year),
          i + 1 < records.length ? timePointYear(records[i + 1]![0]) : null,
        );
      }),
    },
  };
}

function access(root: DomainRoot) {
  let n = 0;
  return {
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r${String((n += 1))}`),
  };
}

const pointsOf = (root: DomainRoot, id = 'L'): At[] =>
  shapesAt(root, YEAR).get(id)![0]!.map(({ lon, lat }) => [Math.round(lon * 100) / 100, Math.round(lat * 100) / 100]);

/** 開き直しても同じ記録で、修復の行も、知らせも、保存前の確認も出ない。 */
function expectClean(root: DomainRoot): void {
  expect(checkConsistency(root, CAL)).toEqual({ ok: true, inconsistencies: [] });
  expect(checkBeforeSave(root, CAL)).toEqual([]);
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error(parsed.outcome);
  expect(projectsEqual(manifestToProject(parsed.manifest), root)).toBe(true);
}

const LOOP: readonly At[] = [[0, 0], [20, 0], [20, 20], [10, 20], [10, -10]];
const SHAPES: readonly (readonly [string, readonly At[]])[] = [
  ['ループ線（辺が交わる）', LOOP],
  ['8 の字（同じ位置を 2 度通る）', [[-10, -10], [0, 0], [10, 10], [10, -10], [0, 0], [-10, 10]]],
  ['往復（帰りも同じ位置を通る）', [[0, 0], [10, 0], [20, 5], [10, 0], [0, 0]]],
  ['同じ辺の途中まで戻る', [[0, 0], [20, 0], [10, 0], [10, 10]]],
  ['始点へ戻って閉じる', [[0, 0], [20, 0], [20, 20], [0, 0]]],
  ['日付変更線の上で交わる', [[170, 0], [-170, 0], [-170, 10], [180, 10], [180, -10]]],
];

describe('自分と交わる線を断らない', () => {
  it.each(SHAPES)('描いて確定し、保存して開き直せる: %s', (_name, points) => {
    const session = points.reduce((s, [lon, lat]) => placeVertex(s, { lon, lat }), startSession(ADD_TOOL_KIND.Line));
    const confirmed = confirmShape(session);
    if (confirmed.status !== CONFIRM_STATUS.Ok) throw new Error(confirmed.rejection.kind);
    const root = project([]);
    const ports = access(root);
    const proposal = assembleAddProposal({
      draft: confirmed.draft,
      properties: {
        attributes: createBasicAttributes('航路', 0, 9999),
        color: createColorInfo(true, '#111111', '#222222', '#333333'),
      },
      parent: PARENT_UNSET,
      currentTime: YEAR,
      ids: { nextFeatureId: () => asFeatureId('L'), nextVertexId: ports.nextVertexId },
    });
    const result = createLiveAddBinding(ports).startProcess(proposal);
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(shapesAt(result.state, YEAR).get('L')![0]).toHaveLength(points.length);
    expectClean(result.state);
  });

  it('頂点を動かして、辺を交わらせる', () => {
    const rig = createEditRig([line('L', [[1000, [[0, 0], [20, 0], [20, 20], [30, 20]]]])]);
    rig.use(YEAR, TOOL_ID.EditVertex, 'L');
    expect(rig.drag([30, 20], [10, -10])).toBe('committed');
    expect(pointsOf(rig.root)).toEqual([[0, 0], [20, 0], [20, 20], [10, -10]]);
    expectClean(rig.root);
  });

  it('頂点を動かして、離れた頂点と同じ位置に重ねる。2 つは別の頂点のまま（FR-32）', () => {
    const rig = createEditRig([line('L', [[1000, [[0, 0], [20, 0], [20, 20], [30, 20]]]])], { snapDistancePx: 12 });
    rig.use(YEAR, TOOL_ID.EditVertex, 'L');
    expect(rig.drag([30, 20], [0, 0])).toBe('committed');
    expect(pointsOf(rig.root)).toEqual([[0, 0], [20, 0], [20, 20], [0, 0]]);
    expect(new Set(shapesAt(rig.root, YEAR).get('L')![0]!.map((v) => v.id)).size).toBe(4);
    expectClean(rig.root);
  });

  it('辺から足した頂点で、辺を交わらせる', () => {
    const rig = createEditRig([line('L', [[1000, [[0, 0], [20, 0], [20, 20], [0, 20]]]])]);
    rig.use(YEAR, TOOL_ID.EditVertex, 'L');
    expect(rig.drag([10, 20], [10, -10])).toBe('committed');
    expect(pointsOf(rig.root)).toEqual([[0, 0], [20, 0], [20, 20], [10, -10], [0, 20]]);
    expectClean(rig.root);
  });

  it('ほかの線の頂点へ吸着して、辺を交わらせる', () => {
    const rig = createEditRig(
      [line('L', [[1000, [[0, 0], [20, 0], [20, 20], [30, 20]]]]), line('M', [[1000, [[10, -10], [10, -30]]]])],
      { snapDistancePx: 12 },
    );
    rig.use(YEAR, TOOL_ID.EditVertex, 'L');
    expect(rig.drag([30, 20], [10.2, -10.2])).toBe('committed');
    const shapes = shapesAt(rig.root, YEAR);
    expect(shapes.get('L')![0]![3]).toEqual(shapes.get('M')![0]![0]);
    expectClean(rig.root);
  });

  it.each(SHAPES.slice(0, 5))('交わっている線の全体を動かす: %s', (_name, points) => {
    const rig = createEditRig([line('L', [[1000, points]])]);
    rig.use(YEAR, TOOL_ID.EditMove, 'L');
    const [a, b] = [points[0]!, points[1]!];
    const grab: At = [a[0] + (b[0] - a[0]) * 0.25, a[1] + (b[1] - a[1]) * 0.25];
    expect(rig.drag(grab, [grab[0] + 3, grab[1] + 2])).toBe('committed');
    expect(pointsOf(rig.root)).toEqual(points.map(([lon, lat]) => [lon + 3, lat + 2]));
    expectClean(rig.root);
  });

  it('交わっている線の頂点を削除する', () => {
    const rig = createEditRig([line('L', [[1000, LOOP]])]);
    rig.use(YEAR, TOOL_ID.EditVertex, 'L');
    expect(rig.deleteVertices('L', YEAR, ['L1000-2'])).toBe('committed');
    expect(pointsOf(rig.root)).toEqual([[0, 0], [20, 0], [10, 20], [10, -10]]);
    expectClean(rig.root);
  });

  it('錨編集で、交わっている形を隣の歴史の錨から写す', () => {
    const root = project([line('L', [[500, LOOP], [1000, [[0, 0], [5, 5]]]])]);
    const result = createLiveAnchorEditBinding(access(root)).startProcess(
      createEditProposal(asFeatureId('L'), YEAR, { anchorId: asAnchorId('L@1000'), choices: { shape: 'older' as const }, mintTime: 0 }),
    );
    if (result.status !== PROCESS_STATUS.Committed) throw new Error(result.status);
    expect(pointsOf(result.state)).toEqual(LOOP);
    expectClean(result.state);
  });
});

// L は M の頂点 p と N の頂点 q を続けて引く。M は 1500 年に p を q の位置へ動かすので、L が 1500 年にも同じ形で
// 適用されると、長さ 0 の辺ができる。頂点を動かさない確定（歴史の錨の期間・削除・写し）でも、その記録を作らない。
describe('歴史の錨の編集は、線情報に長さ 0 の辺を作らない（B420）', () => {
  const body = (id: string, lon: number, lat: number) => createVertex(asVertexId(id), { lon, lat });
  const record = (id: string, year: number, end: number | null, vertices: readonly ReturnType<typeof body>[]) =>
    createAnchorEntry(
      createAnchor(asAnchorId(`${id}@${String(year)}`), {
        features: [lineOf(id, vertices.map((v) => v.id))], vertices: createVertexStore(vertices),
      }),
      timePointYear(year), end === null ? null : timePointYear(end),
    );
  const m = body('m', 5, 9);
  const M: FeatureHistory = {
    featureId: asFeatureId('M'),
    series: { entries: [record('M', 0, 1500, [body('p', 5, 0), m]), record('M', 1500, null, [body('p', 0, 0), m])] },
  };
  const N: FeatureHistory = {
    featureId: asFeatureId('N'), series: { entries: [record('N', 0, null, [body('q', 0, 0), body('n', 0, 9)])] },
  };
  const joined = [body('p', 5, 0), body('q', 0, 0), body('z', -5, 0)];
  const apart = [body('w', 7, 7), body('q', 0, 0), body('z', -5, 0)];
  const ending = project([M, N, { featureId: asFeatureId('L'), series: { entries: [record('L', 500, 1400, joined)] } }]);
  const changing = project([M, N, {
    featureId: asFeatureId('L'), series: { entries: [record('L', 500, 1450, joined), record('L', 1450, null, apart)] },
  }]);

  it.each([
    ['線の終わりを延ばす', ending, buildSetEndIntent(asFeatureId('L'), asAnchorId('L@500'), timePointYear(1600))],
    ['共有する線の動いた年を前へ動かす', ending, buildChangeStartIntent(asFeatureId('M'), asAnchorId('M@1500'), timePointYear(1300))],
    ['動く前に形を変えた歴史の錨を削除する', changing,
      { featureId: asFeatureId('L'), anchorId: asAnchorId('L@1450'), op: ANCHOR_INTERVAL_OP.Delete }],
  ] as const)('%s', (_name, root, intent) => {
    expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
    expect(detectLineZeroLengthEdges(root.histories, CAL)).toEqual([]);
    const started = createLiveIntervalBinding(access(root)).start(intent);
    if (!started.ok) throw new Error(started.reason.code);
    expect(started.result.status).toBe(PROCESS_STATUS.Rejected);
  });

  it('錨編集で形を写す', () => {
    const result = createLiveAnchorEditBinding(access(changing)).startProcess(
      createEditProposal(asFeatureId('L'), timePointYear(1450), {
        anchorId: asAnchorId('L@1450'), choices: { shape: 'older' as const }, mintTime: 0,
      }),
    );
    expect(result).toMatchObject({ status: PROCESS_STATUS.Rejected, detail: [{ breaks: 'line-zero-length-edge' }] });
  });
});
