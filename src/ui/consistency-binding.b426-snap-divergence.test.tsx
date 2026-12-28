// B426: 吸着を年の逆の順で確定すると、後の年に共有頂点の座標が食い違う記録ができ、
// 開き直したときのデータ整合性チェックが言う。確定の関門で、新しく生まれる食い違いを断る。
//
// 手順: 離れた線 P・R。(1) 2500 年に P の端 p を動かす。(2) 2000 年に p を R の角 r へ
// 吸着させる。(3) 1000 年に R の別の角 q を p へ吸着させる。(3) を通すと、2500 年の P は
// p を動かした座標で持ち、R は元の座標で p を持つ。年の早い順の素直な形だけを守る
// B213 の約束の外だが、開くときの検査が言う記録を作らない。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../domain/anchor';
import { createAnchorEntry, resolveAt } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../domain/consistency/index';
import type { FeatureSnapshot } from '../domain/editing/edit-flow';
import { createLineFeature, type Feature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/index';
import { checkConsistency } from '../domain/persistence/consistency';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../domain/vertex';
import { createLiveAddBinding, createLiveShapeEditBinding } from './consistency-binding';
import type { DomainRoot } from './consistency-context';
import { editRejectionMessage } from './ring-hierarchy-gate';
import { UI_COMMAND_LABEL } from './shell/command-result';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');

type Corner = readonly [id: string, lon: number, lat: number];
const line = (name: string, list: readonly Corner[]) => ({
  feature: createLineFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    list.map(([id]) => asVertexId(id)),
  ),
  vertices: list.map(([id, lon, lat]) => createVertex(asVertexId(id), { lon, lat })),
});

const P = line('P', [['p0', 0, 0], ['p', 10, 10]]);
const R = line('R', [['q', 30, 10], ['r', 40, 10], ['r1', 40, 0]]);

function world(): DomainRoot {
  const history = (piece: ReturnType<typeof line>): FeatureHistory => ({
    featureId: piece.feature.id,
    series: {
      entries: [
        createAnchorEntry(
          createAnchor(asAnchorId(`a-${String(piece.feature.id)}-0`), {
            features: [piece.feature],
            vertices: createVertexStore(piece.vertices),
          }),
          timePointYear(0),
        ),
      ],
    },
  });
  return { ...emptyRoot(), histories: [history(P), history(R)] };
}
function emptyRoot(): DomainRoot {
  return {
    histories: [],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}
function bindingFor(root: DomainRoot) {
  let n = 0;
  return createLiveShapeEditBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
  }, UI_COMMAND_LABEL.Edit);
}
function committed(result: ProcessResult<DomainRoot>) {
  if (result.status !== PROCESS_STATUS.Committed) {
    throw new Error(`確定しない: ${result.status} ${result.status === PROCESS_STATUS.Rejected ? result.message : ''}`);
  }
  return result;
}
function featureAt(root: DomainRoot, owner: string, year: number): Feature {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') throw new Error(`${owner} が ${String(year)} 年に居ない`);
  return r.entry.anchor.snapshot.features.find((f) => f.id === asFeatureId(owner))!;
}
function moveAt(root: DomainRoot, owner: string, year: number, bodies: readonly Vertex[]): DomainRoot {
  const snapshot: FeatureSnapshot = { feature: featureAt(root, owner, year), vertices: bodies };
  return committed(
    bindingFor(root).startProcess(createEditProposal(asFeatureId(owner), timePointYear(year), snapshot)),
  ).state;
}
function snap(root: DomainRoot, owner: string, year: number, dragged: string, target: string) {
  const h = root.histories.find((x) => x.featureId === asFeatureId(owner))!;
  const r = resolveAt(h.series, timePointYear(year), calendar);
  if (r.kind !== 'present') throw new Error(`${owner} が ${String(year)} 年に居ない`);
  const body = getVertex(r.entry.anchor.snapshot.vertices, asVertexId(dragged))!.coordinate;
  const snapshot: FeatureSnapshot = {
    feature: featureAt(root, owner, year),
    vertices: [createVertex(asVertexId(dragged), { lon: body.lon + 0.1, lat: body.lat + 0.1 })],
    sharePair: { dragged: asVertexId(dragged), target: asVertexId(target) },
  };
  return bindingFor(root).startProcess(createEditProposal(asFeatureId(owner), timePointYear(year), snapshot));
}
const divergences = (root: DomainRoot): readonly string[] =>
  checkConsistency(root, calendar)
    .inconsistencies.filter((i) => i.kind === 'vertex-coordinate-divergence')
    .map((i) => `${i.detail ?? ''}@${String(i.atTime?.year ?? '')}`);

describe('B426: 年の逆の順の吸着で生まれる共有頂点の食い違いを、確定で断る', () => {
  it('2500 年に動かし、2000 年に吸着し、1000 年に吸着すると、3 つ目を断って記録を変えない', () => {
    let root = world();
    root = moveAt(root, 'P', 2500, [createVertex(asVertexId('p'), { lon: 12, lat: 12 })]);
    root = committed(snap(root, 'P', 2000, 'p', 'r')).state;
    expect(divergences(root)).toEqual([]);

    const result = snap(root, 'R', 1000, 'q', 'p');
    expect(result.status).toBe(PROCESS_STATUS.Rejected);
    if (result.status !== PROCESS_STATUS.Rejected) return;
    const message = editRejectionMessage(result);
    expect(message).toContain('2500年');
    expect(message).toContain('「P」');
    expect(message).toContain('共有頂点の位置が一致しなくなる');
    // 編集ツールは `message` をそのまま表示する（追加・分割・穴あけ・結合・所属変更の最初の確定も
    // 同じバインディングの出口を通る）ので、バインディングが返す `message` 自体に、どの地物のどの
    // 年かを含める。
    expect(result.message).toBe(message);
    // 断られたので、元の記録のまま（食い違いは生まれていない）。
    expect(divergences(root)).toEqual([]);
  });

  it('追加の道具で前の年に吸着する形は、後の年の動きに付いて行くので断らない', () => {
    let root = world();
    root = moveAt(root, 'P', 2500, [createVertex(asVertexId('p'), { lon: 12, lat: 12 })]);
    root = committed(snap(root, 'P', 2000, 'p', 'r')).state;
    // 1000 年に、p を参照する新しい線 S を足す。追加の後追い（B154）が 2500 年の動きに
    // 追従するので、食い違いは生まれず、そのまま確定する。
    const S = line('S', [['p', 10, 10], ['s1', 10, 30]]);
    let n = 0;
    const addBinding = createLiveAddBinding({
      getRoot: () => root,
      nextVertexId: () => asVertexId(`new-v-${String((n += 1))}`),
      nextRingId: () => asRingId(`new-r-${String((n += 1))}`),
    });
    const result = addBinding.startProcess(
      createEditProposal(S.feature.id, timePointYear(1000), {
        feature: S.feature,
        vertices: S.vertices,
        sharedCandidateIds: new Map([[asVertexId('p'), asFeatureId('P')]]),
      }),
    );
    const after = committed(result).state;
    expect(divergences(after)).toEqual([]);
  });

  it('もとからある食い違いは、関係のない編集を止めない', () => {
    // 2500 年に P と R で p の座標が食い違っている記録（開いたときに言われる形）。
    const history = (
      piece: ReturnType<typeof line>,
      entries: ReadonlyArray<{ readonly year: number; readonly vertices: readonly Vertex[] }>,
    ): FeatureHistory => ({
      featureId: piece.feature.id,
      series: {
        entries: entries.map((e) =>
          createAnchorEntry(
            createAnchor(asAnchorId(`a-${String(piece.feature.id)}-${String(e.year)}`), {
              features: [piece.feature],
              vertices: createVertexStore(e.vertices),
            }),
            timePointYear(e.year),
          ),
        ),
      },
    });
    const sharing = line('R', [['p', 10, 10], ['r', 40, 10], ['r1', 40, 0]]);
    const root: DomainRoot = {
      ...emptyRoot(),
      histories: [
        history(P, [
          { year: 0, vertices: P.vertices },
          {
            year: 2500,
            vertices: [createVertex(asVertexId('p0'), { lon: 0, lat: 0 }), createVertex(asVertexId('p'), { lon: 12, lat: 12 })],
          },
        ]),
        history(sharing, [{ year: 0, vertices: sharing.vertices }]),
      ],
    };
    expect(divergences(root)).toEqual(['vertex:p@2500']);
    const after = moveAt(root, 'R', 3000, [createVertex(asVertexId('r1'), { lon: 41, lat: 0 })]);
    expect(divergences(after)).toContain('vertex:p@2500');
  });

  it('もとから食い違っている頂点が元の座標に戻る記録があるとき、それより前の年に動かしても戻った年の食い違いで断らない', () => {
    // 2500 年に P と R で p の座標が食い違い、2600 年に P が元の座標に戻る記録（先読み審査 範囲2・
    // 軽い指摘1）。2000 年に p を動かすと、直す前は引き継ぎが 2500 年で止まったまま再開せず、2600
    // 年の P だけ旧座標に残って新しい食い違いになり、その年を理由に拒否していた。
    const history = (
      piece: ReturnType<typeof line>,
      entries: ReadonlyArray<{ readonly year: number; readonly vertices: readonly Vertex[] }>,
    ): FeatureHistory => ({
      featureId: piece.feature.id,
      series: {
        entries: entries.map((e) =>
          createAnchorEntry(
            createAnchor(asAnchorId(`a-${String(piece.feature.id)}-${String(e.year)}`), {
              features: [piece.feature],
              vertices: createVertexStore(e.vertices),
            }),
            timePointYear(e.year),
          ),
        ),
      },
    });
    const sharing = line('R', [['p', 10, 10], ['r', 40, 10], ['r1', 40, 0]]);
    const root: DomainRoot = {
      ...emptyRoot(),
      histories: [
        history(P, [
          { year: 0, vertices: P.vertices },
          {
            year: 2500,
            vertices: [createVertex(asVertexId('p0'), { lon: 0, lat: 0 }), createVertex(asVertexId('p'), { lon: 12, lat: 12 })],
          },
          { year: 2600, vertices: P.vertices },
        ]),
        history(sharing, [{ year: 0, vertices: sharing.vertices }]),
      ],
    };
    expect(divergences(root)).toEqual(['vertex:p@2500']);
    const after = moveAt(root, 'P', 2000, [createVertex(asVertexId('p'), { lon: 11, lat: 11 })]);
    // もとからの食い違い（2500 年）は残るが、戻った 2600 年に新しい食い違いはできない。
    expect(divergences(after)).toEqual(['vertex:p@2500']);
  });

  it('後の年に動かしていない形では、同じ吸着の列がそのまま確定する', () => {
    let root = world();
    root = committed(snap(root, 'P', 2000, 'p', 'r')).state;
    root = committed(snap(root, 'R', 1000, 'q', 'p')).state;
    expect(divergences(root)).toEqual([]);
  });
});
