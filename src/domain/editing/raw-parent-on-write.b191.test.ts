// B191 の計画の D8: 書く所は、記録の生の所属（`parentId`）を写し続ける。
//
// 上位領域 P が存在しない年（1550 年）は、C を読む側で最上位と読む（`hierarchy/effective-parent.ts`）。
// その読みの答え（上位領域なし）を記録へ書き戻すと、自動で所属を外したのと同じになり、P が戻る年に
// C が P の下へ戻らない。改名・分割・穴あけで記録を書くときは、生の所属 P を写す。
//
// 材料は所属を外していない 1 本の錨の B191 の形（`hierarchy/fixtures-b191.ts`）。書く関数に直接渡して確かめる。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes, createColorInfo } from '../attributes';
import { createCoordinate } from '../coordinate';
import { createEditProposal } from '../consistency/index';
import { DRILL_STATUS } from '../drill/drill';
import { toEditProposal as toDrillEditProposal } from '../drill/proposal';
import { freshIdPorts as drillIdPorts } from '../drill/fixtures';
import { FEATURE_KIND, withAttributes, withKindLabel, type Feature, type LeafFeature } from '../feature';
import {
  B191_ABSENT_YEAR,
  B191_CHILD,
  B191_PARENT,
  B191_RETURNED_YEAR,
  b191Root,
} from '../hierarchy/fixtures-b191';
import { freshIdPorts as knifeIdPorts } from '../knife/fixtures';
import { createOpenKnifeLine } from '../knife/knife-line';
import { createInheritanceChoiceAt, toEditProposal } from '../knife/proposal';
import { executeSplit, largestPieceIndex } from '../knife/split-geometry';
import { checkConsistency, type DomainProject } from '../persistence/index';
import { effectiveStateAt } from '../promotion/materialize-over-time';
import { getCalendar } from '../time/calendar';
import { timePointYear } from '../time/time-point';

import { applyEditProposal } from './apply-proposal';
import { applyDrillProposal, applySplitProposal } from './apply-carve-proposal';
import { createGeoParams } from '../geo/geo-params';
import { childIdsIn } from '../hierarchy/fixtures-existence';
import { recordedSliceAt } from '../hierarchy/existence';
import { drillOnScreen, splitOnScreen } from '../../test-support/screen-proposals';

/** 片の大小と面積を測る惑星（地球の大きさの球。B325）。 */
const KNIFE_TEST_GEO = createGeoParams(40075, 0);

const calendar = getCalendar('gregorian');
const COLOR = createColorInfo(true, '#123456', '#654321', '#000000');
const ABSENT = timePointYear(B191_ABSENT_YEAR);

function featureAt(root: DomainProject, year: number, id: Feature['id']): Feature | undefined {
  return effectiveStateAt(root, timePointYear(year), calendar).features.find((f) => f.id === id);
}

/** 上位領域が存在しない年の C（面）と、その年の頂点表。 */
function childInAbsentYear() {
  const state = effectiveStateAt(b191Root(), ABSENT, calendar);
  const c = state.features.find((f) => f.id === B191_CHILD);
  if (c?.kind !== FEATURE_KIND.Leaf) throw new Error('材料の C が面でない');
  return { c: c satisfies LeafFeature, store: state.store };
}

/** 上位領域が存在しない年に、C を経度 15 度の縦の線で 2 つに分ける提案。 */
function splitInAbsentYear() {
  const { c, store } = childInAbsentYear();
  const result = executeSplit(c, store, createOpenKnifeLine([createCoordinate(15, 9), createCoordinate(15, 21)]));
  if (result === undefined) throw new Error('分けられない線');
  return splitOnScreen(b191Root(), ABSENT, {
    target: c,
    store: store.byId,
    result,
    choice: createInheritanceChoiceAt(largestPieceIndex(result, KNIFE_TEST_GEO)),
    nonInherited: { attributes: createBasicAttributes('新しい片', B191_ABSENT_YEAR, 3000), color: COLOR },
    ids: knifeIdPorts(),
  });
}

describe('書く所は生の所属を写す（B191 の D8）', () => {
  it('上位領域が存在しない年に改名すると、その年の記録の所属は P のまま', () => {
    const { c } = childInAbsentYear();
    const renamed = withAttributes(c, createBasicAttributes('改名した C', 1000, 1000));
    const next = applyEditProposal(
      b191Root(),
      createEditProposal(B191_CHILD, ABSENT, { feature: renamed, vertices: [] }),
      calendar,
    );
    const after = featureAt(next, B191_ABSENT_YEAR, B191_CHILD);
    expect(after?.attributes.name).toBe('改名した C');
    expect(after?.parentId).toBe(B191_PARENT);
    // P が戻る年にも P の下（記録の所属が P のまま続く）。
    expect(featureAt(next, B191_RETURNED_YEAR, B191_CHILD)?.parentId).toBe(B191_PARENT);
  });

  it('前の年の保存を後ろの記録へ引き継いでも、引き継いだ記録の所属は P のまま', () => {
    // 1550 年に改名して C の記録を 1100・1550 の 2 本にし、1300 年に種別ラベルだけ付ける。種別ラベルは
    // 1550 年の記録でも元の値（無し）のままなので、引き継ぎ（carry-forward.ts の applyCarryForward。
    // applyEditProposal の中で呼ぶ）が 1550 年の記録にも書き込む。書いた記録の所属は P のまま。
    const { c } = childInAbsentYear();
    const renamed = applyEditProposal(
      b191Root(),
      createEditProposal(B191_CHILD, ABSENT, {
        feature: withAttributes(c, createBasicAttributes('改名した C', 1000, 1000)),
        vertices: [],
      }),
      calendar,
    );
    const at1300 = featureAt(renamed, 1300, B191_CHILD);
    if (at1300 === undefined) throw new Error('1300 年の C が無い');
    const next = applyEditProposal(
      renamed,
      createEditProposal(B191_CHILD, timePointYear(1300), { feature: withKindLabel(at1300, '州'), vertices: [] }),
      calendar,
    );
    expect(next.histories.find((h) => h.featureId === B191_CHILD)?.series.entries.map((e) => e.start.year)).toEqual([
      1100, 1300, B191_ABSENT_YEAR,
    ]);
    const carried = featureAt(next, B191_ABSENT_YEAR, B191_CHILD);
    expect(carried?.kindLabel).toBe('州');
    expect(carried?.attributes.name).toBe('改名した C');
    expect(carried?.parentId).toBe(B191_PARENT);
  });

  it('上位領域が存在しない年に分割すると、新しい片の提案は生の所属 P を写し、継承先の記録も P のまま', () => {
    const proposal = splitInAbsentYear();
    // 提案の組み立て（knife/proposal.ts の newFeatureOptional）は、読む側の答えでなく生の所属を写す。
    expect(proposal.newFeatures.map((f) => f.parentId)).toEqual([B191_PARENT]);

    const next = applySplitProposal(b191Root(), toEditProposal(proposal, ABSENT), calendar);
    expect(featureAt(next, B191_ABSENT_YEAR, B191_CHILD)?.parentId).toBe(B191_PARENT);
    expect(featureAt(next, B191_RETURNED_YEAR, B191_CHILD)?.parentId).toBe(B191_PARENT);
  });

  it('上位領域が存在しない年に分割すると、新しい片の錨は 1550 年の 1 本で所属は P。P が戻る 1600 年の記録の一覧に載る（B191-3）', () => {
    const proposal = splitInAbsentYear();
    const piece = proposal.newFeatures[0]!.id;
    const next = applySplitProposal(b191Root(), toEditProposal(proposal, ABSENT), calendar);
    // 片は 1550 年に居て、記録の所属は P（読む側では、その年は最上位）。
    const inAbsentYear = featureAt(next, B191_ABSENT_YEAR, piece);
    expect(inAbsentYear).toBeDefined();
    expect(inAbsentYear?.parentId).toBe(B191_PARENT);
    expect(featureAt(next, B191_ABSENT_YEAR, B191_PARENT)).toBeUndefined();
    expect(featureAt(next, B191_RETURNED_YEAR, piece)?.parentId).toBe(B191_PARENT);
    expect(next.histories.find((h) => h.featureId === piece)?.series.entries.map((e) => e.start.year)).toEqual([
      B191_ABSENT_YEAR,
    ]);
    expect(childIdsIn(recordedSliceAt(next.histories, timePointYear(B191_RETURNED_YEAR), calendar).features, B191_PARENT)).toContain(piece);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
  });

  it('上位領域が存在しない年に穴をあけると、新しい地物の提案は生の所属 P を写す', () => {
    const { c, store } = childInAbsentYear();
    const drilled = drillOnScreen(b191Root(), {
      target: c,
      store,
      region: [
        createCoordinate(12, 12),
        createCoordinate(18, 12),
        createCoordinate(18, 18),
        createCoordinate(12, 18),
      ],
      editBaseTime: ABSENT,
      newProperties: { attributes: createBasicAttributes('新しい地物', B191_ABSENT_YEAR, 3000), color: COLOR },
      ids: drillIdPorts(),
    });
    if (drilled.status !== DRILL_STATUS.Drilled) throw new Error('穴をあけられない形');
    const { proposal } = drilled;
    expect(proposal.inheritedParentId).toBe(B191_PARENT);
    expect(proposal.newFeature.parentId).toBe(B191_PARENT);

    // 確定しても、新しい地物の歴史の錨は 1550 年の 1 本で、所属は P（B191-3）。P が戻る年にはその下位領域に数えられ、
    // 検査で問題は検出されない。
    const next = applyDrillProposal(b191Root(), toDrillEditProposal(proposal, ABSENT), calendar);
    const id = proposal.newFeature.id;
    expect(featureAt(next, B191_ABSENT_YEAR, id)?.parentId).toBe(B191_PARENT);
    expect(next.histories.find((h) => h.featureId === id)?.series.entries.map((e) => e.start.year)).toEqual([
      B191_ABSENT_YEAR,
    ]);
    expect(childIdsIn(recordedSliceAt(next.histories, timePointYear(B191_RETURNED_YEAR), calendar).features, B191_PARENT)).toContain(id);
    expect(checkConsistency(next, calendar).inconsistencies).toEqual([]);
  });
});
