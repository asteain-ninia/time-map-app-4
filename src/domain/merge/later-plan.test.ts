// 合体より新しい年の計画（later-anchors / later-events / result-direct-domain）を、記録を直接組んで
// 確かめる。画面を通す検査では確認できない境界ケース（主体の終わりの表現、手本の直轄領の選び方、
// 作り直さずに移る場合など）を固定する。
import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo, withName } from '../attributes';
import { createCoordinate } from '../coordinate';
import { aggregate, history } from '../deletion/fixtures';
import { createLeafFeature, type Feature, type LeafFeature } from '../feature';
import { asFeatureId, asRingId, asVertexId } from '../ids';
import { CAL } from '../persistence/fixtures';
import type { FeatureHistory } from '../persistence/serialize';
import { createShape, createTerritoryRing } from '../ring';
import { timePointYear } from '../time/time-point';
import { createVertex, type Vertex } from '../vertex';

import { fid, makeIdPorts } from './fixtures';
import { movesWithParent, planMergeLater } from './later-anchors';
import { planMergeLaterEvents } from './later-events';
import { planMergeDirectDomain, previewMergeDirectDomain } from './result-direct-domain';

const COLOR = createColorInfo(true, '#111111', '#222222', '#333333');
const y = timePointYear;

interface LeafOpts {
  parent?: string;
  direct?: boolean;
  namedByUser?: boolean;
  name?: string;
}

function rect(
  id: string,
  x0: number,
  y0: number,
  x1: number,
  y1: number,
  o: LeafOpts = {},
): { feature: LeafFeature; vertices: Vertex[] } {
  const pts: [number, number][] = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]];
  const vertices = pts.map(([x, yy]) => createVertex(asVertexId(`v-${x}-${yy}`), createCoordinate(x, yy)));
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  const attrs = o.name === undefined
    ? createBasicAttributes(id, 0, 1)
    : withName(createBasicAttributes(id, 0, 1), o.name);
  const feature = createLeafFeature(asFeatureId(id), attrs, COLOR, createShape([ring]), {
    ...(o.parent === undefined ? {} : { parentId: asFeatureId(o.parent) }),
    ...(o.direct === true ? { directDomain: true as const } : {}),
    ...(o.namedByUser === true ? { directDomainNamedByUser: true as const } : {}),
  });
  return { feature, vertices };
}

function poly(
  id: string,
  pts: readonly (readonly [number, number])[],
  o: LeafOpts = {},
): { feature: LeafFeature; vertices: Vertex[] } {
  const vertices = pts.map(([x, yy]) => createVertex(asVertexId(`v-${x}-${yy}`), createCoordinate(x, yy)));
  const ring = createTerritoryRing(asRingId(`r-${id}`), vertices.map((v) => v.id));
  const feature = createLeafFeature(asFeatureId(id), createBasicAttributes(id, 0, 1), COLOR, createShape([ring]), {
    ...(o.parent === undefined ? {} : { parentId: asFeatureId(o.parent) }),
    ...(o.direct === true ? { directDomain: true as const } : {}),
  });
  return { feature, vertices };
}

type Drawn = { feature: Feature; vertices: Vertex[] };
type Rec = readonly [number, Drawn | readonly Drawn[] | null];
function hist(id: string, recs: readonly Rec[]): FeatureHistory {
  return history(id, recs.map(([year, drawn]) => {
    const list = drawn === null ? [] : Array.isArray(drawn) ? drawn : [drawn];
    return {
      year,
      features: list.map((d) => d.feature),
      vertices: list.flatMap((d) => d.vertices),
    };
  }));
}
const aggRec = (id: string, parent?: string): Drawn => ({ feature: aggregate(id, parent), vertices: [] });

/** 国 id（直轄領と州 1 つずつ）。endYear があれば直轄領と州がその年に居なくなる。 */
function country(id: string, x: number, endYear?: number): FeatureHistory[] {
  const state = `S${id.toLowerCase()}`;
  return [
    hist(id, [[0, aggRec(id)]]),
    hist(`${id}d`, endYear === undefined
      ? [[0, rect(`${id}d`, x, 0, x + 10, 10, { parent: id, direct: true })]]
      : [[0, rect(`${id}d`, x, 0, x + 10, 10, { parent: id, direct: true })], [endYear, null]]),
    hist(state, endYear === undefined
      ? [[0, rect(state, x, 10, x + 10, 20, { parent: id })]]
      : [[0, rect(state, x, 10, x + 10, 20, { parent: id })], [endYear, null]]),
  ];
}

function eventsOf(histories: readonly FeatureHistory[], targets: string[], ending: string[], at = 100) {
  const r = planMergeLaterEvents(histories, targets.map(fid), ending.map(fid), y(at), CAL);
  if (r.kind !== 'ok') throw new Error(`refused at ${r.at.year}`);
  return {
    events: r.events.map((e) => ({
      at: e.at.year,
      changed: e.changed.map((c) => `${c.featureId}${c.asLeaf ? '~' : ''}`),
      ended: e.ended.map(String),
    })),
    end: r.end?.year ?? null,
    returns: r.returns.map((t) => ({ id: String(t.featureId), at: t.at.year })),
  };
}

describe('planMergeLaterEvents: 主体の終わりと結果地物の終わり', () => {
  it('主体の直轄領と州が終わる年は、その主体の終わりとして言う', () => {
    const histories = [...country('A', 0, 300), ...country('B', 20)];
    expect(eventsOf(histories, ['A', 'B'], ['A', 'B'])).toEqual({
      events: [{ at: 300, changed: [], ended: ['A'] }],
      end: null,
      returns: [],
    });
  });

  it('主体が別々の年に終われば、遅い年が結果地物の終わりで、その年の終わりは言わない', () => {
    const histories = [...country('A', 0, 300), ...country('B', 20, 400)];
    expect(eventsOf(histories, ['A', 'B'], ['A', 'B'])).toEqual({
      events: [{ at: 300, changed: [], ended: ['A'] }],
      end: 400,
      returns: [],
    });
  });

  it('州がほかの主体の下へ移って主体が居なくなる年は、土地が外れないので終わりと言わない', () => {
    // A は直轄領を持たず州 Sa だけ。Sa は 300 年に B の下へ移る。同じ年に B の直轄領の形が変わる。
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })], [300, rect('Sa', 0, 10, 10, 20, { parent: 'B' })]]),
      hist('Bd', [
        [0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })],
        [300, rect('Bd', 20, 0, 35, 10, { parent: 'B', direct: true })],
      ]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    expect(eventsOf(histories, ['A', 'B'], ['A', 'B'])).toEqual({
      events: [{ at: 300, changed: ['B'], ended: [] }],
      end: null,
      returns: [],
    });
  });

  it('直轄領が終わり州がほかの主体の下へ移る年は、直轄領の土地が外れるので終わりと言う', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })], [300, null]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })], [300, rect('Sa', 0, 10, 10, 20, { parent: 'B' })]]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    expect(eventsOf(histories, ['A', 'B'], ['A', 'B'])).toEqual({
      events: [{ at: 300, changed: [], ended: ['A'] }],
      end: null,
      returns: [],
    });
  });

  it('先に外へ移った州は、主体が終わる年の土地に数えない', () => {
    // Sa は 200 年に最上位へ移り、Sz は 300 年に B の下へ移る。A は 300 年に存在しなくなるが、その
    // 年に A の下にあった土地はどれも結果地物から外れない。
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })], [200, rect('Sa', 0, 10, 10, 20)]]),
      hist('Sz', [[0, rect('Sz', 0, 20, 10, 30, { parent: 'A' })], [300, rect('Sz', 0, 20, 10, 30, { parent: 'B' })]]),
      hist('Bd', [
        [0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })],
        [300, rect('Bd', 20, 0, 35, 10, { parent: 'B', direct: true })],
      ]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    expect(eventsOf(histories, ['A', 'B'], ['A', 'B'])).toEqual({
      events: [{ at: 300, changed: ['B'], ended: [] }],
      end: null,
      returns: [],
    });
  });

  it('1 枚の面の主体が終わる年は、その土地が外れるので終わりと言う', () => {
    const histories = [
      hist('A', [[0, rect('A', 0, 0, 10, 10)], [300, null]]),
      ...country('B', 20),
    ];
    expect(eventsOf(histories, ['A', 'B'], ['A', 'B'])).toEqual({
      events: [{ at: 300, changed: [], ended: ['A'] }],
      end: null,
      returns: [],
    });
  });

  it('記録が途切れて戻る主体は、戻る年を言う', () => {
    const histories = [
      hist('A', [[0, aggRec('A')], [300, null], [500, aggRec('A')]]),
      hist('Ad', [
        [0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
        [300, null],
        [500, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
      ]),
      hist('Sa', [
        [0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })],
        [300, null],
        [500, rect('Sa', 0, 10, 10, 20, { parent: 'A' })],
      ]),
      ...country('B', 20),
    ];
    const r = eventsOf(histories, ['A', 'B'], ['A', 'B']);
    expect(r.returns).toEqual([{ id: 'A', at: 500 }]);
    expect(r.events).toContainEqual({ at: 300, changed: [], ended: ['A'] });
  });

  it('下位領域として続く末端地物が終わって外で現れる年を言う', () => {
    const histories = [
      ...country('A', 0),
      hist('C', [[0, aggRec('C')]]),
      hist('Sc', [[0, rect('Sc', 40, 10, 50, 20, { parent: 'C' })]]),
      hist('L', [
        [0, rect('L', 20, 0, 30, 10)],
        [300, null],
        [500, rect('L', 20, 0, 30, 10, { parent: 'C' })],
      ]),
    ];
    // L は合体の後も結果地物の下位領域として続き、300 年に居なくなって、
    // 500 年に C の下でまた現れる。
    const r = eventsOf(histories, ['A', 'L'], ['A']);
    expect(r.events).toContainEqual({ at: 300, changed: [], ended: ['L'] });
    expect(r.returns).toEqual([{ id: 'L', at: 500 }]);
  });
});

describe('movesWithParent / planMergeLater', () => {
  it('合体した年より新しい年にできた直轄領も、普通の州として戻った記録は移す', () => {
    const domain = rect('X', 0, 0, 10, 10, { parent: 'A', direct: true });
    const province = rect('X', 0, 0, 10, 10, { parent: 'A' });
    const original = rect('Z', 40, 0, 50, 10, { parent: 'A', direct: true });
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('X', [[200, domain], [300, rect('X', 0, 0, 10, 10)], [400, province]]),
      hist('Z', [[0, original], [200, null]]),
    ];
    const moves = movesWithParent(histories, y(100), CAL);
    expect(moves(domain.feature)).toBe(false);
    expect(moves(province.feature)).toBe(true);
    expect(moves(original.feature)).toBe(true);
    expect(moves(rect('W', 0, 0, 10, 10, { parent: 'A', direct: true }).feature)).toBe(false);
  });

  it('後の年にできた直轄領は結果地物の下へ移さず、ふつうの州は移す', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('X', [[0, rect('X', 0, 0, 10, 10)], [200, rect('X', 0, 0, 10, 10, { parent: 'A', direct: true })]]),
      hist('Y', [[0, rect('Y', 20, 0, 30, 10, { parent: 'A' })]]),
    ];
    const later = planMergeLater(histories, [fid('A')], [fid('A')], undefined, y(100), CAL);
    expect(later.adoptions.map((a) => a.childIds.map(String))).toEqual([['Y']]);
  });
});

function directPlan(
  histories: readonly FeatureHistory[],
  ending: string[],
  propertySourceId?: string,
) {
  return planMergeDirectDomain({
    histories,
    endingIds: ending.map(fid),
    directDomainTargets: [],
    propertySourceId: propertySourceId === undefined ? undefined : fid(propertySourceId),
    result: aggregate('R'),
    at: y(100),
    calendar: CAL,
    ids: () => makeIdPorts(),
    nextFeatureId: () => fid('new-dd'),
  });
}

describe('planMergeDirectDomain', () => {
  it('直轄領が 1 つだけなら作り直さず、そのまま移す', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    expect(directPlan(histories, ['A', 'B'])).toBeUndefined();
  });

  it('合体した年に直轄領が無く後の年にできるなら、その手本の名前を引き継ぐ', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[200, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true, namedByUser: true, name: 'A直轄' })]]),
      hist('Bd', [[200, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true, namedByUser: true, name: 'B直轄' })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B'], 'B');
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces.map((p) => ({ start: p.start.year, name: p.feature.attributes.name })))
      .toEqual([{ start: 200, name: 'B直轄' }]);
  });

  it('手本は合体した年に居る直轄領から選ぶ', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [
        [0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true, namedByUser: true, name: 'A旧' })],
        [200, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true, namedByUser: true, name: 'A新' })],
      ]),
      hist('Bd', [
        [0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true, namedByUser: true, name: 'B旧' })],
        [200, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true, namedByUser: true, name: 'B新' })],
      ]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B'], 'B');
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces.map((p) => ({ start: p.start.year, name: p.feature.attributes.name })))
      .toEqual([{ start: 100, name: 'B旧' }, { start: 200, name: 'B新' }]);
  });

  it('主体の直轄領が途中で別の番号に替わっても、手本は合体した年の番号の記録だけを見る', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true, namedByUser: true, name: '旧' })], [200, null]]),
      hist('Ae', [[200, rect('Ae', 0, 0, 10, 10, { parent: 'A', direct: true, namedByUser: true, name: '新' })]]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true, namedByUser: true, name: 'B直轄' })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B'], 'A');
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces.map((p) => ({ start: p.start.year, name: p.feature.attributes.name })))
      .toEqual([{ start: 100, name: '旧' }]);
  });

  it('土地が居ない年を挟むと、片の終わりは土地が居なくなる年に閉じる', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [
        [0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
        [300, null],
        [400, null],
        [500, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
      ]),
      hist('Bd', [
        [0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })],
        [300, null],
        [500, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })],
      ]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })], [400, rect('Sa', 0, 10, 15, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces.map((p) => ({ start: p.start.year, end: p.end?.year ?? null })))
      .toEqual([{ start: 100, end: 300 }, { start: 500, end: null }]);
  });

  it('輪郭が変わらなくても主体の土地が入れ替わる年は、予告に言う', () => {
    // Ad と Bd は隣り合う。300 年に Ad が終わり、Bd が Ad の分まで広がる。輪郭は同じ。
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })], [300, null]]),
      hist('Bd', [
        [0, rect('Bd', 10, 0, 20, 10, { parent: 'B', direct: true })],
        [300, rect('Bd', 0, 0, 20, 10, { parent: 'B', direct: true })],
      ]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 10, 10, 20, 20, { parent: 'B' })]]),
    ];
    const preview = previewMergeDirectDomain(histories, [fid('A'), fid('B')], [], y(100), CAL);
    if (preview.kind !== 'ok') throw new Error('expected ok');
    expect(preview.steps.map((s) => ({ at: s.at.year, changed: s.changed.map((c) => String(c.featureId)) })))
      .toEqual([{ at: 300, changed: ['A', 'B'] }]);
  });
});

describe('planMergeLater: 結果地物の置き場', () => {
  it('置き場が後の年に続く末端地物の下へ入るなら、輪になる年を言う', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('L', [[0, aggRec('L')], [400, aggRec('L', 'X')]]),
      hist('Sl', [[0, rect('Sl', 20, 10, 30, 20, { parent: 'L' })]]),
      hist('G', [[0, aggRec('G')], [300, aggRec('G', 'L')]]),
      hist('Sg', [[0, rect('Sg', 40, 10, 50, 20, { parent: 'G' })]]),
      hist('X', [[0, aggRec('X')]]),
      hist('Sx', [[0, rect('Sx', 60, 10, 70, 20, { parent: 'X' })]]),
    ];
    const later = planMergeLater(histories, [fid('A'), fid('L')], [fid('A')], fid('G'), y(100), CAL);
    expect(later.carryPlans.map((p) => ({ cycleAt: p.cycleAt?.year ?? null, stopsAt: p.stopsAt?.year ?? null })))
      .toEqual([{ cycleAt: 300, stopsAt: 400 }]);
  });

  it('置き場が解散の年の直轄領で後の年にまた直轄領になっても、引き継ぎは止めない', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('L', [[0, aggRec('L', 'A')], [400, aggRec('L', 'A')], [500, aggRec('L', 'X')]]),
      hist('Sl', [[0, rect('Sl', 20, 10, 30, 20, { parent: 'L' })]]),
      // G は H の直轄領。H の州が 50 年に終わって H は解散し、G は解散の年の直轄領として、最上位で
      // 扱われる。300 年に X の直轄領になる。
      hist('G', [
        [0, rect('G', 40, 0, 50, 10, { parent: 'H', direct: true })],
        [300, rect('G', 40, 0, 50, 10, { parent: 'X', direct: true })],
      ]),
      hist('H', [[0, aggRec('H')], [50, null]]),
      hist('Sh', [[0, rect('Sh', 60, 10, 70, 20, { parent: 'H' })], [50, null]]),
      hist('X', [[0, aggRec('X')]]),
      hist('Sx', [[0, rect('Sx', 80, 10, 90, 20, { parent: 'X' })]]),
    ];
    const later = planMergeLater(histories, [fid('A'), fid('L')], [fid('A')], fid('G'), y(100), CAL);
    expect(later.carryPlans.map((p) => ({
      carried: p.carried.map((t) => t.year),
      stopsAt: p.stopsAt?.year ?? null,
    }))).toEqual([{ carried: [400], stopsAt: 500 }]);
  });
});

describe('planMergeLaterEvents: 入れ子の主体と戻り先', () => {
  it('主体の下の主体が終わって戻る形でも、結果地物の終わりはもう一方の主体で決まる', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('C', [[0, aggRec('C', 'A')], [300, null], [500, aggRec('C', 'A')]]),
      hist('Sc', [
        [0, rect('Sc', 0, 10, 10, 20, { parent: 'C' })],
        [300, null],
        [500, rect('Sc', 0, 10, 10, 20, { parent: 'C' })],
      ]),
      hist('B', [[0, aggRec('B')]]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })], [400, null]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })], [400, null]]),
    ];
    expect(eventsOf(histories, ['A', 'C', 'B'], ['A', 'C', 'B'])).toEqual({
      events: [{ at: 300, changed: [], ended: ['C'] }],
      end: 400,
      returns: [{ id: 'C', at: 500 }],
    });
  });

  it('戻った主体が結果地物の下位領域の下に居ても、戻る年を言う', () => {
    const histories = [
      hist('A', [[0, aggRec('A')], [300, null], [500, aggRec('A', 'L')]]),
      hist('Ad', [
        [0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
        [300, null],
        [500, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
      ]),
      hist('Sa', [
        [0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })],
        [300, null],
        [500, rect('Sa', 0, 10, 10, 20, { parent: 'A' })],
      ]),
      hist('L', [[0, aggRec('L')]]),
      hist('Sl', [[0, rect('Sl', 20, 10, 30, 20, { parent: 'L' })]]),
    ];
    const r = eventsOf(histories, ['A', 'L'], ['A']);
    expect(r.returns).toEqual([{ id: 'A', at: 500 }]);
  });

  it('所属が輪になった壊れた記録でも止まる', () => {
    const histories = [
      hist('A', [[0, aggRec('A', 'B')]]),
      hist('B', [[0, aggRec('B', 'A')]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('D', [[0, aggRec('D')]]),
      hist('Sd', [[0, rect('Sd', 20, 10, 30, 20, { parent: 'D' })], [300, rect('Sd', 20, 10, 30, 20, { parent: 'B' })]]),
      hist('Sz', [[0, rect('Sz', 20, 20, 30, 30, { parent: 'D' })], [300, rect('Sz', 20, 20, 30, 30, { parent: 'E' })]]),
      hist('E', [[0, aggRec('E')]]),
      hist('Se', [[0, rect('Se', 40, 10, 50, 20, { parent: 'E' })]]),
    ];
    const r = eventsOf(histories, ['D', 'E'], ['D', 'E']);
    expect(r.events).toContainEqual({ at: 300, changed: [], ended: ['D'] });
  });
});

describe('planMergeDirectDomain: 番号と輪', () => {
  it('直轄領がほかの上位領域の下に居る年があるなら、同じ番号を使わない', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('C', [[0, aggRec('C')]]),
      hist('Ad', [
        [0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
        [200, rect('Ad', 0, 0, 10, 10, { parent: 'C', direct: true })],
        [300, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })],
      ]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sc', [[0, rect('Sc', 40, 10, 50, 20, { parent: 'C' })]]),
      hist('Bl', [[0, rect('Bl', 20, 0, 30, 10)]]),
    ];
    const plan = directPlan(histories, ['A', 'Bl']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(String(plan.id)).toBe('new-dd');
    expect(plan.foldedIds.map(String)).toEqual(['Ad']);
  });

  it('畳む直轄領が 1 つなら、その輪の番号を引き継ぐ', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Bl', [[0, rect('Bl', 10, 0, 20, 10)]]),
    ];
    const plan = directPlan(histories, ['A', 'Bl']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces[0]?.feature.shape.rings.map((r) => String(r.id))).toEqual(['r-Ad']);
  });

  it('畳む直轄領が 2 つなら、どちらの輪の番号も引き継がない', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })]]),
      hist('Bd', [[0, rect('Bd', 10, 0, 20, 10, { parent: 'B', direct: true })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 10, 10, 20, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    const ringIds = plan.pieces[0]?.feature.shape.rings.map((r) => String(r.id)) ?? [];
    expect(ringIds).not.toContain('r-Ad');
    expect(ringIds).not.toContain('r-Bd');
  });

  it('主体の記録が変わる年も、土地の変化として見る', () => {
    // 1 枚の面の主体 A の形が 200 年に変わる。記録の並びは州が先でも同じ。
    const histories = [
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'B' })]]),
      hist('A', [[0, rect('A', 0, 0, 10, 10)], [200, rect('A', 0, 0, 15, 10)]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })]]),
    ];
    const plan = directPlan(histories, ['A', 'B']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces.map((p) => p.start.year)).toEqual([100, 200]);
  });

  it('錨に一緒に載っているほかの直轄領は、畳む相手に数えない', () => {
    const ad = rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true });
    const guest = rect('X', 40, 0, 50, 10, { parent: 'A', direct: true });
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[0, [ad, guest]]]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.foldedIds.map(String)).toEqual(['Ad', 'Bd']);
  });

  it('直轄領の印が外れた記録は、手本に数えない', () => {
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [
        [0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true, namedByUser: true, name: '旧' })],
        [200, rect('Ad', 0, 0, 10, 10, { parent: 'A', name: '新' })],
      ]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true, namedByUser: true, name: 'B直轄' })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const plan = directPlan(histories, ['A', 'B'], 'A');
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    expect(plan.pieces.map((p) => ({ start: p.start.year, name: p.feature.attributes.name })))
      .toEqual([{ start: 100, name: '旧' }, { start: 200, name: '旧' }]);
  });

  it('主体の記録が終わって土地が居なくなる年も、予告の区切りに言う', () => {
    const histories = [
      hist('A', [[0, aggRec('A')], [300, null]]),
      hist('B', [[0, aggRec('B')], [300, null]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })]]),
      hist('Bd', [[0, rect('Bd', 20, 0, 30, 10, { parent: 'B', direct: true })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 20, 10, 30, 20, { parent: 'B' })]]),
    ];
    const preview = previewMergeDirectDomain(histories, [fid('A'), fid('B')], [], y(100), CAL);
    if (preview.kind !== 'ok') throw new Error('expected ok');
    expect(preview.steps.map((s) => ({ at: s.at.year, changed: s.changed.map((c) => String(c.featureId)) })))
      .toEqual([{ at: 300, changed: [] }]);
  });
});

describe('planMergeDirectDomain: 頂点番号の使い回し', () => {
  it('合体した年より後の錨で動く角の番号は、合体した年の形に使い回さない', () => {
    // 隣 N は Ad と角 (0,0) の頂点を共有し、200 年にその角を動かす。
    const movedCorner = createVertex(asVertexId('v-0-0'), createCoordinate(-5, -5));
    const nLaterVertices = [
      movedCorner,
      createVertex(asVertexId('v--10-0'), createCoordinate(-10, 0)),
      createVertex(asVertexId('v--10--10'), createCoordinate(-10, -10)),
      createVertex(asVertexId('v-0--10'), createCoordinate(0, -10)),
    ];
    const nLater: Drawn = {
      feature: createLeafFeature(
        asFeatureId('N'),
        createBasicAttributes('N', 0, 1),
        COLOR,
        createShape([createTerritoryRing(asRingId('r-N'), nLaterVertices.map((v) => v.id))]),
      ),
      vertices: nLaterVertices,
    };
    const histories = [
      hist('A', [[0, aggRec('A')]]),
      hist('B', [[0, aggRec('B')]]),
      hist('Ad', [[0, rect('Ad', 0, 0, 10, 10, { parent: 'A', direct: true })]]),
      hist('Bd', [[0, rect('Bd', 10, 0, 20, 10, { parent: 'B', direct: true })]]),
      hist('Sa', [[0, rect('Sa', 0, 10, 10, 20, { parent: 'A' })]]),
      hist('Sb', [[0, rect('Sb', 10, 10, 20, 20, { parent: 'B' })]]),
      hist('N', [[0, poly('N', [[0, 0], [-10, 0], [-10, -10], [0, -10]])], [200, nLater]]),
    ];
    const plan = directPlan(histories, ['A', 'B']);
    if (plan?.kind !== 'ok') throw new Error('expected ok');
    const vertexIds = plan.pieces[0]?.vertices.map((v) => String(v.id)) ?? [];
    expect(vertexIds).not.toContain('v-0-0');
    expect(vertexIds).toContain('v-20-10');
  });
});
