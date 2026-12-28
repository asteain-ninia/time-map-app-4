// 使い回す直轄領の新しい区間に入れる名前・色は、その区間の直前に効いていた直轄領の記録のもの。
//
// 直轄領を使い回すと（所有者の裁定 2026-11-03「直轄領を 1 つに保つ」）、作り替えた年の区間が既にある直轄領の
// 系列へ足される。その区間の名前・色を「系列で最初に見つけた記録」から取っていたので、直轄領を 2000 年に改名・
// 色の変更をしたあとで 2500 年から使い回す区間ができると、その区間が 1000 年の古い名前・色に戻った。
//
// 決まり: 保存した名前・色は後ろの記録へ引き継がれる（`carry-forward.ts`）。新しい区間も後ろの記録なので、
// 区間の始まりの直前に効いていた記録から取る。前に記録が無い区間（直轄領より前の年）は、直後の記録から取る。
//
// 使い回す経路は 3 つ（追加の確定の後始末と、所属変更の「後の年に末端へ戻る行き先」と、所属変更の「確定の年に
// 形を持つ末端の行き先」B219）。どれも同じ 1 本（`materializeDirectDomainOverTime`）なので、同じ入力から同じ名前・色に
// なる。読み込みの修復は使い回さない
// （毎回新しく作り、名前は元の面から作る）ので、ここには無い。

import { describe, expect, it } from 'vitest';

import { createAnchor } from '../anchor';
import { createAnchorEntry, resolveAt, type AnchorEntry } from '../anchor-series';
import { createBasicAttributes, createColorInfo, type ColorInfo } from '../attributes';
import { parentExisting } from '../affiliation/decision';
import { reusedDirectDomainName } from '../affiliation/preview';
import { buildAffiliationProposal } from '../affiliation/proposal';
import {
  createAggregateFeature,
  createLeafFeature,
  isDirectDomainLeaf,
  type Feature,
  type LeafFeature,
  withLeafShape,
} from '../feature';
import { createIdGeneratorState } from '../id-generator';
import { asAnchorId, asFeatureId, asRingId, asVertexId, type FeatureId } from '../ids';
import { checkConsistency, INCONSISTENCY, type DomainProject, type FeatureHistory } from '../persistence/index';
import {
  collectRawIds,
  effectiveStateAt,
  materializeDirectDomainOverTime,
} from '../promotion/materialize-over-time';
import { createShape, createTerritoryRing } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, type TimePoint } from '../time/time-point';
import { createVertex, createVertexStore, type Vertex } from '../vertex';

import { applyAffiliationProposal, toAffiliationEditProposal } from './apply-affiliation-proposal';
import { settleParentAfterAdd } from './settle-after-add';
import { DEFAULT_UI_SETTINGS } from '../persistence/fixtures';

const calendar = getCalendar('gregorian');
const AUTO = createColorInfo(true, '#111111', '#222222', '#333333');
const OLD_COLOR = createColorInfo(false, '#444444', '#555555', '#666666');
const NEW_COLOR = createColorInfo(false, '#aa0000', '#bb0000', '#cc0000');
const OLD_NAME = '王領';
const NEW_NAME = '皇帝領';
const Y = (y: number): TimePoint => timePointYear(y);
const P = asFeatureId('P');
const D = asFeatureId('D');
const X = asFeatureId('X');

interface Face {
  readonly feature: LeafFeature;
  readonly vertices: readonly Vertex[];
}

/** (west, south)-(east, north) の長方形の面。頂点 id は `<id>0`〜`<id>3`。 */
function rect(
  id: string,
  name: string,
  box: readonly [west: number, south: number, east: number, north: number],
  color: ColorInfo,
  optional: { parentId?: FeatureId; directDomain?: true; directDomainNamedByUser?: true; directDomainColorByUser?: true; kindLabel?: string } = {},
): Face {
  const [w, s, e, n] = box;
  const corners = [
    [w, s],
    [e, s],
    [e, n],
    [w, n],
  ] as const;
  const vertices = corners.map(([lon, lat], i) => createVertex(asVertexId(`${id.toLowerCase()}${String(i)}`), { lon, lat }));
  const feature = createLeafFeature(
    asFeatureId(id),
    createBasicAttributes(name, 1000, 1000),
    color,
    createShape([createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id))]),
    optional,
  );
  return { feature, vertices };
}

function entry(owner: string, features: readonly Feature[], vertices: readonly Vertex[], start: number, end: number | null) {
  return createAnchorEntry(
    createAnchor(asAnchorId(`a-${owner}-${String(start)}`), { features, vertices: createVertexStore(vertices) }),
    Y(start),
    end === null ? null : Y(end),
  );
}

function project(histories: readonly FeatureHistory[]): DomainProject {
  return {
    histories,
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

const aggregateP = () =>
  createAggregateFeature(P, createBasicAttributes('P', 1000, 1000), AUTO);
/** 形を持つ P: (0,0)-(40,40)。 */
const leafP = () => rect('P', 'P', [0, 0, 40, 40], AUTO);
/** 直轄領 D（P の南半分）。古い記録と、改名・色の変更・種別ラベルを付けた記録。 */
const oldD = () => rect('D', OLD_NAME, [0, 0, 40, 20], OLD_COLOR, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
const renamedD = () =>
  rect('D', NEW_NAME, [0, 0, 40, 20], NEW_COLOR, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true, kindLabel: '直轄' });
/** P の北半分の中に居る面 X: (20,25)-(30,35)。 */
const faceX = (parentId?: FeatureId) => rect('X', 'X', [20, 25, 30, 35], AUTO, parentId === undefined ? {} : { parentId });

/**
 * P は 1000〜2500 年に集約地物（下位領域は直轄領 D だけ）で、2500 年から形を持つ末端へ戻る。D は 1000 年の記録
 * （古い名前・色）と、2000 年に改名・色の変更をした記録を持ち、2500 年に終わる。
 */
function parentAndRenamedDirectDomain(): FeatureHistory[] {
  const p = leafP();
  return [
    {
      featureId: P,
      series: { entries: [entry('P', [aggregateP()], [], 1000, 2500), entry('P', [p.feature], p.vertices, 2500, null)] },
    },
    {
      featureId: D,
      series: {
        entries: [
          entry('D', [oldD().feature], oldD().vertices, 1000, 2000),
          entry('D', [renamedD().feature], renamedD().vertices, 2000, 2500),
        ],
      },
    },
  ];
}

const featureAtYear = (root: DomainProject, id: FeatureId, year: number): Feature | undefined =>
  effectiveStateAt(root, Y(year), calendar).features.find((f) => f.id === id);

/** その年の直轄領 D の、型から来る欄（名前・色・種別ラベル）。 */
function templateFieldsAt(root: DomainProject, year: number) {
  const d = featureAtYear(root, D, year);
  return d === undefined ? undefined : { name: d.attributes.name, color: d.color, kindLabel: d.kindLabel };
}

function directDomainIds(root: DomainProject): FeatureId[] {
  const out = new Set<FeatureId>();
  for (const h of root.histories) {
    for (const e of h.series.entries) {
      for (const f of e.anchor.snapshot.features) if (isDirectDomainLeaf(f)) out.add(f.id);
    }
  }
  return [...out];
}

const RENAMED = { name: NEW_NAME, color: NEW_COLOR, kindLabel: '直轄' };
const ORIGINAL = { name: OLD_NAME, color: OLD_COLOR, kindLabel: undefined };

/** 追加の確定の後始末: 3000 年に P の中へ X を描く。 */
function settleAfterAdd(): DomainProject {
  const x = faceX(P);
  const root = project([
    ...parentAndRenamedDirectDomain(),
    { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 3000, null)] } },
  ]);
  return settleParentAfterAdd(root, X, Y(3000), calendar);
}

/** 所属変更: 2000 年から最上位に居る X を、2200 年に P の下へ移す（P は 2500 年に末端へ戻る）。 */
function reparent(): DomainProject {
  const x = faceX();
  const root = project([
    ...parentAndRenamedDirectDomain(),
    { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 2000, null)] } },
  ]);
  const state = effectiveStateAt(root, Y(2200), calendar);
  const r = buildAffiliationProposal(state.features, X, parentExisting(P), {
    idState: createIdGeneratorState(),
    now: () => 7,
    vertexStore: state.store,
    reservedIds: collectRawIds(root),
  });
  if (r.status !== 'proposal') throw new Error(`提案が組めない: ${r.status}`);
  return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, Y(2200)), calendar);
}

describe('使い回す直轄領の新しい区間の名前・色', () => {
  it('追加の後始末: 2000 年に改名した直轄領を 3000 年から使い回すと、3000 年の区間は改名の後の名前・色', () => {
    const s = settleAfterAdd();
    expect(directDomainIds(s)).toEqual([D]);
    expect(featureAtYear(s, P, 3000)?.kind).toBe('aggregate');
    expect(templateFieldsAt(s, 3000)).toEqual(RENAMED);
    // 前からの記録はそのまま。
    expect(templateFieldsAt(s, 1500)).toEqual(ORIGINAL);
    expect(templateFieldsAt(s, 2200)).toEqual(RENAMED);
    expect(checkConsistency(s, calendar).inconsistencies).toEqual([]);
  });

  it('所属変更: 行き先が 2500 年に末端へ戻る年からの区間も、改名の後の名前・色', () => {
    const s = reparent();
    expect(directDomainIds(s)).toEqual([D]);
    expect(featureAtYear(s, P, 2500)?.kind).toBe('aggregate');
    expect(featureAtYear(s, X, 2500)?.parentId).toBe(P);
    expect(templateFieldsAt(s, 2500)).toEqual(RENAMED);
    expect(templateFieldsAt(s, 1500)).toEqual(ORIGINAL);
    expect(templateFieldsAt(s, 2200)).toEqual(RENAMED);
    expect(checkConsistency(s, calendar).inconsistencies).toEqual([]);
  });

  it('2 つの経路で、新しい区間の名前・色は同じ', () => {
    expect(templateFieldsAt(settleAfterAdd(), 3000)).toEqual(templateFieldsAt(reparent(), 3000));
  });

  it('直轄領より前の年にできる区間は、直後の記録の名前・色', () => {
    // P は 1000〜2000 年に子 X を持つ末端で、2000 年から集約地物（下位領域は X と直轄領 D）。D は 2000 年の記録
    // （古い名前）と、2200 年に改名した記録を持つ。
    const p = leafP();
    const x = faceX(P);
    const root = project([
      {
        featureId: P,
        series: { entries: [entry('P', [p.feature], p.vertices, 1000, 2000), entry('P', [aggregateP()], [], 2000, null)] },
      },
      { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 1000, null)] } },
      {
        featureId: D,
        series: {
          entries: [
            entry('D', [oldD().feature], oldD().vertices, 2000, 2200),
            entry('D', [renamedD().feature], renamedD().vertices, 2200, null),
          ],
        },
      },
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, { reuseExistingDirectDomain: true });
    expect(directDomainIds(s)).toEqual([D]);
    expect(featureAtYear(s, P, 1000)?.kind).toBe('aggregate');
    expect(templateFieldsAt(s, 1000)).toEqual(ORIGINAL);
    expect(templateFieldsAt(s, 2000)).toEqual(ORIGINAL);
    expect(templateFieldsAt(s, 2300)).toEqual(RENAMED);
  });

  it('前にも後ろにも記録がある区間（途切れの間）は、直前の記録の名前・色', () => {
    // D は［1000, 1500）に古い名前、［3000, 終わりなし］に改名した名前。P は 1500〜3000 年に子 X を持つ末端。
    const p = leafP();
    const x = faceX(P);
    const root = project([
      {
        featureId: P,
        series: {
          entries: [
            entry('P', [aggregateP()], [], 1000, 1500),
            entry('P', [p.feature], p.vertices, 1500, 3000),
            entry('P', [aggregateP()], [], 3000, null),
          ],
        },
      },
      { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 1500, 3000)] } },
      {
        featureId: D,
        series: {
          entries: [
            entry('D', [oldD().feature], oldD().vertices, 1000, 1500),
            entry('D', [renamedD().feature], renamedD().vertices, 3000, null),
          ],
        },
      },
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, { reuseExistingDirectDomain: true });
    expect(templateFieldsAt(s, 2000)).toEqual(ORIGINAL);
    expect(templateFieldsAt(s, 3500)).toEqual(RENAMED);
  });

  it('改名の錨と新しい区間が同じ年に始まるときは、その錨の名前・色', () => {
    // D は 1000 年に古い名前、2500 年に改名した名前。P は 2500 年から子 X を持つ末端（D の 2500 年の記録は作り直す）。
    const x = faceX(P);
    const [p] = parentAndRenamedDirectDomain();
    const root = project([
      p!,
      {
        featureId: D,
        series: {
          entries: [
            entry('D', [oldD().feature], oldD().vertices, 1000, 2500),
            entry('D', [renamedD().feature], renamedD().vertices, 2500, null),
          ],
        },
      },
      { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 2500, null)] } },
    ]);
    const s = materializeDirectDomainOverTime(root, P, calendar, { reuseExistingDirectDomain: true });
    expect(featureAtYear(s, P, 2500)?.kind).toBe('aggregate');
    expect(templateFieldsAt(s, 2400)).toEqual(ORIGINAL);
    expect(templateFieldsAt(s, 2500)).toEqual(RENAMED);
  });
});

// 追加の後始末では、作り替える前に、既にある直轄領から新しい面を削る。新しい面が直轄領を覆い尽くす年の
// 記録は無くなるため、その記録にだけあった改名と id が、作り替えのときに見落とされる形（GPT の審査）。
describe('追加の後始末で、新しい面が直轄領の改名の後の記録を覆い尽くす', () => {
  /**
   * 2000 年に P の南半分（D と同じ形）へ X を描く。D の 2000〜2500 年の記録は無くなり、2500 年から北半分に現れる。
   * `splits` なら、X は北へ帯を伸ばし、北半分を東西に分ける。
   */
  function settleCovering(splits = false): { readonly root: DomainProject; readonly settled: DomainProject } {
    const south = rect('X', 'X', [0, 0, 40, 20], AUTO, { parentId: P });
    const strip = [[25, 20], [25, 40], [15, 40], [15, 20]].map(([lon, lat], i) => createVertex(asVertexId(`strip${String(i)}`), { lon: lon!, lat: lat! }));
    const vertices = splits ? [...south.vertices.slice(0, 3), ...strip, south.vertices[3]!] : south.vertices;
    const x = {
      feature: withLeafShape(south.feature, createShape([createTerritoryRing(asRingId('r-X'), vertices.map((v) => v.id))])),
      vertices,
    };
    const [p] = parentAndRenamedDirectDomain();
    // 改名の後の記録の輪の id は、時刻 0 の採番が 1 つ目に出す形。
    const renamed = renamedD();
    const renamedFeature = createLeafFeature(
      D,
      renamed.feature.attributes,
      renamed.feature.color,
      createShape([createTerritoryRing(asRingId('r-0-0'), renamed.vertices.map((v) => v.id))]),
      { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true, kindLabel: '直轄' },
    );
    const root = project([
      p!,
      {
        featureId: D,
        series: {
          entries: [
            entry('D', [oldD().feature], oldD().vertices, 1000, 2000),
            entry('D', [renamedFeature], renamed.vertices, 2000, 2500),
          ],
        },
      },
      { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 2000, null)] } },
    ]);
    return { root, settled: settleParentAfterAdd(root, X, Y(2000), calendar) };
  }

  it('2500 年からの区間は、消えた記録の改名の後の名前・色', () => {
    const { settled } = settleCovering();
    expect(directDomainIds(settled)).toEqual([D]);
    expect(featureAtYear(settled, D, 2200)).toBeUndefined();
    expect(templateFieldsAt(settled, 1500)).toEqual(ORIGINAL);
    expect(templateFieldsAt(settled, 2500)).toEqual(RENAMED);
    expect(checkConsistency(settled, calendar).inconsistencies).toEqual([]);
  });

  it('2500 年からの区間に新しく振る輪の id は、同じ確定で消えた記録の id を使わない', () => {
    const { root, settled } = settleCovering(true);
    const d = featureAtYear(settled, D, 2500);
    expect(d?.kind).toBe('leaf');
    if (d?.kind !== 'leaf') return;
    // 東西の片の片方は元の面の輪の id を引き継ぎ、もう片方の新しい id は、編集の前のどの id とも違う。
    const before = collectRawIds(root);
    expect(d.shape.rings).toHaveLength(2);
    expect(d.shape.rings.map((r) => String(r.id)).filter((id) => before.has(id))).toEqual(['r-P']);
  });

  it('2500 年からの区間は、角を共有するだけで別の土地を囲む 1500 年の輪の id を引き継がない（B683）', () => {
    const { settled } = settleCovering();
    const ringsAtYear = (year: number): string[] => {
      const d = featureAtYear(settled, D, year);
      return d?.kind === 'leaf' ? d.shape.rings.map((r) => String(r.id)) : [];
    };
    expect(ringsAtYear(1500)).toEqual(['r-D']);
    expect(ringsAtYear(2500)).toEqual(['r-P']);
  });

  it('直轄領が 2 つあり、削った後に使い回す相手が変わっても、選んだ直轄領の消えた記録の改名を引く（GPT の審査）', () => {
    // 記録の並びで先の D1 は 2000〜2250 年だけ。D は 1000 年に古い名前、2250〜2500 年に改名した名前。2000 年に描く X
    // が D1 の全部と D の改名後の記録を覆い尽くすので、削った後に残る直轄領は D の 1000 年の記録だけ。
    const D1 = asFeatureId('D1');
    const x = rect('X', 'X', [0, 0, 40, 20], AUTO, { parentId: P });
    const p = leafP();
    const d1 = rect('D1', '別領', [0, 0, 40, 20], AUTO, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
    const root = project([
      {
        featureId: P,
        series: {
          entries: [
            entry('P', [aggregateP()], [], 1000, 2000),
            entry('P', [aggregateP()], [], 2000, 2250),
            entry('P', [aggregateP()], [], 2250, 2500),
            entry('P', [p.feature], p.vertices, 2500, null),
          ],
        },
      },
      { featureId: D1, series: { entries: [entry('D1', [d1.feature], d1.vertices, 2000, 2250)] } },
      {
        featureId: D,
        series: {
          entries: [
            entry('D', [oldD().feature], oldD().vertices, 1000, 2000),
            entry('D', [renamedD().feature], renamedD().vertices, 2250, 2500),
          ],
        },
      },
      { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 2000, null)] } },
    ]);
    const settled = settleParentAfterAdd(root, X, Y(2000), calendar);
    expect(directDomainIds(settled)).toEqual([D]);
    // D の改名の後の記録（2250〜2500 年）は、削られて無くなっている。
    expect(featureAtYear(settled, D, 2300)).toBeUndefined();
    expect(templateFieldsAt(settled, 1500)).toEqual(ORIGINAL);
    expect(templateFieldsAt(settled, 2500)).toEqual(RENAMED);
  });
});

// B219（所有者の答え 2026-11-22）: 所属変更の確定で、行き先が確定の年に形を持つ末端でも、行き先がほかの年に持っている
// 直轄領を使い回す（裁定「直轄領を 1 つに保つ」2026-11-03）。所属変更の画面で付けた名前は、その年からの改名。
describe('所属変更: 行き先が確定の年に形を持つ末端（B219）', () => {
  /**
   * 3000 年に最上位の X（3000 年に P の北半分の中に描いた面）を P の下へ移す。P は 1000〜2500 年に集約地物
   * （直轄領 D）、2500 年から形を持つ末端。
   */
  function reparentAt3000(
    override?: string,
    histories: readonly FeatureHistory[] = parentAndRenamedDirectDomain(),
    xEntries: readonly AnchorEntry[] = [entry('X', [faceX().feature], faceX().vertices, 3000, null)],
  ): { readonly root: DomainProject; readonly after: DomainProject } {
    const root = project([...histories, { featureId: X, series: { entries: xEntries } }]);
    const state = effectiveStateAt(root, Y(3000), calendar);
    const r = buildAffiliationProposal(state.features, X, parentExisting(P), {
      idState: createIdGeneratorState(),
      now: () => 7,
      vertexStore: state.store,
      reservedIds: collectRawIds(root),
      ...(override === undefined ? {} : { directDomainNameOverride: override }),
    });
    if (r.status !== 'proposal') throw new Error(`提案が組めない: ${r.status}`);
    return { root, after: applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, Y(3000)), calendar) };
  }

  it('名前を付けなければ、D を使い回し、名前・色は D の直前の記録のまま', () => {
    const { after } = reparentAt3000();
    expect(directDomainIds(after)).toEqual([D]);
    expect(featureAtYear(after, P, 3000)?.kind).toBe('aggregate');
    expect(featureAtYear(after, X, 3000)?.parentId).toBe(P);
    expect(templateFieldsAt(after, 3000)).toEqual(RENAMED);
    expect(templateFieldsAt(after, 1500)).toEqual(ORIGINAL);
    expect(templateFieldsAt(after, 2200)).toEqual(RENAMED);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('名前を付けると、D を使い回し、確定の年から D をその名前に改名する（色・種別ラベルは D のまま）', () => {
    const { after } = reparentAt3000('新王領');
    expect(directDomainIds(after)).toEqual([D]);
    expect(templateFieldsAt(after, 3000)).toEqual({ ...RENAMED, name: '新王領' });
    // 前の年の名前はそのまま。
    expect(templateFieldsAt(after, 2200)).toEqual(RENAMED);
    expect(templateFieldsAt(after, 1500)).toEqual(ORIGINAL);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('D の直前の名前と同じ名前を付けても、改名の錨を足さない（付けなかったときと同じ記録）', () => {
    expect(reparentAt3000(NEW_NAME).after).toEqual(reparentAt3000().after);
  });

  it('同じ確定が後の年に作る D の区間（移した地物の形が変わる年）も、付けた名前になる', () => {
    // X は 3500 年に P の北半分の中で広がる。D は 3500 年で割れる。
    const wide = rect('X', 'X', [10, 22, 35, 38], AUTO);
    const { after } = reparentAt3000('新王領', parentAndRenamedDirectDomain(), [
      entry('X', [faceX().feature], faceX().vertices, 3000, 3500),
      entry('X', [wide.feature], wide.vertices, 3500, null),
    ]);
    expect(directDomainIds(after)).toEqual([D]);
    const dStarts = after.histories.find((h) => h.featureId === D)?.series.entries.map((e) => e.start.year);
    expect(dStarts).toContain(3500);
    expect(featureAtYear(after, D, 3200)?.attributes.name).toBe('新王領');
    expect(featureAtYear(after, D, 3600)?.attributes.name).toBe('新王領');
    expect(featureAtYear(after, X, 3600)?.parentId).toBe(P);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('板が空欄のときに見せる名前（reusedDirectDomainName）は、確定がその年に入れる名前と同じ', () => {
    const { root, after } = reparentAt3000();
    expect(reusedDirectDomainName(root.histories, P, [X], Y(3000), calendar)).toBe(
      featureAtYear(after, D, 3000)?.attributes.name,
    );
    // 移す地物が使い回す直轄領そのものなら、使い回さない（確定と同じ）。
    expect(reusedDirectDomainName(root.histories, P, [D], Y(3000), calendar)).toBeUndefined();
    const p = leafP();
    expect(
      reusedDirectDomainName(
        [{ featureId: P, series: { entries: [entry('P', [p.feature], p.vertices, 1000, null)] } }],
        P,
        [X],
        Y(3000),
        calendar,
      ),
    ).toBeUndefined();
  });

  it('行き先が一度も直轄領を持ったことが無ければ、今までどおり付けた名前で新しく作る', () => {
    const p = leafP();
    const { after } = reparentAt3000('新王領', [
      { featureId: P, series: { entries: [entry('P', [p.feature], p.vertices, 1000, null)] } },
    ]);
    const ids = directDomainIds(after);
    expect(ids).toHaveLength(1);
    expect(ids[0]).not.toBe(D);
    expect(featureAtYear(after, ids[0]!, 3000)?.attributes.name).toBe('新王領');
    expect(featureAtYear(after, P, 3000)?.kind).toBe('aggregate');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  it('直轄領が 2 つある記録では、追加の後始末と同じ直轄領を使い回す', () => {
    // 記録の並びで先の D1 は 500〜1000 年、D は 1000〜2500 年。P は 2500 年から形を持つ末端。
    const D1 = asFeatureId('D1');
    const d1 = rect('D1', '別領', [0, 0, 40, 20], AUTO, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
    const [pHistory, dHistory] = parentAndRenamedDirectDomain();
    const withTwo: FeatureHistory[] = [
      {
        featureId: P,
        series: { entries: [entry('P', [aggregateP()], [], 500, 1000), ...pHistory!.series.entries] },
      },
      { featureId: D1, series: { entries: [entry('D1', [d1.feature], d1.vertices, 500, 1000)] } },
      dHistory!,
    ];
    const { after } = reparentAt3000(undefined, withTwo);
    const x = faceX(P);
    const settled = settleParentAfterAdd(
      project([...withTwo, { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 3000, null)] } }]),
      X,
      Y(3000),
      calendar,
    );
    const reusedBy = (root: DomainProject) => featureAtYear(root, P, 3000)?.kind === 'aggregate'
      ? effectiveStateAt(root, Y(3000), calendar).features.find((f) => isDirectDomainLeaf(f) && f.parentId === P)?.id
      : undefined;
    expect(reusedBy(after)).toBe(D1);
    expect(reusedBy(after)).toBe(reusedBy(settled));
    expect(directDomainIds(after).sort()).toEqual([D, D1].sort());
  });
});

// B219 の審査（2 回目）で出た形。使い回す直轄領の選び方と、所属変更の画面で付けた名前の届け先。
describe('使い回す直轄領の選び方と、付けた名前の届け先（B219 の審査）', () => {
  const Q = asFeatureId('Q');
  const aggregateQ = () =>
    createAggregateFeature(Q, createBasicAttributes('Q', 1000, 1000), AUTO);

  /** 3000 年に最上位の X を P の下へ移す（名前を付けるなら `override`）。 */
  function reparentXAt3000(histories: readonly FeatureHistory[], override?: string): DomainProject {
    const root = project(histories);
    // 編集前の記録は、移す X が P と重なっていること（これから P の下へ入れる）のほかは整っている。D の記録を Q
    // の歴史の錨の中にも書いたデータ（下の「後の年にほかの地物の錨の中に居る」）の置き場の検出（B58）は数えない。
    expect(
      checkConsistency(root, calendar).inconsistencies.filter(
        (c) => c.featureIds.join() !== [P, X].join() && c.kind !== INCONSISTENCY.RecordOutsideOwnSeries,
      ),
    ).toEqual([]);
    const state = effectiveStateAt(root, Y(3000), calendar);
    const r = buildAffiliationProposal(state.features, X, parentExisting(P), {
      idState: createIdGeneratorState(),
      now: () => 7,
      vertexStore: state.store,
      reservedIds: collectRawIds(root),
      ...(override === undefined ? {} : { directDomainNameOverride: override }),
    });
    if (r.status !== 'proposal') throw new Error(`提案が組めない: ${r.status}`);
    return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, Y(3000)), calendar);
  }

  /** 3000 年に P の下へ X を描いた（`histories` の X を P の子にした）あとの追加の後始末。 */
  const settleXAt3000 = (histories: readonly FeatureHistory[]): DomainProject =>
    settleParentAfterAdd(project(histories), X, Y(3000), calendar);

  /** その年に `id` を載せている系列の数（同じ id の記録が 2 つの系列にあれば 2）。 */
  const recordsAt = (root: DomainProject, id: FeatureId, year: number): number =>
    root.histories.filter((h) => {
      const r = resolveAt(h.series, Y(year), calendar);
      return r.kind === 'present' && r.entry.anchor.snapshot.features.some((f) => f.id === id);
    }).length;

  /** P の直轄領のうち、その年に居るもの。 */
  const directDomainOfPAt = (root: DomainProject, year: number) =>
    effectiveStateAt(root, Y(year), calendar).features.find((f) => isDirectDomainLeaf(f) && f.parentId === P);

  // 審査の指摘 1: D は 1000〜2500 年に P の直轄領、3500 年からは Q の子（どちらも D 自身の歴史の錨。直す前は、
  // 3500 年からの記録が Q の歴史の錨の中に書かれた形で見つかった）。
  describe('使い回す候補が、後の年にほかの上位領域の下に居る', () => {
    const othersThanPlacement = (root: DomainProject) => checkConsistency(root, calendar).inconsistencies;
    function histories(xParent?: FeatureId, xStart = 3000): FeatureHistory[] {
      const [p, d] = parentAndRenamedDirectDomain();
      const movedD = rect('D', '移った領', [50, 0, 90, 20], AUTO, { parentId: Q });
      const x = faceX(xParent);
      return [
        p!,
        { featureId: D, series: { entries: [...d!.series.entries, entry('D', [movedD.feature], movedD.vertices, 3500, null)] } },
        { featureId: Q, series: { entries: [entry('Q', [aggregateQ()], [], 3500, null)] } },
        { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, xStart, null)] } },
      ];
    }

    it('所属変更は D を使い回さず、D の 3500 年からの記録（Q の子）はそのまま', () => {
      const after = reparentXAt3000(histories());
      expect(recordsAt(after, D, 3600)).toBe(1);
      expect(featureAtYear(after, D, 3600)?.parentId).toBe(Q);
      expect(directDomainOfPAt(after, 3000)?.id).not.toBe(D);
      expect(othersThanPlacement(after)).toEqual([]);
    });

    it('追加の後始末も D を使い回さない', () => {
      const after = settleXAt3000(histories(P));
      expect(recordsAt(after, D, 3600)).toBe(1);
      expect(featureAtYear(after, D, 3600)?.parentId).toBe(Q);
      expect(directDomainOfPAt(after, 3000)?.id).not.toBe(D);
      expect(othersThanPlacement(after)).toEqual([]);
    });

    it('所属変更のダイアログの予告も使い回さない（確定と同じ）', () => {
      expect(reusedDirectDomainName(histories(), P, [X], Y(3000), calendar)).toBeUndefined();
    });

    it('所属変更の「後の年に末端へ戻る行き先」も D を使い回さない', () => {
      // 2200 年（P は集約地物）に X を P の下へ移す。P は 2500 年に形を持つ末端へ戻る。
      const root = project(histories(undefined, 2000));
      const state = effectiveStateAt(root, Y(2200), calendar);
      const r = buildAffiliationProposal(state.features, X, parentExisting(P), {
        idState: createIdGeneratorState(),
        now: () => 7,
        vertexStore: state.store,
        reservedIds: collectRawIds(root),
      });
      if (r.status !== 'proposal') throw new Error(`提案が組めない: ${r.status}`);
      const after = applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, Y(2200)), calendar);
      expect(featureAtYear(after, P, 2600)?.kind).toBe('aggregate');
      expect(recordsAt(after, D, 3600)).toBe(1);
      expect(featureAtYear(after, D, 3600)?.parentId).toBe(Q);
      expect(directDomainOfPAt(after, 2600)?.id).not.toBe(D);
      expect(othersThanPlacement(after)).toEqual([]);
    });
  });

  // 審査の指摘 2: 3000 年は X が P を覆い尽くして直轄領が要らず、3500 年に X が縮んで残りができる。
  describe('確定の年に分け残しが無く、後の年にできる', () => {
    const coverX = () => rect('X', 'X', [-5, -5, 45, 45], AUTO);
    const xHistory = (): FeatureHistory => ({
      featureId: X,
      series: {
        entries: [
          entry('X', [coverX().feature], coverX().vertices, 3000, 3500),
          entry('X', [faceX().feature], faceX().vertices, 3500, null),
        ],
      },
    });

    it('ほかの年の直轄領を使い回すとき、付けた名前が 3500 年の D に届く', () => {
      const after = reparentXAt3000([...parentAndRenamedDirectDomain(), xHistory()], '新王領');
      expect(directDomainIds(after)).toEqual([D]);
      expect(featureAtYear(after, D, 3200)).toBeUndefined();
      expect(featureAtYear(after, D, 3600)?.attributes.name).toBe('新王領');
      // 前の年の名前はそのまま。
      expect(templateFieldsAt(after, 2200)).toEqual(RENAMED);
      expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    });

    it('名前を付けなければ、3500 年の D は直前の記録の名前', () => {
      const after = reparentXAt3000([...parentAndRenamedDirectDomain(), xHistory()]);
      expect(featureAtYear(after, D, 3600)?.attributes.name).toBe(NEW_NAME);
    });

    it('行き先が直轄領を持ったことが無くても、付けた名前が 3500 年に新しくできる直轄領に届く', () => {
      const p = leafP();
      const after = reparentXAt3000(
        [{ featureId: P, series: { entries: [entry('P', [p.feature], p.vertices, 1000, null)] } }, xHistory()],
        '新王領',
      );
      expect(directDomainOfPAt(after, 3200)).toBeUndefined();
      expect(directDomainOfPAt(after, 3600)?.attributes.name).toBe('新王領');
      expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    });
  });

  // 審査の指摘 4: 記録の並びで先の D1 は P の直轄領だったあと Q の子へ移る（使い回せない）。次の D2 はどの年も
  // P の直轄領のまま。
  describe('記録の並びで先の候補が使い回せない', () => {
    const D1 = asFeatureId('D1');
    const D2 = asFeatureId('D2');
    function histories(xParent?: FeatureId): FeatureHistory[] {
      const p = leafP();
      const d1 = rect('D1', '別領', [0, 0, 40, 20], AUTO, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
      const movedD1 = rect('D1', '別領', [50, 0, 90, 20], AUTO, { parentId: Q });
      const d2 = rect('D2', OLD_NAME, [0, 0, 40, 20], OLD_COLOR, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
      const x = faceX(xParent);
      return [
        {
          featureId: P,
          series: {
            entries: [
              entry('P', [aggregateP()], [], 500, 1000),
              entry('P', [aggregateP()], [], 1000, 2500),
              entry('P', [p.feature], p.vertices, 2500, null),
            ],
          },
        },
        {
          featureId: D1,
          series: {
            entries: [
              entry('D1', [d1.feature], d1.vertices, 500, 1000),
              entry('D1', [movedD1.feature], movedD1.vertices, 1000, 2000),
            ],
          },
        },
        { featureId: Q, series: { entries: [entry('Q', [aggregateQ()], [], 1000, 2000)] } },
        { featureId: D2, series: { entries: [entry('D2', [d2.feature], d2.vertices, 1000, 2500)] } },
        { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 3000, null)] } },
      ];
    }

    it('所属変更は、使い回せる次の D2 を使い回す', () => {
      const after = reparentXAt3000(histories());
      expect(directDomainOfPAt(after, 3000)?.id).toBe(D2);
      expect(directDomainIds(after).sort()).toEqual([D1, D2].sort());
      expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    });

    it('追加の後始末も D2 を使い回す', () => {
      const after = settleXAt3000(histories(P));
      expect(directDomainOfPAt(after, 3000)?.id).toBe(D2);
      expect(directDomainIds(after).sort()).toEqual([D1, D2].sort());
      expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
    });

    it('所属変更のダイアログの予告も D2 の名前（確定と同じ）', () => {
      expect(reusedDirectDomainName(histories(), P, [X], Y(3000), calendar)).toBe(OLD_NAME);
    });
  });

  // B219 の審査（3 回目）の指摘 1: 付けた名前は、この確定で新しく書いた直轄領の区間にだけ適用される。
  // 編集前からあるより新しい年の歴史の錨（ここでは 3400 年に改名した「東王領」）は書き換えない。
  it('確定の年に分け残しが無いとき、付けた名前は後の年の既にある錨の名前を書き換えない', () => {
    // P は 1000〜2500 年と 3400〜3600 年に集約地物（直轄領 D）、その間と 3600 年から形を持つ末端。D は 3400 年から
    // 「東王領」。X は 3000〜3400 年に P を覆い尽くし、3400 年から P の北半分の中へ縮む。
    const p = leafP();
    const east = rect('D', '東王領', [0, 0, 40, 20], OLD_COLOR, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
    const cover = rect('X', 'X', [-5, -5, 45, 45], AUTO);
    const after = reparentXAt3000(
      [
        {
          featureId: P,
          series: {
            entries: [
              entry('P', [aggregateP()], [], 1000, 2500),
              entry('P', [p.feature], p.vertices, 2500, 3400),
              entry('P', [aggregateP()], [], 3400, 3600),
              entry('P', [p.feature], p.vertices, 3600, null),
            ],
          },
        },
        {
          featureId: D,
          series: {
            entries: [
              entry('D', [oldD().feature], oldD().vertices, 1000, 2500),
              entry('D', [east.feature], east.vertices, 3400, 3600),
            ],
          },
        },
        {
          featureId: X,
          series: {
            entries: [
              entry('X', [cover.feature], cover.vertices, 3000, 3400),
              entry('X', [faceX().feature], faceX().vertices, 3400, null),
            ],
          },
        },
      ],
      '新王領',
    );
    expect(directDomainIds(after)).toEqual([D]);
    expect(featureAtYear(after, D, 3500)?.attributes.name).toBe('東王領');
    expect(featureAtYear(after, D, 3700)?.attributes.name).toBe('新王領');
    expect(featureAtYear(after, D, 2000)?.attributes.name).toBe(OLD_NAME);
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  // 指摘 2: 新しく作る直轄領に付けた名前は、新しく書いた区間全部に付く。作り替えで区間ごとに作られる
  // 既定名称（親の名前から作る）の違いを、記録した改名と見なさない。
  it('新しく作る直轄領に付けた名前は、親が後の年に改名しても、新しく書いた区間全部に付く', () => {
    const p = leafP();
    const renamedP = createLeafFeature(P, createBasicAttributes('新P', 1000, 1000), AUTO, p.feature.shape);
    const cover = rect('X', 'X', [-5, -5, 45, 45], AUTO);
    const after = reparentXAt3000(
      [
        {
          featureId: P,
          series: {
            entries: [entry('P', [p.feature], p.vertices, 1000, 4000), entry('P', [renamedP], p.vertices, 4000, null)],
          },
        },
        {
          featureId: X,
          series: {
            entries: [
              entry('X', [cover.feature], cover.vertices, 3000, 3500),
              entry('X', [faceX().feature], faceX().vertices, 3500, null),
            ],
          },
        },
      ],
      '本領',
    );
    expect(directDomainOfPAt(after, 3600)?.attributes.name).toBe('本領');
    expect(directDomainOfPAt(after, 4100)?.attributes.name).toBe('本領');
    expect(checkConsistency(after, calendar).inconsistencies).toEqual([]);
  });

  // 指摘 3: 使い回す直轄領が作り替えの範囲の中で名前・色を変えていたら（読み込みで「そのまま残す」を選んだ、子を
  // 持つ末端の下の直轄領）、作り直しても、その年からの名前・色を残す。
  describe('使い回す直轄領が、作り替えの範囲の中の年に名前・色を変えている', () => {
    const D1 = asFeatureId('D1');
    const D2 = asFeatureId('D2');
    /** P は 1000 年から形を持つ末端。3000 年から直轄領 D2 を子に持ち、D2 は 3500 年に名前と手で選んだ色を変える。 */
    function histories(withD1: boolean, xParent?: FeatureId): FeatureHistory[] {
      const p = leafP();
      const d1 = rect('D1', '別領', [0, 0, 40, 20], AUTO, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
      const movedD1 = rect('D1', '別領', [50, 0, 90, 20], AUTO, { parentId: Q });
      const d2 = rect('D2', OLD_NAME, [0, 0, 40, 20], OLD_COLOR, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
      const d2Renamed = rect('D2', NEW_NAME, [0, 0, 40, 20], NEW_COLOR, { parentId: P, directDomain: true, directDomainNamedByUser: true, directDomainColorByUser: true });
      const x = faceX(xParent);
      const pEntries = withD1
        ? [entry('P', [aggregateP()], [], 500, 1000), entry('P', [p.feature], p.vertices, 1000, null)]
        : [entry('P', [p.feature], p.vertices, 1000, null)];
      return [
        { featureId: P, series: { entries: pEntries } },
        ...(withD1
          ? [
              {
                featureId: D1,
                series: {
                  entries: [
                    entry('D1', [d1.feature], d1.vertices, 500, 1000),
                    entry('D1', [movedD1.feature], movedD1.vertices, 1000, 2000),
                  ],
                },
              },
              { featureId: Q, series: { entries: [entry('Q', [aggregateQ()], [], 1000, 2000)] } },
            ]
          : []),
        {
          featureId: D2,
          series: {
            entries: [
              entry('D2', [d2.feature], d2.vertices, 3000, 3500),
              entry('D2', [d2Renamed.feature], d2Renamed.vertices, 3500, null),
            ],
          },
        },
        { featureId: X, series: { entries: [entry('X', [x.feature], x.vertices, 3000, null)] } },
      ];
    }
    const fieldsOfD2At = (root: DomainProject, year: number) => {
      const d = featureAtYear(root, D2, year);
      return d === undefined ? undefined : { name: d.attributes.name, color: d.color };
    };

    it.each([
      ['先に使い回せない D1 がある', true],
      ['D2 だけ', false],
    ])('追加の後始末（%s）', (_label, withD1) => {
      const after = settleXAt3000(histories(withD1, P));
      expect(directDomainOfPAt(after, 3000)?.id).toBe(D2);
      expect(fieldsOfD2At(after, 3200)).toEqual({ name: OLD_NAME, color: OLD_COLOR });
      expect(fieldsOfD2At(after, 3600)).toEqual({ name: NEW_NAME, color: NEW_COLOR });
    });

    /** 3000 年に最上位の X を P の下へ移す（P は子 D2 を持つ末端のまま記録されている）。 */
    function reparentOverKept(override?: string): DomainProject {
      const root = project(histories(true));
      const state = effectiveStateAt(root, Y(3000), calendar);
      const r = buildAffiliationProposal(state.features, X, parentExisting(P), {
        idState: createIdGeneratorState(),
        now: () => 7,
        vertexStore: state.store,
        reservedIds: collectRawIds(root),
        ...(override === undefined ? {} : { directDomainNameOverride: override }),
      });
      if (r.status !== 'proposal') throw new Error(`提案が組めない: ${r.status}`);
      return applyAffiliationProposal(root, toAffiliationEditProposal(r.proposal, Y(3000)), calendar);
    }

    it('所属変更（同じ作り替えを通る）', () => {
      const after = reparentOverKept();
      expect(directDomainOfPAt(after, 3000)?.id).toBe(D2);
      expect(fieldsOfD2At(after, 3200)).toEqual({ name: OLD_NAME, color: OLD_COLOR });
      expect(fieldsOfD2At(after, 3600)).toEqual({ name: NEW_NAME, color: NEW_COLOR });
    });

    it('所属変更で名前を付けても、D2 が後の年に記録していた改名から後はその名前（色も残る）', () => {
      const after = reparentOverKept('新王領');
      expect(fieldsOfD2At(after, 3200)).toEqual({ name: '新王領', color: OLD_COLOR });
      expect(fieldsOfD2At(after, 3600)).toEqual({ name: NEW_NAME, color: NEW_COLOR });
    });
  });
});
