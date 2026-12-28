// 増分 8E（G-14）: 穴・飛び地の形を **この編集で新しく壊した** ときだけ止める関門。

import { describe, expect, it } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../domain/anchor';
import { createAnchorEntry, normalizeSeries } from '../domain/anchor-series';
import { createBasicAttributes, createColorInfo } from '../domain/attributes';
import { PROCESS_STATUS, REJECTION_KIND } from '../domain/consistency/index';
import { createLeafFeature, withLeafShape, type LeafFeature } from '../domain/feature';
import { asAnchorId, asFeatureId, asRingId, asVertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import { createHoleRing, createShape, createTerritoryRing } from '../domain/ring';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../domain/vertex';

import { RING_VIOLATION, type RingViolation } from '../domain/ring-hierarchy';

import { RING_BREAK_PHRASE_TEXT } from './strings';

import {
  EDIT_OPERATION,
  RING_BREAK,
  RING_HIERARCHY_GATE_KIND,
  RING_HIERARCHY_GATE_STRINGS,
  editRejectionMessage,
  resolutionRejectionMessage,
  isNewViolation,
  looseViolationKey,
  ringHierarchyViolationsIntroduced,
  ringShapeViolationsIntroduced,
  tagRejectionOperation,
  violationKey,
} from './ring-hierarchy-gate';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const color = createColorInfo(true, '#90caf9', '#ffb300', '#0d47a1');

type Pt = readonly [number, number];

function ringVertices(prefix: string, pts: readonly Pt[]): Vertex[] {
  return pts.map(([lon, lat], i) => createVertex(asVertexId(`${prefix}-${String(i)}`), { lon, lat }));
}

/** 外周 [0,10]² に穴 2 つ（左 [1,3]×[4,6] の三角・右 [6,9]×[2,8] の四角）を持つ面。 */
function faceWithTwoHoles(holeAPoint: Pt): { feature: LeafFeature; vertices: Vertex[] } {
  const outer = ringVertices('o', [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ]);
  const holeA = ringVertices('ha', [[1, 4], holeAPoint, [2, 6]]);
  const holeB = ringVertices('hb', [
    [6, 2],
    [9, 2],
    [9, 8],
    [6, 8],
  ]);
  const territory = createTerritoryRing(asRingId('r-o'), outer.map((v) => v.id));
  const shape = createShape([
    territory,
    createHoleRing(asRingId('r-ha'), holeA.map((v) => v.id), territory.id),
    createHoleRing(asRingId('r-hb'), holeB.map((v) => v.id), territory.id),
  ]);
  const feature = createLeafFeature(asFeatureId('f-face'), createBasicAttributes('面', 0, 0), color, shape);
  return { feature, vertices: [...outer, ...holeA, ...holeB] };
}

function project(face: { feature: LeafFeature; vertices: Vertex[] }, anchor = 'a-1', year = 1200): DomainProject {
  return {
    histories: [
      {
        featureId: face.feature.id,
        series: normalizeSeries(
          [
            createAnchorEntry(
              createAnchor(
                asAnchorId(anchor),
                createAnchorSnapshot([face.feature], createVertexStore(face.vertices)),
              ),
              timePointYear(year),
            ),
          ],
          calendar,
        ),
      },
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

describe('ringHierarchyViolationsIntroduced（G-14）', () => {
  it('穴の頂点を隣の穴の中へ入れた形は、新しく壊したので止める', () => {
    const before = project(faceWithTwoHoles([3, 5]));
    const after = project(faceWithTwoHoles([7.5, 5]), 'a-2');
    const found = ringHierarchyViolationsIntroduced(before, after);
    expect(found).toHaveLength(1);
    expect(found[0]!.kind).toBe(RING_HIERARCHY_GATE_KIND);
    expect(found[0]!.featureId).toBe(asFeatureId('f-face'));
    expect(found[0]!.violations.length).toBeGreaterThan(0);
  });

  it('穴の中で動かしただけ（整合したまま）なら通す', () => {
    const before = project(faceWithTwoHoles([3, 5]));
    const after = project(faceWithTwoHoles([4, 5]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('編集の前からもう壊れていた形（古いデータ）は、関係のない編集を止めない', () => {
    const broken = faceWithTwoHoles([7.5, 5]);
    const before = project(broken);
    const renamed: LeafFeature = {
      ...broken.feature,
      attributes: createBasicAttributes('名前を直した', 0, 0),
    };
    const after = project({ feature: renamed, vertices: broken.vertices }, 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('何も変わっていなければ（同じ参照）調べない', () => {
    const root = project(faceWithTwoHoles([3, 5]));
    expect(ringHierarchyViolationsIntroduced(root, root)).toEqual([]);
  });

  it('断った記録に、壊れ方・面の呼び名・年の書き方が入る', () => {
    const before = project(faceWithTwoHoles([3, 5]));
    const after = project(faceWithTwoHoles([7.5, 5]), 'a-2');
    const [found] = ringHierarchyViolationsIntroduced(before, after);
    expect(found!.breaks).toBe(RING_BREAK.HolesCross);
    expect(found!.featureName).toBe('面');
    expect(found!.atLabel).toBe('1200年');
  });
});

// 増分 8E の手直し（GPT 重 3）: もとから壊れていた面でも、**新しい破損** は断る。
describe('ringHierarchyViolationsIntroduced — もとから壊れていた面（違反の集合で比べる）', () => {
  /**
   * 外周 [0,10]² に 3 つの穴を持つ面。
   *   - 穴 P: 右上の頂点が外周の外 (12, 9) へはみ出している（**もとから壊れている**）
   *   - 穴 A: 左下の三角（3 つ目の頂点を `holeAPoint` で動かす）
   *   - 穴 B: 右下の四角 [6,9]×[1,5]
   */
  function brokenFace(
    holeAPoint: Pt,
    pPoint: Pt = [12, 9],
  ): { feature: LeafFeature; vertices: Vertex[] } {
    const outer = ringVertices('o', [
      [0, 0],
      [10, 0],
      [10, 10],
      [0, 10],
    ]);
    const holeP = ringVertices('hp', [[6, 7], pPoint, [7, 9.5]]);
    const holeA = ringVertices('ha', [[1, 1], holeAPoint, [2, 3]]);
    const holeB = ringVertices('hb', [
      [6, 1],
      [9, 1],
      [9, 5],
      [6, 5],
    ]);
    const territory = createTerritoryRing(asRingId('r-o'), outer.map((v) => v.id));
    const shape = createShape([
      territory,
      createHoleRing(asRingId('r-hp'), holeP.map((v) => v.id), territory.id),
      createHoleRing(asRingId('r-ha'), holeA.map((v) => v.id), territory.id),
      createHoleRing(asRingId('r-hb'), holeB.map((v) => v.id), territory.id),
    ]);
    const feature = createLeafFeature(asFeatureId('f-face'), createBasicAttributes('古い面', 0, 0), color, shape);
    return { feature, vertices: [...outer, ...holeP, ...holeA, ...holeB] };
  }

  it('前提: 編集の前から壊れている（穴 P が外周をはみ出す）', () => {
    const root = project(brokenFace([3, 2]));
    const empty: DomainProject = { ...root, histories: [] };
    // 何も無い姿から壊れた面を足すと、はみ出しが「新しい違反」として出る＝壊れている。
    const found = ringHierarchyViolationsIntroduced(empty, root);
    expect(found).toHaveLength(1);
    expect(found[0]!.violations.some((v) => String(v.ringId) === 'r-hp' || String(v.relatedRingId) === 'r-hp')).toBe(true);
  });

  it('別の穴を隣の穴へ入れる（新しい違反が増える）と、もとから壊れていても断る', () => {
    const before = project(brokenFace([3, 2]));
    const after = project(brokenFace([7.5, 3]), 'a-2');
    const found = ringHierarchyViolationsIntroduced(before, after);
    expect(found).toHaveLength(1);
    // 記録に入るのは **新しい違反だけ**（もとからある穴 P の違反は入れない）。
    expect(found[0]!.violations.length).toBeGreaterThan(0);
    for (const v of found[0]!.violations) {
      expect([String(v.ringId), String(v.relatedRingId ?? '')]).not.toContain('r-hp');
    }
    expect(found[0]!.breaks).toBe(RING_BREAK.HolesCross);
  });

  it('名前を直しただけ（もとからある違反だけが残る）なら止めない', () => {
    const broken = brokenFace([3, 2]);
    const before = project(broken);
    const renamed: LeafFeature = { ...broken.feature, attributes: createBasicAttributes('直した', 0, 0) };
    const after = project({ feature: renamed, vertices: broken.vertices }, 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('もとからある違反の 1 つを直し、別の古い違反が残っていても止めない', () => {
    // 穴 P のはみ出しと、穴 A が穴 B に入っている違反の 2 つを持つ面から、
    // 穴 A を引き戻して 1 つを直す（穴 P のはみ出しは残る）。
    const before = project(brokenFace([7.5, 3]));
    const after = project(brokenFace([3, 2]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('穴 P のはみ出しを大きくしただけ（同じ種類・同じ環の違反のまま）なら止めない', () => {
    const before = project(brokenFace([3, 2]));
    const after = project(brokenFace([3, 2], [13, 9]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });
});

// 増分 8E の再手直し（再検証 2-1）: 「親の外へ出る」違反の 2 種類（交わる・完全に外）は同じ種類の
// 違反として扱う。外へ出ていた穴・飛び地を戻す途中（完全に外 → はみ出す）は止めず、悪化（はみ出す
// →完全に外）は引き続き拒否する。再検証の合成 synth2 の K1〜K4 をそのまま写した。
describe('ringHierarchyViolationsIntroduced — 外へ出ていた穴・飛び地を戻す途中', () => {
  type RingSpec = {
    readonly kind: 't' | 'h' | 'n';
    readonly prefix: string;
    readonly pts: readonly Pt[];
    readonly parent?: string;
  };
  function faceOf(rings: readonly RingSpec[]): { feature: LeafFeature; vertices: Vertex[] } {
    const vertices: Vertex[] = [];
    const built = rings.map((r) => {
      const v = ringVertices(r.prefix, r.pts);
      vertices.push(...v);
      const id = asRingId(`r-${r.prefix}`);
      const ids = v.map((x) => x.id);
      if (r.kind === 't') return createTerritoryRing(id, ids);
      if (r.kind === 'n') return createTerritoryRing(id, ids, asRingId(`r-${r.parent!}`));
      return createHoleRing(id, ids, asRingId(`r-${r.parent!}`));
    });
    const feature = createLeafFeature(
      asFeatureId('f-face'),
      createBasicAttributes('古い面', 0, 0),
      color,
      createShape(built),
    );
    return { feature, vertices };
  }
  const OUTER: RingSpec = { kind: 't', prefix: 'o', pts: [[0, 0], [10, 0], [10, 10], [0, 10]] };
  const outerWith = (p1: Pt): RingSpec => ({ ...OUTER, pts: [[0, 0], p1, [10, 10], [0, 10]] });
  const hole = (p0: Pt): RingSpec => ({
    kind: 'h',
    prefix: 'h1',
    pts: [p0, [14, 2], [14, 4], [12, 4]],
    parent: 'o',
  });

  it('K1: 外周の完全に外にあった穴の頂点を 1 つ外周の中へ戻す（はみ出す形になる）のは止めない', () => {
    const before = project(faceOf([OUTER, hole([12, 2])]));
    const after = project(faceOf([OUTER, hole([8, 2])]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('K2: 外周を広げて、外にあった穴を包みにいく途中（はみ出す形）は止めない', () => {
    const before = project(faceOf([OUTER, hole([12, 2])]));
    const after = project(faceOf([outerWith([16, 0]), hole([12, 2])]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('K3: 穴の外にあった穴の中の飛び地の頂点を、穴の中へ戻す途中は止めない', () => {
    const wide: RingSpec = { kind: 't', prefix: 'o', pts: [[0, 0], [20, 0], [20, 10], [0, 10]] };
    const h1: RingSpec = { kind: 'h', prefix: 'h1', pts: [[2, 2], [8, 2], [8, 8], [2, 8]], parent: 'o' };
    const enclave = (p0: Pt): RingSpec => ({
      kind: 'n',
      prefix: 'n1',
      pts: [p0, [14, 4], [14, 6], [12, 6]],
      parent: 'h1',
    });
    const before = project(faceOf([wide, h1, enclave([12, 4])]));
    const after = project(faceOf([wide, h1, enclave([6, 4])]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('K4（対照）: 重なっている 2 つの穴の一方を動かしても、重なりの組が同じなら止めない', () => {
    const h1: RingSpec = { kind: 'h', prefix: 'h1', pts: [[2, 2], [5, 2], [5, 5], [2, 5]], parent: 'o' };
    const h2 = (p2: Pt): RingSpec => ({
      kind: 'h',
      prefix: 'h2',
      pts: [[4, 4], [7, 4], p2, [4, 7]],
      parent: 'o',
    });
    const before = project(faceOf([OUTER, h1, h2([7, 7])]));
    const after = project(faceOf([OUTER, h1, h2([8, 8])]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toEqual([]);
  });

  it('悪化の向き: はみ出していた穴を外周の完全に外へ出すのは、新しい破損として断る', () => {
    const before = project(faceOf([OUTER, hole([8, 2])]));
    const after = project(faceOf([OUTER, hole([12, 2])]), 'a-2');
    const found = ringHierarchyViolationsIntroduced(before, after);
    expect(found).toHaveLength(1);
    expect(found[0]!.violations.map((v) => v.kind)).toEqual([RING_VIOLATION.HoleNotContained]);
  });

  it('壊れていなかった面で穴を外周からはみ出させるのは、これまでどおり断る', () => {
    const inside: RingSpec = { kind: 'h', prefix: 'h1', pts: [[6, 2], [8, 2], [8, 4], [6, 4]], parent: 'o' };
    const before = project(faceOf([OUTER, inside]));
    const after = project(faceOf([OUTER, hole([8, 2])]), 'a-2');
    expect(ringHierarchyViolationsIntroduced(before, after)).toHaveLength(1);
  });
});

describe('isNewViolation', () => {
  const crosses: RingViolation = {
    kind: RING_VIOLATION.HoleCrossesParent,
    ringId: asRingId('h'),
    relatedRingId: asRingId('o'),
  };
  const outside: RingViolation = {
    kind: RING_VIOLATION.HoleNotContained,
    ringId: asRingId('h'),
    relatedRingId: asRingId('o'),
  };
  const priorOf = (v: RingViolation) => ({
    exact: new Set([violationKey(v)]),
    loose: new Set([looseViolationKey(v)]),
  });
  it('完全に外 → はみ出す（良くなった）は新しくない。はみ出す → 完全に外（悪化）は新しい', () => {
    expect(isNewViolation(crosses, priorOf(outside))).toBe(false);
    expect(isNewViolation(outside, priorOf(crosses))).toBe(true);
    expect(isNewViolation(outside, priorOf(outside))).toBe(false);
    expect(isNewViolation(crosses, { exact: new Set(), loose: new Set() })).toBe(true);
  });
});

describe('violationKey', () => {
  it('対称な違反（穴どうしの重なり）は、どちらの環の名で記録されても同じ鍵', () => {
    const a = { kind: RING_VIOLATION.SiblingsOverlap, ringId: asRingId('x'), relatedRingId: asRingId('y') };
    const b = { kind: RING_VIOLATION.SiblingsOverlap, ringId: asRingId('y'), relatedRingId: asRingId('x') };
    expect(violationKey(a)).toBe(violationKey(b));
  });

  it('対称でない違反（穴が外周と交わる）は向きを区別する', () => {
    const a = { kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('x'), relatedRingId: asRingId('y') };
    const b = { kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('y'), relatedRingId: asRingId('x') };
    expect(violationKey(a)).not.toBe(violationKey(b));
  });

  it('環の id に区切りの文字が入っても、別の組を同じ鍵にしない（B308 と同型）', () => {
    const a = { kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('x|y'), relatedRingId: asRingId('z') };
    const b = { kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('x'), relatedRingId: asRingId('y|z') };
    expect(violationKey(a)).not.toBe(violationKey(b));
    expect(looseViolationKey(a)).not.toBe(looseViolationKey(b));
    // 相手の環が無い場合と、空文字の id の環も区別する。
    const none = { kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('x') };
    const empty = { kind: RING_VIOLATION.HoleCrossesParent, ringId: asRingId('x'), relatedRingId: asRingId('') };
    expect(violationKey(none)).not.toBe(violationKey(empty));
  });
});

describe('editRejectionMessage', () => {
  const gate = {
    kind: RING_HIERARCHY_GATE_KIND,
    featureId: asFeatureId('f-sea'),
    at: timePointYear(1500),
    violations: [],
    breaks: RING_BREAK.HolesCross,
    featureName: 'セクエンロ狭海',
    atLabel: '1500年',
  };
  const rejected = (detail: unknown) => ({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    message: '一般の文',
    detail,
  });

  it('動かした形を断ったなら、壊れ方と、どの面のどの年の形かを言う', () => {
    expect(editRejectionMessage(rejected([gate]))).toBe(
      '穴と穴が交わるため、変更を確定しませんでした（「セクエンロ狭海」の1500年の形）。交わらない位置まで移動してください。',
    );
  });

  it('頂点の削除を断ったなら、「この頂点を消すと…ので消せません」と言う', () => {
    const tagged = tagRejectionOperation(rejected([gate]), EDIT_OPERATION.DeleteVertex, 1);
    expect(editRejectionMessage(tagged)).toBe(
      'この頂点を削除すると穴と穴が交わるため、削除できません（「セクエンロ狭海」の1500年の形）。頂点は削除されていません。',
    );
    const many = tagRejectionOperation(rejected([gate]), EDIT_OPERATION.DeleteVertex, 3);
    expect(editRejectionMessage(many)).toContain('選択した頂点を削除すると');
  });

  it('壊れ方ごとに言い方を替える（穴が外周からはみ出す）', () => {
    expect(editRejectionMessage(rejected([{ ...gate, breaks: RING_BREAK.HoleLeavesOuter }]))).toContain(
      '穴が外周からはみ出すため',
    );
  });

  it('この関門の違反でない結果には印を付けない', () => {
    const plain = rejected(undefined);
    expect(tagRejectionOperation(plain, EDIT_OPERATION.DeleteVertex, 1)).toBe(plain);
  });

  it('記録の中身が欠けていれば、言い方を選ばない一般の文にする', () => {
    expect(editRejectionMessage(rejected([{ kind: RING_HIERARCHY_GATE_KIND }]))).toBe(
      RING_HIERARCHY_GATE_STRINGS.refused,
    );
  });

  it('ほかの理由なら、確定の手続きの文をそのまま出す', () => {
    expect(
      editRejectionMessage({
        status: PROCESS_STATUS.Rejected,
        kind: REJECTION_KIND.ConstraintViolation,
        message: '一般の文',
      }),
    ).toBe('一般の文');
  });
});

describe('ringShapeViolationsIntroduced（FR-32。1 本の輪の自己交差と長さ 0 の辺）', () => {
  /** 外周 1 本だけの面。輪が 1 本でも見る。 */
  function faceOf(pts: readonly Pt[], ringId = 'r-o', prefix = 'o'): { feature: LeafFeature; vertices: Vertex[] } {
    const vertices = ringVertices(prefix, pts);
    const shape = createShape([createTerritoryRing(asRingId(ringId), vertices.map((v) => v.id))]);
    return {
      feature: createLeafFeature(asFeatureId('f-face'), createBasicAttributes('面', 0, 0), color, shape),
      vertices,
    };
  }
  const SQUARE: readonly Pt[] = [
    [0, 0],
    [10, 0],
    [10, 10],
    [0, 10],
  ];
  const rejected = (detail: unknown) => ({
    status: PROCESS_STATUS.Rejected,
    kind: REJECTION_KIND.ConstraintViolation,
    message: '一般の文',
    detail,
  });
  /** 右下の角を左上の向こうへ引いた蝶結び。 */
  const BOWTIE: readonly Pt[] = [
    [0, 0],
    [10, 10],
    [10, 0],
    [0, 10],
  ];

  it('外周 1 本の面で、新しくできた自己交差を止め、面と年を言う', () => {
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(BOWTIE), 'a-2'));
    expect(found).toHaveLength(1);
    expect(found[0]!.breaks).toBe(RING_BREAK.SelfCross);
    expect(found[0]!.featureId).toBe(asFeatureId('f-face'));
    expect(editRejectionMessage(rejected(found))).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedMove(
        RING_BREAK_PHRASE_TEXT.selfCross,
        RING_HIERARCHY_GATE_STRINGS.where('面', '1200年'),
      ),
    );
  });

  it('重なりの解決の画面の文は、同じ壊れ方と面と年に続けて、選び方を変える手を言う。関門でない断りは変えない（B468）', () => {
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(BOWTIE), 'a-2'));
    expect(resolutionRejectionMessage(rejected(found))).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedInResolution(
        RING_BREAK_PHRASE_TEXT.selfCross,
        RING_HIERARCHY_GATE_STRINGS.where('面', '1200年'),
      ),
    );
    expect(resolutionRejectionMessage(rejected([{ kind: 'ほかの違反' }]))).toBe(rejected([]).message);
    expect(resolutionRejectionMessage(rejected(undefined))).toBe(rejected(undefined).message);
  });

  it('期間の試行で作った交差は、元の輪と頂点 id が同じでも持ち越しとはみなさない', () => {
    const moved = project(faceOf(BOWTIE), 'moved', 1000);
    const final = project(faceOf(BOWTIE), 'after', 1000);

    expect(ringShapeViolationsIntroduced(project(faceOf(BOWTIE)), final, moved)).toEqual([]);
    const violations = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), final, moved);
    expect(violations.map((v) => v.breaks)).toEqual([RING_BREAK.SelfCross]);
    expect(ringShapeViolationsIntroduced(project(faceOf(SQUARE)), final, project(faceOf(SQUARE), 'moved', 1000))).toEqual(violations);
  });

  it('新しくできた長さ 0 の辺を止める（自己交差より先に言う）', () => {
    const collapsed: readonly Pt[] = [
      [0, 0],
      [10, 0],
      [10, 0],
      [0, 10],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(collapsed), 'a-2'));
    expect(found).toHaveLength(1);
    expect(found[0]!.breaks).toBe(RING_BREAK.ZeroLengthEdge);
    expect(editRejectionMessage(rejected(found))).toContain(RING_BREAK_PHRASE_TEXT.zeroLengthEdge);
  });

  // 読み込んだ記録は経度 180 をそのまま持ち、動かした頂点の体は -180 に畳む（開発ガイド §5.107）。
  const ACROSS_SEAM: readonly Pt[] = [
    [180, 0],
    [-175, 5],
    [170, 10],
  ];

  it('隣り合う頂点が継ぎ目をはさむ同じ点（経度 180 と -180、目盛りで 180 になる経度と -180）なら、長さ 0 の辺として止める', () => {
    for (const lon of [180, 179.99999996]) {
      const before: readonly Pt[] = [[lon, 0], ACROSS_SEAM[1]!, ACROSS_SEAM[2]!];
      const onto: readonly Pt[] = [[lon, 0], [-180, 0], ACROSS_SEAM[2]!];
      const found = ringShapeViolationsIntroduced(project(faceOf(before)), project(faceOf(onto), 'a-2'));
      expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.ZeroLengthEdge]);
    }
  });

  it('継ぎ目の両側の別の点（緯度が違う・経度が 1 目盛り違う）は、長さ 0 の辺と言わない', () => {
    const before: readonly Pt[] = [ACROSS_SEAM[0]!, [-175, 1], [-175, 5], ACROSS_SEAM[2]!];
    const after: readonly Pt[] = [ACROSS_SEAM[0]!, [-180, 1], [-179.9999999, 1], ACROSS_SEAM[2]!];
    expect(ringShapeViolationsIntroduced(project(faceOf(before)), project(faceOf(after), 'a-2'))).toEqual([]);
  });

  it('形が変わらなければ、もとから交差していても止めない（名前の変更など）', () => {
    const renamed = faceOf(BOWTIE);
    const after = {
      ...renamed,
      feature: { ...renamed.feature, attributes: createBasicAttributes('改名', 0, 0) },
    };
    expect(ringShapeViolationsIntroduced(project(faceOf(BOWTIE)), project(after, 'a-2'))).toEqual([]);
  });

  it('もとから交差している輪の、交差の増えない移動は止めない', () => {
    const moved: readonly Pt[] = [
      [0, 0],
      [10, 10],
      [12, 1],
      [0, 10],
    ];
    expect(ringShapeViolationsIntroduced(project(faceOf(BOWTIE)), project(faceOf(moved), 'a-2'))).toEqual([]);
  });

  it('もとから交差している輪でも、交差が増えれば止める（§5.97 の 1 ビットの例外にしない）', () => {
    const flag: readonly Pt[] = [
      [0, 0],
      [4, 4],
      [8, 0],
      [12, 0],
      [12, 8],
      [8, 8],
      [4, 4.5],
      [0, 8],
      [2, 5],
      [-2, 3],
    ];
    const worse: readonly Pt[] = [
      [0, 0],
      [4, 4],
      [8, 0],
      [12, 0],
      [12, 8],
      [8, 8],
      [4, 3],
      [0, 8],
      [2, 5],
      [-2, 3],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(flag)), project(faceOf(worse), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.SelfCross]);
  });

  it('重なりの解決で輪の id が変わっても、もとからある交差では止めない。増えれば止める', () => {
    const rebuilt = faceOf(BOWTIE, 'r-new', 'n');
    expect(ringShapeViolationsIntroduced(project(faceOf(BOWTIE)), project(rebuilt, 'a-2'))).toEqual([]);
    const fromClean = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(rebuilt, 'a-2'));
    expect(fromClean.map((v) => v.breaks)).toEqual([RING_BREAK.SelfCross]);
  });

  it('経度 180 度の継ぎ目にかかる輪は、畳んだ座標のせいで交差と読まない。継ぎ目の向こうの本物の交差は止める', () => {
    const across: readonly Pt[] = [
      [170, 0],
      [-170, 0],
      [-170, 10],
      [170, 10],
    ];
    const moved: readonly Pt[] = [
      [170, 0],
      [-170, 0],
      [-169, 11],
      [170, 10],
    ];
    expect(ringShapeViolationsIntroduced(project(faceOf(across)), project(faceOf(moved), 'a-2'))).toEqual([]);
    const crossing: readonly Pt[] = [
      [170, 0],
      [-170, 10],
      [-170, 0],
      [170, 10],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(across)), project(faceOf(crossing), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.SelfCross]);
  });

  // B409 の残り: 目盛り（1e-7 度）の上で一直線に並ぶ輪郭は、倍精度の値ではわずかに外れるため
  // 自己交差として検出されず、確定処理を通っていた。(0,0)(0.1,0.3)(0.3,0.9) がその形である。
  const COLLINEAR_ON_GRID: readonly Pt[] = [
    [0, 0],
    [0.1, 0.3],
    [0.3, 0.9],
  ];

  it('B409: 頂点を消して目盛りの上で一直線の 3 点が残る形を、面積が無いとして止める', () => {
    const quad: readonly Pt[] = [...COLLINEAR_ON_GRID, [0.3, 0]];
    const found = ringShapeViolationsIntroduced(project(faceOf(quad)), project(faceOf(COLLINEAR_ON_GRID), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
    const tagged = tagRejectionOperation(rejected(found), EDIT_OPERATION.DeleteVertex, 1);
    expect(editRejectionMessage(tagged)).toContain(RING_BREAK_PHRASE_TEXT.noArea);
    expect(editRejectionMessage(tagged)).toContain('この頂点を削除すると');
  });

  it('B409: 三角形の頂点を目盛りの上で一直線の位置へ動かす形を、面積が無いとして止める', () => {
    const triangle: readonly Pt[] = [
      [0, 0],
      [0.3, 0.9],
      [0.3, 0],
    ];
    const moved: readonly Pt[] = [
      [0, 0],
      [0.3, 0.9],
      [0.2, 0.6],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(triangle)), project(faceOf(moved), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
    // 結びは交わりではなく面積の言い方にする（審査の低い指摘）。
    expect(editRejectionMessage(rejected(found))).toBe(
      RING_HIERARCHY_GATE_STRINGS.refusedMoveNoArea(
        RING_BREAK_PHRASE_TEXT.noArea,
        RING_HIERARCHY_GATE_STRINGS.where('面', '1200年'),
      ),
    );
  });

  it('B409: 目盛りの上で一直線の穴の輪を足す形を、面積が無いとして止める', () => {
    const faceWithHole = (hole: readonly Pt[] | undefined) => {
      const outer = ringVertices('o', SQUARE);
      const territory = createTerritoryRing(asRingId('r-o'), outer.map((v) => v.id));
      const holeVertices = hole === undefined ? [] : ringVertices('h', hole);
      const shape = createShape([
        territory,
        ...(hole === undefined
          ? []
          : [createHoleRing(asRingId('r-h'), holeVertices.map((v) => v.id), territory.id)]),
      ]);
      return {
        feature: createLeafFeature(asFeatureId('f-face'), createBasicAttributes('面', 0, 0), color, shape),
        vertices: [...outer, ...holeVertices],
      };
    };
    const hole: readonly Pt[] = [
      [2, 2],
      [2.1, 2.3],
      [2.3, 2.9],
    ];
    const found = ringShapeViolationsIntroduced(
      project(faceWithHole(undefined)),
      project(faceWithHole(hole), 'a-2'),
    );
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
  });

  it('B409: 倍精度でもちょうど一直線の組も、自己交差ではなく面積が無いと言う', () => {
    const exact: readonly Pt[] = [
      [0, 0],
      [1, 1],
      [2, 2],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(exact), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
  });

  it('B409: もとから一直線の輪は、関係の無い編集や直線の上での移動では止めない', () => {
    const renamed = faceOf(COLLINEAR_ON_GRID);
    const after = {
      ...renamed,
      feature: { ...renamed.feature, attributes: createBasicAttributes('改名', 0, 0) },
    };
    expect(ringShapeViolationsIntroduced(project(faceOf(COLLINEAR_ON_GRID)), project(after, 'a-2'))).toEqual([]);
    const slid: readonly Pt[] = [
      [0, 0],
      [0.2, 0.6],
      [0.3, 0.9],
    ];
    expect(
      ringShapeViolationsIntroduced(project(faceOf(COLLINEAR_ON_GRID)), project(faceOf(slid), 'a-2')),
    ).toEqual([]);
    // 輪の id が変わって組み直されても、もとから一直線なら止めない。きれいな輪からなら止める。
    const rebuilt = faceOf(COLLINEAR_ON_GRID, 'r-new', 'n');
    expect(ringShapeViolationsIntroduced(project(faceOf(COLLINEAR_ON_GRID)), project(rebuilt, 'a-2'))).toEqual([]);
    const fromClean = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(rebuilt, 'a-2'));
    expect(fromClean.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
  });

  it('B409: 目盛り 1 つ外れた細い輪は止めない', () => {
    const thin: readonly Pt[] = [
      [0, 0],
      [0.1, 0.3],
      [0.3, 0.9000001],
    ];
    expect(ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(thin), 'a-2'))).toEqual([]);
  });

  it('B409: 目盛りの外の点を含む輪は、目盛りへ丸めて一直線とは言わない。倍精度でちょうど一直線なら止める', () => {
    // 丸めれば (0.1, 0.3) に乗って一直線になるが、保存される値そのものは外れている。
    const offGrid: readonly Pt[] = [
      [0, 0],
      [0.1, 0.30000004],
      [0.3, 0.9],
    ];
    expect(ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(offGrid), 'a-2'))).toEqual([]);
    const exactOffGrid: readonly Pt[] = [
      [0, 0],
      [0.30000004, 0.60000008],
      [0.60000008, 1.20000016],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(exactOffGrid), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
  });

  it('B409: 日付変更線をまたいで目盛りの上で一直線になる輪も止める', () => {
    const across: readonly Pt[] = [
      [179.7, 0.1],
      [-180, 0.4],
      [-179.7, 0.7],
    ];
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(across), 'a-2'));
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
  });

  it('B409: 共有頂点を動かして隣の面が一直線になったら、その面の名前で止める', () => {
    const build = (shared: Pt, anchor: string): DomainProject => {
      const sharedVertex = createVertex(asVertexId('shared'), { lon: shared[0], lat: shared[1] });
      const aVertices = [
        createVertex(asVertexId('a-0'), { lon: 0, lat: 0 }),
        sharedVertex,
        createVertex(asVertexId('a-2'), { lon: 10, lat: 10 }),
        createVertex(asVertexId('a-3'), { lon: 0, lat: 10 }),
      ];
      const bVertices = [
        sharedVertex,
        createVertex(asVertexId('b-1'), { lon: 10.1, lat: 0.3 }),
        createVertex(asVertexId('b-2'), { lon: 10.3, lat: 0.9 }),
      ];
      const faceA = createLeafFeature(
        asFeatureId('f-a'),
        createBasicAttributes('甲', 0, 0),
        color,
        createShape([createTerritoryRing(asRingId('r-a'), aVertices.map((v) => v.id))]),
      );
      const faceB = createLeafFeature(
        asFeatureId('f-b'),
        createBasicAttributes('乙', 0, 0),
        color,
        createShape([createTerritoryRing(asRingId('r-b'), bVertices.map((v) => v.id))]),
      );
      const history = (feature: LeafFeature, vertices: Vertex[]) => ({
        featureId: feature.id,
        series: normalizeSeries(
          [
            createAnchorEntry(
              createAnchor(
                asAnchorId(`${anchor}-${String(feature.id)}`),
                createAnchorSnapshot([feature], createVertexStore(vertices)),
              ),
              timePointYear(1200),
            ),
          ],
          calendar,
        ),
      });
      return {
        histories: [history(faceA, aVertices), history(faceB, bVertices)],
        settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
        baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
        uiSettings: DEFAULT_UI_SETTINGS,
      };
    };
    // 乙は (10,0)(10.1,0.3)(10.3,0.9) で一直線になる。甲は四角形のまま。
    const found = ringShapeViolationsIntroduced(build([10, 0.1], 'a-1'), build([10, 0], 'a-2'));
    expect(found).toHaveLength(1);
    expect(found[0]!.featureId).toBe(asFeatureId('f-b'));
    expect(found[0]!.breaks).toBe(RING_BREAK.NoArea);
    expect(editRejectionMessage(rejected(found))).toContain('乙');
  });

  it('B409: 言う順番は長さ 0 の辺、一直線、自己交差の順。もとからある長さ 0 の辺は一直線の判定を隠さない', () => {
    const both: readonly Pt[] = [
      [0, 0],
      [1, 1],
      [1, 1],
      [2, 2],
    ];
    const foundBoth = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(both), 'a-2'));
    expect(foundBoth.map((v) => v.breaks)).toEqual([RING_BREAK.ZeroLengthEdge]);
    const priorZero: readonly Pt[] = [
      [0, 0],
      [0.1, 0.3],
      [0.1, 0.3],
      [0.3, 0],
    ];
    const becameCollinear: readonly Pt[] = [
      [0, 0],
      [0.1, 0.3],
      [0.1, 0.3],
      [0.3, 0.9],
    ];
    const found = ringShapeViolationsIntroduced(
      project(faceOf(priorZero)),
      project(faceOf(becameCollinear), 'a-2'),
    );
    expect(found.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
    // 一直線の上で折り返す形も、自己交差ではなく面積が無いと言う。
    const folded: readonly Pt[] = [
      [0, 0],
      [2, 2],
      [1, 1],
      [3, 3],
    ];
    const foundFolded = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(folded), 'a-2'));
    expect(foundFolded.map((v) => v.breaks)).toEqual([RING_BREAK.NoArea]);
  });

  it('B409: もとから一直線の輪を面積のある形へ直す編集は止めない', () => {
    const fixed: readonly Pt[] = [
      [0, 0],
      [0.1, 0.3],
      [0.3, 0],
    ];
    expect(
      ringShapeViolationsIntroduced(project(faceOf(COLLINEAR_ON_GRID)), project(faceOf(fixed), 'a-2')),
    ).toEqual([]);
  });

  it('B409: 組み直しで消えた一直線の輪と新しく生まれた一直線の輪は、自己交差と同じく合計で比べる', () => {
    // 既存の決まり（重なりの解決で輪が新しい id で組み直される形）: 消えた傷と生まれた傷は相殺する。
    const before = faceOf(COLLINEAR_ON_GRID, 'r-old', 'o');
    const after = faceOf(
      [
        [5, 5],
        [5.1, 5.3],
        [5.3, 5.9],
      ],
      'r-new',
      'n',
    );
    expect(ringShapeViolationsIntroduced(project(before), project(after, 'a-2'))).toEqual([]);
  });

  it('もとから交差のある輪が 2 つに分かれ、交差が新しい id の片に残っても止めない（B682）', () => {
    // 重なりの解決で分かれた片は、片方だけが元の輪の id を持つ。
    const clean = faceOf([[20, 0], [30, 0], [30, 10], [20, 10]], 'r-old', 'c');
    const crossed = faceOf(BOWTIE, 'r-new', 'n');
    const split = {
      feature: withLeafShape(clean.feature, createShape([...clean.feature.shape.rings, ...crossed.feature.shape.rings])),
      vertices: [...clean.vertices, ...crossed.vertices],
    };
    expect(ringShapeViolationsIntroduced(project(faceOf(BOWTIE, 'r-old')), project(split, 'a-2'))).toEqual([]);
    // 交差の無い輪が分かれて交差が生まれたなら止める。
    expect(ringShapeViolationsIntroduced(project(faceOf(SQUARE, 'r-old')), project(split, 'a-2'))).toHaveLength(1);
  });

  it('交差のある輪が、それより多くの頂点を持つ輪とつながって消えても止めない（B682）', () => {
    const joined = faceOf(BOWTIE, 'r-kept', 'j');
    const clean = faceOf([[20, 0], [30, 0], [30, 10], [20, 10]], 'r-kept', 'c');
    const crossed = faceOf(BOWTIE, 'r-gone', 'n');
    const before = {
      feature: withLeafShape(clean.feature, createShape([...clean.feature.shape.rings, ...crossed.feature.shape.rings])),
      vertices: [...clean.vertices, ...crossed.vertices],
    };
    expect(ringShapeViolationsIntroduced(project(before), project(joined, 'a-2'))).toEqual([]);
  });

  it('頂点の削除の文でも理由を言う', () => {
    const found = ringShapeViolationsIntroduced(project(faceOf(SQUARE)), project(faceOf(BOWTIE), 'a-2'));
    const tagged = tagRejectionOperation(rejected(found), EDIT_OPERATION.DeleteVertex, 1);
    expect(editRejectionMessage(tagged)).toContain(RING_BREAK_PHRASE_TEXT.selfCross);
    expect(editRejectionMessage(tagged)).toContain('この頂点を削除すると');
  });
});
