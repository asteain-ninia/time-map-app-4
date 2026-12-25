// 合体（結合）で下位領域を全て失った上位領域と、下位領域が居なくなった結果地物は、記録を切らず、その年に存在しないと
// 読む（問 2 の段 Q2-9c。所有者の答え 2026-12-11「自動の消滅は記録せず、表示のたびに読み取る」）。合体の後の編集で
// 下位領域が居る年が増えれば、その年から存在する。
//
// 確定は画面と同じ道（提案 → 本物の束ね）を通す。最後の 1 本は、合体の道具・確認の画面・保存・開き直し・存続期間の欄まで
// App を通す。
//
//   npx vitest run src/ui/merge/merge-emptied-returns.test.tsx

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { parentExisting, parentNone, type ParentDecision } from '../../domain/affiliation/decision';
import { createBasicAttributes, createColorInfo } from '../../domain/attributes';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { aggregate, fid, history, leafTile } from '../../domain/deletion/fixtures';
import type { LeafFeature } from '../../domain/feature';
import { existenceIndexOf, existenceIntervals } from '../../domain/hierarchy/existence';
import { asFeatureId, asRingId, asVertexId } from '../../domain/ids';
import { PROPERTY_DECISION } from '../../domain/merge/decision';
import { buildMergeProposal, MERGE_STATUS, toMergeEditProposal } from '../../domain/merge/index';
import {
  PARSE_OUTCOME,
  checkConsistency,
  manifestToProject,
  parseManifest,
  projectsEqual,
  serialize,
  type DomainProject,
} from '../../domain/persistence/index';
import { checkBeforeSave } from '../../domain/persistence/pre-save';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYear, type TimePoint } from '../../domain/time/time-point';
import { createLiveMergeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { createLiveIntervalBinding } from '../consistency-interval-binding';
import { buildEmptyProject } from '../file-ops/save-context';
import { loadedResponse, mountApp } from '../fixtures-app-bench';
import { featuresAt, verticesAt } from '../live-lookup';
import { buildDeleteAnchorIntent, buildSetEndIntent, type AnchorIntervalEditIntent } from '../property/index';
import { commitMove } from '../reparent/fixtures-commit-move';
import { COMMAND_ID } from '../shell/commands';
import { mergeEmptiedNotice } from './merge-emptied-notice';
import type { SessionStore } from '../state/store';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('../state/store', async (importActual) => {
  const actual = await importActual<typeof import('../state/store')>();
  return {
    ...actual,
    createSessionStore: (options: never) => {
      const store: unknown = actual.createSessionStore(options);
      captured.stores.push(store);
      return store;
    },
  };
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const calendar = getCalendar('gregorian');
const Y = timePointYear;

const project = (histories: DomainProject['histories']): DomainProject => ({ ...buildEmptyProject(), histories });

/** `at` に `targetIds` を合体し、結果地物 R を `decision` の下に置いて確定した記録。 */
function commitMerge(root: DomainProject, at: TimePoint, targetIds: readonly string[], decision: ParentDecision): DomainProject {
  let minted = 0;
  const next = (prefix: string): string => `${prefix}-${String((minted += 1))}`;
  const ids = {
    nextFeatureId: () => asFeatureId('R'),
    nextVertexId: () => asVertexId(next('merged-v')),
    nextRingId: () => asRingId(next('merged-r')),
  };
  const built = buildMergeProposal({
    features: featuresAt(root, at),
    vertices: verticesAt(root, at),
    targetIds: targetIds.map(fid),
    parentDecision: decision,
    propertyDecision: {
      kind: PROPERTY_DECISION.New,
      properties: { attributes: createBasicAttributes('R', 0, 1), color: createColorInfo(true, '#102030', '#405060', '#708090') },
    },
    ids,
  });
  if (built.status !== MERGE_STATUS.Proposal) throw new Error(`合体の提案が断られた: ${JSON.stringify(built)}`);
  const result = createLiveMergeBinding({ getRoot: () => root as DomainRoot, ...ids }).startProcess(
    toMergeEditProposal(built.proposal, at),
  );
  if (result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${JSON.stringify(result.status)}`);
  return result.state;
}

function editInterval(root: DomainProject, intent: AnchorIntervalEditIntent): DomainProject {
  const begun = createLiveIntervalBinding({ getRoot: () => root as DomainRoot }).start(intent);
  if (!begun.ok) throw new Error(`存続期間の編集が断られた: ${JSON.stringify(begun)}`);
  if (begun.result.status !== PROCESS_STATUS.Committed) throw new Error(`確定しなかった: ${begun.result.status}`);
  return begun.result.state;
}

/** 地物 `id` の、終わりの書いてある最後の歴史の錨の終わりを消す。 */
function clearEnd(root: DomainProject, id: string): DomainProject {
  const entry = root.histories.find((h) => h.featureId === fid(id))?.series.entries.filter((e) => e.end !== null).at(-1);
  if (entry === undefined) throw new Error(`${id} に終わりが無い`);
  return editInterval(root, buildSetEndIntent(fid(id), entry.anchor.id, null));
}

/** その年に存在する地物の「id^読まれる上位領域」（並べ替え済み）。 */
function standing(root: DomainProject, year: number): string[] {
  const features = featuresAt(root, Y(year));
  const ids = new Set(features.map((f) => f.id));
  return features
    .map((f) => `${String(f.id)}^${f.parentId !== undefined && ids.has(f.parentId) ? String(f.parentId) : '-'}`)
    .sort();
}

/** その地物が存在する区間（「開始-終わり」。終わりなしは空）。 */
function existsIn(root: DomainProject, id: string): string[] {
  return existenceIntervals(existenceIndexOf(root.histories, calendar), fid(id)).map(
    (iv) => `${String(iv.start.year)}-${iv.end === null ? '' : String(iv.end.year)}`,
  );
}

function reopened(root: DomainProject): DomainProject {
  const parsed = parseManifest(JSON.parse(JSON.stringify(serialize(root))));
  if (parsed.outcome !== PARSE_OUTCOME.Ok) throw new Error('開き直せない');
  return manifestToProject(parsed.manifest);
}

/** データ整合性チェックも保存の前の確認も何も言わず、保存して開き直しても同じ。 */
function expectClean(root: DomainProject): void {
  expect(checkConsistency(root, calendar).inconsistencies).toEqual([]);
  expect(checkBeforeSave(root, calendar)).toEqual([]);
  const again = reopened(root);
  expect(checkConsistency(again, calendar).inconsistencies).toEqual([]);
  expect(projectsEqual(again, root)).toBe(true);
}

/** 国 P（州 a。1500 年で終わる）と国 Q（州 b。1500 年で終わる）。 */
function twoNations(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'Q', [a]);
  return project([
    history('P', [
      { year: 1000, features: [aggregate('P', ['a'])], vertices: [] },
      { year: 1500, features: [aggregate('P', [])], vertices: [] },
    ]),
    history('Q', [
      { year: 1000, features: [aggregate('Q', ['b'])], vertices: [] },
      { year: 1500, features: [aggregate('Q', [])], vertices: [] },
    ]),
    history('a', [{ year: 1000, end: 1500, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, end: 1500, features: [b.feature], vertices: b.vertices }]),
  ]);
}

/** {@link twoNations} の州 a・b が 1400 年で終わり、1600 年に州 d が国 P の下に現れる。 */
function nationsWithGap(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'Q', [a]);
  const d = leafTile('d', 30, 0, 10, 10, 'P');
  return project([
    history('P', [
      { year: 1000, features: [aggregate('P', ['a'])], vertices: [] },
      { year: 1400, features: [aggregate('P', [])], vertices: [] },
      { year: 1600, features: [aggregate('P', ['d'])], vertices: [] },
    ]),
    history('Q', [
      { year: 1000, features: [aggregate('Q', ['b'])], vertices: [] },
      { year: 1400, features: [aggregate('Q', [])], vertices: [] },
    ]),
    history('a', [{ year: 1000, end: 1400, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, end: 1400, features: [b.feature], vertices: b.vertices }]),
    history('d', [{ year: 1600, features: [d.feature], vertices: d.vertices }]),
  ]);
}

/** 連合 U ＞ 国 P（州 a と、1150 年で終わる州 z）、国 Q（州 b）、最上位の州 d。 */
function unionLosesProvince(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10, 'P');
  const b = leafTile('b', 10, 0, 10, 10, 'Q', [a]);
  const z = leafTile('z', 0, 20, 10, 10, 'P');
  const d = leafTile('d', 20, 20, 10, 10);
  return project([
    history('U', [{ year: 1000, features: [aggregate('U', ['P'])], vertices: [] }]),
    history('P', [
      { year: 1000, features: [aggregate('P', ['a', 'z'], 'U')], vertices: [] },
      { year: 1150, features: [aggregate('P', ['a'], 'U')], vertices: [] },
    ]),
    history('Q', [{ year: 1000, features: [aggregate('Q', ['b'])], vertices: [] }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
    history('z', [{ year: 1000, end: 1150, features: [z.feature], vertices: z.vertices }]),
    history('d', [{ year: 1000, features: [d.feature], vertices: d.vertices }]),
  ]);
}

/**
 * 1100〜1200 年だけの国 Q（州 c）。Q の直轄領 d の記録は、Q の始まる前（1000〜1100 年。存在しない）と、Q の終わった後
 * （1200 年から。最上位の面として存在する）にある。a は最上位の面。
 */
function nationWithDormantDomain(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const c = leafTile('c', 10, 0, 10, 10, 'Q', [a]);
  const d = leafTile('d', 30, 0, 10, 10, 'Q');
  const domain: LeafFeature = { ...(d.feature as LeafFeature), directDomain: true };
  return project([
    history('Q', [{ year: 1100, end: 1200, features: [aggregate('Q', ['c'])], vertices: [] }]),
    history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
    history('c', [{ year: 1100, end: 1200, features: [c.feature], vertices: c.vertices }]),
    history('d', [
      { year: 1000, end: 1100, features: [domain], vertices: d.vertices },
      { year: 1200, features: [domain], vertices: d.vertices },
    ]),
  ]);
}

describe('合体で、どの年にも存在しなくなった上位領域', () => {
  it('存在しない年の直轄領の記録に指されていても記録ごと無くなり、直轄領は存在した年だけ最上位の面として残る', () => {
    const before = nationWithDormantDomain();
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    expect(existsIn(before, 'd')).toEqual(['1200-']);
    const merged = commitMerge(before, Y(1100), ['c', 'a'], parentNone);
    expect(merged.histories.some((h) => h.featureId === fid('Q'))).toBe(false);
    expect(existsIn(merged, 'd')).toEqual(['1200-']);
    expect(standing(merged, 1200)).toContain('d^-');
    expectClean(merged);
  });

  it('合体した年に始まった国 P が、一度終わって、結合する国 N だけを抱えて戻るとき: P は戻らず、P の居ない年に最上位の面だった直轄領 d は残る', () => {
    const a = leafTile('a', 0, 0, 10, 10, 'P');
    const n = leafTile('n', 10, 0, 10, 10, 'N', [a]);
    const d = leafTile('d', 30, 0, 10, 10, 'P');
    const domain: LeafFeature = { ...(d.feature as LeafFeature), directDomain: true };
    const before = project([
      history('P', [
        { year: 1200, end: 1300, features: [aggregate('P', ['a'])], vertices: [] },
        { year: 1400, features: [aggregate('P', ['N'])], vertices: [] },
      ]),
      history('N', [
        { year: 1000, features: [aggregate('N', ['n'])], vertices: [] },
        { year: 1400, features: [aggregate('N', ['n'], 'P')], vertices: [] },
      ]),
      history('a', [{ year: 1200, end: 1300, features: [a.feature], vertices: a.vertices }]),
      history('n', [{ year: 1000, features: [n.feature], vertices: n.vertices }]),
      history('d', [
        { year: 1000, end: 1100, features: [domain], vertices: d.vertices },
        { year: 1300, end: 1400, features: [domain], vertices: d.vertices },
      ]),
    ]);
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    expect(existsIn(before, 'd')).toEqual(['1300-1400']);
    const merged = commitMerge(before, Y(1200), ['P', 'N'], parentNone);
    expect(existsIn(merged, 'P')).toEqual([]);
    expect(existsIn(merged, 'd')).toEqual(['1300-1400']);
    expectClean(merged);
  });
});

describe('結合のダイアログの予告', () => {
  it('前から途中の年に存在しない連合が、合体した年から続けて存在しなくなるとき、「再び失う」とは言わない', () => {
    // 連合 U ＞ 国 Q。Q の州は c（1250 年で終わる）と a（1300 年から）で、1250〜1300 年は Q も U も存在しない。
    const c = leafTile('c', 0, 0, 10, 10, 'Q');
    const b = leafTile('b', 10, 0, 10, 10, undefined, [c]);
    const a = leafTile('a', 30, 0, 10, 10, 'Q');
    const before = project([
      history('U', [{ year: 1000, features: [aggregate('U', ['Q'])], vertices: [] }]),
      history('Q', [
        { year: 1000, features: [aggregate('Q', ['c'], 'U')], vertices: [] },
        { year: 1250, features: [aggregate('Q', [], 'U')], vertices: [] },
        { year: 1300, features: [aggregate('Q', ['a'], 'U')], vertices: [] },
      ]),
      history('c', [{ year: 1000, end: 1250, features: [c.feature], vertices: c.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
      history('a', [{ year: 1300, features: [a.feature], vertices: a.vertices }]),
    ]);
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    expect(existsIn(before, 'U')).toEqual(['1000-1250', '1300-']);
    expect(mergeEmptiedNotice(before.histories, featuresAt(before, Y(1200)), [fid('Q'), fid('b')], undefined, Y(1200), calendar)).toEqual([
      '「agg-U」は下位領域をすべて失うため、この年から存在しなくなります。',
    ]);
    expect(existsIn(commitMerge(before, Y(1200), ['Q', 'b'], parentNone), 'U')).toEqual(['1000-1200']);
  });

  it('連合が、別の国が下に居る年に一度戻ってからまた存在しなくなるときは、戻る年と「再び失う」年を言う', () => {
    // 連合 U の下は、1300 年まで国 Q、1300〜1400 年は国 S だけ、1400 年から国 Q だけ。
    const c = leafTile('c', 0, 0, 10, 10, 'Q');
    const b = leafTile('b', 10, 0, 10, 10, undefined, [c]);
    const e = leafTile('e', 30, 0, 10, 10, 'S');
    const before = project([
      history('U', [
        { year: 1000, features: [aggregate('U', ['Q'])], vertices: [] },
        { year: 1300, features: [aggregate('U', ['S'])], vertices: [] },
        { year: 1400, features: [aggregate('U', ['Q'])], vertices: [] },
      ]),
      history('Q', [
        { year: 1000, features: [aggregate('Q', ['c'], 'U')], vertices: [] },
        { year: 1300, features: [aggregate('Q', ['c'])], vertices: [] },
        { year: 1400, features: [aggregate('Q', ['c'], 'U')], vertices: [] },
      ]),
      history('S', [{ year: 1300, end: 1400, features: [aggregate('S', ['e'], 'U')], vertices: [] }]),
      history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
      history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
      history('e', [{ year: 1300, end: 1400, features: [e.feature], vertices: e.vertices }]),
    ]);
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    expect(mergeEmptiedNotice(before.histories, featuresAt(before, Y(1200)), [fid('Q'), fid('b')], undefined, Y(1200), calendar)).toEqual([
      '「agg-U」は下位領域をすべて失うため、この年から存在しなくなります。',
      '存在しなくなる「agg-U」は、1300年から再び存在します。',
      '「agg-U」は再び下位領域をすべて失うため、1400年から存在しなくなります。',
    ]);
    expect(existsIn(commitMerge(before, Y(1200), ['Q', 'b'], parentNone), 'U')).toEqual(['1000-1200', '1300-1400']);
  });
});

describe('合体の前から下位領域の居ない年を持つ国が、末端地物どうしの結果地物の下へ移る', () => {
  it('結果地物は、国が存在する間だけ集約地物と直轄領になり、国が存在しない年は 1 枚の面のまま', () => {
    // 国 M（州 a）は 1300 年から面 p の下に入り、1500 年に州 a が最上位へ移って存在しなくなる。
    const p = leafTile('p', 10, 0, 10, 10);
    const a = leafTile('a', 0, 0, 10, 10, 'M', [p]);
    const c = leafTile('c', 20, 0, 10, 10, undefined, [p]);
    let before = project([
      history('M', [{ year: 1000, features: [aggregate('M', ['a'])], vertices: [] }]),
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('p', [{ year: 1000, features: [p.feature], vertices: p.vertices }]),
      history('c', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
    ]);
    before = commitMove(before, Y(1300), [fid('M')], parentExisting(fid('p')));
    before = commitMove(before, Y(1500), [fid('a')], parentNone);
    const merged = commitMerge(before, Y(1000), ['p', 'c'], parentNone);
    const kindAt = (year: number) => featuresAt(merged, Y(year)).find((f) => f.id === fid('R'))?.kind;
    expect([1200, 1400, 1500, 1900].map(kindAt)).toEqual(['leaf', 'aggregate', 'leaf', 'leaf']);
    expect(standing(merged, 1400)).toContain('M^R');
    expect(standing(merged, 1500)).toEqual(['R^-', 'a^-']);
    expectClean(merged);
  });
});

describe('合体の後に下位領域の居る年が増えると、上位領域の存在する年も増える', () => {
  it('州が全部 1500 年で終わる国どうしの合体: 後で州 a の終わりを消すと、結果地物も 1500 年より後まで存在する', () => {
    expect(checkConsistency(twoNations(), calendar).inconsistencies).toEqual([]);
    const merged = commitMerge(twoNations(), Y(1200), ['P', 'Q'], parentNone);
    expect(standing(merged, 1200)).toEqual(['R^-', 'a^R', 'b^R']);
    expect(existsIn(merged, 'R')).toEqual(['1200-1500']);
    expectClean(merged);
    const next = clearEnd(merged, 'a');
    expect(existsIn(next, 'R')).toEqual(['1200-']);
    expect(standing(next, 1500)).toEqual(['R^-', 'a^R']);
    expectClean(next);
  });

  it('州の居ない年が途中だけにある合体: 結果地物の記録は途中で切れず、州 a を延ばした年にも存在する', () => {
    const before = nationsWithGap();
    expect(checkConsistency(before, calendar).inconsistencies).toEqual([]);
    const merged = commitMerge(before, Y(1200), ['P', 'Q'], parentNone);
    expect(existsIn(merged, 'R')).toEqual(['1200-1400', '1600-']);
    expect(merged.histories.find((h) => h.featureId === fid('R'))?.series.entries.map((e) => e.end)).not.toContainEqual(
      Y(1400),
    );
    expectClean(merged);
    const next = clearEnd(merged, 'a');
    expect(existsIn(next, 'R')).toEqual(['1200-']);
    expect(standing(next, 1450)).toEqual(['R^-', 'a^R']);
    expectClean(next);
  });

  it('下位領域を全て失った国 P を後の年の行き先に選ぶと、P とその上の連合 U がその年から存在する', () => {
    const merged = commitMerge(unionLosesProvince(), Y(1200), ['a', 'b'], parentExisting(fid('Q')));
    expect(standing(merged, 1199)).toEqual(['P^U', 'Q^-', 'U^-', 'a^P', 'b^Q', 'd^-']);
    expect(standing(merged, 1200)).toEqual(['Q^-', 'R^Q', 'd^-']);
    expectClean(merged);
    const next = commitMove(merged, Y(1500), [fid('d')], parentExisting(fid('P')));
    expect(existsIn(next, 'P')).toEqual(['1000-1200', '1500-']);
    expect(existsIn(next, 'U')).toEqual(['1000-1200', '1500-']);
    expect(standing(next, 1500)).toEqual(['P^U', 'Q^-', 'R^Q', 'U^-', 'd^P']);
    expectClean(next);
    // 州 d を移した歴史の錨を削除すると、合体した直後の地図に戻る。
    const moved = next.histories.find((h) => h.featureId === fid('d'))!.series.entries.find((e) => e.start.year === 1500)!;
    const back = editInterval(next, buildDeleteAnchorIntent(fid('d'), moved.anchor.id));
    for (const year of [1000, 1150, 1199, 1200, 1500, 2000]) expect(standing(back, year)).toEqual(standing(merged, year));
  });

  it('App で国 P と国 Q を合体し、保存して開き直してから州 a の終わりを消すと、結果地物が続けて存在する', async () => {
    const saved: ReturnType<typeof serialize>[] = [];
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
      twoNations(),
      (bench) => {
        const capture = async ({ manifest }: Parameters<typeof bench.api.save>[0]) => {
          saved.push(manifest);
          return { ok: true, path: '/tmp/bench.gimoza' } as const;
        };
        Object.assign(bench.api, { save: capture, saveAs: capture });
      },
    );
    await app.moveTo(1200);
    await app.click('mode-view');
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 5, 5);
    await app.tap('merge-input-layer', 15, 5);
    expect(app.text('merge-target-count')).toBe('2');
    await app.click('merge-confirm');
    await app.click('merge-options-confirm');
    expect(app.has('merge-options-dialog')).toBe(false);
    const merged = app.store.getState().domain;
    const resultId = String(merged.histories.find((h) => !['P', 'Q', 'a', 'b'].includes(String(h.featureId)))!.featureId);
    expect(existsIn(merged, resultId)).toEqual(['1200-1500']);

    await app.click('menu-file');
    const saveItem = screen.getByTestId('menu-items-file').querySelector(`[data-command="${COMMAND_ID.FileSave}"]`);
    act(() => { fireEvent.click(saveItem!); });
    await app.flush();
    await waitFor(() => expect(app.has('overwrite-confirm') || app.has('pre-save-dialog') || saved.length > 0).toBe(true));
    expect(app.has('pre-save-dialog')).toBe(false);
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    await waitFor(() => expect(saved).toHaveLength(1));
    app.api.next = async () => ({ ...loadedResponse(merged), manifest: saved[0]! });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await waitFor(() => expect(app.has('repair-dialog') || app.store.getState().domain !== merged).toBe(true));
    expect(app.has('repair-dialog')).toBe(false);

    await app.moveTo(1300);
    if (app.has('mode-view')) await app.click('mode-view');
    act(() => app.store.getState().setActiveFeature(fid('a')));
    await app.flush();
    const clearButton = document.querySelector('[data-testid^="anchor-interval-end-"][data-testid$="-clear"]');
    act(() => { fireEvent.click(clearButton!); });
    await app.flush();
    await app.click('save-button');
    expect(app.has('anchor-unend-impact')).toBe(false);
    const next = app.store.getState().domain;
    expect(existsIn(next, resultId)).toEqual(['1200-']);
    expect(standing(next, 1600)).toEqual([`${resultId}^-`, `a^${resultId}`].sort());
    expectClean(next);
  });
});
