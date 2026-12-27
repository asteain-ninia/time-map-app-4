// B354: 分割が作り直した角を分けた年に動かすと、後の年に歴史の錨を持つ隣の面で、その角だけが元の位置に残っていた。
// 画面の「頂点」の道具と［分割］と同じ確定の束ねで確かめる。引き継ぎの比べそのものの検査は
// `src/domain/editing/vertex-carry-forward.test.ts` の「B354」。
//
// 形: 10 度角の 6 面（南の段が西から A・B・C、北の段が D・E・F）。角の頂点は隣どうしで同じ id を引く。
// B・C・E・F が共有する角 g20_10 の体は、量子化の目盛りの外にある（直す前に保存したファイルの頂点。
// 10 + 1.13 は 11.129999999999999 で、目盛りの上の 11.13 と末尾の桁だけが違う）。B は 3000 年に歴史の錨を持つ。
// 2500 年に E を分けると、分割はこの角を新しい id に作り直し、体を目盛りの上（11.13）に揃える。この角を持つ東の片が
// E を継ぐと、B の 3000 年の歴史の錨は名前だけ新しい id に替わり、体は記録のまま（11.129999999999999）残る。
// 西の片が E を継ぐ（新しくできた地物がこの角を引く）と、B の 3000 年の歴史の錨の体も目盛りの上になる。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS, createEditProposal, type ProcessResult } from '../../domain/consistency/index';
import { createCoordinate, type WorldCoordinate } from '../../domain/coordinate';
import { createLeafFeature, FEATURE_KIND, referencedVertexIds, type LeafFeature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../../domain/ids';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import { assembleSplitProposal, createInheritanceChoiceAt, toEditProposal } from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { checkConsistency } from '../../domain/persistence/consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS, DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';
import type { FeatureHistory } from '../../domain/persistence/index';
import { createShape, createTerritoryRing } from '../../domain/ring';
import { timePointYear } from '../../domain/time/time-point';
import { createVertex, createVertexStore, getVertex, type Vertex } from '../../domain/vertex';
import { createVertexReuseCheck } from '../../domain/vertex-reuse';
import { createLiveKnifeBinding, createLiveShapeEditBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { UI_COMMAND_LABEL } from '../shell/command-result';
import { applyToEnd, type ApplyingBinding } from '../../test-support/apply-to-end';

const COLOR = createColorInfo(true, '#102030', '#405060', '#708090', 'default', 1, 1);
const Y = timePointYear;
const FACES = ['A', 'B', 'C', 'D', 'E', 'F'] as const;
const gridId = (x: number, y: number): string => `g${String(x)}_${String(y)}`;

/** 共有の角 g20_10 の体。緯度は目盛りの外（10 + 1.13 = 11.129999999999999）。 */
const OFF_GRID_CORNER = createCoordinate(22.71, 10 + 1.13);
/** 同じ角を目盛りの上に書いた体（11.13）。 */
const ON_GRID_CORNER = createCoordinate(22.71, 11.13);

/** 面 `name` の 4 つの角（南西から反時計回り）。共有の角 g20_10 だけ `corner` に置く。 */
function faceOf(name: string, index: number, corner: WorldCoordinate): { feature: LeafFeature; vertices: Vertex[] } {
  const x0 = (index % 3) * 10;
  const y0 = Math.floor(index / 3) * 10;
  const corners = [
    [x0, y0],
    [x0 + 10, y0],
    [x0 + 10, y0 + 10],
    [x0, y0 + 10],
  ] as const;
  const vertices = corners.map(([x, y]) =>
    createVertex(asVertexId(gridId(x, y)), x === 20 && y === 10 ? corner : createCoordinate(x, y)),
  );
  const feature = createLeafFeature(
    asFeatureId(name),
    createBasicAttributes(name, 0, 9999),
    COLOR,
    createShape([createTerritoryRing(asRingId(`r-${name}`), vertices.map((v) => v.id))]),
  );
  return { feature, vertices };
}

/** 6 面。B だけ 3000 年にも歴史の錨（名前だけ変えた記録）を持つ。 */
function gridWith(corner: WorldCoordinate): DomainRoot {
  const histories: FeatureHistory[] = FACES.map((name, index) => {
    const face = faceOf(name, index, corner);
    const entry = (year: number, end: number | null, feature: LeafFeature) =>
      createAnchorEntry(
        createAnchor(
          asAnchorId(`anc-${name}-${String(year)}`),
          createAnchorSnapshot([feature], createVertexStore(face.vertices)),
        ),
        Y(year),
        end === null ? null : Y(end),
      );
    if (name !== 'B') return { featureId: face.feature.id, series: { entries: [entry(0, null, face.feature)] } };
    const renamed = createLeafFeature(
      face.feature.id,
      createBasicAttributes('新B', 0, 9999),
      COLOR,
      face.feature.shape,
    );
    return {
      featureId: face.feature.id,
      series: { entries: [entry(0, 3000, face.feature), entry(3000, null, renamed)] },
    };
  });
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP, uiSettings: DEFAULT_UI_SETTINGS };
}

/** 画面の真似: 確定済みの根を 1 つ持ち、id を通しで振る。競合解決のダイアログが出たら編集した側を優先して解く。 */
class Session {
  root: DomainRoot;
  private n = 0;
  private readonly access = {
    getRoot: () => this.root,
    nextVertexId: () => asVertexId(`new-v-${String((this.n += 1))}`),
    nextRingId: () => asRingId(`new-r-${String((this.n += 1))}`),
  };
  constructor(root: DomainRoot) {
    this.root = root;
  }
  private commit<P>(
    binding: {
      startProcess: (p: P) => ProcessResult<DomainRoot>;
      applyResolutionsWithProgressFor: ApplyingBinding<P>['applyResolutionsWithProgressFor'];
    },
    proposal: P,
    edited: readonly FeatureId[],
  ): void {
    let res = binding.startProcess(proposal);
    if (res.status === PROCESS_STATUS.ConflictsPending) {
      res = applyToEnd(binding, proposal)(
        res.conflicts.map((c) => {
          const aMine = edited.includes(c.a.featureId);
          return {
            conflictId: c.id,
            priorityFeatureId: aMine ? c.a.featureId : c.b.featureId,
            adjustFeatureId: aMine ? c.b.featureId : c.a.featureId,
          };
        }),
      );
    }
    if (res.status !== PROCESS_STATUS.Committed) throw new Error(`確定しない: ${res.status}`);
    this.root = res.state;
  }
  /** 「頂点」の道具で、`year` 年に `owner` の頂点 `vertex` を `to` へ動かす。 */
  moveVertex(year: number, owner: string, vertex: string, to: WorldCoordinate): void {
    const feature = featuresAt(this.root, Y(year)).find((f) => f.id === asFeatureId(owner));
    if (feature === undefined) throw new Error(`${owner} は ${String(year)} 年に居ない`);
    this.commit(
      createLiveShapeEditBinding(this.access, UI_COMMAND_LABEL.VertexMove),
      createEditProposal(feature.id, Y(year), { feature, vertices: [createVertex(asVertexId(vertex), to)] }),
      [feature.id],
    );
  }
  /** ［分割］で、`year` 年に `owner` を経度 `lon` の南北の線で分ける。`inheritor` の側の片が `owner` を継ぐ。 */
  split(year: number, owner: string, lon: number, inheritor: 'east' | 'west'): void {
    const t = Y(year);
    const target = featuresAt(this.root, t).find((f) => f.id === asFeatureId(owner));
    if (target === undefined || target.kind !== FEATURE_KIND.Leaf) throw new Error(`${owner} が居ない`);
    const store = verticesAt(this.root, t);
    const result = executeSplit(
      target,
      store,
      createOpenKnifeLine([createCoordinate(lon, -80), createCoordinate(lon, 80)]),
    );
    if (result === undefined) throw new Error('分けられない線');
    const proposal = assembleSplitProposal({
      target,
      store: store.byId,
      result,
      choice: createInheritanceChoiceAt(
        (result.pieces ?? []).findIndex((p) =>
          p.area.flat(2).every((q) => (inheritor === 'east' ? q.lon >= lon : q.lon <= lon)),
        ),
      ),
      nonInherited: { attributes: createBasicAttributes('新しい片', 0, 9999), color: COLOR },
      ids: {
        nextFeatureId: () => asFeatureId(`piece-${String((this.n += 1))}`),
        nextVertexId: this.access.nextVertexId,
        nextRingId: this.access.nextRingId,
      },
      // 画面と同じく、後ろの錨に出てくる頂点は新しい片に使い回さない（`useKnifeTool`）。
      reusable: createVertexReuseCheck(this.root.histories, t, CAL),
    });
    this.commit(
      createLiveKnifeBinding(this.access),
      toEditProposal(proposal, t),
      proposal.newFeatures.map((f) => f.id),
    );
  }
  /** `year` 年に、分割で新しくできた地物が頂点 `vertex` を引いているか。 */
  newPieceCites(year: number, vertex: string): boolean {
    return featuresAt(this.root, Y(year)).some(
      (f) => String(f.id).startsWith('piece-') && referencedVertexIds(f).map(String).includes(vertex),
    );
  }
  /** `year` 年に `owner` が引く頂点のうち、分割が作り直したもの（格子の id でないもの）。 */
  recreatedCornersOf(year: number, owner: string): string[] {
    const feature = featuresAt(this.root, Y(year)).find((f) => f.id === asFeatureId(owner));
    if (feature === undefined) throw new Error(`${owner} は ${String(year)} 年に居ない`);
    return referencedVertexIds(feature)
      .map(String)
      .filter((id) => !id.startsWith('g'));
  }
  bodyAt(year: number, vertex: string): WorldCoordinate | undefined {
    return getVertex(verticesAt(this.root, Y(year)), asVertexId(vertex))?.coordinate;
  }
  /** 面 `owner` の `year` 年に効く歴史の錨の記録の中の、頂点 `vertex` の体。 */
  recordedBody(owner: string, year: number, vertex: string): WorldCoordinate | undefined {
    const entries = this.root.histories.find((h) => h.featureId === asFeatureId(owner))?.series.entries ?? [];
    const entry = [...entries].reverse().find((e) => e.start.year <= year);
    return entry === undefined ? undefined : getVertex(entry.anchor.snapshot.vertices, asVertexId(vertex))?.coordinate;
  }
  vertexInconsistencies(): string[] {
    return checkConsistency(this.root, CAL)
      .inconsistencies.filter((i) => String(i.detail).startsWith('vertex'))
      .map((i) => `${String(i.detail)}: ${i.featureIds.map(String).join(',')}`);
  }
}

describe('分割が作り直した角を分けた年に動かすと、後の年に歴史の錨を持つ隣の面でも同じ角が付いて来る（B354）', () => {
  it.each([
    ['目盛りの外の角（直す前に保存したファイルの頂点）・角を持つ片が E を継ぐ', OFF_GRID_CORNER, 'east'],
    ['目盛りの外の角（直す前に保存したファイルの頂点）・新しくできた地物が角を引く', OFF_GRID_CORNER, 'west'],
    ['目盛りの上の角・角を持つ片が E を継ぐ', ON_GRID_CORNER, 'east'],
    ['目盛りの上の角・新しくできた地物が角を引く', ON_GRID_CORNER, 'west'],
  ] as const)('%s: 3000 年の B の記録の角も、動かした先に来る', (_label, corner, inheritor) => {
    const s = new Session(gridWith(corner));
    s.split(2500, 'E', 16.5, inheritor);
    // 前提: 新しくできた地物が角を引く形では、分割は角を新しい id に作り直し、体を目盛りの上に揃える。角を持つ片が E を
    // 継ぐ形では、角は元の id と元の体のまま（B368 の S6）。どちらも、B の 3000 年の歴史の錨は同じ id と体を引く。
    const recreated = s.recreatedCornersOf(2500, 'C');
    expect(recreated).toHaveLength(inheritor === 'west' ? 1 : 0);
    const fresh = recreated[0] ?? gridId(20, 10);
    expect(s.recreatedCornersOf(3000, 'B').includes(fresh)).toBe(inheritor === 'west');
    expect(s.newPieceCites(2500, fresh)).toBe(inheritor === 'west');
    expect(s.bodyAt(2500, fresh)).toEqual(inheritor === 'east' ? corner : ON_GRID_CORNER);
    expect(s.recordedBody('B', 3000, fresh)).toEqual(inheritor === 'east' ? corner : ON_GRID_CORNER);

    const to = createCoordinate(25.5, 12.25);
    s.moveVertex(2500, 'C', fresh, to);

    expect(s.bodyAt(2500, fresh)).toEqual(to);
    expect(s.recordedBody('B', 3000, fresh), 'B の 3000 年の歴史の錨の中の角').toEqual(to);
    expect(s.bodyAt(3000, fresh)).toEqual(to);
    expect(s.vertexInconsistencies()).toEqual([]);
  });

  it.each([
    [false, false],
    [true, false],
    [false, true],
    [true, true],
  ])('頂点の移動の確定に目盛りの外の座標を渡した形でも同じ（先に D を分ける=%s・先に C の別の角を動かす=%s）', (splitD, moveOther) => {
    // 画面の 1 点の移動は体を目盛りに揃えてから確定に渡す（`edit-session-snapshot.ts`）。ここは確定に端数の座標を
    // そのまま渡して、記録に目盛りの外の体を入れる。
    const s = new Session(gridWith(createCoordinate(20, 10)));
    if (splitD) s.split(1200, 'D', (0 + 10) / 2 + 0.37, 'east');
    if (moveOther) s.moveVertex(2500, 'C', gridId(30, 0), createCoordinate(30 - 0.41, 0 + 1.13));
    s.moveVertex(3000, 'B', gridId(10, 0), createCoordinate(10 + 1.13, 0 + 0.37));
    s.moveVertex(2000, 'C', gridId(20, 10), createCoordinate(20 + 2.71, 10 + 1.13));
    s.split(2500, 'E', (10 + (20 + 2.71)) / 2 + 0.37, 'east');
    // 角を持つ片が E を継ぐので、角は元の id のまま（B368 の S6）。
    expect(s.recreatedCornersOf(2500, 'C')).toEqual([]);
    const fresh = gridId(20, 10);
    const at = s.bodyAt(2500, fresh)!;
    const to = createCoordinate(at.lon + 2.71, at.lat + 1.13);
    s.moveVertex(2500, 'C', fresh, to);
    expect(s.recordedBody('B', 3000, fresh), 'B の 3000 年の歴史の錨の中の角').toEqual(s.bodyAt(2500, fresh));
    expect(s.vertexInconsistencies()).toEqual([]);
  });
});
