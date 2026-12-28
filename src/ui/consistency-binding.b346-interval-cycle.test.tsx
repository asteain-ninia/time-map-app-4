// B346: 存続期間の編集（歴史の錨の削除・開始年の移動・終わりを外す・後ろへ延ばす）で、地物が互いの上位領域になる記録が
// できていた。所属変更の引き継ぎと結合の確定は、後の年に上下が逆になる記録を `firstTimeUnder` で見て止める・断るが、
// 存続期間の編集（`editFeatureInterval`）は見ていなかった。歴史の錨を消す・開始年を動かすと、別の年に書かれた所属が
// その年を覆い、終わりを外すと、終わらせる前の所属と下位領域が戻る。その年の、ほかの地物の側の所属と合わせて輪になる。
// 輪になる編集は、確定せずに理由を言って断る（`domain/affiliation/interval-parent-cycle.ts`）。
//
// 見本は画面と同じ道で作る: 所属変更は提案 `buildAffiliationProposalForTargets` → 本物の束ね
// `createLiveAffiliationBinding`、存続期間の編集は本物の束ね `createLiveIntervalBinding`（押す前の空打ちは
// `previewAnchorIntervalForRoot`）。
//
//   npx vitest run src/ui/consistency-binding.b346-interval-cycle.test.tsx

import { describe, expect, it } from 'vitest';

import { createAnchorEntry } from '../domain/anchor-series';
import { parentExisting } from '../domain/affiliation/decision';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import { PROCESS_STATUS } from '../domain/consistency/index';
import { anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { toAffiliationEditProposal } from '../domain/editing/apply-affiliation-proposal';
import { createIdGeneratorState } from '../domain/id-generator';
import { asRingId, asVertexId, type AnchorId } from '../domain/ids';
import { checkConsistency } from '../domain/persistence/consistency';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { collectRawIds } from '../domain/promotion/materialize-over-time';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createLiveAffiliationBinding } from './consistency-binding';
import { createLiveIntervalBinding, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import type { DomainRoot } from './consistency-context';
import { featuresAt, verticesAt } from './live-lookup';
import {
  anchorDeleteRefusalMessage,
  buildChangeStartIntent,
  buildDeleteAnchorIntent,
  buildEndHereIntent,
  buildSetEndIntent,
  intervalRejectionMessage,
  type AnchorIntervalEditIntent,
  type IntervalRejectReason,
} from './property/index';
import { PROPERTY_STRINGS } from './property/messages';
import { formatTimePoint } from './timeline/time-display';
import { DEFAULT_UI_SETTINGS } from '../domain/persistence/fixtures';

const calendar = getCalendar('gregorian');
const Y = timePointYear;

/** 0 年から続く最上位の面 A〜F（10 度角、3 × 2）。どれも自分の歴史を持つ。 */
function flat(): DomainRoot {
  const histories: FeatureHistory[] = ['A', 'B', 'C', 'D', 'E', 'F'].map((id, i) => {
    const t = leafTile(id, (i % 3) * 10, Math.floor(i / 3) * 10, 10, 10);
    return {
      featureId: fid(id),
      series: { entries: [createAnchorEntry(anchorOf(`anc-${id}-0`, [t.feature], t.vertices), Y(0), null)] },
    };
  });
  return {
    histories,
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

/** 画面と同じ道で、`year` に `targetId` を `parentId` の下へ所属変更する。 */
function reparentAt(root: DomainRoot, year: number, targetId: string, parentId: string): DomainRoot {
  const t = Y(year);
  const built = buildAffiliationProposalForTargets(featuresAt(root, t), [fid(targetId)], parentExisting(fid(parentId)), {
    idState: createIdGeneratorState(0, 0),
    now: () => 1,
    vertexStore: verticesAt(root, t),
    reservedIds: collectRawIds(root),
  });
  if (built.status !== 'proposal') throw new Error(`所属変更の提案が断られた: ${JSON.stringify(built)}`);
  let n = 0;
  const result = createLiveAffiliationBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`av-${String(year)}-${String((n += 1))}`),
    nextRingId: () => asRingId(`ar-${String(year)}-${String((n += 1))}`),
  }).startProcess(toAffiliationEditProposal(built.proposal, t));
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`所属変更が確定しなかった: ${JSON.stringify(result)}`);
  return result.state;
}

/** `id` の、`year` 年に始まる歴史の錨の id。 */
function anchorIdOf(root: DomainRoot, id: string, year: number): AnchorId {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.find((e) => e.start.year === year);
  if (entry === undefined) throw new Error(`${id} に ${String(year)} 年の歴史の錨が無い: ${seriesOf(root)}`);
  return entry.anchor.id;
}

/** 記録の並び（失敗したときに読む）。 */
function seriesOf(root: DomainRoot): string {
  return root.histories
    .map(
      (h) =>
        `${String(h.featureId)}: ${h.series.entries
          .map(
            (e) =>
              `${String(e.start.year)}${e.end === null ? '' : `-${String(e.end.year)}`}{${e.anchor.snapshot.features
                .map((f) => `${String(f.id)}${f.parentId === undefined ? '' : `<${String(f.parentId)}`}`)
                .join(',')}}`,
          )
          .join(' ')}`,
    )
    .join(' / ');
}

/** データ整合性チェックが言う、所属が輪になっている地物と年。 */
const cyclesOf = (root: DomainRoot): unknown[] =>
  checkConsistency(root, calendar)
    .inconsistencies.filter((i) => i.detail === 'cycle')
    .map((i) => [i.featureIds.map(String).sort(), i.atTime?.year]);

type Tried =
  | { readonly outcome: 'committed'; readonly root: DomainRoot }
  | { readonly outcome: 'refused'; readonly root: DomainRoot; readonly reason: IntervalRejectReason };

/**
 * 画面と同じ経路（存続期間の編集をまとめた処理）で確定を試す。確定したら更新後の記録、拒否されたら理由と元の記録を
 * 返す。実行前のドライランが確定と同じ結果を返すことも確かめる（教訓 5.26）。
 */
function tryInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): Tried {
  let n = 0;
  const started = createLiveIntervalBinding({
    getRoot: () => root,
    nextVertexId: () => asVertexId(`iv-${String((n += 1))}`),
    nextRingId: () => asRingId(`ir-${String((n += 1))}`),
  }).start(intent);
  const preview = previewAnchorIntervalForRoot(root, intent);
  expect(preview.ok ? 'ok' : preview.reason).toEqual(started.ok ? 'ok' : started.reason);
  if (!started.ok) return { outcome: 'refused', root, reason: started.reason };
  if (started.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${started.result.status}`);
  return { outcome: 'committed', root: started.result.state };
}

/** 確定して、後の記録を返す。 */
function commitInterval(root: DomainRoot, intent: AnchorIntervalEditIntent): DomainRoot {
  const tried = tryInterval(root, intent);
  if (tried.outcome !== 'committed') throw new Error(`断られた: ${JSON.stringify(tried.reason)} / ${seriesOf(root)}`);
  return tried.root;
}

/**
 * 上位領域がこの地物の下に入ることになるとして拒否することを確認する: 理由に年 `year` と上位領域 `parentId` が
 * 含まれ、文は文言の表にある 1 件である。
 */
function expectRefusedAsParentBelowSelf(tried: Tried, year: number, parentId: string): void {
  if (tried.outcome !== 'refused') throw new Error(`確定した: ${seriesOf(tried.root)}`);
  expect(tried.reason).toEqual({ code: 'parentBelowSelf', at: Y(year), parentId: fid(parentId), parentName: `leaf-${parentId}` });
  expect(intervalRejectionMessage(tried.reason)).toBe(
    `${PROPERTY_STRINGS.intervalEditFailedPrefix}${PROPERTY_STRINGS.intervalParentBelowSelf(formatTimePoint(Y(year)), `leaf-${parentId}`)}`,
  );
}

/** `id` の、終わりの打ってある最後の歴史の錨の id。 */
function lastEndedAnchorIdOf(root: DomainRoot, id: string): AnchorId {
  const ended = root.histories.find((h) => h.featureId === fid(id))?.series.entries.filter((e) => e.end !== null) ?? [];
  const entry = ended[ended.length - 1];
  if (entry === undefined) throw new Error(`${id} に終わりのある歴史の錨が無い: ${seriesOf(root)}`);
  return entry.anchor.id;
}

/**
 * 2500 年に B を F の下へ、1500 年に F を B の下へ移した記録（B346 の起きる順）。1500 年から 2500 年までは F が B の
 * 下、2500 年からは B が F の下。1500 年の所属変更の引き継ぎは、2500 年の F の記録（B が F の下にある）で止まる
 * （B222）。
 */
function swapped(): DomainRoot {
  return reparentAt(reparentAt(flat(), 2500, 'B', 'F'), 1500, 'F', 'B');
}

describe('B346: 歴史の錨の削除・開始年の移動で、地物が互いの上位領域になる編集を断る', () => {
  it('見本の記録では、どの年でも所属は輪にならない', () => {
    expect(cyclesOf(swapped())).toEqual([]);
  });

  it('F の 2500 年の歴史の錨を削除すると、F が B の下に居る記録が 2500 年からも効くので断る。板を開かずに同じ文を言う', () => {
    const root = swapped();
    const tried = tryInterval(root, buildDeleteAnchorIntent(fid('F'), anchorIdOf(root, 'F', 2500)));
    expectRefusedAsParentBelowSelf(tried, 2500, 'B');
    if (tried.outcome !== 'refused') return;
    expect(anchorDeleteRefusalMessage(tried.reason)).toBe(
      intervalRejectionMessage(tried.reason, PROPERTY_STRINGS.anchorDeleteFailedPrefix),
    );
  });

  it('F の 2500 年の歴史の錨の開始年を 3000 年へ動かすと、2500 年から 3000 年まで同じ形になるので断る', () => {
    const root = swapped();
    expectRefusedAsParentBelowSelf(
      tryInterval(root, buildChangeStartIntent(fid('F'), anchorIdOf(root, 'F', 2500), Y(3000))),
      2500,
      'B',
    );
  });

  it('B の 2500 年の歴史の錨の開始年を 2000 年へ動かすと、B が F の下に居る記録が 2000 年から効くので断る', () => {
    const root = swapped();
    expectRefusedAsParentBelowSelf(
      tryInterval(root, buildChangeStartIntent(fid('B'), anchorIdOf(root, 'B', 2500), Y(2000))),
      2000,
      'F',
    );
  });

  it.each([
    ['F の 1500 年の歴史の錨を削除する', (r: DomainRoot) => buildDeleteAnchorIntent(fid('F'), anchorIdOf(r, 'F', 1500))],
    ['F の 1500 年の歴史の錨の開始年を 1000 年へ動かす', (r: DomainRoot) => buildChangeStartIntent(fid('F'), anchorIdOf(r, 'F', 1500), Y(1000))],
    ['F を 2000 年で終了する', (r: DomainRoot) => buildEndHereIntent(fid('F'), anchorIdOf(r, 'F', 1500), Y(2000))],
    ['F の 1500 年の歴史の錨に 2000 年の終わりを打つ', (r: DomainRoot) => buildSetEndIntent(fid('F'), anchorIdOf(r, 'F', 1500), Y(2000))],
  ])('輪にならない編集（%s）は、今までどおり確定する', (_label, intentOf) => {
    const root = swapped();
    const tried = tryInterval(root, intentOf(root));
    expect(tried.outcome).toBe('committed');
    expect(cyclesOf(tried.root)).toEqual([]);
  });

  it('B の 1500 年の歴史の錨を削除しても輪にはならない。その年の B を集約地物 ＋ 直轄領に戻すと記録が変わらないので、そのことで断る（問 2 の段 Q2-12a）', () => {
    const root = swapped();
    const tried = tryInterval(root, buildDeleteAnchorIntent(fid('B'), anchorIdOf(root, 'B', 1500)));
    expect(tried.outcome === 'refused' ? tried.reason.code : tried.outcome).toBe('deleteChangesNothing');
  });

  it('ほかの理由で断る編集（B の 2500 年の歴史の錨を削除する）は、その理由のまま断る', () => {
    const root = swapped();
    const tried = tryInterval(root, buildDeleteAnchorIntent(fid('B'), anchorIdOf(root, 'B', 2500)));
    expect(tried.outcome === 'refused' ? tried.reason.code : tried.outcome).toBe('extendedShapeDiffers');
  });
});

describe('B346: 終わりを外す・後ろへ延ばすで、戻した下位領域を通って輪になる編集を断る', () => {
  /**
   * 1000 年に F を A の下へ、1200 年に B を F の下へ移し、F を 2000 年で終了させた後、2500 年に A を B の下へ移した
   * 記録。1200 年から 2000 年までは B ＜ F ＜ A、2500 年からは A ＜ B（F は存在しないので B は最上位）。F の終了年を
   * 外すと、F は A の下に、B も F の下に戻るので、2500 年から B ＜ F ＜ A ＜ B になる。
   */
  function ended(): DomainRoot {
    const moved = reparentAt(reparentAt(flat(), 1000, 'F', 'A'), 1200, 'B', 'F');
    return reparentAt(commitInterval(moved, buildEndHereIntent(fid('F'), anchorIdOf(moved, 'F', 1200), Y(2000))), 2500, 'A', 'B');
  }

  it('見本の記録では、どの年でも所属は輪にならない', () => {
    expect(cyclesOf(ended())).toEqual([]);
  });

  it('F の終わりを外すと、2500 年に上位領域 A が F の下に居ることになるので断る', () => {
    const root = ended();
    expectRefusedAsParentBelowSelf(tryInterval(root, buildSetEndIntent(fid('F'), lastEndedAnchorIdOf(root, 'F'), null)), 2500, 'A');
  });

  it('F の終わりを 3000 年へ延ばしても、同じ理由で断る', () => {
    const root = ended();
    expectRefusedAsParentBelowSelf(tryInterval(root, buildSetEndIntent(fid('F'), lastEndedAnchorIdOf(root, 'F'), Y(3000))), 2500, 'A');
  });

  it('B が 2500 年から独立していて輪にならない記録では、F の終わりを延ばせない理由として、元の下位領域 B がまだ居ることを言う', () => {
    const moved = reparentAt(reparentAt(reparentAt(flat(), 2500, 'A', 'B'), 1000, 'F', 'A'), 1200, 'B', 'F');
    const kept = commitInterval(moved, buildEndHereIntent(fid('F'), anchorIdOf(moved, 'F', 1200), Y(2000)));
    // 残った 2500 年の F の歴史の錨も削除し、F が 2000 年で終わったきりの記録にする。
    const root = commitInterval(kept, buildDeleteAnchorIntent(fid('F'), anchorIdOf(kept, 'F', 2500)));
    const tried = tryInterval(root, buildSetEndIntent(fid('F'), lastEndedAnchorIdOf(root, 'F'), Y(3000)));
    expect(tried.outcome === 'refused' ? tried.reason : tried.outcome).toEqual({ code: 'leafPeriodFormerChildrenPresent', featureIds: ['B'] });
    // 終了年を消すだけなら、B のない 2500 年からの F は存在しないので、循環にも重なりにもならず確定する（B435）。
    const cleared = tryInterval(root, buildSetEndIntent(fid('F'), lastEndedAnchorIdOf(root, 'F'), null));
    expect(cleared.outcome).toBe('committed');
    expect(cyclesOf(cleared.root)).toEqual([]);
    expect([2400, 2600].map((year) => featuresAt(cleared.root, Y(year)).some((f) => f.id === fid('F')))).toEqual([true, false]);
  });

  it('F の終わりを 2400 年へ延ばすのは、A が B の下へ入る 2500 年より前までなので確定する', () => {
    const root = ended();
    const tried = tryInterval(root, buildSetEndIntent(fid('F'), lastEndedAnchorIdOf(root, 'F'), Y(2400)));
    expect(tried.outcome).toBe('committed');
    expect(cyclesOf(tried.root)).toEqual([]);
    expect(featuresAt(tried.root, Y(2200)).find((f) => f.id === fid('B'))?.parentId).toBe(fid('F'));
  });
});

describe('B346: 輪を持ったまま開いた記録（直す前のアプリが書いたファイル）', () => {
  /** {@link swapped} から F の 2500 年の歴史の錨を抜いた記録（直す前の確定が書いた形）。2500 年から B と F が輪になる。 */
  function broken(): DomainRoot {
    const root = swapped();
    return {
      ...root,
      histories: root.histories.map((h) =>
        h.featureId === fid('F')
          ? { featureId: h.featureId, series: { entries: h.series.entries.filter((e) => e.start.year !== 2500) } }
          : h,
      ),
    };
  }

  it('見本の記録は、2500 年から B と F が輪になっている', () => {
    expect(cyclesOf(broken())).toEqual([[['B', 'F'], 2500]]);
  });

  it('輪になっている年の所属を変えない編集（F の 1500 年の歴史の錨の開始年を 1400 年へ動かす）は断らない', () => {
    const root = broken();
    const tried = tryInterval(root, buildChangeStartIntent(fid('F'), anchorIdOf(root, 'F', 1500), Y(1400)));
    expect(tried.outcome).toBe('committed');
  });

  it('輪を解く編集（F の 1500 年の歴史の錨を削除する）は確定し、輪が無くなる', () => {
    const root = broken();
    const tried = tryInterval(root, buildDeleteAnchorIntent(fid('F'), anchorIdOf(root, 'F', 1500)));
    expect(tried.outcome).toBe('committed');
    expect(cyclesOf(tried.root)).toEqual([]);
  });
});
