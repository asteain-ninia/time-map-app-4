// U25 — ring-edit commands (FR-22〜FR-25 / FR-88 / FR-89, 受け入れ基準 1〜5).

import { describe, expect, it } from 'vitest';
import { RING_KIND, createHoleRing, createShape } from '../ring';
import { featureVertexIds } from '../editing/move';
import { getVertex } from '../vertex';
import { RING_ADD_MODE } from './auto-mode';
import {
  RING_COMMAND_STATUS,
  RING_DELETE_OUTCOME,
  RING_REJECT,
  addRing,
  deleteHoleRing,
  deleteTerritoryRing,
  validateCandidate,
} from './commands';
import {
  addVertices,
  coord,
  idPorts,
  rid,
  squareLeaf,
  squareWithHoleLeaf,
  vid,
} from './fixtures';

describe('addRing: 穴 (FR-22 穴作成 / FR-23 no new feature)', () => {
  it('adds a hole ring inside the enclosing territory and stays single-feature', () => {
    const { feature, vertices } = squareLeaf();
    const ids = idPorts('h');
    const verts = [coord(40, 40), coord(60, 40), coord(50, 60)];
    const res = addRing(feature, RING_ADD_MODE.Hole, verts, vertices, ids);
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    // The leaf gained exactly one hole ring; the feature id is unchanged (no new地物).
    expect(res.feature.id).toBe(feature.id);
    const holes = res.feature.shape.rings.filter((r) => r.kind === RING_KIND.Hole);
    expect(holes).toHaveLength(1);
    expect(holes[0]?.parentRingId).toBe(rid('T0'));
    expect(res.vertices).toHaveLength(3);
  });

  it('rejects < 3 vertices (FR-22 最低3点)', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(feature, RING_ADD_MODE.Hole, [coord(40, 40), coord(60, 40)], vertices, idPorts());
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.TooFewVertices);
    }
  });

  it('rejects a hole whose first vertex is in no territory', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(feature, RING_ADD_MODE.Hole, [coord(200, 200), coord(210, 200), coord(205, 210)], vertices, idPorts());
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.NoEnclosingTerritory);
    }
  });

  it('rejects a hole that escapes its parent (FR-25 包含検証, same U07 fn)', () => {
    const { feature, vertices: base } = squareLeaf();
    // Hole vertices reach outside T0 (x=140) → not contained → HierarchyInvalid.
    const verts = [coord(40, 40), coord(140, 40), coord(90, 60)];
    const res = addRing(feature, RING_ADD_MODE.Hole, verts, base, idPorts());
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.HierarchyInvalid);
      expect(res.validation?.valid).toBe(false);
    }
  });
});

describe('addRing: 飛び地 (FR-22 飛び地作成 — 穴の対)', () => {
  it('adds a separate top-level territory ring; feature count unchanged', () => {
    const { feature, vertices } = squareLeaf();
    const ids = idPorts('e');
    const verts = [coord(200, 0), coord(300, 0), coord(250, 100)];
    const res = addRing(feature, RING_ADD_MODE.Enclave, verts, vertices, ids);
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const territories = res.feature.shape.rings.filter((r) => r.kind === RING_KIND.Territory);
    expect(territories).toHaveLength(2);
    // the enclave is top-level (no parent).
    expect(territories.every((t) => t.kind === RING_KIND.Territory)).toBe(true);
    expect(res.feature.id).toBe(feature.id);
  });

  it('rejects an enclave overlapping the existing outer territory (FR-25 非重複)', () => {
    const { feature, vertices } = squareLeaf();
    // Overlaps T0 (shares the (0,0)-(100,100) area).
    const verts = [coord(50, 50), coord(150, 50), coord(100, 150)];
    const res = addRing(feature, RING_ADD_MODE.Enclave, verts, vertices, idPorts());
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.HierarchyInvalid);
    }
  });

  // U-C 到達可能性: an enclave drawn INSIDE one of the face's holes is the 領土→穴→領土
  // half of FR-24's alternation. Parented at TOP LEVEL it would sit inside the outer
  // territory and be rejected as enclaves-overlap, i.e. the structure would be
  // unconstructible from any UI path; the command must attach it to the enclosing HOLE.
  it('parents an enclave drawn inside a hole to that hole (FR-24 領土→穴→領土)', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    // Strictly inside H0 ([40,60]²) — the hole void, i.e. NOT solid fill (enclave mode).
    const verts = [coord(45, 45), coord(55, 45), coord(50, 55)];
    const res = addRing(feature, RING_ADD_MODE.Enclave, verts, vertices, idPorts('e'));
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const territories = res.feature.shape.rings.filter((r) => r.kind === RING_KIND.Territory);
    expect(territories).toHaveLength(2);
    const added = territories.find((t) => t.id !== rid('T0'));
    expect(added?.parentRingId).toBe(rid('H0'));
    // Still ONE feature (FR-23). An Ok status already means the shared U07 gate passed
    // (commitIfValid), i.e. the alternation + containment hold for this parent link.
    expect(res.feature.id).toBe(feature.id);
    expect(res.vertices).toHaveLength(3);
  });

  // 敵対レビュー HIGH: the hole-parent lookup only inspects the FIRST vertex, so a ring
  // whose remaining vertices escape the hole must still be stopped — by the shared U07
  // gate, not by a second inside/outside rule here. Before the U07 containment mirror
  // existed this confirmed OK and persisted a nested territory sticking out of its hole.
  it('rejects an enclave whose first vertex is in a hole but whose body escapes it', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    // (45,45) is inside H0 ([40,60]²); the other two are far outside it, overlapping
    // T0's solid fill.
    const verts = [coord(45, 45), coord(95, 45), coord(45, 95)];
    const res = addRing(feature, RING_ADD_MODE.Enclave, verts, vertices, idPorts('e'));
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status !== RING_COMMAND_STATUS.Rejected) return;
    expect(res.reason).toBe(RING_REJECT.HierarchyInvalid);
    expect(res.validation?.valid).toBe(false);
  });

  it('keeps an enclave drawn clear of the face at top level (no parent)', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    const verts = [coord(200, 0), coord(300, 0), coord(250, 100)];
    const res = addRing(feature, RING_ADD_MODE.Enclave, verts, vertices, idPorts('e'));
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const added = res.feature.shape.rings
      .filter((r) => r.kind === RING_KIND.Territory)
      .find((t) => t.id !== rid('T0'));
    expect(added?.parentRingId).toBeUndefined();
  });

  it('addRing dispatches by auto-classified mode (both branches reachable)', () => {
    const { feature, vertices } = squareLeaf();
    const holeRes = addRing(feature, RING_ADD_MODE.Hole, [coord(40, 40), coord(60, 40), coord(50, 60)], vertices, idPorts('h'));
    expect(holeRes.status).toBe(RING_COMMAND_STATUS.Ok);
    const encRes = addRing(feature, RING_ADD_MODE.Enclave, [coord(200, 0), coord(300, 0), coord(250, 100)], vertices, idPorts('e'));
    expect(encRes.status).toBe(RING_COMMAND_STATUS.Ok);
  });
});

describe('FR-89 — hole/enclave vertices are NOT excluded from the edit基盤', () => {
  it('featureVertexIds includes every hole and enclave vertex (受け入れ基準 5 漏らさない)', () => {
    const { feature } = squareWithHoleLeaf();
    const ids = featureVertexIds(feature);
    // outer + hole vertices both present → the U24 move/snap/slide基盤 sees them all.
    for (const v of ['a', 'b', 'c', 'd', 'h0', 'h1', 'h2', 'h3']) {
      expect(ids).toContain(vid(v));
    }
  });

  it('an added enclave ring contributes its vertices to the same set', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(feature, RING_ADD_MODE.Enclave, [coord(200, 0), coord(300, 0), coord(250, 100)], vertices, idPorts('e'));
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const ids = featureVertexIds(res.feature);
    // 4 outer + 3 enclave = 7 distinct vertices.
    expect(ids).toHaveLength(7);
  });
});

describe('validateCandidate — shared real-time / pre-commit gate (教訓 5.26)', () => {
  it('the SAME validation backs the live overlay and the command rejection', () => {
    const { feature, vertices } = squareLeaf();
    // A hole whose body leaves the parent territory T0 (x=140): the candidate the
    // live overlay would test, built with the ids the command mints (h-v0..2, h-r3).
    const drafted = [coord(40, 40), coord(140, 40), coord(90, 60)];
    const store = addVertices(vertices, ['h-v0', 40, 40], ['h-v1', 140, 40], ['h-v2', 90, 60]);
    const shape = createShape([
      ...feature.shape.rings,
      createHoleRing(rid('h-r3'), [vid('h-v0'), vid('h-v1'), vid('h-v2')], rid('T0')),
    ]);
    const live = validateCandidate(shape, store);
    expect(live.valid).toBe(false);
    // The command path produces the identical rejection value.
    const cmd = addRing(feature, RING_ADD_MODE.Hole, drafted, vertices, idPorts('h'));
    expect(cmd.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (cmd.status === RING_COMMAND_STATUS.Rejected) {
      expect(cmd.validation).toEqual(live);
    }
  });
});

describe('delete — hole ring vs territory ring (FR-24 mirror pair)', () => {
  it('deleteHoleRing removes the hole and the face survives', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    const res = deleteHoleRing(feature, rid('H0'), vertices);
    expect(res.kind).toBe(RING_DELETE_OUTCOME.FeatureSurvives);
    if (res.kind !== RING_DELETE_OUTCOME.FeatureSurvives) return;
    expect(res.feature.shape.rings.some((r) => r.id === rid('H0'))).toBe(false);
    expect(res.feature.shape.rings).toHaveLength(1);
  });

  it('deleteTerritoryRing on the LAST territory deletes the whole leaf', () => {
    const { feature, vertices } = squareLeaf();
    const res = deleteTerritoryRing(feature, rid('T0'), vertices);
    expect(res.kind).toBe(RING_DELETE_OUTCOME.FeatureDeleted);
  });

  it('deleteTerritoryRing on an enclave keeps the face (other territory remains)', () => {
    const { feature, vertices: base } = squareLeaf();
    const ids = idPorts('e');
    const withEnclave = addRing(feature, RING_ADD_MODE.Enclave, [coord(200, 0), coord(300, 0), coord(250, 100)], base, ids);
    expect(withEnclave.status).toBe(RING_COMMAND_STATUS.Ok);
    if (withEnclave.status !== RING_COMMAND_STATUS.Ok) return;
    const enclaveRing = withEnclave.feature.shape.rings.find((r) => r.id !== rid('T0'));
    expect(enclaveRing).toBeDefined();
    if (enclaveRing === undefined) return;
    // delete the enclave ring → original territory remains → face survives.
    const storeWith = addVertices(base, ...withEnclave.vertices.map(
      (v) => [v.id as unknown as string, v.coordinate.lon, v.coordinate.lat] as const,
    ));
    const res = deleteTerritoryRing(withEnclave.feature, enclaveRing.id, storeWith);
    expect(res.kind).toBe(RING_DELETE_OUTCOME.FeatureSurvives);
    if (res.kind !== RING_DELETE_OUTCOME.FeatureSurvives) return;
    expect(res.feature.shape.rings.some((r) => r.id === rid('T0'))).toBe(true);
  });

  it('rejects deleting a ring of the wrong kind / not present', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    // T0 is a territory, not a hole.
    const wrong = deleteHoleRing(feature, rid('T0'), vertices);
    expect(wrong.kind).toBe(RING_DELETE_OUTCOME.Rejected);
    const missing = deleteTerritoryRing(feature, rid('NOPE'), vertices);
    expect(missing.kind).toBe(RING_DELETE_OUTCOME.Rejected);
  });
});

// --- 1 辺で経度 180 度以上を渡る辺 (N-51 / 技術方針 §6.8) --------------------
//
// 保存形式は「隣り合う頂点は最短方向で繋がっている」と仮定して経度を連続量へ戻すので、
// 1 辺で 180 度以上を渡る形は保存して読み直すと必ず別の形になる。追加の道具では既に
// 断っているので、穴 / 飛び地の追加でも同じ検査を通す (教訓 5.29 単一真実源)。
//
// 下書きの頂点は **画面由来の連続経度** である (画面は横に無限に続くので ±180 度を越えた
// 値がそのまま来る)。だから日付変更線をまたぐリングは 175° → 185° のように来るのであって、
// 175° → −175° にはならない。代表値へ畳んでから数えると後者に見えて誤爆する。

describe('addRing — 1 辺で経度 180 度以上を渡るリングは断る (N-51)', () => {
  it('1 辺で 340 度を渡る穴は断られる', () => {
    const { feature, vertices } = squareLeaf();
    // (-170,50) → (170,50) の 1 辺で 340 度。頂点を採番する前に断られる。
    const res = addRing(feature, RING_ADD_MODE.Hole, [coord(-170, 50), coord(170, 50), coord(0, 80)], vertices, idPorts());
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.LongEdge);
    }
  });

  it('1 辺で 340 度を渡る飛び地も断られる (対概念を漏らさない)', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(-170, -50), coord(170, -50), coord(0, -80)],
      vertices,
      idPorts(),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.LongEdge);
    }
  });

  it('先頭へ戻る閉じる辺が 340 度でも断られる', () => {
    const { feature, vertices } = squareLeaf();
    // 各辺は短いが、最後の頂点 (170) から先頭 (-170) へ戻る閉じる辺が 340 度。
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(-170, -50), coord(-150, -50), coord(150, -60), coord(170, -50)],
      vertices,
      idPorts(),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.LongEdge);
    }
  });

  it('閉じる辺だけが 180 度でも断られる', () => {
    const { feature, vertices } = squareLeaf();
    // 置いた辺はどれも 60 度で、最後の頂点 (180) から先頭 (0) へ戻る閉じる辺だけが 180 度。
    const res = addRing(
      feature,
      RING_ADD_MODE.Hole,
      [coord(0, -50), coord(60, -40), coord(120, -50), coord(180, -40)],
      vertices,
      idPorts(),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Rejected);
    if (res.status === RING_COMMAND_STATUS.Rejected) {
      expect(res.reason).toBe(RING_REJECT.LongEdge);
    }
  });

  it('日付変更線をまたぐ飛び地は断られない (誤爆防止)', () => {
    const { feature, vertices } = squareLeaf();
    // 画面は横に無限に続くので、日付変更線 (180 度) をまたいで描いたリングの経度は
    // 175 → 185 と連続して届く。1 辺はどれも 10 度なので、これは断ってはいけない。
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(175, 0), coord(185, 0), coord(185, 10), coord(175, 10)],
      vertices,
      idPorts(),
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
  });
});

describe('既存の頂点へ吸着した点（B671。FR-30〜32）', () => {
  /** 外周 T0 の頂点 `id` へ吸着した点の控え。 */
  const shareOf = (store: ReturnType<typeof squareLeaf>['vertices'], id: string) => {
    const held = getVertex(store, vid(id));
    if (held === undefined) throw new Error(`${id} が無い`);
    return { vertexId: held.id, bodyCoordinate: held.coordinate };
  };

  it('吸着した点は採番せずに吸着先の頂点を引く。採番した頂点と使い回す頂点を分けて返す', () => {
    const { feature, vertices } = squareLeaf();
    const ids = idPorts('e');
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(120, 10), coord(100, 0), coord(120, -10)],
      vertices,
      ids,
      [null, shareOf(vertices, 'b'), null],
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const added = res.feature.shape.rings.at(-1)!;
    expect(added.vertexIds).toEqual([vid('e-v0'), vid('b'), vid('e-v1')]);
    expect(res.vertices.map((v) => v.id)).toEqual([vid('e-v0'), vid('e-v1')]);
    expect(res.reusedVertices).toEqual([getVertex(vertices, vid('b'))]);
  });

  it('吸着していなければ、使い回す頂点は無い（同じ座標でも採番する）', () => {
    const { feature, vertices } = squareLeaf();
    const res = addRing(feature, RING_ADD_MODE.Enclave, [coord(120, 10), coord(100, 0), coord(120, -10)], vertices, idPorts('e'));
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    expect(res.reusedVertices).toEqual([]);
    expect(res.vertices).toHaveLength(3);
  });

  it('配置した後に吸着先の頂点が動いた・存在しなくなったら、共有せずに配置した座標の新しい頂点にする', () => {
    const { feature, vertices } = squareLeaf();
    const moved = { vertexId: vid('b'), bodyCoordinate: coord(101, 1) };
    const gone = { vertexId: vid('zz'), bodyCoordinate: coord(120, -10) };
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(120, 10), coord(101, 1), coord(120, -10)],
      vertices,
      idPorts('e'),
      [null, moved, gone],
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    expect(res.reusedVertices).toEqual([]);
    expect(res.vertices.map((v) => [v.id, v.coordinate.lon, v.coordinate.lat])).toEqual([
      [vid('e-v0'), 120, 10],
      [vid('e-v1'), 101, 1],
      [vid('e-v2'), 120, -10],
    ]);
  });

  it('吸着先が同じ点にあれば、表記が違っても共有し、体はいまの記録の表記のままにする（経度 180 と -180）', () => {
    const { feature, vertices } = squareLeaf();
    const store = addVertices(vertices, ['s', 180, 50]);
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(170, 60), coord(180, 50), coord(170, 40)],
      store,
      idPorts('e'),
      [null, { vertexId: vid('s'), bodyCoordinate: coord(-180, 50) }, null],
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    expect(res.reusedVertices).toEqual([getVertex(store, vid('s'))]);
    expect(res.reusedVertices[0]?.coordinate.lon).toBe(180);
  });

  it('1 点目が吸着した点で、配置した座標が 1 周先でも、親の輪を引けて吸着先の頂点を引く', () => {
    const { feature, vertices } = squareWithHoleLeaf();
    // 穴の中に、穴の中の頂点として使える既存の頂点 p (50,50) がある（別の面の頂点）。配置した座標は 360 度先。
    const store = addVertices(vertices, ['p', 50, 50]);
    const res = addRing(
      feature,
      RING_ADD_MODE.Enclave,
      [coord(410, 50), coord(415, 45), coord(415, 55)],
      store,
      idPorts('e'),
      [{ vertexId: vid('p'), bodyCoordinate: coord(50, 50) }, null, null],
    );
    expect(res.status).toBe(RING_COMMAND_STATUS.Ok);
    if (res.status !== RING_COMMAND_STATUS.Ok) return;
    const added = res.feature.shape.rings.at(-1)!;
    expect(added.parentRingId).toBe(rid('H0'));
    expect(added.vertexIds[0]).toBe(vid('p'));
  });
});
