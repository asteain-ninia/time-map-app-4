// 問 2 の段 Q2-2: 画面が「その地物がどの年に存在するか」を答える所は、歴史の錨をじかに歩かず、地図・一覧と同じ
// 読み取り（`domain/hierarchy/existence.ts`）で答える。
//
// 材料は、連合 U ＞ 国 N ＞ 州 A（1000 年〜）で、**国 N だけを 1500 年で終わらせた**記録。確定は U の歴史の錨を
// 切らない。地図と一覧は U を 1500 年から出さないので、右の欄・時間軸・押す前の確認も同じ答えを出す。
// N の終了年を消した記録では、U は続く。

import { act, render, renderHook, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { aggregate, anchorOf, fid, leafTile } from '../domain/deletion/fixtures';
import { createLeafFeature, FEATURE_KIND } from '../domain/feature';
import { projectOf } from '../domain/persistence/fixtures';
import type { DomainProject } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { normalize } from '../domain/time/normalized';
import { timePointYear } from '../domain/time/time-point';

import { previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { createLiveExistenceResolver } from './live-existence';
import { featuresAt } from './live-lookup';
import { anchorDeleteImpactView } from './property/AnchorList';
import { absentStateText, upcomingEndText } from './property/existence-label';
import { absenceKindOf, anchorDeleteOutcomeAcross, existenceStatusAt } from './property/existence-status';
import { detailLifetimeLabel } from './property/detail-lifetime';
import { buildDeleteAnchorIntent, endHereTargetOf } from './property/interval-edit';
import { PROPERTY_STRINGS } from './property/messages';
import { buildSidebarContent } from './shell/SidebarContent';
import { Sidebar } from './shell/Sidebar';
import { createSessionStore, TIME_CHANGE_SOURCE } from './state/store';
import { viewFromTimePoints } from './time/timebar';
import { endAtAnchorRefusal } from './timeline/end-at-anchor';
import { useAnchorLane } from './timeline/useAnchorLane';
import { reappearsAfterSliceDelete } from './vertex-delete';

const calendar = getCalendar('gregorian');
const y = timePointYear;
const U = fid('U');
const N = fid('N');
const A = fid('A');

/** 連合 U ＞ 国 N ＞ 州 A（1000 年〜）。`nEnd` があれば国 N だけをその年で終わらせる（U の歴史の錨は切らない）。 */
function chain(nEnd: number | null): DomainProject {
  const a = leafTile('A', 0, 0, 10, 10, 'N');
  return projectOf([
    { featureId: U, series: { entries: [{ anchor: anchorOf('u-1000', [aggregate('U')], []), start: y(1000), end: null, secondary: false }] } },
    {
      featureId: N,
      series: {
        entries: [
          { anchor: anchorOf('n-1000', [aggregate('N', 'U')], []), start: y(1000), end: nEnd === null ? null : y(nEnd), secondary: false },
        ],
      },
    },
    { featureId: A, series: { entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: y(1000), end: null, secondary: false }] } },
  ]);
}

const noChildren = PROPERTY_STRINGS.derivedAbsenceCause('no-children', false);

describe('切っていない記録でも、画面の読み手は地図と同じ年を答える（問 2 の段 Q2-2）', () => {
  it('前提: 地図と一覧は、連合 U を 1500 年から出さない（歴史の錨は続いている）', () => {
    const root = chain(1500);
    expect(featuresAt(root, y(1400)).some((f) => f.id === U)).toBe(true);
    expect(featuresAt(root, y(1600)).some((f) => f.id === U)).toBe(false);
    expect(featuresAt(chain(null), y(1600)).some((f) => f.id === U)).toBe(true);
  });

  it('右の欄: U を選ぶと、1600 年は「下位領域が存在しないので、1500年から存在しません」、「続く」は 1000年 → 1500年', () => {
    const store = createSessionStore<DomainProject>({
      initialDomain: chain(1500),
      initial: { currentTime: y(1400), activeFeature: U },
    });
    const sidebar = buildSidebarContent<DomainProject>({
      store,
      getRoot: () => store.getState().domain,
      getTime: () => store.getState().currentTime,
      calendar,
      editDispatch: { dispatchEdit: () => {} },
    });
    render(<Sidebar {...sidebar} />);
    const panel = screen.getByTestId('sidebar-panel-properties');
    // 存在する年（1400 年）: 「続く」の行は読み取った年。終了年が無いので「終わります」とは
    // 表示しない。
    expect(within(panel).getByTestId('existence-value')).toHaveTextContent('1000年 → 1500年');
    expect(within(panel).getByTestId('existence-value')).not.toHaveTextContent(PROPERTY_STRINGS.existenceOpenEnd);
    // 存在しない年（1600 年）: 選んだまま、存在しない理由と年を言う。
    act(() => store.getState().setCurrentTime(y(1600), TIME_CHANGE_SOURCE.NumericJump));
    expect(within(panel).getByTestId('property-absent')).toBeInTheDocument();
    expect(within(panel).getByTestId('end-here-state')).toHaveTextContent(
      PROPERTY_STRINGS.derivedEndedState(noChildren, '1500年'),
    );
    // N の終了年を消した記録へ差し替えると、U は 1600 年にも存在し、「続く」は継続中。
    act(() => store.setState({ domain: chain(null) }));
    expect(within(panel).queryByTestId('property-absent')).toBeNull();
    expect(within(panel).getByTestId('existence-value')).toHaveTextContent('1000年 → 継続中');
  });

  it('右の欄: どの年にも存在しない地物には、「存在する年へ移ると」と言わず、どの年にも存在しないと言う', () => {
    const base = chain(1500);
    const E = fid('E');
    const root = projectOf([
      ...base.histories,
      { featureId: E, series: { entries: [{ anchor: anchorOf('e-1000', [aggregate('E')], []), start: y(1000), end: null, secondary: false }] } },
    ]);
    const store = createSessionStore<DomainProject>({ initialDomain: root, initial: { currentTime: y(1200), activeFeature: E } });
    const sidebar = buildSidebarContent<DomainProject>({
      store,
      getRoot: () => store.getState().domain,
      getTime: () => store.getState().currentTime,
      calendar,
      editDispatch: { dispatchEdit: () => {} },
    });
    render(<Sidebar {...sidebar} />);
    const panel = screen.getByTestId('sidebar-panel-properties');
    expect(within(panel).getByTestId('end-here-state')).toHaveTextContent(PROPERTY_STRINGS.derivedNeverState(noChildren));
    expect(within(panel).queryByTestId('property-absent-year')).toBeNull();
  });

  it('詳細のパネルの「続く」も同じ文', () => {
    expect(detailLifetimeLabel(chain(1500), U, calendar)).toBe('1000年 → 1500年');
    expect(detailLifetimeLabel(chain(null), U, calendar)).toBe('1000年 → 継続中');
  });

  it('時間軸: 存在の帯は 1500 年で切れ、見出しは 1600 年を「もう存在しない」と読む。歴史の錨の印は記録のまま', () => {
    const lane = (root: DomainProject, year: number) => {
      const store = createSessionStore<DomainProject>({
        initialDomain: root,
        initial: { activeFeature: U, currentTime: y(year) },
      });
      const view = viewFromTimePoints(y(0), y(2000), 1000, calendar);
      const getRoot = (): DomainProject => store.getState().domain;
      return renderHook(() => useAnchorLane(store, view, calendar, y(0), getRoot)).result.current;
    };
    const cut = lane(chain(1500), 1600);
    expect(cut.source.runs).toEqual([
      { startDay: normalize(y(1000), calendar), endDay: normalize(y(1500), calendar) },
    ]);
    expect(cut.entries.map((e) => e.start.year)).toEqual([1000]);
    expect(existenceStatusAt(cut.existenceIndex, cut.featureId, y(1600)).kind).toBe('ended');
    // 終了年が書かれていないので、見出しのバッジは「終わっています」ではなく「存在しません」の側。国 N は終了年の側。
    expect(absenceKindOf(existenceStatusAt(cut.existenceIndex, U, y(1600)))).toBe('unrecorded');
    expect(absenceKindOf(existenceStatusAt(cut.existenceIndex, N, y(1600)))).toBe('ended');
    expect(absenceKindOf(existenceStatusAt(cut.existenceIndex, U, y(900)))).toBe('not-yet');
    expect(absenceKindOf(existenceStatusAt(cut.existenceIndex, U, y(1400)))).toBeNull();
    // 終わりのある系列なので、「歴史の節目が 0 年にしかない」の案内は出さない。
    expect(cut.onlyOrigin).toBe(false);
    const whole = lane(chain(null), 1600);
    expect(whole.source.runs).toEqual([{ startDay: normalize(y(1000), calendar), endDay: null }]);
    expect(existenceStatusAt(whole.existenceIndex, whole.featureId, y(1600)).kind).toBe('present');
  });

  it('［○年で終了する］: 存在しない年の U は断り、存在する年は U 自身の歴史の錨へ終わりを打つ', () => {
    const root = chain(1500);
    expect(endHereTargetOf(root, U, y(1600), calendar)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.endHereGoneWhileAsking('1600年'),
    });
    const present = endHereTargetOf(root, U, y(1400), calendar);
    expect(present.kind).toBe('present');
    if (present.kind === 'present') expect(present.entry).toBe(root.histories[0]!.series.entries[0]);
    // N の終了年を消した記録では、1600 年にも押せる。
    expect(endHereTargetOf(chain(null), U, y(1600), calendar).kind).toBe('present');
    // 最初に存在する年より前は、始まる年を言う。
    expect(endHereTargetOf(root, U, y(900), calendar)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.notYetState('1000年'),
    });
  });

  it('時間軸の錨の右クリックの「○年に終わったことにする」: 存在しない年の錨は、理由を分けて断る', () => {
    // U の歴史の錨を 1000 年と 1700 年の 2 本にする（1700 年の錨の年に、U は存在しない）。
    const base = chain(1500);
    const u1700 = { anchor: anchorOf('u-1700', [aggregate('U')], []), start: y(1700), end: null, secondary: false };
    const root = projectOf(
      base.histories.map((h) => (h.featureId === U ? { featureId: U, series: { entries: [...h.series.entries, u1700] } } : h)),
    );
    expect(endAtAnchorRefusal(root, U, u1700, calendar)).toBe('absent');
    // 最初の錨（現れたばかり）は、何も残らない。
    expect(endAtAnchorRefusal(root, U, root.histories[0]!.series.entries[0]!, calendar)).toBe('endNotAfterStart');
    // 下位領域が続く記録の 1700 年の錨は、その錨を削除して 1 つ古い歴史の錨を終了させるので
    // 拒否しない。
    const whole = projectOf(
      chain(null).histories.map((h) => (h.featureId === U ? { featureId: U, series: { entries: [...h.series.entries, u1700] } } : h)),
    );
    expect(endAtAnchorRefusal(whole, U, u1700, calendar)).toBeNull();
  });

  it('選んでいる印: どの年にも存在しない地物は、歴史の錨があっても「どこかの年に存在する」と答えない', () => {
    // 下位領域を一度も持たない集約地物 E と、1000〜1500 年だけ存在する U。
    const base = chain(1500);
    const root = projectOf([
      ...base.histories,
      { featureId: fid('E'), series: { entries: [{ anchor: anchorOf('e-1000', [aggregate('E')], []), start: y(1000), end: null, secondary: false }] } },
    ]);
    const resolver = createLiveExistenceResolver(() => root);
    expect(resolver.featureExistsInAnyYear?.(U)).toBe(true);
    expect(resolver.featureExistsInAnyYear?.(fid('E'))).toBe(false);
    expect(resolver.featureExistsInAnyYear?.(fid('nowhere'))).toBe(false);
    // どの年で引いても、地図には居ない。
    for (const year of [900, 1000, 1400, 2000]) expect(resolver.featureExistsAt(fid('E'), y(year))).toBe(false);
  });
});

describe('形が成り立たなくなって消える地物が再び現れる年は、存在する年で答える（問 2 の段 Q2-2）', () => {
  function directDomain(start: number) {
    const tile = leafTile('D', 0, 0, 10, 10, 'B');
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
    const feature = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
      parentId: fid('B'),
      directDomain: true,
    });
    return { anchor: anchorOf(`d-${String(start)}`, [feature], tile.vertices), start: y(start), end: null, secondary: false };
  }
  /**
   * 直轄領 D の歴史の錨は 1000 年と 1200 年。上位領域 B は `bStarts` の年から集約地物（下位領域は A と D）で、`bEnd` が
   * あれば最初の記録はその年で終わる。`thenLeaf` なら、そこから 1 枚の面になる。
   */
  function world(bStarts: readonly number[], bEnd: number | null, thenLeaf = false): DomainProject {
    const plain = leafTile('B', 0, 0, 10, 10);
    const a = leafTile('A', 20, 0, 10, 10, 'B');
    return projectOf([
      {
        featureId: fid('B'),
        series: {
          entries: [
            ...bStarts.map((start, i) => ({
              anchor: anchorOf(`b-${String(start)}`, [aggregate('B')], []),
              start: y(start),
              end: i === 0 && bEnd !== null ? y(bEnd) : null,
              secondary: false,
            })),
            ...(thenLeaf && bEnd !== null ? [{ anchor: anchorOf('b-plain', [plain.feature], plain.vertices), start: y(bEnd), end: null, secondary: false }] : []),
          ].sort((p, q) => p.start.year - q.start.year),
        },
      },
      { featureId: fid('A'), series: { entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: y(1000), end: null, secondary: false }] } },
      { featureId: fid('D'), series: { entries: [directDomain(1000), directDomain(1200)] } },
    ]);
  }

  it('後の歴史の錨の年に存在するなら、今までどおりその年', () => {
    expect(reappearsAfterSliceDelete(world([1000], null), fid('D'), y(1100), calendar)).toEqual(y(1200));
  });

  it('後の歴史の錨の年に上位領域が 1 枚の面なら、上位領域が再び現れる年を言う', () => {
    // B は 1000〜1150 年と 1300 年〜に集約地物で、間は 1 枚の面。D の 1200 年の錨の年に D は存在しないので、1300
    // 年から再び現れる。
    const root = world([1000, 1300], 1150, true);
    expect(featuresAt(root, y(1250)).some((f) => f.id === fid('D'))).toBe(false);
    expect(featuresAt(root, y(1300)).some((f) => f.id === fid('D'))).toBe(true);
    expect(reappearsAfterSliceDelete(root, fid('D'), y(1100), calendar)).toEqual(y(1300));
  });

  it('後の歴史の錨のどの年にも存在しなければ null', () => {
    expect(reappearsAfterSliceDelete(world([1000], 1150, true), fid('D'), y(1100), calendar)).toBeNull();
  });

  it('上位領域が終わった後の歴史の錨の年には、最上位の地物として再び現れる', () => {
    expect(reappearsAfterSliceDelete(world([1000], 1150), fid('D'), y(1100), calendar)).toEqual(y(1200));
  });
});

// 形をなくした年の記録（地物の載っていない歴史の錨）の後は、右サイドバーの見出しと「続く」の行・時間軸の存在の帯・
// 地図が同じ結果を表示する。歴史の錨が年を含むことと地物が載っていることを、読む箇所ごとに違う基準で解釈しない
// （教訓 §5.114）。
describe('形を無くした年の記録（地物の載っていない歴史の錨）でも、読み手は地図と同じ年を答える', () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const shapeless = { anchor: anchorOf('a-250', [], []), start: y(250), end: null, secondary: false };
  const root = projectOf([
    { featureId: fid('a'), series: { entries: [{ anchor: anchorOf('a-0', [a.feature], a.vertices), start: y(0), end: null, secondary: false }, shapeless] } },
  ]);

  it('「続く」の行と時間軸の存在の帯は、形を無くした年で終わる', () => {
    expect(featuresAt(root, y(300)).some((f) => f.id === fid('a'))).toBe(false);
    expect(detailLifetimeLabel(root, fid('a'), calendar)).toBe('0年 → 250年');
    const store = createSessionStore<DomainProject>({ initialDomain: root, initial: { activeFeature: fid('a'), currentTime: y(100) } });
    const view = viewFromTimePoints(y(0), y(2000), 1000, calendar);
    const getRoot = (): DomainProject => store.getState().domain;
    const lane = renderHook(() => useAnchorLane(store, view, calendar, y(0), getRoot)).result.current;
    expect(lane.source.runs).toEqual([{ startDay: normalize(y(0), calendar), endDay: normalize(y(250), calendar) }]);
    // 歴史の錨の印は 2 本とも出す（記録そのもの）。
    expect(lane.entries.map((e) => e.start.year)).toEqual([0, 250]);
  });

  it('形を無くした年には、終わったことにできない（右の欄と同じく、時間軸の錨の右クリックも断る）', () => {
    expect(endHereTargetOf(root, fid('a'), y(300), calendar)).toEqual({
      kind: 'refused',
      message: PROPERTY_STRINGS.endHereGoneWhileAsking('300年'),
    });
    expect(endAtAnchorRefusal(root, fid('a'), shapeless, calendar)).toBe('absent');
    expect(endHereTargetOf(root, fid('a'), y(100), calendar).kind).toBe('present');
  });
});

// 歴史の錨を削除する前の確認は、削除の前後で存在する年が変わらないなら、変わらないことと、存在しない理由を表示する。
// 歴史の錨の並びを理由にした文（「1 つ前の記録はこの年より前に終わっている」「最初の記録なので」「どの年にも存在
// しなくなります」）は表示しない。画面と同じ順（App の describeAnchorDelete: 確定の空打ち →
// `anchorDeleteOutcomeAcross` → `anchorDeleteImpactView`）で組み立てる。
describe('歴史の錨を削除する前の確認は、削除の前から存在しない年を、歴史の錨の並びのせいにしない', () => {
  /** 地物 `id` の `index` 番目の歴史の錨を削除する前の確認の、結果の行（「記録が 1 件消えます」の後ろ）。 */
  function deleteLines(root: DomainProject, id: string, index: number): readonly string[] {
    const entry = root.histories.find((h) => h.featureId === fid(id))!.series.entries[index]!;
    // 前提: 削除する歴史の錨の年に、この地物は地図に居ない。
    expect(featuresAt(root, entry.start).some((f) => f.id === fid(id))).toBe(false);
    const preview = previewAnchorIntervalForRoot(root, buildDeleteAnchorIntent(fid(id), entry.anchor.id));
    if (!preview.ok) throw new Error(`確定が断った: ${JSON.stringify(preview.reason)}`);
    // 削除の前後で、この地物が地図に出る年は変わらない。
    for (const year of [entry.start.year - 1, entry.start.year, entry.start.year + 1, 1300, 2000]) {
      expect(featuresAt(preview.finalState, y(year)).some((f) => f.id === fid(id)), String(year)).toBe(
        featuresAt(root, y(year)).some((f) => f.id === fid(id)),
      );
    }
    const outcome = anchorDeleteOutcomeAcross(root.histories, preview.finalState.histories, fid(id), entry.start, calendar);
    const lines = anchorDeleteImpactView(entry.start, [], outcome).groups[0]!.lines;
    expect(lines[0]).toBe(PROPERTY_STRINGS.anchorDeleteLineRecord(`${String(entry.start.year)}年`));
    return lines.slice(1);
  }
  const anchorAt = (id: string, year: number, features: Parameters<typeof anchorOf>[1], end: number | null = null) => ({
    anchor: anchorOf(`${id}-${String(year)}`, features, []),
    start: y(year),
    end: end === null ? null : y(end),
    secondary: false,
  });
  const parentNotAggregate = PROPERTY_STRINGS.derivedAbsenceCause('parent-not-aggregate', false);

  it('下位領域が 1500 年に終わった連合 U の 1700 年の錨: 終了年の無い 1 つ前の記録を「終わっている」と言わない', () => {
    const a = leafTile('A', 0, 0, 10, 10, 'N');
    const root = projectOf([
      { featureId: U, series: { entries: [anchorAt('u', 1000, [aggregate('U')]), anchorAt('u', 1700, [aggregate('U')])] } },
      { featureId: N, series: { entries: [anchorAt('n', 1000, [aggregate('N', 'U')])] } },
      { featureId: A, series: { entries: [{ anchor: anchorOf('a-1000', [a.feature], a.vertices), start: y(1000), end: y(1500), secondary: false }] } },
    ]);
    expect(deleteLines(root, 'U', 1)).toEqual([PROPERTY_STRINGS.anchorDeleteLineUnchanged('1700年', noChildren)]);
  });

  it('上位領域が 300 年から末端地物になった直轄領 D の 400 年の錨: 理由は上位領域', () => {
    const a = leafTile('A', 20, 0, 10, 10, 'B');
    const bLeaf = leafTile('B', 40, 0, 10, 10);
    const tile = leafTile('D', 0, 0, 10, 10, 'B');
    if (tile.feature.kind !== FEATURE_KIND.Leaf) throw new Error('leaf');
    const d = createLeafFeature(tile.feature.id, tile.feature.attributes, tile.feature.color, tile.feature.shape, {
      parentId: fid('B'),
      directDomain: true,
    });
    const dAt = (year: number) => ({ anchor: anchorOf(`d-${String(year)}`, [d], tile.vertices), start: y(year), end: null, secondary: false });
    const root = projectOf([
      {
        featureId: fid('B'),
        series: {
          entries: [
            anchorAt('b', 0, [aggregate('B')], 300),
            { anchor: anchorOf('b-300', [bLeaf.feature], bLeaf.vertices), start: y(300), end: null, secondary: false },
          ],
        },
      },
      { featureId: fid('A'), series: { entries: [{ anchor: anchorOf('a-0', [a.feature], a.vertices), start: y(0), end: y(300), secondary: false }] } },
      { featureId: fid('D'), series: { entries: [dAt(0), dAt(400)] } },
    ]);
    expect(deleteLines(root, 'D', 1)).toEqual([PROPERTY_STRINGS.anchorDeleteLineUnchanged('400年', parentNotAggregate)]);
  });

  it('下位領域が 1200 年からの集約地物 P の 1100 年の錨（最初の錨ではない）: 「最初の記録なので」と言わない', () => {
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const root = projectOf([
      { featureId: fid('P'), series: { entries: [anchorAt('p', 1000, [aggregate('P')]), anchorAt('p', 1100, [aggregate('P')])] } },
      { featureId: fid('C'), series: { entries: [{ anchor: anchorOf('c-1200', [c.feature], c.vertices), start: y(1200), end: null, secondary: false }] } },
    ]);
    expect(deleteLines(root, 'P', 1)).toEqual([PROPERTY_STRINGS.anchorDeleteLineUnchanged('1100年', noChildren)]);
  });

  it('下位領域を一度も持たない集約地物 E の 500 年の錨: 「どの年にも存在しなくなります」と言わない', () => {
    const root = projectOf([
      { featureId: fid('E'), series: { entries: [anchorAt('e', 0, [aggregate('E')]), anchorAt('e', 500, [aggregate('E')])] } },
    ]);
    expect(deleteLines(root, 'E', 1)).toEqual([PROPERTY_STRINGS.anchorDeleteLineUnchanged('500年', noChildren)]);
  });
});

// 消した年に存在していた地物が存在しなくなる理由は、それより前に存在しなくなった年からではなく、消した年で引く。
// 集約地物 P の歴史の錨は 0〜50 年と 100 年以降。下位領域 C は 0〜10 年、D は 100
// 年以降に存在する（P は 0〜10 年と 100 年以降に存在する）。100 年の歴史の錨を消すと、100 年に P の記録はない（1 つ
// 前の記録は 50 年で終わっている）。「下位領域が存在しないので」は 10〜50 年の理由であり、100 年の理由ではない。
describe('歴史の錨を削除する前の確認は、存在しなくなる理由を、消した年で引く', () => {
  it('1 つ前の記録が先に終わっている年の錨: 前の年の理由（下位領域が存在しない）を言わず、「1 つ前の記録は終わっている」と言う', () => {
    const P = fid('P');
    const c = leafTile('C', 0, 0, 10, 10, 'P');
    const d = leafTile('D', 20, 0, 10, 10, 'P');
    const root = projectOf([
      {
        featureId: P,
        series: {
          entries: [
            { anchor: anchorOf('p-0', [aggregate('P')], []), start: y(0), end: y(50), secondary: false },
            { anchor: anchorOf('p-100', [aggregate('P')], []), start: y(100), end: null, secondary: false },
          ],
        },
      },
      { featureId: fid('C'), series: { entries: [{ anchor: anchorOf('c-0', [c.feature], c.vertices), start: y(0), end: y(10), secondary: false }] } },
      { featureId: fid('D'), series: { entries: [{ anchor: anchorOf('d-100', [d.feature], d.vertices), start: y(100), end: null, secondary: false }] } },
    ]);
    expect([5, 20, 100].map((year) => featuresAt(root, y(year)).some((f) => f.id === P))).toEqual([true, false, true]);
    const entry = root.histories[0]!.series.entries[1]!;
    const preview = previewAnchorIntervalForRoot(root, buildDeleteAnchorIntent(P, entry.anchor.id));
    if (!preview.ok) throw new Error(`確定が断った: ${JSON.stringify(preview.reason)}`);
    // 削除の後: 100 年に P は地図に居らず、P の歴史の錨も 100 年を覆わない。
    expect(featuresAt(preview.finalState, y(100)).some((f) => f.id === P)).toBe(false);
    expect(preview.finalState.histories.find((h) => h.featureId === P)?.series.entries.map((e) => [e.start.year, e.end?.year ?? null])).toEqual([[0, 50]]);
    const outcome = anchorDeleteOutcomeAcross(root.histories, preview.finalState.histories, P, entry.start, calendar);
    expect(outcome).toEqual({ kind: 'absent', reappearsAt: null });
    expect(anchorDeleteImpactView(entry.start, [], outcome).groups[0]!.lines.slice(1)).toEqual([
      PROPERTY_STRINGS.anchorDeleteLineGap('この年', null),
    ]);
  });
});

describe('文の言い分け', () => {
  it('存在する年・状態が分からないときは、存在しない理由の文を出さない', () => {
    expect(absentStateText({ kind: 'present', endsAt: null, endCause: null })).toBeNull();
    expect(absentStateText({ kind: 'unknown' })).toBeNull();
    expect(upcomingEndText({ kind: 'ended', endedAt: y(1500), reappearsAt: null, cause: null })).toBeNull();
  });

  it('直轄領の理由は、上位領域が集約地物として存在しないこと', () => {
    const cause = PROPERTY_STRINGS.derivedAbsenceCause('parent-not-aggregate', false);
    expect(absentStateText({ kind: 'ended', endedAt: y(2000), reappearsAt: y(2500), cause: 'parent-not-aggregate' })).toBe(
      PROPERTY_STRINGS.derivedEndedStateReappears(cause, '2000年', '2500年'),
    );
    expect(upcomingEndText({ kind: 'present', endsAt: y(2000), endCause: 'parent-not-aggregate' })).toBe(
      PROPERTY_STRINGS.derivedEndFuture(PROPERTY_STRINGS.derivedAbsenceCause('parent-not-aggregate', true), '2000年'),
    );
  });
});
