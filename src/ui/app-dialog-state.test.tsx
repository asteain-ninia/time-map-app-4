// 道具の途中・ダイアログの途中で、ほかの操作（年の移動・別のファイルを落とす・右の欄の編集）が割り込んだときの
// 画面の状態。App の配線そのもの（どのダイアログを誰が閉じるか・どの道具を構え直すか）を見るので、App を丸ごと描く。

import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { withAutoColorEnabled } from '../domain/attributes';
import { MSG_INTERNAL_ERROR } from '../domain/consistency/index';
import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { planEnding } from '../domain/affiliation/interval-edit';
import { aggregate, eachInOwnSeries, fid, history, leafTile } from '../domain/deletion/fixtures';
import { FEATURE_KIND, createLeafFeature, createLineFeature, referencedVertexIds } from '../domain/feature';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import { asAnchorId, asVertexId } from '../domain/ids';
import { checkConsistency, NEVER_EXISTS_DETAIL, REPAIR_OPTION, serialize, type DomainProject } from '../domain/persistence/index';
import { createVertex } from '../domain/vertex';
import { netLonLatArea } from '../domain/promotion/subtract-across-seam';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear, timePointYearMonthDay } from '../domain/time/time-point';
import { createAnchorIntervalCommandForRoot, previewAnchorIntervalForRoot } from './consistency-interval-binding';
import { LEDGER_STRINGS } from './discovery/strings';
import { buildEmptyProject } from './file-ops/save-context';
import { REPAIR_STRINGS, UNSAVED_STRINGS } from './file-ops/strings';
import { loadedResponse, mountApp, withName, type AppBench } from './fixtures-app-bench';
import { ringShapeViolationsIntroduced } from './ring-hierarchy-gate';
import { RING_BREAK_PHRASE_TEXT } from './strings';
import { hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { KNIFE_TOOL_TEXT } from './knife/strings';
import { RING_EDIT_STRINGS } from './ring-edit/strings';
import { featureByIdAt, featuresAt, leafShapeAt, verticesAt } from './live-lookup';
import { anchorStartsAt } from './property/save-result';
import { buildEndHereIntent } from './property/interval-edit';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_LABEL_TEXT, RESULT_STRINGS } from './shell/command-result-strings';
import { COMMAND_ID } from './shell/commands';
import { APP_STRINGS, DRAFT_DISCARD_STRINGS, MENU_ITEM_LABELS, SENTENCE_END, STATUS_STRINGS } from './shell/strings';
import { TOOL_ID } from './shell/tools';
import { StatusMessageStore } from './shell/status-message';
import { SURVEY_STRINGS } from './survey/strings';
import { EDIT_MODE } from './state/session';
import { TIME_CHANGE_SOURCE, type SessionStore } from './state/store';
import { RAIL_STRINGS } from './timeline/rail-strings';
import { formatTimePoint } from './timeline/time-display';

const captured = vi.hoisted(() => ({ stores: [] as unknown[] }));
vi.mock('./state/store', async (importActual) => {
  const actual = await importActual<typeof import('./state/store')>();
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

const CAL = getCalendar('gregorian');
const mount = (project: DomainProject): Promise<AppBench> =>
  mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, project);

/**
 * 隣り合う エー（1200 年に「エー改」へ改名）・ビー、1100〜1400 年だけの ジー、ずっと離れた シー（1500 年まで）、
 * 下位領域 2 つを束ねる ピー。
 */
function quietWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const c = leafTile('c', 60, 0, 10, 10);
  const g = leafTile('g', 40, 30, 10, 10);
  const e = leafTile('e', 0, 30, 10, 10, 'p');
  const f = leafTile('f', 10, 30, 10, 10, 'p', [e]);
  return {
    ...buildEmptyProject(),
    histories: eachInOwnSeries(
      [
        history('a', [
          { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
          { year: 1200, features: [withName(a.feature, 'エー改')], vertices: a.vertices },
        ]),
        history('b', [{ year: 1000, features: [withName(b.feature, 'ビー')], vertices: b.vertices }]),
        history('c', [{ year: 1000, end: 1500, features: [withName(c.feature, 'シー')], vertices: c.vertices }]),
        history('g', [{ year: 1100, end: 1400, features: [withName(g.feature, 'ジー')], vertices: g.vertices }]),
        history('p', [
          {
            year: 1000,
            features: [
              withName(aggregate('p', ['e', 'f']), 'ピー'),
              withName(e.feature, 'イー'),
              withName(f.feature, 'エフ'),
            ],
            vertices: [...e.vertices, ...f.vertices],
          },
        ]),
      ],
      CAL,
    ),
  };
}

/** ビーは 1200 年に終わり、シーが 1300 年からその跡へ広がる。ビーの土地が 1300 年まで続くと重なる。 */
function laterOverlapWorld(): DomainProject {
  const a = leafTile('a', 0, 0, 10, 10);
  const b = leafTile('b', 10, 0, 10, 10, undefined, [a]);
  const c = leafTile('c', 20, 0, 10, 10, undefined, [b]);
  const wide = leafTile('c', 12, 0, 18, 10);
  return {
    ...buildEmptyProject(),
    histories: [
      history('a', [{ year: 1000, features: [a.feature], vertices: a.vertices }]),
      history('b', [{ year: 1000, end: 1200, features: [b.feature], vertices: b.vertices }]),
      history('c', [
        { year: 1000, features: [c.feature], vertices: c.vertices },
        { year: 1300, features: [wide.feature], vertices: wide.vertices },
      ]),
    ],
  };
}

async function startEditing(app: AppBench, year: number, selected?: string): Promise<void> {
  await app.moveTo(year);
  await app.click('mode-view');
  if (selected !== undefined) {
    act(() => app.store.getState().setActiveFeature(fid(selected)));
    await app.flush();
  }
}

describe('B420: 線情報の頂点を引く', () => {
  it('隣の頂点に重なる移動を確定せず、別の点への移動は確定する', async () => {
    const vertices = [0, 10, 20].map((lon, i) => createVertex(asVertexId(`line-${i}`), { lon, lat: 0 }));
    const template = leafTile('template', 0, 0, 10, 10).feature;
    const line = createLineFeature(fid('line'), { ...template.attributes, name: '水路' }, template.color,
      vertices.map((v) => v.id));
    const root = {
      ...buildEmptyProject(),
      histories: [history('line', [{ year: 1000, features: [line], vertices }])],
    };
    const app = await mount(root);
    await startEditing(app, 1150, 'line');
    await app.click('tool-edit.vertex');
    const { domain: before, currentTime } = app.store.getState();
    expect(checkConsistency(before, CAL).ok).toBe(true);
    await app.drag([0, 0], [10, 0]);
    expect(app.text('statusbar-result')).toContain('線に長さ 0 の辺ができる');
    expect(app.store.getState().domain).toBe(before);

    await app.drag([0, 0], [6, -4]);
    const after = app.store.getState().domain;
    // 動かした頂点は新しい番号になる（頂点不変化）ので、番号ではなく線の位置で引く。
    const movedLine = featureByIdAt(after, currentTime, fid('line'));
    if (movedLine?.kind !== 'line') throw Error('線がない');
    expect(verticesAt(after, currentTime).byId.get(movedLine.vertexIds[0]!)?.coordinate).toEqual({ lon: 6, lat: -4 });
    await app.key('z', { ctrlKey: true });
    expect(app.store.getState().domain).toBe(before);
  });

  it('同じ位置に吸着して線の頂点を共有するだけなら、前からあった長さ 0 の辺を保てる', async () => {
    const make = (id: string, points: readonly (readonly [number, number])[]) => {
      const vertices = points.map(([lon, lat], i) => createVertex(asVertexId(`${id}-${i}`), { lon, lat }));
      const template = leafTile('template', 0, 0, 10, 10).feature;
      const feature = createLineFeature(fid(id), { ...template.attributes, name: id }, template.color,
        vertices.map((v) => v.id));
      return history(id, [{ year: 1000, features: [feature], vertices }]);
    };
    const root = {
      ...buildEmptyProject(),
      histories: [make('west', [[0, 0], [0, 0], [20, 0]]), make('north', [[0, 0], [0, 20]])],
    };
    const app = await mount(root);
    await startEditing(app, 1150, 'west');
    await app.click('tool-edit.vertex');
    const { domain: before, currentTime } = app.store.getState();
    expect(checkConsistency(before, CAL).ok).toBe(true);
    await app.tap('map-input-layer', 0, 0);
    await app.click('vertex-candidate-west-0');
    await app.drag([0, 0], [-2, -2]);
    expect(featureByIdAt(app.store.getState().domain, currentTime, fid('west'))).toMatchObject({
      vertexIds: [asVertexId('north-0'), asVertexId('west-1'), asVertexId('west-2')],
    });
    await app.key('z', { ctrlKey: true });
    expect(app.store.getState().domain).toBe(before);
  });

  it.each([
    ['元から同じ点に並ぶ辺', [0, 10, 10, 10, 20], true],
    ['別の点を経由する辺', [0, 10, 12, 10, 20], false],
  ] as const)('B420: 線の途中の頂点を消す: %s', async (_label, lons, allowed) => {
    const vertices = lons.map((lon, i) => createVertex(asVertexId(`line-${i}`), { lon, lat: 0 }));
    const template = leafTile('template', 0, 0, 10, 10).feature;
    const line = createLineFeature(fid('line'), { ...template.attributes, name: '水路' }, template.color,
      vertices.map((v) => v.id));
    const app = await mount({
      ...buildEmptyProject(),
      histories: [history('line', [{ year: 1000, features: [line], vertices }])],
    });
    await startEditing(app, 1150, 'line');
    await app.click('tool-edit.vertex');
    const { domain: before, currentTime } = app.store.getState();
    expect(checkConsistency(before, CAL).ok).toBe(true);
    await app.tap('map-input-layer', lons[2], 0);
    if (app.has('vertex-candidates')) await app.click('vertex-candidate-line-2');
    expect(app.text('app-active-vertex')).toBe('line-2');
    await app.key('Delete', { code: 'Delete' });
    if (app.has('vertex-delete-impact')) await app.click('vertex-delete-impact-confirm');
    if (!allowed) {
      expect(app.text('statusbar-result')).toContain('線に長さ 0 の辺ができる');
      expect(app.store.getState().domain).toBe(before);
      return;
    }
    expect(featureByIdAt(app.store.getState().domain, currentTime, line.id)).toMatchObject({
      vertexIds: [vertices[0]!.id, vertices[1]!.id, vertices[3]!.id, vertices[4]!.id],
    });
    await app.key('z', { ctrlKey: true });
    expect(app.store.getState().domain).toBe(before);
  });
});

async function draftName(app: AppBench): Promise<void> {
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '編集中' } });
  });
  await app.flush();
}

/** 競合解決のダイアログで、先頭の側を残して適用する。 */
async function resolveConflict(app: AppBench): Promise<void> {
  expect(app.has('conflict-dialog')).toBe(true);
  act(() => {
    fireEvent.click(document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"]')!);
  });
  await app.flush();
  await app.click('conflict-apply');
  expect(app.has('conflict-dialog')).toBe(false);
}

it.each([
  ['tool-edit.ring', 'ring-edit', 'ring-edit-vertex-count', [[42, 32], [44, 32], [44, 34]]],
  ['tool-edit.knife', 'knife', 'knife-point-count', [[44, 41], [44, 29]]],
  ['tool-edit.drill', 'drill', 'drill-vertex-count', [[42, 32], [44, 32], [44, 34]]],
  ['tool-add.area', 'add', 'add-vertex-count', [[76, -4], [70, 10], [90, 10]]],
] as const)('B414: 鍵の取りやめでは両方を残す: %s', async (tool, layer, count, points) => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click(tool);
  if (layer !== 'add') await app.tap(layer + '-input-layer', 45, 35);
  for (const [x, y] of points) await app.tap(layer + '-input-layer', x, y);
  await draftName(app);
  const before = app.store.getState();
  expect(app.text(count)).toBe(String(points.length));
  const requestLock = async (): Promise<void> => {
    if (layer !== 'add') {
      await app.click('mode-view');
      return;
    }
    await app.click('menu-view');
    const item = screen.getByTestId('menu-items-view')
      .querySelector(`[data-command="${COMMAND_ID.ViewToggleViewMode}"]`);
    expect(item).not.toBeNull();
    act(() => { fireEvent.click(item!); });
    await app.flush();
  };
  await requestLock();
  expect(app.has(layer + '-draft-discard-confirm')).toBe(true);
  expect(app.text(layer + '-draft-discard-confirm')).toContain(DRAFT_DISCARD_STRINGS.message(points.length, 'lock'));
  await app.click(layer + '-draft-discard-no');
  expect(app.store.getState().mode).toBe(before.mode);
  expect(app.store.getState().activeTool).toBe(before.activeTool);
  expect(app.text(count)).toBe(String(points.length));
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  expect(app.has('draft-discard-confirm')).toBe(false);

  await requestLock();
  await app.click(layer + '-draft-discard-yes');
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(app.store.getState().mode).toBe(before.mode);
  expect(app.text(count)).toBe(String(points.length));
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  await app.click('draft-discard-keep');
  expect(app.store.getState().mode).toBe(before.mode);
  expect(app.store.getState().activeTool).toBe(before.activeTool);
  expect(app.text(count)).toBe(String(points.length));
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  await requestLock();
  await app.click(layer + '-draft-discard-yes');
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('draft-discard-drop');
  expect(app.store.getState().mode).toBe(EDIT_MODE.View);
  expect(app.store.getState().activeTool).toBeNull();
  expect(app.store.getState().activeFeature).toBe(fid('g'));
  expect(app.store.getState().domain).toBe(before.domain);
  expect(app.has('draft-discard-confirm')).toBe(false);
  await app.click('mode-view');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).not.toHaveValue('編集中');
});

it.each(['button', 'menu'] as const)('B414: 右欄の打ちかけだけでも、鍵を閉じる前に確認する: %s', async (entry) => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await draftName(app);
  const before = app.store.getState();
  const lock = async (): Promise<void> => {
    if (entry === 'button') await app.click('mode-view');
    else {
      await app.click('menu-view');
      const item = screen.getByTestId('menu-items-view').querySelector(`[data-command="${COMMAND_ID.ViewToggleViewMode}"]`)!;
      act(() => { fireEvent.click(item); });
      await app.flush();
    }
  };
  await lock();
  expect(app.store.getState().mode).toBe(before.mode);
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('draft-discard-keep');
  expect(app.store.getState().mode).toBe(before.mode);
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  await lock();
  await app.click('draft-discard-drop');
  expect(app.store.getState().mode).toBe(EDIT_MODE.View);
  expect(app.has('draft-discard-confirm')).toBe(false);
  await app.click('mode-view');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).not.toHaveValue('編集中');
  expect(app.store.getState().domain).toBe(before.domain);
});

it('B414: 打ちかけがなければ確認なしで鍵を閉じる', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('mode-view');
  expect(app.store.getState().mode).toBe(EDIT_MODE.View);
  expect(app.has('draft-discard-confirm')).toBe(false);
});

it('B414: 道具の描きかけだけなら先の確認だけで鍵を閉じる', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-edit.ring');
  await app.tap('ring-edit-input-layer', 45, 35);
  for (const [lon, lat] of [[42, 32], [44, 32], [44, 34]] as const) {
    await app.tap('ring-edit-input-layer', lon, lat);
  }
  expect(app.text('ring-edit-vertex-count')).toBe('3');
  await app.click('mode-view');
  expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
  await app.click('ring-edit-draft-discard-yes');
  expect(app.store.getState().mode).toBe(EDIT_MODE.View);
  expect(app.has('draft-discard-confirm')).toBe(false);
});

it('B414: 確認の間に別の入力へ替わっていたら古い承認で鍵を閉じない', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await draftName(app);
  const before = app.store.getState();
  await app.click('mode-view');
  expect(app.has('draft-discard-confirm')).toBe(true);
  // jsdomでは覆いの裏にもイベントを出せる。古い承認を受ける関門の反証。
  act(() => {
    fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '別の入力' } });
  });
  await app.flush();
  await app.click('draft-discard-drop');
  expect(app.store.getState().mode).toBe(before.mode);
  expect(app.store.getState().domain).toBe(before.domain);
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('別の入力');
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
});


describe('B370: 下位領域の一覧だけの錨の開始を動かす', () => {
  const priorYear = timePointYear(1000);
  const changeYear = timePointYear(1500);
  it.each(['same-date', 'earlier', 'later', 'rename'] as const)(
    '右の欄から入力する: %s', async (kind) => {
      const a = leafTile('A', 0, 0, 8, 8, 'P');
      const aAfter = leafTile('A', 0, 0, 8, 8, 'Q');
      const b = leafTile('B', 20, 0, 8, 8, 'P');
      const c = leafTile('C', 40, 0, 8, 8, 'Q');
      const app = await mount({ ...buildEmptyProject(), histories: [
        history('P', [
          { year: 1000, features: [aggregate('P', ['A','B'])], vertices: [] },
          { year: 1500, features: [kind === 'rename' ? withName(aggregate('P', ['B']), '改名 P') : aggregate('P', ['B'])], vertices: [] },
        ]),
        history('Q', [
          { year: 1000, features: [aggregate('Q', ['C'])], vertices: [] },
          { year: 1500, features: [aggregate('Q', ['C','A'])], vertices: [] },
        ]),
        history('A', [{ year: 1000, features: [a.feature], vertices: a.vertices }, { year: 1500, features: [aAfter.feature], vertices: aAfter.vertices }]),
        history('B', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
        history('C', [{ year: 1000, features: [c.feature], vertices: c.vertices }]),
      ] });
      expect(app.has('repair-dialog')).toBe(false);
      await startEditing(app, 1550);
      const before = app.store.getState().domain;
      expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
      await app.click('feature-list-item-P');
      expect(app.store.getState().activeFeature).toBe(fid('P'));
      await app.click('anchor-section-summary');
      await app.click('anchor-interval-summary-anchor-P-1');
      const year = kind === 'same-date' ? 1500 : kind === 'later' ? 1700 : 1200;
      act(() => {
        fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-P-1-year'), { target: { value: String(year) } });
      });
      const undo = app.text('app-can-undo');
      await app.click('anchor-interval-start-anchor-P-1-confirm');
      const after = app.store.getState().domain;
      if (kind === 'rename') {
        expect(after).not.toBe(before);
        expect(featureByIdAt(after, timePointYear(1300), fid('P'))?.attributes.name).toBe('改名 P');
        expect(app.text('app-can-undo')).not.toBe(undo);
        expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
        return;
      }
      expect(after).toBe(before);
      expect(after.histories.find((h) => h.featureId === fid('P'))?.series.entries.map((e) => e.start)).toEqual([priorYear, changeYear]);
      expect(app.text('app-can-undo')).toBe(undo);
      expect(app.text('anchor-interval-message-anchor-P-1')).toBe(kind === 'same-date'
        ? '値が変わっていません。存続期間はそのままです。'
        : '開始を動かしても、各時点の記録は変わりません。開始は動かしませんでした。');
    },
  );
});

describe('B464・B465: 地図の角選択・履歴・共有解除の配線', () => {
  it('B464: 吸着先の地物の角を選び直して Ctrl+Z してもその角を保つ', async () => {
    const vertices=verts([['a0',0,0],['a1',4,0],['a2',0,4],
      ['b0',8,0],['b1',12,0],['b2',12,4]]);
    const app=await mount(project([
      hist('a',[{year:1000,features:[leafOf('a',['a0','a1','a2'])],vertices:vertices.slice(0,3)}]),
      hist('b',[{year:1000,features:[leafOf('b',['b0','b1','b2'])],vertices:vertices.slice(3)}]),
    ]));
    await startEditing(app,1150,'a');
    await app.click('tool-edit.vertex');
    await app.drag([4,0],[8,0]);
    const root = app.store.getState().domain;
    const a = featureByIdAt(root,timePointYear(1150),fid('a'));
    expect(a?.kind==='leaf' && a.shape.rings[0]?.vertexIds).toContain(asVertexId('b0'));
    await app.click('tool-edit.select');
    await app.tap('map-input-layer',11,1);
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    await app.click('tool-edit.vertex');
    await app.tap('map-input-layer',8,0);
    expect(app.store.getState().selection.vertexOwner).toBe(fid('b'));
    expect([...app.store.getState().selection.vertexIds]).toEqual([asVertexId('b0')]);
    await app.key('z',{ctrlKey:true,code:'KeyZ'});
    expect(app.text('app-can-redo')).toBe('1');
    expect(app.store.getState().selection.vertexOwner).toBe(fid('b'));
    expect([...app.store.getState().selection.vertexIds]).toEqual([asVertexId('b0')]);
  });

  it('B465: 右クリックの共有解除から時間軸を往復しても所有者の角だけを選び続ける', async () => {
    const vertices=verts([['a0',0,0],['a1',4,0],['a2',0,4],
      ['b1',8,0],['b2',8,4]]);
    const app=await mount(project([
      hist('a',[{year:1000,features:[leafOf('a',['a0','a1','a2'])],vertices:vertices.slice(0,3)}]),
      hist('b',[{year:1000,features:[leafOf('b',['a1','b1','b2'])],vertices:[vertices[1]!,...vertices.slice(3)]}]),
    ]));
    await startEditing(app,1150,'a');
    await app.click('tool-edit.vertex');
    await app.rightClick('map-input-layer',4,0);
    const menu=screen.getByTestId('context-menu');
    const unshare=menu.querySelector('[data-item-kind="unshare"]');
    expect(unshare).not.toBeNull();
    act(()=>fireEvent.click(unshare!));
    await app.flush();
    const root=app.store.getState().domain;
    const mark=root.selectionRenames?.[0];
    expect(mark?.ownerFeatureId).toBe(fid('a'));
    expect([...app.store.getState().selection.vertexIds]).toEqual([mark?.to]);
    for(const year of [1100,1200,1100,1200]){
      await app.moveTo(year);
      expect([...app.store.getState().selection.vertexIds]).toEqual([year<1150?asVertexId('a1'):mark?.to]);
    }
  });
});

describe('B478: 共有解除後の吸着の抑えを履歴と一緒に戻す', () => {
  async function setup(singleSharedCorner = false, autoColor = true) {
    const a = leafTile('a', -20, -12, 20, 24);
    // 一つの角だけを共有する場合、その解除で隣接関係が消えて自動配色が走る。
    const b = leafTile('b', 0, singleSharedCorner ? 12 : -12, 20, 24, undefined, [a]);
    const c = leafTile('c', 40, 30, 20, 24);
    const app = await mount({ ...buildEmptyProject(), histories: [a, b, c].map((tile) =>
      history(String(tile.feature.id), [{ year: 1000,
        features: [{ ...tile.feature, color: withAutoColorEnabled(tile.feature.color, autoColor) }],
        vertices: tile.vertices }])) });
    await startEditing(app, 1150, 'a');
    await app.click('tool-edit.vertex');
    const time = app.store.getState().currentTime;
    const old = b.vertices.find((v) => v.coordinate.lon === 0 && v.coordinate.lat === 12)!.id;
    const root = () => app.store.getState().domain;
    const ids = (name: string) => referencedVertexIds(featureByIdAt(root(), time, fid(name))!);
    const beforeUnshare = root();
    expect(ids('a')).toContain(old);
    await app.rightClick('map-input-layer', 0, 12);
    const unshare = screen.getByTestId('context-menu').querySelector('[data-item-kind="unshare"]');
    expect(unshare).not.toBeNull();
    act(() => fireEvent.click(unshare!));
    await app.flush();
    const detached = root();
    expect(ids('a')).not.toContain(old);
    const checkDragged = async (
      from: readonly [number, number],
      to: readonly [number, number],
    ) => {
      const before = root();
      await app.drag(from, to);
      const after = root();
      expect(after).not.toBe(before);
      expect(ids('a')).not.toContain(old);
      expect(leafShapeAt(after, time, fid('a'))![0]![0]).toContainEqual({ lon: to[0], lat: to[1] });
      expect(ids('b')).toContain(old);
      expect(checkConsistency(after, CAL).ok).toBe(true);
    };
    const undo = async () => { await app.key('z', { ctrlKey: true }); };
    const redo = async () => {
      await app.click('menu-edit');
      const item = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditRedo]));
      expect(item).toBeDefined();
      act(() => fireEvent.click(item!));
      await app.flush();
    };
    return { app, beforeUnshare, detached, root, old, ids, checkDragged, undo, redo };
  }

  it('短い引きの取り消し後、同じ角を短く引いても元の相手へ吸着し直さない', async () => {
    const h = await setup();
    await h.checkDragged([0, 12], [-4, 10]);
    await h.undo();
    expect(h.root()).toBe(h.detached);
    expect(h.ids('a')).not.toContain(h.old);
    await h.checkDragged([0, 12], [-4, 10]);
  });

  it('取り消し・やり直しを複数回繰り返した根でも新しい番号の角への抑えが残る', async () => {
    const h = await setup();
    await h.checkDragged([0, 12], [-4, 10]);
    const moved = h.root();
    for (let i = 0; i < 3; i += 1) {
      await h.undo();
      expect(h.root()).toBe(h.detached);
      await h.redo();
      expect(h.root()).toBe(moved);
    }
    // 動かした頂点は違う番号。やり直し後のその番号の角を引いても抑えが効く。
    await h.checkDragged([-4, 10], [-2, 11]);
  });

  it('共有解除そのものを取り消すと元の共有が戻り、やり直した根でだけ抑えが戻る', async () => {
    const h = await setup();
    await h.undo();
    expect(h.root()).toBe(h.beforeUnshare);
    expect(h.ids('a')).toContain(h.old);
    await h.redo();
    expect(h.root()).toBe(h.detached);
    expect(h.ids('a')).not.toContain(h.old);
    await h.checkDragged([0, 12], [-4, 10]);
  });

  it.each([true, false])('B478: 一つの共有角の解除とUndo/Redo後も短く引ける（自動配色 %s）', async (auto) => {
    const h = await setup(true, auto);
    const colors = (root: DomainProject) => ['a','b','c'].map(id =>
      featureByIdAt(root, timePointYear(1150), fid(id))!.color);
    const beforeColors = colors(h.beforeUnshare);
    const detachedColors = colors(h.detached);
    // 色の変わらない材料ではこの不具合を踏めない。自動配色だけ切った対照も置く。
    if (auto) expect(detachedColors).not.toEqual(beforeColors);
    else expect(detachedColors).toEqual(beforeColors);
    await h.undo();
    expect(h.root()).toBe(h.beforeUnshare);
    expect(colors(h.root())).toEqual(beforeColors);
    expect(h.ids('a')).toContain(h.old);
    await h.redo();
    expect(colors(h.root())).toEqual(detachedColors);
    expect(h.ids('a')).not.toContain(h.old);
    // 先に画面からの症状を固定する。根の同一性だけで済ませない。
    const redoRoot = h.root();
    await h.checkDragged([0, 12], [-4, 10]);
    expect(redoRoot).toBe(h.detached);
  });

  it('半径の外へ引いた確定の取り消しでは抑えを戻し、やり直し後は普通に吸着できる', async () => {
    const h = await setup();
    await h.checkDragged([0, 12], [-10, 6]);
    const outside = h.root();
    await h.undo();
    expect(h.root()).toBe(h.detached);
    await h.checkDragged([0, 12], [-4, 10]);
    // 別の分岐で、半径外への確定をやり直すと、解けた状態に戻る。
    await h.undo();
    await h.checkDragged([0, 12], [-10, 6]);
    const newOutside = h.root();
    expect(newOutside).not.toBe(outside);
    await h.undo();
    await h.redo();
    expect(h.root()).toBe(newOutside);
    await h.app.drag([-10, 6], [-4, 10]);
    expect(h.ids('a')).toContain(h.old);
    expect(checkConsistency(h.root(), CAL).ok).toBe(true);
  });

  it('別の地物を選んでも無関係な頂点には抑えが及ばず、元の相手側を引く抑えは残る', async () => {
    const h = await setup();
    const state = h.app.store.getState();
    const tracker = state.getUnshareSuppression();
    const unrelated = h.ids('c')[0]!;
    act(() => state.setActiveFeature(fid('c')));
    await h.app.flush();
    expect(tracker.targets(h.app.store.getState(), unrelated, { lon: 40, lat: 30 }, 7.3,
      (p) => ({ x: p.lon, y: p.lat }), () => ({ lon: 0, lat: 12 }))).toEqual([]);
    const detachedId = h.ids('a').find((id) =>
      verticesAt(h.root(), state.currentTime).byId.get(id)?.coordinate.lon === 0 &&
      verticesAt(h.root(), state.currentTime).byId.get(id)?.coordinate.lat === 12)!;
    expect(detachedId).not.toBe(h.old);
    act(() => state.setActiveFeature(fid('b')));
    await h.app.flush();
    const before = h.root();
    await h.app.drag([0, 12], [4, 10]);
    expect(h.root()).not.toBe(before);
    expect(h.ids('a')).toContain(detachedId);
    expect(h.ids('b')).not.toContain(detachedId);
    expect(leafShapeAt(h.root(), state.currentTime, fid('b'))![0]![0]).toContainEqual({ lon: 4, lat: 10 });
    expect(checkConsistency(h.root(), CAL).ok).toBe(true);
  });

  it('年を行き来して同じ根へ戻っても前の年の抑えを復活させない', async () => {
    const h = await setup();
    await h.app.moveTo(1200);
    await h.app.moveTo(1150);
    expect(h.root()).toBe(h.detached);
    await h.app.drag([0, 12], [-4, 10]);
    expect(h.ids('a')).toContain(h.old);
  });
});

describe('B483: 相手の同じ輪の角へ共有角を引く', () => {
  it('地図の道具から、相手の輪の別の角に向けて引いても内部エラーにしない', async () => {
    const a = leafTile('a', -20, -12, 20, 24);
    const b = leafTile('b', 0, -12, 4, 24, undefined, [a]);
    const app = await mount({ ...buildEmptyProject(), histories: [a, b].map((tile) =>
      history(String(tile.feature.id), [{ year: 1000, features: [tile.feature], vertices: tile.vertices }])) });
    await startEditing(app, 1150, 'a');
    await app.click('tool-edit.vertex');
    const before = app.store.getState().domain;
    const time = app.store.getState().currentTime;
    const target = b.vertices.find(v => v.coordinate.lon === 4 && v.coordinate.lat === 12)!.id;
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    await app.drag([0, 12], [4, 12]);
    const after = app.store.getState().domain;
    // 候補の段で吸着を外す通常の経路は旧版でもこの形を断っていた。
    // 引かずに終わる空振りでなく、隣の輪に長さ0の辺が生じるための断りである。
    expect(after).toBe(before);
    expect(app.text('statusbar-result')).toContain(RING_BREAK_PHRASE_TEXT.zeroLengthEdge);
    expect(app.text('statusbar-result')).toContain('leaf-b');
    expect(app.text('statusbar-result')).not.toContain(MSG_INTERNAL_ERROR);
    expect(referencedVertexIds(featureByIdAt(after, time, fid('a'))!)).not.toContain(target);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});

describe('頂点の削除の確認', () => {
  it.each([
    { selection: ['m'], shapeChanges: false },
    { selection: ['m', 'a'], shapeChanges: true },
  ])('頂点 $selection の削除で形が変わるかを知らせる', async ({ selection, shapeChanges }) => {
    const vertices = verts([
      ['a', 0, 0], ['q', 10, 0], ['m', 10, 5], ['p', 10, 10], ['b', 0, 10], ['c', 20, 0], ['d', 20, 10],
    ]);
    const app = await mount(project([
      hist('a', [{ year: 1000, features: [leafOf('a', ['a', 'q', 'm', 'p', 'b'])], vertices }]),
      hist('b', [{ year: 1000, features: [leafOf('b', ['q', 'c', 'd', 'p', 'm'])], vertices }]),
    ]));
    await startEditing(app, 2000, 'a');
    act(() => {
      app.store.getState().setActiveTool(TOOL_ID.EditVertex);
      app.store.getState().replaceVertexSelection(fid('a'), selection.map(asVertexId));
    });
    await app.key('Delete', { code: 'Delete' });
    const text = app.text('vertex-delete-impact');
    if (shapeChanges) {
      expect(text).toContain(PROPERTY_STRINGS.vertexDeleteLineSurvives);
    } else {
      expect(text).toContain(PROPERTY_STRINGS.vertexDeleteLineShapeKept);
    }
    await app.click('vertex-delete-impact-confirm');
    expect(app.has('vertex-delete-impact')).toBe(false);
    for (const id of ['a', 'b']) {
      const { domain, currentTime } = app.store.getState();
      const feature = featureByIdAt(domain, currentTime, fid(id));
      expect(feature?.kind).toBe('leaf');
      if (feature?.kind === 'leaf') expect(feature.shape.rings[0]?.vertexIds).not.toContain(asVertexId('m'));
    }
  });
});

describe('確認のダイアログと、別のファイルを開くこと', () => {
  it('「終わったことにする」のダイアログを閉じるまでは別のファイルを落としても開かない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'p');
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(true);
    const before = app.store.getState();
    await app.drop(buildEmptyProject());
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    expect(app.has('end-here-impact')).toBe(true);
    await app.click('end-here-impact-cancel');
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    await app.drop(buildEmptyProject());
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce + 1);
    expect(app.store.getState().mode).toBe(EDIT_MODE.View);
    expect(app.has('end-here-impact')).toBe(false);
    expect(app.text('app-focus-owner')).toBe('map');
  });

  it('全部の年から消すのダイアログを閉じるまでは別のファイルを落としても開かない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'a');
    await app.key('Delete', { code: 'Delete' });
    expect(app.has('delete-impact')).toBe(true);
    const before = app.store.getState();
    await app.drop(buildEmptyProject());
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    expect(app.has('delete-impact')).toBe(true);
    await app.click('delete-impact-cancel');
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce);
    await app.drop(buildEmptyProject());
    expect(app.store.getState().projectLoadNonce).toBe(before.projectLoadNonce + 1);
    expect(app.has('delete-impact')).toBe(false);
  });

  it('右クリックのメニューの上に別のファイルを落としたら、メニューも閉じる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250);
    act(() => {
      fireEvent.contextMenu(document.querySelector('[data-testid="ledger-row-a"]')!);
    });
    await app.flush();
    expect(app.has('context-menu')).toBe(true);
    await app.drop(quietWorld());
    expect(app.store.getState().mode).toBe(EDIT_MODE.View);
    expect(app.has('context-menu')).toBe(false);
    expect(app.text('app-focus-owner')).toBe('map');
  });

  it('ファイルを読み込んでいる間は「終わったことにする」のダイアログを出さずに断る', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'p');
    let finish = (): void => {};
    app.api.next = () =>
      new Promise((resolve) => {
        finish = () => resolve(loadedResponse(quietWorld()));
      });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(false);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.editRefusedDuringLoad);
    finish();
    await app.flush();
    expect(app.store.getState().documentLoadActive).toBe(false);
  });
  it.each(['delete', 'merge', 'settings', 'closed', 'bar', 'rail', 'ledger', 'map'] as const)('B416: ダイアログとメニューの上にファイルを落とす: %s', async (route) => {
    const { loadedResponse } = await import('./fixtures-app-bench');
    const app = await mount(route === 'merge' ? laterOverlapWorld() : quietWorld());
    const blocked = route === 'delete' || route === 'merge' || route === 'settings';
    if (blocked) await startEditing(app, 1150);
    if (route === 'rail' || route === 'ledger' || route === 'map') await startEditing(app, 1150, 'g');
    let target: HTMLElement;
    if (route === 'delete') {
      act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-c')); });
      await app.flush();
      const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.delete);
      expect(item).toBeDefined();
      act(() => { fireEvent.click(item!); });
      await app.flush();
      target = screen.getByTestId('delete-impact');
    } else if (route === 'merge') {
      act(() => app.store.getState().setFeatureMarks([fid('a'), fid('b')]));
      await app.click('tool-edit.merge');
      await app.click('merge-confirm');
      expect(app.has('merge-options-dialog')).toBe(true);
      target = screen.getByTestId('merge-options-backdrop');
    } else if (route === 'rail') {
      act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 100 }); });
      await app.flush();
      target = screen.getByTestId('context-menu');
      expect(target).toHaveAttribute('data-rail-target');
    } else if (route === 'ledger' || route === 'map') {
      if (route === 'ledger') {
        act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-c')); });
        await app.flush();
      } else {
        await app.rightClick('map-input-layer', 4, 4);
      }
      target = screen.getAllByTestId('context-menu-item')[0]!;
    } else {
      await app.click('menu-tools');
      if (route === 'bar') {
        target = screen.getByTestId('menu-items-tools');
      } else {
        const command = screen.getByTestId('menu-items-tools').querySelector('[data-command="tools.settings"]');
        act(() => { fireEvent.click(command!); });
        await app.flush();
        expect(app.has('settings-dialog')).toBe(true);
        if (route === 'closed') await app.click('settings-cancel');
        target = screen.getByTestId(route === 'settings' ? 'settings-backdrop' : 'app-shell');
      }
    }
    let opens = 0;
    app.api.next = async () => {
      opens++;
      return loadedResponse(buildEmptyProject());
    };
    const oldNonce = app.store.getState().projectLoadNonce;
    const oldDomain = app.store.getState().domain;
    if (blocked || route === 'rail') {
      await app.key('o', {ctrlKey: true, code: 'KeyO'});
      await app.key('n', {ctrlKey: true, code: 'KeyN'});
      expect(opens).toBe(0);
      expect(app.store.getState().projectLoadNonce).toBe(oldNonce);
    }
    expect(screen.getByTestId('app-shell')).toContainElement(target);
    const file = new File(['x'], 'diagnostic.gimoza');
    Object.defineProperty(file, 'path', {value: '/tmp/synthetic-diagnostic.gimoza'});
    const drop = async (element: HTMLElement): Promise<void> => {
      act(() => {
        expect(fireEvent.drop(element, { dataTransfer: { files: [file], types: ['Files'] } })).toBe(false);
      });
      await app.flush();
    };
    await drop(target);
    if (blocked) {
      expect(opens).toBe(0);
      expect(app.store.getState().projectLoadNonce).toBe(oldNonce);
      expect(app.store.getState().domain).toBe(oldDomain);
      expect(target).toBeInTheDocument();
      await app.click(route === 'delete' ? 'delete-impact-cancel' :
        route === 'merge' ? 'merge-options-cancel' : 'settings-cancel');
      expect(target).not.toBeInTheDocument();
      expect(opens).toBe(0); // 閉じても、先に落とした操作は再実行しない。
      await drop(screen.getByTestId('app-shell'));
    }
    expect(opens).toBe(1);
    expect(app.store.getState().projectLoadNonce).toBe(oldNonce + 1);
    expect(app.store.getState().domain.histories).toHaveLength(0);
  });
});

describe('B392: 存続期間の変更を元に戻す枠', () => {
  it.each([
    ['単独の末端地物', false, '州 L'],
    ['改名した末端地物', true, '改名後の州 L'],
    ['名前が空の末端地物', true, ''],
    ['後の錨がある末端地物', true, '改名前の州 L'],
  ] as const)('%sの歴史の錨を延ばした操作を言う', async (kind, renamed, name) => {
    const leaf = leafTile('l', 0, 0, 10, 10);
    const at = (year: number, label: string) =>
      ({ year, features: [withName(leaf.feature, label)], vertices: leaf.vertices });
    const world: DomainProject = {
      ...buildEmptyProject(),
      histories: [history('l', [
        ...(renamed ? [{ ...at(1000, '昔の州 L'), end: 1300 }] : []),
        { ...at(renamed ? 1300 : 1000, name), end: 1500 },
        ...(kind === '後の錨がある末端地物' ? [at(1900, '後の州 L')] : []),
      ])],
    };
    const app = await mount(world);
    await startEditing(app, 1450, 'l');
    const before = app.store.getState().domain;
    const entry = `anchor-interval-end-anchor-l-${renamed ? 1 : 0}`;
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    expect(featureByIdAt(before, timePointYear(1500), fid('l'))).toBeUndefined();
    act(() => {
      fireEvent.change(screen.getByTestId(`${entry}-year`), { target: { value: '1700' } });
    });
    await app.click(`${entry}-confirm`);
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    expect(featureByIdAt(after, timePointYear(1500), fid('l'))?.attributes.name).toBe(name);
    expect(featureByIdAt(after, timePointYear(1700), fid('l'))).toBeUndefined();
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    const expected = RESULT_STRINGS.undoTarget(COMMAND_LABEL_TEXT.interval, name === '' ? null : name);
    const frame = () => screen.getByTestId('statusbar-undo').getAttribute('title');
    expect.soft(frame()).toBe(`${STATUS_STRINGS.undoAvailablePrefix}${expected}${STATUS_STRINGS.undoShortcutSuffix}`);
    const historyAction = async (command: typeof COMMAND_ID.EditUndo | typeof COMMAND_ID.EditRedo) => {
      await app.click('menu-edit');
      const item = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
      expect(item).toBeDefined();
      act(() => { fireEvent.click(item!); });
      await app.flush();
    };
    await historyAction(COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    expect.soft(app.text('statusbar-result')).toContain(RESULT_STRINGS.undone(expected));
    await historyAction(COMMAND_ID.EditRedo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
    expect.soft(app.text('statusbar-result')).toContain(RESULT_STRINGS.redone(expected));
  });

  it('集約地物の終わりを延ばしても、下位領域の名前で元に戻すとは言わない', async () => {
    const child = leafTile('l', 0, 0, 10, 10, 'p');
    const rootChild = leafTile('l', 0, 0, 10, 10);
    const world: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('p', [{ year: 1000, end: 1500, features: [withName(aggregate('p', ['l']), '国 P')], vertices: [] }]),
        history('l', [
          { year: 1000, end: 1500, features: [withName(child.feature, '州 L')], vertices: child.vertices },
          { year: 1500, features: [withName(rootChild.feature, '州 L')], vertices: rootChild.vertices },
        ]),
      ],
    };
    expect(checkConsistency(world, CAL).inconsistencies).toEqual([]);
    const app = await mount(world);
    await startEditing(app, 1250, 'p');
    const { domain: before } = app.store.getState();
    const entry = 'anchor-interval-end-anchor-p-0';
    act(() => {
      fireEvent.change(screen.getByTestId(`${entry}-year`), { target: { value: '1700' } });
    });
    await app.click(`${entry}-confirm`);
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    expect(after.histories.find((h) => h.featureId === fid('p'))?.series.entries[0]?.end?.year).toBe(1700);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    expect(featureByIdAt(before, timePointYear(1600), fid('l'))?.parentId).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(1600), fid('l'))?.parentId).toBe(fid('p'));
    expect(featureByIdAt(after, timePointYear(1700), fid('p'))).toBeUndefined();
    const expected = '存続期間の変更';
    const frame = () => screen.getByTestId('statusbar-undo').getAttribute('title');
    expect(frame()).toContain(expected);
    expect(frame()).not.toContain('州 L');
    const historyAction = async (command: typeof COMMAND_ID.EditUndo | typeof COMMAND_ID.EditRedo) => {
      await app.click('menu-edit');
      const item = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
      expect(item).toBeDefined();
      act(() => { fireEvent.click(item!); });
      await app.flush();
      expect(app.text('statusbar-result')).toContain(expected);
      expect(app.text('statusbar-result')).not.toContain('州 L');
    };
    await historyAction(COMMAND_ID.EditUndo);
    expect(app.store.getState().domain).toEqual(before);
    await historyAction(COMMAND_ID.EditRedo);
    expect(app.store.getState().domain).toEqual(after);
  });
});

describe('B170: Ctrl+G で開いた年の欄から Esc で抜ける', () => {
  it('IME 中は欄に残り、Esc で元へ戻っても入力と現在時刻を変えない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    const origin = screen.getByTestId('menu-edit');
    act(() => origin.focus());
    expect(origin).toHaveFocus();
    await app.key('g', { ctrlKey: true, code: 'KeyG' });
    const year = screen.getByLabelText(
      RAIL_STRINGS.jumpFieldYearLabel(RAIL_STRINGS.jumpFieldTitle),
      { exact: true },
    );
    expect(year).toHaveFocus();
    const before = app.store.getState();
    const undo = app.text('app-can-undo');
    const redo = app.text('app-can-redo');
    act(() => {
      fireEvent.change(year, { target: { value: '1249' } });
      fireEvent.compositionStart(year);
    });
    await app.key('Escape');
    expect(year).toHaveFocus();
    act(() => { fireEvent.compositionEnd(year); });
    await app.key('Escape');
    expect(origin).toHaveFocus();
    expect(year).toHaveValue('1249');
    expect(app.store.getState().currentTime).toEqual(before.currentTime);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().activeFeature).toBe(before.activeFeature);
    expect(app.text('app-can-undo')).toBe(undo);
    expect(app.text('app-can-redo')).toBe(redo);
    await app.key('g', { ctrlKey: true, code: 'KeyG' });
    await app.key('Enter');
    expect(app.store.getState().currentTime.year).toBe(1249);
    expect(app.store.getState().domain).toBe(before.domain);
  });
});

describe('競合解決のダイアログを閉じた後の道具', () => {
  it('右の欄の存続期間の編集で出たダイアログを解決しても、分割の分断線は残り、捨てるかも聞かない', async () => {
    const app = await mount(laterOverlapWorld());
    await startEditing(app, 1150, 'b');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 14, 11);
    await app.tap('knife-input-layer', 14, -1);
    expect(app.text('knife-point-count')).toBe('2');
    await app.click('anchor-interval-end-anchor-b-0-clear');
    await resolveConflict(app);
    expect(app.has('knife-draft-discard-confirm')).toBe(false);
    expect(app.text('knife-point-count')).toBe('2');
  });

  it('同じダイアログをやめても、打ったばかりの分断線の点は残る', async () => {
    const app = await mount(laterOverlapWorld());
    await startEditing(app, 1150, 'b');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 14, 11);
    expect(app.text('knife-point-count')).toBe('1');
    await app.click('anchor-interval-end-anchor-b-0-clear');
    await app.click('conflict-cancel');
    expect(app.text('knife-point-count')).toBe('1');
  });

  it('印を付けた 2 つの合体を、重なりを解決して確定したら、印も捨てる（直接の確定と同じ）', async () => {
    const app = await mount(laterOverlapWorld());
    await startEditing(app, 1150);
    act(() => app.store.getState().setFeatureMarks([fid('a'), fid('b')]));
    await app.click('tool-edit.merge');
    await app.click('merge-confirm');
    await app.click('merge-options-confirm');
    await resolveConflict(app);
    expect([...app.store.getState().ledger.marked]).toEqual([]);
    expect(app.text('merge-target-count')).toBe('0');
    expect(app.has('merge-message')).toBe(false);
  });
});

describe('B400: ほかの入口で入力が失われる前に聞く', () => {
  it.each(['keep', 'drop', 'midpoint', 'other', 'no-op', 'stale', 'precise-kind', 'undo'] as const)('種別の一括変更: %s', async (answer) => {
    const app = await mount(quietWorld());
    await startEditing(app, answer === 'midpoint' || answer === 'precise-kind' || answer === 'undo' ? 1100 : 1000, 'a');
    if (answer === 'undo') {
      act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-c')); });
      await app.flush();
      const create = screen.getAllByTestId('context-menu-item').find(
        (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
      );
      expect(create).toBeDefined();
      act(() => { fireEvent.click(create!); });
      await app.flush();
      const state = app.store.getState();
      expect(anchorStartsAt(state.domain, fid('c'), state.currentTime, CAL)).toBe(true);
      act(() => app.store.getState().setActiveFeature(fid('a')));
      await app.flush();
    }
    const precise = timePointYearMonthDay(1100, 6, 17);
    if (answer === 'precise-kind') {
      act(() => app.store.getState().setCurrentTime(precise, TIME_CHANGE_SOURCE.NumericJump));
      await app.flush();
      act(() => { fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.kindLabelLabel), { target: { value: '編集中' } }); });
      await app.flush();
    } else await draftName(app);
    const field = () => screen.getByLabelText(answer === 'precise-kind' ? PROPERTY_STRINGS.kindLabelLabel : PROPERTY_STRINGS.nameLabel);
    await app.click(answer === 'other' ? 'ledger-mark-c' : 'ledger-mark-a');
    await app.click('ledger-mark-b');
    act(() => { fireEvent.contextMenu(screen.getByTestId(answer === 'other' ? 'ledger-row-b' : 'ledger-row-a')); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent?.includes('まとめて種別を付ける'))!;
    expect(item).toBeDefined();
    act(() => { fireEvent.click(item); });
    await app.flush();
    const before = app.store.getState().domain;
    const marks = app.store.getState().ledger.marked;
    if (answer !== 'no-op') {
      act(() => { fireEvent.change(screen.getByTestId('bulk-kind-input'), { target: { value: '州' } }); });
    }
    await app.click('bulk-kind-confirm');
    await waitFor(() => expect(app.has('bulk-kind-dialog')).toBe(false));

    if (answer === 'other' || answer === 'no-op') {
      expect(app.has('draft-discard-confirm')).toBe(false);
      expect(field()).toHaveValue('編集中');
      if (answer === 'other') expect(app.store.getState().domain).not.toBe(before);
      else expect(app.store.getState().domain).toBe(before);
      return;
    }
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().ledger.marked).toBe(marks);
    expect(field()).toHaveValue('編集中');
    if (answer === 'stale') {
      act(() => { app.store.getState().setDocumentLoadActive(true); });
      await app.flush();
    }
    if (answer === 'undo') {
      const nonce = app.store.getState().undoRedoNonce;
      await app.click('menu-edit');
      const undo = screen.getAllByRole('menuitem').find(
        (e) => e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
      );
      expect(undo).toBeDefined();
      act(() => { fireEvent.click(undo!); });
      await app.flush();
      const undone = app.store.getState();
      expect(undone.domain).not.toBe(before);
      expect(undone.undoRedoNonce).toBeGreaterThan(nonce);
      expect(anchorStartsAt(undone.domain, fid('c'), undone.currentTime, CAL)).toBe(false);
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(field()).toHaveValue('編集中');

      await app.click('draft-discard-drop');
      const after = app.store.getState();
      expect(after.domain).toBe(undone.domain);
      expect(after.ledger.marked).toBe(marks);
      expect(app.has('draft-discard-confirm')).toBe(false);
      expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
      return;
    }
    await app.click(answer === 'keep' ? 'draft-discard-keep' : 'draft-discard-drop');
    expect(app.has('draft-discard-confirm')).toBe(false);
    if (answer === 'keep' || answer === 'stale') {
      expect(app.store.getState().domain).toBe(before);
      expect(app.store.getState().ledger.marked).toBe(marks);
      if (answer === 'keep') expect(field()).toHaveValue('編集中');
    } else {
      expect(app.store.getState().domain).not.toBe(before);
      expect(app.store.getState().ledger.marked.size).toBe(0);
      const after = app.store.getState().domain;
      expect(featureByIdAt(after, app.store.getState().currentTime, fid('a'))?.kindLabel).toBe('州');
      if (answer === 'precise-kind') expect(app.store.getState().currentTime).toEqual(precise);
      await app.click('menu-edit');
      const undo = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]))!;
      act(() => { fireEvent.click(undo); });
      await app.flush();
      expect(app.store.getState().domain).toEqual(before);
    }
  });

  it.each(['palette', 'keep', 'drop', 'property'] as const)('全期間削除: %s', async (answer) => {
    const { createColorInfo } = await import('../domain/attributes');
    const { DEFAULT_PALETTE } = await import('../domain/coloring');
    const { deriveSelectedColor } = await import('../domain/coloring/color-math');
    const root = quietWorld();
    const palette = DEFAULT_PALETTE.baseColors[0]!;
    const oldColor = answer === 'palette' ? palette : '#90caf9';
    const histories = root.histories.filter((h) => h.featureId === fid('a') || h.featureId === fid('c')).map((h) => ({
      ...h, series: { ...h.series, entries: h.series.entries.map((e) => ({
        ...e, anchor: { ...e.anchor, snapshot: { ...e.anchor.snapshot,
          features: e.anchor.snapshot.features.map((f) => ({
            ...f, color: createColorInfo(true, oldColor, deriveSelectedColor(oldColor), '#333333'),
          })),
        } },
      })) },
    }));
    const app = await mount({ ...root, histories });
    await startEditing(app, 1000, 'a');
    await draftName(app);
    const { domain: before, currentTime: at } = app.store.getState();
    if (answer === 'property') {
      act(() => { fireEvent.click(screen.getByTestId('delete-feature').querySelector('button')!); });
    } else {
      act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-c')); });
      await app.flush();
      const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.delete)!;
      act(() => { fireEvent.click(item); });
    }
    await app.flush();
    await app.click('delete-impact-confirm');
    await waitFor(() => expect(app.has('delete-impact-confirm')).toBe(false));
    expect(app.has('draft-discard-confirm')).toBe(answer !== 'palette');
    if (answer !== 'palette') {
      expect(app.store.getState().domain).toBe(before);
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
      await app.click(answer === 'drop' ? 'draft-discard-drop' : 'draft-discard-keep');
      expect(app.has('draft-discard-confirm')).toBe(false);
    }
    const after = app.store.getState().domain;
    if (answer === 'keep' || answer === 'property') {
      expect(after).toBe(before);
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
      return;
    }
    expect(featureByIdAt(after, at, fid('c'))).toBeUndefined();
    expect(featureByIdAt(after, at, fid('a'))?.color.fillColor).toBe(palette);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue(answer === 'palette' ? '編集中' : 'エー');
  });
});

describe('プロパティを入れている間の、編集メニューの「元に戻す」', () => {
  const wait = async (): Promise<void> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
  };
  const undoFromMenu = async (app: AppBench): Promise<void> => {
    await app.click('menu-edit');
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((e) =>
      e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
    );
    act(() => {
      fireEvent.click(item!);
    });
    await app.flush();
  };
  const saveNew = async (app: AppBench, name: string): Promise<void> => {
    act(() => {
      fireEvent.change(document.querySelector('[data-testid="add-name"]')!, { target: { value: name } });
    });
    await app.click('add-save');
    await wait();
  };
  /** ビーを経度 `lon` の縦の線で切って、プロパティの入力まで進める。 */
  const cutAt = async (app: AppBench, lon: number): Promise<void> => {
    await app.tap('knife-input-layer', lon - 1, 5);
    await app.tap('knife-input-layer', lon, 11);
    await app.tap('knife-input-layer', lon, -1);
    await app.click('knife-confirm-cut');
    await wait();
    await app.click('knife-confirm-inheritor');
    await wait();
  };
  const cornersOf = (app: AppBench, id: string): readonly (readonly [number, number])[] => {
    const { domain, currentTime } = app.store.getState();
    const ring = leafShapeAt(domain, currentTime, fid(id))![0]![0]!;
    return ring.map((c) => [c.lon, c.lat] as const);
  };

  for (const tool of ['knife','drill'] as const) {
    for (const mode of ['keyboard','blurred','menu','sibling-cleared'] as const) {
      it(`B393: ${tool} の名前入力段、別の面の編集を戻す入口と文字履歴の対照 (${mode})`, async () => {
        const app = await mount(quietWorld());
        await startEditing(app,1150,'c');
        const original = app.store.getState().domain;
        await app.click('tool-edit.vertex');
        await app.drag([70,0],[76,-4]);
        const moved = app.store.getState().domain;
        expect(moved).not.toBe(original);
        expect(app.text('app-can-redo')).toBe('0');
        await app.click(`tool-edit.${tool}`);
        if (tool === 'knife') {
          await cutAt(app,16);
        } else {
          await app.tap('drill-input-layer',15,5);
          for (const [lon,lat] of [[12,3],[16,3],[14,7]] as const) {
            await app.tap('drill-input-layer',lon,lat);
          }
          await app.click('drill-confirm');
          await wait();
        }
        const name = screen.getByTestId('add-name');
        const kind = screen.getByTestId('add-kind-label');
        if (mode === 'sibling-cleared') {
          act(() => {
            fireEvent.change(name,{target:{value:'入力'}});
            fireEvent.change(name,{target:{value:''}});
            kind.focus();
          });
          await app.key('z',{ctrlKey:true,code:'KeyZ'});
          expect(app.store.getState().domain).toBe(moved);
          expect(app.text('app-can-redo')).toBe('0');
          expect(name).toHaveValue('');
          expect(kind).toHaveValue('');
        } else {
          act(() => kind.focus());
          if (mode === 'blurred') act(() => kind.blur());
          if (mode === 'menu') await undoFromMenu(app);
          else await app.key('z',{ctrlKey:true,code:'KeyZ'});
          expect(app.store.getState().domain).toBe(original);
          expect(app.text('app-can-redo')).toBe('1');
          expect(app.has('add-save')).toBe(true);
        }
      });
    }
  }

  it('B385: 確認中に分割を取り消したら、消えた地物を選ばない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.knife');
    await cutAt(app, 16);
    await saveNew(app, '東');
    const { domain, currentTime } = app.store.getState();
    const east = featuresAt(domain, currentTime).find((f) => f.attributes.name === '東')!;
    act(() => app.store.getState().setActiveFeature(fid('g')));
    await app.flush();
    await draftName(app);
    await app.click(`feature-list-item-${east.id}`);
    expect(app.has('draft-discard-confirm')).toBe(true);
    await undoFromMenu(app);
    expect(featureByIdAt(app.store.getState().domain, currentTime, east.id)).toBeUndefined();
    const afterUndo = app.store.getState().activeFeature;
    await app.click('draft-discard-drop');
    expect(app.store.getState().activeFeature).toBe(afterUndo);
  });

  it('分割: 切った面の形が取り消しで変わったら、切った形を捨てて、分断線の局面へ戻す', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.knife');
    await cutAt(app, 16);
    await saveNew(app, '東');
    expect(cornersOf(app, 'b')).toContainEqual([16, 0]);
    await cutAt(app, 13);
    expect(app.has('add-save')).toBe(true);

    await undoFromMenu(app);
    expect(cornersOf(app, 'b')).toContainEqual([20, 0]);
    expect(app.has('add-save')).toBe(false);
    expect(app.text('knife-point-count')).toBe('2');
    expect(app.text('option-bar-next-step')).toBe(KNIFE_TOOL_TEXT.targetShapeChanged);

    // 残した分断線でもう一度確定すると、今の面（東の 16〜20 度も含む）が分かれる。
    await app.click('knife-confirm-cut');
    await wait();
    await app.click('knife-confirm-inheritor');
    await wait();
    await saveNew(app, '西');
    const { domain, currentTime } = app.store.getState();
    const pieces = featuresAt(domain, currentTime).filter((f) => f.id === fid('b') || f.attributes.name === '西');
    const lons = pieces.flatMap((f) => cornersOf(app, f.id).map(([lon]) => lon));
    expect([Math.min(...lons), Math.max(...lons)]).toEqual([10, 20]);
  });

  it('面の追加: 吸着した頂点の移動を取り消したら、その移動を戻さずに、打った場所へ新しい頂点を作る', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'c');
    await app.click('tool-edit.vertex');
    await app.drag([70, 0], [76, -4]);
    expect(cornersOf(app, 'c')).toContainEqual([76, -4]);
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 76, -4);
    await app.tap('add-input-layer', 70, 10);
    await app.tap('add-input-layer', 90, 10);
    await app.click('add-complete');
    await wait();

    await undoFromMenu(app);
    expect(cornersOf(app, 'c')).toContainEqual([70, 0]);
    await saveNew(app, '東');
    expect(cornersOf(app, 'c')).toContainEqual([70, 0]);
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.addedWithSharedVertices(1));
    expect(checkConsistency(app.store.getState().domain, CAL).ok).toBe(true);
  });
});

describe('B405: 点を打っている間の、編集メニューの「元に戻す」', () => {
  const undoFromMenu = async (app: AppBench): Promise<void> => {
    await app.click('menu-edit');
    const item = [...document.querySelectorAll('[role="menuitem"]')].find((e) =>
      e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
    );
    expect(item).toBeDefined();
    expect(item).not.toHaveAttribute('aria-disabled', 'true');
    act(() => {
      fireEvent.click(item!);
    });
    await app.flush();
  };

  it('追加: 履歴が空でも項目が有効で、点が 1 つ戻る（確定操作は取り消されない）', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'a');
    await app.click('tool-add.area');
    await app.tap('add-input-layer', 30, 15);
    await app.tap('add-input-layer', 35, 15);
    expect(app.text('add-vertex-count')).toBe('2');
    expect(app.text('app-can-undo')).toBe('0');
    await undoFromMenu(app);
    expect(app.text('add-vertex-count')).toBe('1');
    expect(app.text('app-can-redo')).toBe('0');
    await undoFromMenu(app);
    expect(app.text('add-vertex-count')).toBe('0');
    expect(app.text('app-can-redo')).toBe('0');
  });

  it('分ける: 分断線の点が 1 つ戻る', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 16, 11);
    await app.tap('knife-input-layer', 16, -1);
    expect(app.text('knife-point-count')).toBe('2');
    await undoFromMenu(app);
    expect(app.text('knife-point-count')).toBe('1');
    expect(app.text('app-can-redo')).toBe('0');
  });

  it('穴あけ: くり抜く形の点が 1 つ戻る', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'b');
    await app.click('tool-edit.drill');
    await app.tap('drill-input-layer', 15, 5);
    for (const [lon, lat] of [[12, 3], [16, 3], [14, 7]] as const) {
      await app.tap('drill-input-layer', lon, lat);
    }
    expect(app.text('drill-vertex-count')).toBe('3');
    await undoFromMenu(app);
    expect(app.text('drill-vertex-count')).toBe('2');
    expect(app.text('app-can-redo')).toBe('0');
  });

  it('輪郭: 頂点が 1 つ戻る。頂点が無くなれば登録も外れる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    await undoFromMenu(app);
    expect(app.text('ring-edit-vertex-count')).toBe('2');
    await undoFromMenu(app);
    await undoFromMenu(app);
    expect(app.text('ring-edit-vertex-count')).toBe('0');
    expect(app.text('app-can-redo')).toBe('0');
  });
});

describe('道具が描きかけを持っているときの右クリック', () => {
  const choose = async (app: AppBench, label: string): Promise<void> => {
    const item = [...document.querySelectorAll('[data-testid="context-menu-item"]')].find(
      (e) => e.textContent === label,
    );
    act(() => {
      fireEvent.click(item!);
    });
    await app.flush();
  };

  it('一覧の行: 選択を動かさず、「描きかけを捨てますか」も出さない。［やめる］の後も打鍵が効く', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    act(() => {
      fireEvent.contextMenu(document.querySelector('[data-testid="ledger-row-a"]')!);
    });
    await app.flush();
    expect(app.has('context-menu')).toBe(true);
    expect(app.has('ring-edit-draft-discard-confirm')).toBe(false);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await choose(app, RING_EDIT_STRINGS.cancel);
    expect(app.text('app-focus-owner')).toBe('map');
    expect(app.text('app-active-tool')).toBe('');
  });

  it('一覧の行の「全部の年から消す」は、道具の対象ではなく、押した行の地物を相手にする', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 13, 11);
    act(() => {
      fireEvent.contextMenu(document.querySelector('[data-testid="ledger-row-c"]')!);
    });
    await app.flush();
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.delete);
    expect(app.text('delete-impact')).toContain('「シー」を全部の年から消します');
  });
});


describe('B395: 再び現れる地物に、戻らない下位領域を戻ると言わない', () => {
  it.each([
    ['panel', false], ['timeline', false], ['map', false], ['panel', true],
  ] as const)('%s (同じ州が戻る=%s)', async (route, returns) => {
    const t = leafTile('t', 0, 0, 8, 8, 'p');
    const u = leafTile('u', 20, 0, 8, 8, 'p');
    const v = leafTile('v', 40, 0, 8, 8, 'q');
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('p', [
          { year: 1000, features: [aggregate('p', ['t'])], vertices: [] },
          { year: 1200, end: 1300, features: [aggregate('p', ['t'])], vertices: [] },
          { year: 1400, features: [], vertices: [] },
          { year: 1600, features: [aggregate('p', returns ? ['t', 'u'] : ['u'])], vertices: [] },
        ]),
        history('q', [
          { year: 1000, features: [aggregate('q', ['v'])], vertices: [] },
          ...(!returns ? [{ year: 1600, features: [aggregate('q', ['v', 't'])], vertices: [] }] : []),
        ]),
        history('t', [
          { year: 1000, features: [t.feature], vertices: t.vertices },
          ...(!returns ? [{ year: 1600, features: [{ ...t.feature, parentId: fid('q') }], vertices: t.vertices }] : []),
        ]),
        history('u', [{ year: 1600, features: [u.feature], vertices: u.vertices }]),
        history('v', [{ year: 1000, features: [v.feature], vertices: v.vertices }]),
      ],
    };
    const app = await mount(root);
    await startEditing(app, 1200, 'p');
    const before = app.store.getState().domain;
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    const open = async () => {
      if (route === 'timeline') {
        const { readRailObservation } = await import('./e2e/rail-observation');
        const lane = screen.getByTestId('anchor-lane');
        const marks = readRailObservation()?.getAnchorMarkPositions();
        act(() => { fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + marks![1]! }); });
        await app.flush();
        const item = document.querySelector<HTMLButtonElement>('[data-rail-item="endAtAnchor"]')!;
        act(() => { fireEvent.click(item); });
        await app.flush();
      } else if (route === 'map') {
        act(() => app.store.getState().setFilterDepthThreshold(0));
        await app.flush();
        await app.rightClick('map-input-layer', 4, 4);
        const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere)!;
        act(() => { fireEvent.click(item); });
        await app.flush();
      } else {
        await app.click('end-here');
      }
    };
    await open();
    const text = app.text('end-here-impact-promoted');
    expect(text).toContain('1600年の記録で再び現れます');
    if (returns) expect(text).toContain(PROPERTY_STRINGS.endHereImpactChildrenReturn(1));
    else expect(text).not.toContain('元の所属に戻ります');
    await app.click('end-here-impact-cancel');
    expect(app.store.getState().domain).toBe(before);
    await open();
    await app.click('end-here-impact-confirm');
    const after = app.store.getState().domain;
    const anchorId = before.histories.find((h) => h.featureId === fid('p'))!.series.entries[1]!.anchor.id;
    const built = createAnchorIntervalCommandForRoot(before, buildEndHereIntent(fid('p'), anchorId, timePointYear(1200)));
    if (!built.ok) throw new Error(built.reason.code);
    expect(serialize(after)).toEqual(serialize(built.command.execute(before).state));
    expect(featureByIdAt(after, timePointYear(1500), fid('p'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(1600), fid('t'))?.parentId).toBe(fid(returns ? 'p' : 'q'));
    expect(featureByIdAt(after, timePointYear(1600), fid('u'))?.parentId).toBe(fid('p'));
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
  });
});

describe('B266: 使われない錨が残れば「記録ごと無くなった」と言わない', () => {
  it.each(['retained-prefix', 'whole-removal', 'later-return'] as const)('%s', async (mode) => {
    const f = leafTile('f', 0, 0, 8, 8);
    const child = leafTile('f', 0, 0, 8, 8, 'd');
    const g = leafTile('g', 20, 0, 8, 8, 'd');
    const d = (children: readonly string[]) => withName(aggregate('d', children), '国 D');
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        history('f', [
          { year: 1000, features: [withName(f.feature, '州 F')], vertices: f.vertices },
          { year: 2000, ...(mode === 'later-return' ? { end: 2500 } : {}), features: [withName(child.feature, '州 F')], vertices: child.vertices },
        ]),
        history('d', [
          ...(mode === 'whole-removal' ? [] : [{ year: 1000, features: [d([])], vertices: [] }]),
          { year: 2000, ...(mode === 'later-return' ? { end: 2500 } : {}), features: [d(['f'])], vertices: [] },
          ...(mode === 'later-return' ? [
            { year: 2600, features: [d([])], vertices: [] },
            { year: 3000, features: [d(['g'])], vertices: [] },
          ] : []),
        ]),
        ...(mode === 'later-return' ? [history('g', [{ year: 3000, features: [g.feature], vertices: g.vertices }])] : []),
      ],
    };
    const saved: ReturnType<typeof serialize>[] = [];
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, root,
      ({ api }) => {
        Object.assign(api, { save: async ({ manifest }: Parameters<typeof api.save>[0]) => {
          saved.push(manifest);
          return { ok: true, path: '/tmp/bench.gimoza' } as const;
        } });
      },
    );
    expect(app.has('repair-dialog')).toBe(false);
    await startEditing(app, 1500, 'f');
    const before = app.store.getState().domain;
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    expect(featureByIdAt(before, timePointYear(1000), fid('d'))).toBeUndefined();
    expect(featureByIdAt(before, timePointYear(2000), fid('d'))).toBeDefined();
    await app.click('end-here');
    const group = app.text('end-here-impact-cascaded');
    if (mode === 'whole-removal') {
      expect(group).toContain(PROPERTY_STRINGS.endHereImpactCascadedWhole('国 D'));
    } else {
      expect(group).toContain(PROPERTY_STRINGS.endHereImpactCascaded('国 D', '2000年'));
      expect(group).not.toContain('記録ごと無くなります');
    }
    if (mode === 'later-return') {
      expect(group).toContain(PROPERTY_STRINGS.endHereImpactCascadedReturns('国 D', '3000年'));
      expect(group).not.toContain('2600年');
    } else {
      expect(group).not.toContain('再び現れます');
    }
    await app.click('end-here-impact-confirm');
    const after = app.store.getState().domain;
    const status = app.text('statusbar-result');
    expect(status).toContain(PROPERTY_STRINGS.endHereDone('州 F', '1500年'));
    if (mode === 'whole-removal') {
      expect(status).toContain(PROPERTY_STRINGS.endHereDoneCascadedWhole('国 D'));
    } else {
      expect(status).toContain(PROPERTY_STRINGS.endHereDoneCascaded('国 D', '2000年'));
      expect(status).not.toContain('記録ごと無くなりました');
    }
    if (mode === 'later-return') {
      expect(status).toContain(PROPERTY_STRINGS.endHereDoneCascadedReturns('国 D', '3000年'));
      expect(status).not.toContain('2600年');
    } else {
      expect(status).not.toContain('再び現れます');
    }
    const own = after.histories.find(h => h.featureId === fid('d'));
    expect(own?.series.entries.map(entry => entry.start.year)).toEqual(
      mode === 'whole-removal' ? undefined : mode === 'retained-prefix' ? [1000] : [1000, 2600, 3000],
    );
    if (own !== undefined) {
      expect(own.series.entries[0]?.anchor.snapshot.features).toEqual([d([])]);
      expect(own.series.entries[0]?.end).toEqual(timePointYear(2000));
    }
    expect(featureByIdAt(after, timePointYear(1000), fid('d'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(2000), fid('d'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(2600), fid('d'))).toBeUndefined();
    expect(Boolean(featureByIdAt(after, timePointYear(3000), fid('d')))).toBe(mode === 'later-return');
    const command = async (menu: 'edit' | 'file', id: keyof typeof MENU_ITEM_LABELS) => {
      await app.click(`menu-${menu}`);
      const entry = screen.getAllByRole('menuitem').find(e => e.textContent?.startsWith(MENU_ITEM_LABELS[id]));
      expect(entry).toBeDefined();
      act(() => { fireEvent.click(entry!); });
      await app.flush();
    };
    await command('edit', COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    await command('edit', COMMAND_ID.EditRedo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
    await command('file', COMMAND_ID.FileSave);
    await waitFor(() => expect(app.has('overwrite-confirm') || app.has('pre-save-confirm') || saved.length === 1).toBe(true));
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    await waitFor(() => expect(app.has('pre-save-confirm') || saved.length === 1).toBe(true));
    expect(app.has('pre-save-confirm')).toBe(mode === 'retained-prefix');
    if (app.has('pre-save-confirm')) await app.click('pre-save-confirm');
    await waitFor(() => expect(saved).toEqual([serialize(after)]));
  });
});

describe('道具が描きかけを持っているときの、地図の右クリック', () => {
  it('「この年に終わったことにする」は、道具の対象ではなく、押した地物を終わらせる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250);
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 13, 11);
    await app.rightClick('knife-input-layer', 65, 5);
    const item = [...document.querySelectorAll('[data-testid="context-menu-item"]')].find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
    );
    act(() => {
      fireEvent.click(item!);
    });
    await app.flush();
    const { domain, currentTime } = app.store.getState();
    const here = featuresAt(domain, currentTime).map((f) => f.id);
    expect(here).toContain(fid('b'));
    expect(here).not.toContain(fid('c'));
  });
});

describe('B374: 終了で実効の存続期間をすべて消さない', () => {
  it.each([
    ['timeline', 'empty-prefix'], ['timeline', 'earlier'], ['timeline', 'later'],
    ['panel', 'empty-prefix'], ['panel', 'earlier'], ['panel', 'later'],
    ['map', 'empty-prefix'], ['map', 'earlier'], ['map', 'later'],
    ['command', 'empty-prefix'],
    ['timeline', 'ownerless-prefix'], ['panel', 'ownerless-prefix'], ['map', 'ownerless-prefix'],
    ['command', 'ownerless-prefix'],
  ] as const)('%s: %s',async (route, mode)=>{

    const t=leafTile('t',0,0,8,8,'p');
    const s=leafTile('s',20,0,8,8,'p');
    const w=leafTile('w',60,0,8,8);
    const fixture={...buildEmptyProject(),histories:[
      history('p',[
        {year:1000,features:mode==='ownerless-prefix'?[]:[aggregate('p',mode==='earlier'?['s']:[])],vertices:[]},
        {year:1100,...(mode === 'later' ? { end: 1250 } : {}),features:[aggregate('p',['t'])],vertices:[]},
        ...(mode==='later'?[{year:1300,features:[aggregate('p',['s'])],vertices:[]}]:[]),
      ]),
      history('t',[{year:1100,...(mode === 'later' ? { end: 1250 } : {}),features:[t.feature],vertices:t.vertices}]),
      history('w',[{year:900,features:[w.feature],vertices:w.vertices}]),
      ...(mode==='empty-prefix'||mode==='ownerless-prefix'?[]:[history('s',[{year:mode==='earlier'?1000:1300,...(mode === 'earlier' ? { end: 1100 } : {}),features:[s.feature],vertices:s.vertices}])]),
    ]};
    const saved: ReturnType<typeof serialize>[]=[];
    const app=await mountApp(()=>captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,fixture,({ api })=>{
      const capture=async ({manifest}: Parameters<typeof api.save>[0])=>{
        saved.push(manifest);
        return {ok:true,path:'/tmp/bench.gimoza'} as const;
      };
      Object.assign(api,{save:capture,saveAs:capture});
    });
    expect(app.has('repair-dialog')).toBe(false);
    await startEditing(app,route === 'timeline' ? 1150 : 1100,'p');
    const before=app.store.getState().domain;
    expect(checkConsistency(before,CAL).inconsistencies).toEqual([]);
    expect(Boolean(featureByIdAt(before,timePointYear(1050),fid('p')))).toBe(mode==='earlier');
    expect(featureByIdAt(before,timePointYear(1100),fid('p'))).toBeDefined();
    const own = before.histories.find((h) => h.featureId === fid('p'))!;
    expect(own.series.entries[0]?.anchor.snapshot.features.some((f) => f.id === fid('p'))).toBe(mode !== 'ownerless-prefix');
    if (route === 'command') {
      const target = own.series.entries[1]!;
      const intent = buildEndHereIntent(fid('p'), target.anchor.id, target.start);
      const refused = { ok: false, reason: { code: 'endHereNoSurvivingPeriod' } };
      const preview = previewAnchorIntervalForRoot(before, intent);
      const built = createAnchorIntervalCommandForRoot(before, intent);
      if (mode === 'empty-prefix') {
        expect(preview).toEqual(refused);
        expect(built).toEqual(refused);
      } else {
        expect(preview.ok).toBe(true);
        expect(built.ok).toBe(true);
        if (!built.ok || !preview.ok) return;
        const changed = built.command.execute(before).state;
        expect(serialize(changed)).toEqual(serialize(preview.finalState));
        expect(changed.histories.some((h) => h.featureId === fid('p'))).toBe(false);
        expect(checkConsistency(changed,CAL).inconsistencies).toEqual([]);
      }
      expect(app.store.getState().domain).toBe(before);
      return;
    }
    let item: HTMLButtonElement;
    if (route === 'timeline') {
      const { readRailObservation }=await import('./e2e/rail-observation');
      const marks=readRailObservation()?.getAnchorMarkPositions();
      const lane=screen.getByTestId('anchor-lane');
      expect(marks?.length).toBe(mode==='later'?3:2);
      act(()=>{ fireEvent.contextMenu(lane,{clientX:lane.getBoundingClientRect().left+marks![1]!}); });
      await app.flush();
      item=document.querySelector<HTMLButtonElement>('[data-rail-item="endAtAnchor"]')!;
      expect(item?.textContent).toBe(PROPERTY_STRINGS.endHereLabel('1100年'));
    } else if (route === 'panel') {
      item=screen.getByTestId<HTMLButtonElement>('end-here');
      expect(item.textContent).toBe(PROPERTY_STRINGS.endHereLabel('1100年'));
    } else {
      act(() => app.store.getState().setFilterDepthThreshold(0));
      await app.flush();
      await app.rightClick('map-input-layer', 4, 4);
      item=screen.getAllByTestId<HTMLButtonElement>('context-menu-item').find(
        (entry) => entry.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
      )!;
      expect(item).toBeDefined();
      expect(app.store.getState().activeFeature).toBe(fid('p'));
    }
    expect(item.disabled || item.getAttribute('aria-disabled') === 'true').toBe(mode==='empty-prefix');
    if (mode === 'empty-prefix' && route === 'timeline') {
      expect(item.title).toBe(CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereNoSurvivingPeriod);
    } else if (mode === 'empty-prefix' && route === 'panel') {
      expect(item).toHaveAccessibleDescription(CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereNoSurvivingPeriod);
    }
    act(()=>{fireEvent.click(item);});
    await app.flush();
    if (mode === 'empty-prefix') {
      expect(app.has('end-here-impact')).toBe(false);
      expect(app.store.getState().domain).toBe(before);
      return;
    }
    expect(app.has('end-here-impact')).toBe(true);
    await app.click('end-here-impact-confirm');
    const changed=app.store.getState().domain;
    expect(changed).not.toBe(before);
    if (mode === 'ownerless-prefix') {
      expect(changed.histories.some((h) => h.featureId === fid('p'))).toBe(false);
    }
    expect(featureByIdAt(changed,timePointYear(1100),fid('p'))).toBeUndefined();
    // B191 段階4: 終了は所属を外す錨を書かないので、t の記録は p を指したまま残る。
    // 1100 年は p が居ないので、実効の所属は最上位（undefined）と読む。
    const tAt1100=featureByIdAt(changed,timePointYear(1100),fid('t'))!;
    expect(effectiveParentId(tAt1100,new Set(featuresAt(changed,timePointYear(1100)).map((f)=>f.id)))).toBeUndefined();
    expect(Boolean(featureByIdAt(changed,timePointYear(1050),fid('p')))).toBe(mode==='earlier');
    expect(Boolean(featureByIdAt(changed,timePointYear(1350),fid('p')))).toBe(mode==='later');
    expect(changed.histories.find(h=>h.featureId===fid('w'))).toBe(before.histories.find(h=>h.featureId===fid('w')));
    const issues=checkConsistency(changed,CAL).inconsistencies.map(i=>i.detail);
    expect(issues).toEqual([]);
    const commandFromMenu=async(menu:'edit'|'file',id:keyof typeof MENU_ITEM_LABELS)=>{
      await app.click(`menu-${menu}`);
      const button=screen.getAllByRole('menuitem').find(e=>e.textContent?.startsWith(MENU_ITEM_LABELS[id]));
      expect(button).toBeDefined();
      act(()=>{fireEvent.click(button!);});
      await app.flush();
    };
    await commandFromMenu('edit',COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    await commandFromMenu('edit',COMMAND_ID.EditRedo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(changed));
    await commandFromMenu('file',COMMAND_ID.FileSave);
    await waitFor(()=>expect(app.has('pre-save-confirm') || app.has('overwrite-confirm') || saved.length === 1).toBe(true));
    expect(app.has('pre-save-confirm')).toBe(false);
    if(app.has('overwrite-confirm'))await app.click('overwrite-confirm');
    await waitFor(()=>expect(saved).toHaveLength(1));
    app.api.next=async()=>({...loadedResponse(changed),manifest:saved[0]!});
    await app.key('o',{ctrlKey:true,code:'KeyO'});
    expect(app.has('repair-dialog')).toBe(false);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(changed));
    expect(checkConsistency(app.store.getState().domain,CAL).inconsistencies).toEqual([]);
  });
});

describe('B233: 存続期間の初日は終了を選べない', () => {
  it.each([
    ['panel', true], ['map', true], ['panel', false], ['map', false],
  ] as const)('%s: 初日は無効、翌日から有効 (%s)', async (route, disabled) => {
    const fixture = quietWorld();
    const first = timePointYearMonthDay(1170, 6, 1);
    const next = timePointYearMonthDay(1170, 6, 2);
    const app = await mount({
      ...fixture,
      histories: fixture.histories.map((h) => h.featureId !== fid('c') ? h : ({
        ...h, series: { entries: h.series.entries.map((entry) => ({ ...entry, start: first })) },
      })),
    });
    await startEditing(app, 1170);
    const day = disabled ? first : next;
    act(() => app.store.getState().setCurrentTime(day, TIME_CHANGE_SOURCE.NumericJump));
    act(() => app.store.getState().setActiveFeature(fid(route === 'panel' ? 'c' : 'a')));
    await app.flush();
    if (route === 'panel') {
      const button = screen.getByTestId<HTMLButtonElement>('end-here');
      expect(button.disabled).toBe(disabled);
      const reason = screen.queryByText(CONTEXT_MENU_ITEM_MESSAGES.disabledEndHereAtRunStart);
      if (disabled) {
        expect(reason).not.toBeNull();
        expect(button.getAttribute('aria-describedby')).toBe(reason!.id);
      } else {
        expect(reason).toBeNull();
        expect(button.hasAttribute('aria-describedby')).toBe(false);
      }
    } else {
      await app.click('tool-edit.knife');
      await app.rightClick('knife-input-layer', 65, 5);
      const item = screen.getAllByTestId<HTMLButtonElement>('context-menu-item').find(
        (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
      );
      expect(item).toBeDefined();
      expect(item!.disabled || item!.getAttribute('aria-disabled') === 'true').toBe(disabled);
    }
  });
});

describe('B336: 空の錨は再び現れる時点に数えない', () => {
  it.each(['leaf-empty', 'aggregate-empty', 'aggregate-later-shape'] as const)('%s', async (mode) => {
    const t = leafTile('t', 10, 0, 8, 8, 'p');
    const p = leafTile('p', 30, 0, 8, 8);
    const future = timePointYearMonthDay(3100, 6, 18);
    const cutoff = timePointYearMonthDay(1100, 6, 17);
    const ownP = history('p', [
      {
        year: 1000,
        end: 2000,
        features: [mode === 'leaf-empty' ? p.feature : aggregate('p', ['t'])],
        vertices: mode === 'leaf-empty' ? p.vertices : [],
      },
      { year: 3000, features: [], vertices: [] },
      ...(mode === 'aggregate-later-shape' ? [{ year: 3100, features: [aggregate('p', ['t'])], vertices: [] }] : []),
    ]);
    const root: DomainProject = {
      ...buildEmptyProject(),
      histories: [
        { ...ownP, series: { entries: ownP.series.entries.map((e) => e.start.year === 3100 ? { ...e, start: future } : e) } },
        ...(mode === 'leaf-empty' ? [] : [history('t', [{ year: 1000, features: [t.feature], vertices: t.vertices }])]),
      ],
    };
    const app = await mount(root);
    expect(app.has('repair-dialog')).toBe(false);
    await startEditing(app, 1100, 'p');
    act(() => app.store.getState().setCurrentTime(cutoff, TIME_CHANGE_SOURCE.NumericJump));
    await app.flush();
    const before = app.store.getState().domain;
    const returnText = '再び現れます';
    await app.click('end-here');
    if (mode === 'leaf-empty') {
      expect(app.has('end-here-impact')).toBe(false);
    } else {
      expect(app.has('end-here-impact')).toBe(true);
      expect(app.text('end-here-impact')).toContain(formatTimePoint(cutoff));
      const promoted = app.text('end-here-impact-promoted');
      if (mode === 'aggregate-later-shape') {
        expect(promoted).toContain(PROPERTY_STRINGS.endHereImpactReappears(formatTimePoint(future)));
        expect(promoted).not.toContain('3000年');
      } else {
        expect(promoted).not.toContain(returnText);
      }
      await app.click('end-here-impact-confirm');
    }
    expect(planEnding(before.histories, fid('p'), cutoff, CAL)?.reappearsAt)
      .toEqual(mode === 'aggregate-later-shape' ? future : null);
    const after = app.store.getState().domain;
    expect(featureByIdAt(after, timePointYearMonthDay(1100, 6, 16), fid('p'))).toBeDefined();
    expect(featureByIdAt(after, cutoff, fid('p'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYear(3000), fid('p'))).toBeUndefined();
    expect(featureByIdAt(after, timePointYearMonthDay(3100, 6, 17), fid('p'))).toBeUndefined();
    expect(Boolean(featureByIdAt(after, future, fid('p')))).toBe(mode === 'aggregate-later-shape');
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    for (const [command, expected] of [[COMMAND_ID.EditUndo, before], [COMMAND_ID.EditRedo, after]] as const) {
      await app.click('menu-edit');
      const item = screen.getAllByRole('menuitem').find(e => e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
      expect(item).toBeDefined();
      act(() => { fireEvent.click(item!); });
      await app.flush();
      expect(serialize(app.store.getState().domain)).toEqual(serialize(expected));
    }
  });
});

describe('B233: 終了の操作は表示中の日付を保つ', () => {
  it.each(['panel', 'map', 'confirm', 'year', 'draft'] as const)('%s', async (route) => {
    const fixture = quietWorld();
    const target = route === 'confirm' ? 'p' : 'c';
    const name = route === 'confirm' ? 'ピー' : 'シー';
    const yearOnly = route === 'year';
    const dated = new Set(route === 'confirm' ? ['p', 'e', 'f'] : ['c']);
    const app = await mount(yearOnly ? fixture : {
      ...fixture,
      histories: fixture.histories.map((h) => !dated.has(h.featureId) ? h : ({
        ...h,
        series: { entries: h.series.entries.map((entry) => ({...entry, start: timePointYearMonthDay(1170, 6, 1)})) },
      })),
    });
    await startEditing(app, 1170);
    const when = yearOnly ? app.store.getState().currentTime : timePointYearMonthDay(1170, 7, 1);
    if (yearOnly) expect(when).toEqual({ granularity: 'year', year: 1170 });
    const label = yearOnly ? '1170年' : '1170年7月1日';
    act(() => app.store.getState().setCurrentTime(when, TIME_CHANGE_SOURCE.NumericJump));
    if (route === 'map') {
      act(() => app.store.getState().setActiveFeature(fid('a')));
      await app.flush();
      await app.click('tool-edit.knife');
      await app.rightClick('knife-input-layer', 65, 5);
      const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere);
      expect(item).toBeDefined();
      act(() => fireEvent.click(item!));
    } else {
      act(() => app.store.getState().setActiveFeature(fid(target)));
      await app.flush();
      if (route === 'draft') await draftName(app);
      fireEvent.click(screen.getByRole('button', { name: PROPERTY_STRINGS.endHereLabel(label) }));
    }
    await app.flush();
    if (route === 'draft') {
      expect(app.has('draft-discard-confirm')).toBe(true);
      await app.click('draft-discard-drop');
    }
    if (route === 'confirm') {
      expect(app.text('end-here-impact')).toContain(label);
      await app.click('end-here-impact-confirm');
    }
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDone(name, label));
    const { domain } = app.store.getState();
    expect(domain.histories.find((h) => h.featureId === fid(target))?.series.entries[0]?.end).toEqual(when);
    expect(featureByIdAt(domain, when, fid(target))).toBeUndefined();
    if (!yearOnly) expect(featureByIdAt(domain, timePointYearMonthDay(1170, 6, 30), fid(target))).toBeDefined();
  });
});

describe('描きかけのまま、別の地物を右クリックして道具を替える', () => {
  const choose = async (app: AppBench, label: string): Promise<void> => {
    const item = [...document.querySelectorAll('[data-testid="context-menu-item"]')].find(
      (e) => e.textContent === label,
    );
    act(() => {
      fireEvent.click(item!);
    });
    await app.flush();
  };
  const openRowMenu = async (app: AppBench, id: string): Promise<void> => {
    act(() => {
      fireEvent.contextMenu(document.querySelector(`[data-testid="ledger-row-${id}"]`)!);
    });
    await app.flush();
    expect(app.has('context-menu')).toBe(true);
  };
  /** エーを選んだまま、何も無い所へ面の点を `points` 個打つ。 */
  const drawArea = async (points: number): Promise<AppBench> => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'a');
    await app.click('tool-add.area');
    for (const [lon, lat] of ([[30, 15], [35, 15], [35, 20]] as const).slice(0, points)) {
      await app.tap('add-input-layer', lon, lat);
    }
    return app;
  };

  it.each([
    ['分割', CONTEXT_MENU_ITEM_MESSAGES.split, 'edit.knife'],
    ['所属変更', CONTEXT_MENU_ITEM_MESSAGES.changeAffiliation, 'edit.reparent'],
  ] as const)('面の追加の途中で一覧のシーから%s: ［捨てる］の後に、シーを選んで道具を替える', async (_name, label, tool) => {
    const app = await drawArea(3);
    await openRowMenu(app, 'c');
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    await choose(app, label);
    expect(app.has('context-menu')).toBe(false);
    expect(app.text('app-active-tool')).toBe('add.area');
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    await app.click('add-draft-discard-yes');
    expect(app.text('app-active-tool')).toBe(tool);
    expect(app.store.getState().activeFeature).toBe(fid('c'));
    expect(app.has('add-draft-discard-confirm')).toBe(false);
  });

  it('面の追加の途中で［続ける］なら、描きかけも選択も前のまま', async () => {
    const app = await drawArea(3);
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.split);
    await app.click('add-draft-discard-no');
    expect(app.text('app-active-tool')).toBe('add.area');
    expect(app.store.getState().activeFeature).toBe(fid('a'));
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    // 描きかけは 3 点のまま残っていて、道具を持ち替えようとするとまた聞く。選択は押していない地物へ動かない。
    await app.click('tool-edit.knife');
    expect(app.text('add-draft-discard-confirm')).toContain('3');
    await app.click('add-draft-discard-yes');
    expect(app.text('app-active-tool')).toBe('edit.knife');
    expect(app.store.getState().activeFeature).toBe(fid('a'));
  });

  it.each([0, 1, 2])('面の頂点が %i 個の状態から一覧の地物を終わらせても、確定結果が残る', async (points) => {
    const app = await drawArea(points);
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.endHere);
    const { domain, currentTime } = app.store.getState();
    expect(featuresAt(domain, currentTime).map((f) => f.id)).not.toContain(fid('c'));
    const result = app.text('statusbar-result');
    expect(result).toContain('「シー」は');
    expect(result).toContain('終わったことにしました');
    if (points > 0) {
      expect(result).toContain(`描きかけの頂点 ${points} 個を捨てました`);
    } else {
      expect(result).not.toContain('捨てました');
    }
  });

  it('地物を終わらせた後で描き始めた面を捨てても、前の終了結果を付け足さない', async () => {
    const app = await drawArea(0);
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.endHere);
    expect(app.text('statusbar-result')).toContain('終わったことにしました');

    await app.tap('add-input-layer', 30, 15);
    act(() => app.store.getState().setActiveFeature(fid('a')));
    const result = app.text('statusbar-result');
    expect(result).toContain('描きかけの頂点 1 個を捨てました');
    expect(result).not.toContain('終わったことにしました');
  });

  it('確定できない点数の描きかけなら、聞かずにシーを選んで道具を替える（視点は動かさない）', async () => {
    const app = await drawArea(2);
    const { camera } = app.store.getState();
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.split);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.text('app-active-tool')).toBe('edit.knife');
    expect(app.store.getState().activeFeature).toBe(fid('c'));
    expect(app.store.getState().camera).toEqual(camera);
  });

  it('名前を入れている面の追加の途中で右クリック［分割］したら聞く。答えるまで選択も道具も動かない（B406）', async () => {
    const app = await drawArea(3);
    await app.key('Enter');
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.split);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.text('app-active-tool')).not.toBe('edit.knife');
    expect(app.store.getState().activeFeature).not.toBe(fid('c'));
    await app.click('add-draft-discard-no');
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.text('app-active-tool')).not.toBe('edit.knife');
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.split);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-yes');
    expect(app.text('app-active-tool')).toBe('edit.knife');
    expect(app.store.getState().activeFeature).toBe(fid('c'));
  });

  it('分断線の途中で、地図のシーから所属変更: 一覧と同じく、［捨てる］の後にシーを選ぶ', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'a');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 13, 11);
    await app.tap('knife-input-layer', 13, -1);
    await app.rightClick('knife-input-layer', 65, 5);
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.changeAffiliation);
    expect(app.text('app-active-tool')).toBe('edit.knife');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    await app.click('knife-draft-discard-yes');
    expect(app.text('app-active-tool')).toBe('edit.reparent');
    expect(app.store.getState().activeFeature).toBe(fid('c'));
  });

  it('所属変更でビーを掴んでいる間に、シーからまた所属変更: ビーを放して、シーを選ぶ', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'a');
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 15, 5);
    expect(app.text('option-bar-target')).toContain('ビー');
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.changeAffiliation);
    expect(app.text('app-active-tool')).toBe('edit.reparent');
    expect(app.store.getState().activeFeature).toBe(fid('c'));
    expect(app.text('option-bar-target')).not.toContain('ビー');
    await app.tap('reparent-input-layer', 65, 5);
    expect(app.text('option-bar-target')).toContain('シー');
  });
});

describe('対象を選んだまま年を動かした道具', () => {
  /** 道具の強調（地図に重ねる下書きの層）の数。描き直しは次の 1 コマ。 */
  const highlights = async (): Promise<number> => {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
    });
    const hook = (window as unknown as { __E2E__: { getPrimitiveCounts: () => { preview: number } } }).__E2E__;
    return hook.getPrimitiveCounts().preview;
  };

  it('所属変更: 対象と行き先の名前・地図の強調・洗い直した対象が、動かした年のものになる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 5, 5);
    await app.tap('reparent-input-layer', 45, 35);
    expect(app.text('option-bar-target')).toContain('エー（末端地物） → 親: ジー');
    expect(await highlights()).toBe(2);

    await app.moveTo(1250);
    expect(app.text('option-bar-target')).toContain('エー改（末端地物） → 親: ジー');

    // 1400 年に終わった行き先は、まだ選んでいないのと同じに扱う。
    await app.moveTo(1450);
    expect(app.text('option-bar-target')).toContain('エー改（末端地物） → 親: ?');
    expect(await highlights()).toBe(1);
    await app.click('reparent-confirm');
    expect(app.has('reparent-options-ineligible')).toBe(false);
  });

  it('所属変更: 対象が存在しない年へ動かしたら、強調も洗い直した対象も 0 件になる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 5, 35);
    await app.moveTo(900);
    expect(await highlights()).toBe(0);
    await app.click('reparent-confirm');
    expect(app.text('reparent-options-title')).toContain('0 件');
  });

  it.each([
    ['edit.knife', 'knife-input-layer'],
    ['edit.drill', 'drill-input-layer'],
    ['edit.ring', 'ring-edit-input-layer'],
  ])('%s: 対象の名前が、動かした年のものになる', async (tool, layer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click(`tool-${tool}`);
    await app.tap(layer, 5, 5);
    expect(app.text('option-bar-target')).toContain('エー（末端地物）');
    await app.moveTo(1250);
    expect(app.text('option-bar-target')).toContain('エー改（末端地物）');
  });

  it('合体: 対象の名前と地図の強調が、動かした年のものになる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150);
    await app.click('tool-edit.merge');
    await app.tap('merge-input-layer', 5, 5);
    await app.tap('merge-input-layer', 65, 5);
    expect(await highlights()).toBe(2);
    await app.moveTo(1600);
    expect(app.text('option-bar-target')).toContain('エー改（末端地物） ほか 1 件');
    expect(await highlights()).toBe(1);
  });
});

describe('B35: 文書の入れ替えと分断線', () => {
  type AppBenchApi = AppBench['api'];
  async function draw(configure?: (api: AppBenchApi) => void): Promise<AppBench> {
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, quietWorld(), configure,
    );
    await startEditing(app, 1150, 'b');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer', 15, 5);
    await app.tap('knife-input-layer', 14, 11);
    await app.tap('knife-input-layer', 14, -1);
    expect(app.text('knife-point-count')).toBe('2');
    return app;
  }

  async function menu(app: AppBench, id: typeof COMMAND_ID.FileOpen | typeof COMMAND_ID.FileNew | typeof COMMAND_ID.FileOpenBackup): Promise<void> {
    await app.click('menu-file');
    const item = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[id]));
    expect(item).toBeDefined();
    act(() => { fireEvent.click(item!); });
    await app.flush();
  }

  function setupBackup(app: AppBenchApi) {
    vi.spyOn(app.api, 'listBackups').mockResolvedValue({
      basis: 'file', sourceName: 'w.gimoza', entries: [
        { id: 'b-1', savedAtMs: 1000, byteSize: 2048, featureCount: 0, sourceName: 'w.gimoza' },
      ],
    });
    const payload = loadedResponse(buildEmptyProject());
    if (!payload.ok) throw new Error('世代の合成データを読み込めない');
    const open = vi.spyOn(app.api, 'openBackup').mockResolvedValue({
      ...payload, restoredFrom: { sourceName: 'w.gimoza', savedAtMs: 1000 },
    });
    const end = vi.spyOn(app.api, 'endBackupChoice');
    return { open, end };
  }

  it('B35 combined: drawing-only confirmation occurs before opening the picker', async () => {
    const app = await draw();
    const before = app.store.getState().domain;
    const pick = vi.fn(async () => ({ ok: false, reason: 'cancelled' } as const));
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    expect(pick).not.toHaveBeenCalled();
    expect(app.has('unsaved-dialog')).toBe(true);
    expect(app.has('unsaved-save')).toBe(false);
    await app.click('unsaved-discard');
    expect(pick).toHaveBeenCalledOnce();
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('knife-point-count')).toBe('2');
  });

  it.each(['new', 'open', 'backup', 'drop'] as const)('B35 combined replacement: %s with two drafts', async (route) => {
    const app = await draw((api) => { setupBackup(api); });
    const before = app.store.getState().domain;
    const original = serialize(before);
    await draftName(app);
    const name = () => (screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement);
    const expectedDraft = name().value;
    expect(expectedDraft).not.toBe(featureByIdAt(before, timePointYear(1150), fid('b'))?.attributes.name);
    expect(serialize(app.store.getState().domain)).toEqual(original);
    expect(app.text('knife-point-count')).toBe('2');

    if (route === 'open') app.api.next = async () => loadedResponse(buildEmptyProject());
    const request = async () => {
      if (route === 'new') await menu(app, COMMAND_ID.FileNew);
      if (route === 'open') await menu(app, COMMAND_ID.FileOpen);
      if (route === 'backup') await menu(app, COMMAND_ID.FileOpenBackup);
      if (route === 'drop') await app.drop(buildEmptyProject());
      expect(app.has('unsaved-dialog')).toBe(true);
      expect.soft(app.text('unsaved-body')).toContain('道具の描きかけと右の欄の確定していない入力');
      expect(app.has('unsaved-save')).toBe(false);
      expect(app.store.getState().domain).toBe(before);
      expect(name().value).toBe(expectedDraft);
      expect(app.text('knife-point-count')).toBe('2');
    };

    await request();
    await app.click('unsaved-cancel');
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('unsaved-dialog')).toBe(false);
    expect(name().value).toBe(expectedDraft);
    expect(app.text('knife-point-count')).toBe('2');

    await request();
    await app.click('unsaved-discard');
    if (route === 'backup') {
      expect(app.has('backup-row')).toBe(true);
      expect(app.store.getState().domain).toBe(before);
      expect(name().value).toBe(expectedDraft);
      await app.click('backup-row');
    }
    expect(app.has('draft-discard-drop')).toBe(false);
    expect(app.has('unsaved-dialog')).toBe(false);
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('knife-point-count')).toBe(false);
    expect(screen.queryByDisplayValue(expectedDraft)).not.toBeInTheDocument();
    expect(JSON.stringify(serialize(app.store.getState().domain))).not.toContain(expectedDraft);
  });

  it.each(['new', 'open', 'backup', 'drop'] as const)('%s: 先に一度だけ聞き、置換すると分断線が消える', async (route) => {
    let backup: ReturnType<typeof setupBackup> | undefined;
    const app = await draw((api) => { backup = setupBackup(api); });
    const before = app.store.getState().domain;
    if (route === 'new') await menu(app, COMMAND_ID.FileNew);
    if (route === 'open') {
      app.api.next = async () => loadedResponse(buildEmptyProject());
      await menu(app, COMMAND_ID.FileOpen);
    }
    if (route === 'backup') {
      await menu(app, COMMAND_ID.FileOpenBackup);
      expect(app.has('backup-row')).toBe(false);
    }
    if (route === 'drop') await app.drop(buildEmptyProject());
    expect(screen.getByRole('dialog', {name: UNSAVED_STRINGS.replacementTitle({ dirty: false, drawing: true, property: false, ledger: false })})).toBeInTheDocument();
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('knife-point-count')).toBe('2');
    await app.click('unsaved-discard');
    if (route === 'backup') {
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('knife-point-count')).toBe('2');
      await app.click('backup-row');
      expect(backup!.open).toHaveBeenCalledWith('b-1');
      expect(backup!.end).toHaveBeenCalledOnce();
    }
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('knife-point-count')).toBe(false);
    expect(app.has('knife-draft-discard-confirm')).toBe(false);
    expect(app.has('unsaved-dialog')).toBe(false);
    expect(app.text('statusbar-result')).toContain('描きかけの頂点 2 個を捨てました');
  });

  it('右の欄だけに入力があるときも、最初の一度だけ聞く', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'b');
    await draftName(app);
    const before = app.store.getState().domain;
    const pick = vi.fn(async () => loadedResponse(buildEmptyProject()));
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    expect(pick).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: UNSAVED_STRINGS.replacementTitle({ dirty: false, drawing: false, property: true, ledger: false }) })).toBeInTheDocument();
    expect(app.text('unsaved-body')).toBe('新しい文書に切り替わると、右の欄の確定していない入力は失われます。');
    expect(app.has('unsaved-save')).toBe(false);
    await app.click('unsaved-discard');
    expect(pick).toHaveBeenCalledOnce();
    expect(app.store.getState().domain).not.toBe(before);
    expect(app.has('draft-discard-drop')).toBe(false);
    expect(app.has('unsaved-dialog')).toBe(false);
  });

  it.each(['new', 'open', 'backup', 'drop'] as const)(
    '一覧の F2 の打ちかけも入れ替え前の確認に入り、キャンセルで残る: %s',
    async (route) => {
      let backup: ReturnType<typeof setupBackup> | undefined;
      const app = await mountApp(
        () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
        quietWorld(),
        (api) => { backup = setupBackup(api); },
      );
      await startEditing(app, 1150, 'b');
      const before = app.store.getState().domain;
      act(() => { fireEvent.doubleClick(screen.getByTestId('feature-list-item-b')); });
      await app.flush();
      const ledgerDraftText = '一覧で編集中';
      const input = () => screen.getByTestId('ledger-name-input-b') as HTMLInputElement;
      act(() => { fireEvent.change(input(), { target: { value: ledgerDraftText } }); });
      await app.flush();
      // メニューバーへ焦点が移っただけでは捨てない（確認に数える前に消えない）。
      act(() => {
        fireEvent.blur(input(), { relatedTarget: screen.getByTestId('menu-file') });
      });
      await app.flush();
      expect(input().value).toBe(ledgerDraftText);
      if (route === 'open') app.api.next = async () => loadedResponse(buildEmptyProject());
      const request = async () => {
        if (route === 'new') await menu(app, COMMAND_ID.FileNew);
        if (route === 'open') await menu(app, COMMAND_ID.FileOpen);
        if (route === 'backup') await menu(app, COMMAND_ID.FileOpenBackup);
        if (route === 'drop') await app.drop(buildEmptyProject());
        expect(screen.getByRole('dialog', { name: UNSAVED_STRINGS.replacementTitle({ dirty: false, drawing: false, property: false, ledger: true }) })).toBeInTheDocument();
        expect(app.text('unsaved-body')).toBe(
          '新しい文書に切り替わると、一覧で入力中の内容は失われます。',
        );
        expect(app.has('unsaved-save')).toBe(false);
        expect(app.store.getState().domain).toBe(before);
        expect(input().value).toBe(ledgerDraftText);
      };
      await request();
      await app.click('unsaved-cancel');
      expect(app.has('unsaved-dialog')).toBe(false);
      expect(app.store.getState().domain).toBe(before);
      // ［キャンセル］なら入力中の名前が残り、焦点も欄へ戻る。
      expect(input().value).toBe(ledgerDraftText);
      expect(input()).toHaveFocus();

      await request();
      await app.click('unsaved-discard');
      if (route === 'backup') {
        expect(app.has('backup-row')).toBe(true);
        expect(app.store.getState().domain).toBe(before);
        await app.click('backup-row');
        expect(backup!.open).toHaveBeenCalledWith('b-1');
      }
      expect(app.has('unsaved-dialog')).toBe(false);
      expect(app.store.getState().domain).not.toBe(before);
      expect(screen.queryByDisplayValue(ledgerDraftText)).not.toBeInTheDocument();
      expect(JSON.stringify(serialize(app.store.getState().domain))).not.toContain(ledgerDraftText);
    },
  );

  it('一覧の F2 の打ちかけを新規で自分から捨てたら、年・鍵・道具の理由文は出ない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'b');
    const before = app.store.getState().domain;
    act(() => { fireEvent.doubleClick(screen.getByTestId('feature-list-item-b')); });
    await app.flush();
    const input = () => screen.getByTestId('ledger-name-input-b') as HTMLInputElement;
    const ledgerDraftText = '一覧で編集中';
    act(() => { fireEvent.change(input(), { target: { value: ledgerDraftText } }); });
    await app.flush();

    await menu(app, COMMAND_ID.FileNew);
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-cancel');
    // ［キャンセル］なら打ちかけは残り、焦点も欄へ戻る。
    expect(app.store.getState().domain).toBe(before);
    expect(input().value).toBe(ledgerDraftText);
    expect(input()).toHaveFocus();

    await menu(app, COMMAND_ID.FileNew);
    await app.click('unsaved-discard');
    expect(app.store.getState().domain).not.toBe(before);
    expect(screen.queryByDisplayValue(ledgerDraftText)).not.toBeInTheDocument();
    // 自分で捨てると答えた直後なので、文脈変化の理由文は出さない。
    expect(app.text('statusbar-result')).not.toContain(LEDGER_STRINGS.editDiscardedContextChanged);
  });

  it('一覧の F2 を開いただけで値を変えていなければ、確認なしに切り替わる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'b');
    const before = app.store.getState().domain;
    act(() => { fireEvent.doubleClick(screen.getByTestId('feature-list-item-b')); });
    await app.flush();
    expect(screen.getByTestId('ledger-name-input-b')).toBeInTheDocument();
    await menu(app, COMMAND_ID.FileNew);
    expect(app.has('unsaved-dialog')).toBe(false);
    expect(app.store.getState().domain).not.toBe(before);
  });

  it.each(['saved-switch', 'saved', 'cancelled', 'write-failed'] as const)('両方の下書きは保存せず、確定済みの内容の保存結果を待つ: %s', async (saveResult) => {
    vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    const save = vi.fn<AppBenchApi['api']['save']>(async () => {
      if (saveResult === 'saved' || saveResult === 'saved-switch') return { ok: true, path: '/tmp/bench.gimoza' };
      if (saveResult === 'write-failed') return { ok: false, reason: saveResult, message: 'test write failure' };
      return { ok: false, reason: saveResult };
    });
    const app = await draw((api) => { vi.spyOn(api.api, 'save').mockImplementation(save); });
    const before = app.store.getState().domain;
    await draftName(app);
    const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement;
    const propertyDraft = input.value;
    const grid = !app.store.getState().projectSettings.gridVisible;
    act(() => { app.store.getState().updateProjectSetting('gridVisible', grid); });
    const pick = vi.fn(async () => saveResult === 'saved-switch'
      ? loadedResponse(buildEmptyProject())
      : { ok: false, reason: 'cancelled' } as const);
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    expect(screen.getByRole('dialog', { name: UNSAVED_STRINGS.replacementTitle({ dirty: true, drawing: true, property: true, ledger: false }) })).toBeInTheDocument();
    expect(app.text('unsaved-body')).toBe('保存するのは確定済みの変更だけです。新しい文書に切り替わると、道具の描きかけと右の欄の確定していない入力は失われます。');
    await app.click('unsaved-save');
    expect(pick).not.toHaveBeenCalled();
    await app.click('overwrite-confirm');
    expect(save).toHaveBeenCalledOnce();
    const saved = saveResult === 'saved' || saveResult === 'saved-switch';
    expect(pick).toHaveBeenCalledTimes(saved ? 1 : 0);
    expect(JSON.stringify(save.mock.calls[0]?.[0].manifest)).not.toContain(propertyDraft);
    expect(app.store.getState().projectDirty).toBe(!saved);
    if (saveResult === 'saved-switch') {
      expect(app.store.getState().domain).not.toBe(before);
      expect(screen.queryByDisplayValue(propertyDraft)).not.toBeInTheDocument();
      expect(app.has('knife-point-count')).toBe(false);
      expect(app.has('draft-discard-drop')).toBe(false);
    } else {
      expect(app.store.getState().domain).toBe(before);
      expect(input).toHaveValue(propertyDraft);
      expect(app.text('knife-point-count')).toBe('2');
    }
    expect(app.has('unsaved-dialog')).toBe(false);
  });

  it('保存が終わる前の新しい編集は、聞き直さず文書を残す', async () => {
    const notice = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    let finish: (() => void) | undefined;
    const save = vi.fn<AppBenchApi['api']['save']>(() => new Promise((resolve) => {
      finish = () => resolve({ ok: true, path: '/tmp/bench.gimoza' });
    }));
    const app = await draw((api) => { vi.spyOn(api.api, 'save').mockImplementation(save); });
    const before = app.store.getState().domain;
    await draftName(app);
    const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
    const grid = !app.store.getState().projectSettings.gridVisible;
    act(() => { app.store.getState().updateProjectSetting('gridVisible', grid); });
    const pick = vi.fn(async () => loadedResponse(buildEmptyProject()));
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    await app.click('unsaved-save');
    await app.click('overwrite-confirm');
    expect(save).toHaveBeenCalledOnce();
    fireEvent.change(input, { target: { value: 'new property draft during save' } });
    await app.flush();
    await act(async () => { finish!(); });
    await app.flush();
    expect(pick).not.toHaveBeenCalled();
    expect(app.has('unsaved-dialog')).toBe(false);
    expect(notice).toHaveBeenCalledWith(UNSAVED_STRINGS.staleReplacement);
    expect(app.store.getState().domain).toBe(before);
    expect(input).toHaveValue('new property draft during save');
    expect(app.text('knife-point-count')).toBe('2');
  });

  it('確認を出したあと同じ地物の入力が変わると、確認を使い回さない', async () => {
    const notice = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    const app = await draw();
    const before = app.store.getState().domain;
    await draftName(app);
    const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
    const pick = vi.fn(async () => loadedResponse(buildEmptyProject()));
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    fireEvent.change(input, { target: { value: 'new property draft' } });
    await app.flush();
    await app.click('unsaved-discard');
    expect(pick).not.toHaveBeenCalled();
    expect(notice).toHaveBeenCalledWith(UNSAVED_STRINGS.staleReplacement);
    expect(app.store.getState().domain).toBe(before);
    expect(input).toHaveValue('new property draft');
    expect(app.text('knife-point-count')).toBe('2');
  });

  it.each(['picker', 'read-failed', 'backup-list', 'backup-failed', 'unsaved', 'repair'] as const)('%s: 中止後も古い文書と両方の下書きが残る', async (route) => {
    vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    let backup: ReturnType<typeof setupBackup> | undefined;
    const app = await draw((api) => { backup = setupBackup(api); });
    const before = app.store.getState().domain;
    await draftName(app);
    const name = screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement;
    const propertyDraft = name.value;
    if (route === 'picker' || route === 'read-failed') {
      app.api.next = async () => route === 'picker'
        ? ({ ok: false, reason: 'cancelled' })
        : ({ ok: false, reason: 'read-failed', message: 'test read failure' });
      await menu(app, COMMAND_ID.FileOpen);
      await app.click('unsaved-discard');
    }
    if (route === 'backup-list' || route === 'backup-failed') {
      await menu(app, COMMAND_ID.FileOpenBackup);
      await app.click('unsaved-discard');
      if (route === 'backup-list') {
        await app.click('backup-cancel');
        expect(backup!.open).not.toHaveBeenCalled();
      } else {
        backup!.open.mockResolvedValue({ ok: false, reason: 'read-failed', message: 'test backup read failure' });
        await app.click('backup-row');
        expect(backup!.open).toHaveBeenCalledOnce();
      }
      expect(backup!.end).toHaveBeenCalledOnce();
    }
    if (route === 'unsaved') {
      act(() => { app.store.getState().updateProjectSetting('gridVisible', !app.store.getState().projectSettings.gridVisible); });
      await menu(app, COMMAND_ID.FileNew);
      await app.click('unsaved-cancel');
    }
    if (route === 'repair') {
      app.api.next = async () => loadedResponse(project([
        hist('a', [{ year: 1000, features: [leafOf('a', ['a', 'b', 'c'])], vertices: verts([['a', 0, 0], ['b', 10, 0]]) }]),
      ]));
      await menu(app, COMMAND_ID.FileOpen);
      await app.click('unsaved-discard');
      expect(app.text('knife-point-count')).toBe('2');
      await app.click('repair-abort');
    }
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('knife-point-count')).toBe('2');
    expect(name).toHaveValue(propertyDraft);
    expect(app.has('knife-draft-discard-confirm')).toBe(false);
  });

  it('保存せず続行を選んでも、その後のファイル選びを中止すれば両方の変更が残る', async () => {
    const app = await draw();
    const before = app.store.getState().domain;
    const gridVisible = !app.store.getState().projectSettings.gridVisible;
    act(() => { app.store.getState().updateProjectSetting('gridVisible', gridVisible); });
    const pick = vi.fn(async () => ({ ok: false, reason: 'cancelled' } as const));
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    expect(pick).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', {name: UNSAVED_STRINGS.replacementTitle({ dirty: true, drawing: true, property: false, ledger: false })})).toBeInTheDocument();
    expect(app.text('knife-point-count')).toBe('2');
    await app.click('unsaved-discard');
    expect(pick).toHaveBeenCalledOnce();
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().projectSettings.gridVisible).toBe(gridVisible);
    expect(app.text('knife-point-count')).toBe('2');
  });

  it('確定済みの変更だけを書き、読み込みを中止しても分断線は残る', async () => {
    const saves = vi.fn<AppBenchApi['api']['save']>(async () => ({ ok: true, path: '/tmp/bench.gimoza' }));
    const app = await draw((api) => { vi.spyOn(api.api, 'save').mockImplementation(saves); });
    const before = app.store.getState().domain;
    const grid = !app.store.getState().projectSettings.gridVisible;
    act(() => { app.store.getState().updateProjectSetting('gridVisible', grid); });
    const pick = vi.fn(async () => ({ ok: false, reason: 'cancelled' } as const));
    app.api.next = pick;
    await menu(app, COMMAND_ID.FileOpen);
    expect(app.text('unsaved-body')).toContain('確定済みの変更だけ');
    await app.click('unsaved-save');
    expect(pick).not.toHaveBeenCalled();
    await app.click('overwrite-confirm');
    expect(saves).toHaveBeenCalledOnce();
    expect(pick).toHaveBeenCalledOnce();
    expect(saves.mock.calls[0]?.[0].manifest.histories).toHaveLength(before.histories.length);
    expect(app.store.getState().projectDirty).toBe(false);
    expect(app.text('knife-point-count')).toBe('2');
  });

  it.each(['setting', 'drawing', 'property'] as const)('世代一覧を待つ間は入れ替えを重ねず、後から変わった %s を消さない', async (change) => {
    const notice = vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    let release = (): void => {};
    let backup: ReturnType<typeof setupBackup> | undefined;
    const app = await draw((api) => {
      backup = setupBackup(api);
      const list = vi.mocked(api.api.listBackups);
      const response = list.getMockImplementation()!;
      list.mockImplementationOnce(() => new Promise((resolve) => { release = () => { void response().then(resolve); }; }));
    });
    const before = app.store.getState().domain;
    if (change === 'property') await draftName(app);
    await menu(app, COMMAND_ID.FileOpenBackup);
    await app.click('unsaved-discard');
    await menu(app, COMMAND_ID.FileNew);
    expect(app.has('unsaved-dialog')).toBe(false);
    if (change === 'setting') {
      act(() => { app.store.getState().updateProjectSetting('gridVisible', !app.store.getState().projectSettings.gridVisible); });
      expect(app.store.getState().projectDirty).toBe(true);
    } else if (change === 'drawing') {
      await app.tap('knife-input-layer', 18, 8);
      expect(app.text('knife-point-count')).toBe('3');
    } else {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: 'new property draft' } });
      await app.flush();
    }
    await act(async () => { release(); });
    await app.flush();
    await app.click('backup-row');
    expect(backup!.open).not.toHaveBeenCalled();
    expect(backup!.end).toHaveBeenCalledOnce();
    expect(app.store.getState().domain).toBe(before);
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('切り替えを中止'));
    expect(app.store.getState().projectDirty).toBe(change === 'setting');
    expect(app.text('knife-point-count')).toBe(change === 'drawing' ? '3' : '2');
    if (change === 'property') {
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('new property draft');
    }
  });

  it('面の追加の描きかけでも同じ板が開き、Escape で新規にせず戻る', async () => {
    const app = await mount(quietWorld());
    const before = app.store.getState().domain;
    await startEditing(app, 1150);
    await app.click('tool-add.area');
    for (const [lon,lat] of [[81,11],[88,11],[88,18]] as const) await app.tap('add-input-layer', lon, lat);
    await menu(app, COMMAND_ID.FileNew);
    expect(screen.getByRole('dialog', {name: UNSAVED_STRINGS.replacementTitle({ dirty: false, drawing: true, property: false, ledger: false })})).toHaveFocus();
    await app.key('Escape', {code:'Escape'});
    expect(app.has('unsaved-dialog')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('add-input-layer')).toBe(true);
    expect(screen.getByTestId('add-complete')).not.toBeDisabled();
  });

  it.each(['bundle', 'add-field', 'knife-field', 'drill-field', 'unchanged-add-field'] as const)('B35 review: 世代一覧を待つ間の %s', async (change) => {
    vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    let release = (): void => {};
    let backup: ReturnType<typeof setupBackup> | undefined;
    const configure = (api: AppBenchApi): void => {
      backup = setupBackup(api);
      const list = vi.mocked(api.api.listBackups);
      const response = list.getMockImplementation()!;
      list.mockImplementationOnce(() => new Promise((resolve) => { release = () => { void response().then(resolve); }; }));
    };
    const app = change === 'bundle' || change === 'knife-field' ? await draw(configure) : await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, quietWorld(), configure,
    );
    if (change !== 'bundle') {
      if (change === 'knife-field') {
        await app.click('knife-confirm-cut');
        await screen.findByTestId('knife-confirm-inheritor');
        await app.click('knife-confirm-inheritor');
      } else if (change === 'drill-field') {
        await startEditing(app, 1150, 'b');
        await app.click('tool-edit.drill');
        await app.tap('drill-input-layer', 15, 5);
        for (const [lon,lat] of [[12,3],[16,3],[14,7]] as const) await app.tap('drill-input-layer', lon, lat);
        await app.click('drill-confirm');
      } else {
        await startEditing(app, 1150);
        await app.click('tool-add.area');
        for (const [lon,lat] of [[81,11],[88,11],[88,18]] as const) await app.tap('add-input-layer', lon, lat);
        await app.click('add-complete');
      }
      const name = await screen.findByTestId('add-name');
      act(() => { fireEvent.change(name, {target:{value:'先の入力'}}); });
      await app.flush();
    }
    const before = app.store.getState().domain;
    await menu(app, COMMAND_ID.FileOpenBackup);
    expect(app.has('unsaved-dialog')).toBe(true);
    await app.click('unsaved-discard');
    if (change === 'bundle') {
      act(() => app.store.getState().setBundle({
        presetId:null, label:'新しい作業のまとまり', kind:'expression', expression:'a', members:[], cursor:0,
        createdAt:'2026-12-18T00:00:00.000Z',
      }));
      expect(app.store.getState().projectDirty).toBe(true);
    }
    if (change !== 'bundle' && change !== 'unchanged-add-field') {
      act(() => { fireEvent.change(screen.getByTestId('add-name'), {target:{value:'後の入力'}}); });
      await app.flush();
    }
    await act(async () => { release(); });
    await app.flush();
    await app.click('backup-row');
    if (change === 'unchanged-add-field') {
      expect(backup!.open).toHaveBeenCalledOnce();
      expect(app.store.getState().domain).not.toBe(before);
    } else {
      expect(backup!.open).not.toHaveBeenCalled();
      expect(app.store.getState().domain).toBe(before);
      if (change === 'bundle') expect(app.store.getState().ledger.bundle?.label).toBe('新しい作業のまとまり');
      else expect(screen.getByTestId('add-name')).toHaveValue('後の入力');
    }
  });

  it('対照: 道具の持ち替えでは同じ分断線について事前に聞く', async () => {
    const app = await draw();
    await app.click('tool-edit.vertex');
    expect(app.has('knife-draft-discard-confirm')).toBe(true);
    expect(app.text('knife-point-count')).toBe('2');
  });
});

it.each([0, 1])('B430: 終了の素性確認中に分断線を %i 点から描き足すと、両方の入力を残す', async (initial) => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-edit.knife');
  await app.tap('knife-input-layer', 45, 35);
  const points = [[44, 41], [44, 29]] as const;
  if (initial === 1) await app.tap('knife-input-layer', ...points[0]);
  await draftName(app);
  const before = app.store.getState().domain;
  await app.click('end-here');
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(app.has('knife-draft-discard-confirm')).toBe(false);
  for (const [lon, lat] of points.slice(initial)) await app.tap('knife-input-layer', lon, lat);
  expect(app.text('knife-point-count')).toBe('2');
  await app.click('draft-discard-drop');
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('app-can-undo')).toBe('0');
  expect(app.text('knife-point-count')).toBe('2');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
});

it.each([
  'knife-ready', 'selection', 'bulk-first-grows', 'bulk-first-stable', 'free-add',
] as const)('B430: 全年削除の素性確認が開いたあとに面を掴んで描く: %s', async (initial) => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click(initial === 'selection' ? 'tool-edit.select' : 'tool-edit.knife');
  expect(app.has('knife-confirm-cut')).toBe(false);
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  if (initial === 'bulk-first-grows' || initial === 'bulk-first-stable') {
    await app.click('ledger-mark-g');
    await app.click('ledger-mark-c');
    act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
    await app.flush();
    const bulk = screen.getAllByTestId('context-menu-item').find((e) => e.textContent?.includes('まとめて種別を付ける'));
    expect(bulk).toBeDefined();
    act(() => { fireEvent.click(bulk!); });
    await app.flush();
    act(() => { fireEvent.change(screen.getByTestId('bulk-kind-input'), { target: { value: '州' } }); });
    await app.click('bulk-kind-confirm');
    await waitFor(() => expect(app.has('bulk-kind-dialog')).toBe(false));
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
  }

  await app.click('menu-edit');
  const remove = screen.getByTestId('menu-items-edit').querySelector('[data-command="edit.delete"]');
  expect(remove).not.toBeNull();
  act(() => { fireEvent.click(remove!); });
  await app.flush();
  await app.click('delete-impact-confirm');
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(app.has('knife-draft-discard-confirm')).toBe(false);
  expect(app.store.getState().domain).toBe(before);
  if (initial === 'bulk-first-stable') {
    await app.click('draft-discard-drop');
    const updated = app.store.getState().domain;
    expect(featureByIdAt(updated, at, fid('g'))?.kindLabel).toBe('州');
    expect(featureByIdAt(updated, at, fid('c'))?.kindLabel).toBe('州');
    expect(app.text('app-can-undo')).toBe('1');
    await app.key('z', { ctrlKey: true, code: 'KeyZ' });
    expect(app.store.getState().domain).toEqual(before);
    expect(app.text('app-can-undo')).toBe('0');
    return;
  }

  if (initial === 'free-add') {
    await app.click('tool-add.area');
    for (const [lon, lat] of [[76, -4], [70, 10], [90, 10]] as const) await app.tap('add-input-layer', lon, lat);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('draft-discard-drop');
    // 追加の点はこの削除が失う作図ではない。従来の文脈照合の断り方を変えない。
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.text('add-vertex-count')).toBe('3');
    expect(app.text('app-can-undo')).toBe('0');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('ジー');
    return;
  }
  if (initial === 'selection') await app.click('tool-edit.knife');
  for (const [lon, lat] of [[45, 35], [44, 41], [44, 29]] as const) await app.tap('knife-input-layer', lon, lat);
  expect(app.text('knife-point-count')).toBe('2');
  expect(screen.getByTestId('knife-confirm-cut')).toBeEnabled();
  expect(app.store.getState().activeFeature).toBe(fid('g'));
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');

  await app.click('draft-discard-drop');
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
  expect(app.store.getState().domain).toBe(before);
  expect(featureByIdAt(app.store.getState().domain, at, fid('g'))).toBeDefined();
  expect(app.store.getState().activeFeature).toBe(fid('g'));
  expect(app.text('app-can-undo')).toBe('0');
  expect(app.text('knife-point-count')).toBe('2');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
});

it('B268: 中身の無い錨の開始年を唯一の中身のある錨へ動かす確認は、どの年にも存在しなくなることを言う', async () => {
  const a = leafTile('a', 0, 0, 10, 10);
  const root: DomainProject = {
    ...buildEmptyProject(),
    histories: [
      history('a', [
        { year: 1000, features: [withName(a.feature, 'エー')], vertices: a.vertices },
        { year: 1200, features: [], vertices: [] },
      ]),
    ],
  };
  const app = await mount(root);
  await startEditing(app, 1100, 'a');
  const before = app.store.getState().domain;
  const emptyAnchor = root.histories[0]!.series.entries[1]!.anchor.id;
  await app.click(`anchor-row-${emptyAnchor}`);
  // 空の錨の年へ移っても、錨表と存続期間の欄は残る（不在の理由と一緒に読める）。
  expect(app.has('property-absent')).toBe(true);
  await app.click(`anchor-interval-summary-${emptyAnchor}`);
  act(() => {
    fireEvent.change(screen.getByTestId(`anchor-interval-start-${emptyAnchor}-year`), {
      target: { value: '1000' },
    });
  });
  await app.click(`anchor-interval-start-${emptyAnchor}-confirm`);
  expect(app.has('anchor-replace-impact')).toBe(true);
  expect(app.text('anchor-replace-impact')).toContain('どの年にも存在しなくなります');
  // やめれば記録は変わらない。
  await app.click('anchor-replace-impact-cancel');
  expect(app.store.getState().domain).toBe(before);
  // 置き換えると、どの年にも存在しなくなる（予告どおり）。
  await app.click(`anchor-interval-start-${emptyAnchor}-confirm`);
  await app.click('anchor-replace-impact-confirm');
  expect(featureByIdAt(app.store.getState().domain, timePointYear(1100), fid('a'))).toBeUndefined();
});

it.each([
  ['tool-edit.knife', 'knife', 'knife-point-count', [[44, 41], [44, 29]]],
  ['tool-edit.ring', 'ring-edit', 'ring-edit-vertex-count', [[42, 32], [44, 32], [44, 34]]],
  ['tool-edit.drill', 'drill', 'drill-vertex-count', [[42, 32], [44, 32], [44, 34]]],
] as const)('B433: 右の欄に入力が無くても、終了で失う描きかけは道具に聞く: %s', async (tool, layer, count, points) => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click(tool);
  await app.tap(`${layer}-input-layer`, 45, 35);
  for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon, lat);
  const { domain: before, currentTime: at } = app.store.getState();
  expect(app.text(count)).toBe(String(points.length));

  await app.click('end-here');
  expect(app.has(`${layer}-draft-discard-confirm`)).toBe(true);
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(app.store.getState().domain).toBe(before);
  await app.click(`${layer}-draft-discard-no`);
  expect(app.store.getState().domain).toBe(before);
  expect(app.text(count)).toBe(String(points.length));

  await app.click('end-here');
  await app.click(`${layer}-draft-discard-yes`);
  expect(featureByIdAt(app.store.getState().domain, at, fid('g'))).toBeUndefined();
  expect(app.text(count)).toBe('0');
  await app.key('z', { ctrlKey: true, code: 'KeyZ' });
  expect(app.store.getState().domain).toEqual(before);
});

it('B430の残り: 終了を頼んだ時点で面を掴んでいなくても、右の欄の確認の間に描いたら断る', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-edit.knife');
  await draftName(app);
  const before = app.store.getState().domain;
  await app.click('end-here');
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(app.has('knife-draft-discard-confirm')).toBe(false);
  for (const [lon, lat] of [[45, 35], [44, 41], [44, 29]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  expect(app.text('knife-point-count')).toBe('2');
  await app.click('draft-discard-drop');
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('knife-point-count')).toBe('2');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
});

it('B430の残り: 道具に捨てると答えた後に描き足したら、右の欄の答えで断る', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-edit.knife');
  for (const [lon, lat] of [[45, 35], [44, 41], [44, 29]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  await app.click('end-here');
  expect(app.has('knife-draft-discard-confirm')).toBe(true);
  await app.click('knife-draft-discard-yes');
  // 承認した描きかけは、右の欄の確認が終わるまで残る（削除と同じ）。
  expect(app.text('knife-point-count')).toBe('2');
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.tap('knife-input-layer', 47, 32);
  expect(app.text('knife-point-count')).toBe('3');
  await app.click('draft-discard-drop');
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('knife-point-count')).toBe('3');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);

  // 対照: 承認した描きかけに触れなければ、そのまま終わる。
  await app.click('end-here');
  await app.click('knife-draft-discard-yes');
  expect(app.text('knife-point-count')).toBe('3');
  await app.click('draft-discard-drop');
  expect(featureByIdAt(app.store.getState().domain, at, fid('g'))).toBeUndefined();
  expect(app.text('knife-point-count')).toBe('0');
});

it('B430の残り: 先に預けた操作へ相乗りした終了は、描き足すと先の操作も走らない', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
  await app.flush();
  const anchor = screen.getAllByTestId('context-menu-item').find(
    (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
  );
  expect(anchor).toBeDefined();
  act(() => { fireEvent.click(anchor!); });
  await app.flush();
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('end-here');
  await app.click('tool-edit.knife');
  for (const [lon, lat] of [[45, 35], [44, 41], [44, 29]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  expect(app.text('knife-point-count')).toBe('2');
  await app.click('draft-discard-drop');
  expect(app.store.getState().domain).toBe(before);
  expect(anchorStartsAt(app.store.getState().domain, fid('g'), at, CAL)).toBe(false);
  expect(app.text('knife-point-count')).toBe('2');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
});

// 影響の確認の板は全画面の覆いで地図への入力を止めるので、画面からはこの描き足しに届かない。
// 単体は fireEvent で覆いを越えている。見直しは画面から届かない形への守りとして固定する。
it('B430の残り: 影響の確認の間に描き足した分も、承認後の道具の確認で聞く', async () => {
  const e = leafTile('e', 0, 30, 10, 10, 'p');
  const world: DomainProject = {
    ...buildEmptyProject(),
    histories: eachInOwnSeries([
      history('p', [{
        year: 1000,
        features: [withName(aggregate('p', ['e']), 'ピー'), withName(e.feature, 'イー')],
        vertices: e.vertices,
      }]),
    ], CAL),
  };
  const app = await mount(world);
  await startEditing(app, 1150, 'e');
  await app.click('tool-edit.knife');
  for (const [lon, lat] of [[5, 35], [4, 41], [4, 29]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  // B385 で影響が先になったので、板の間に描き足した分は承認後の道具の確認で
  // 聞かれる（聞かずに消えない、という性質は保つ）。
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  await app.tap('knife-input-layer', 7, 32);
  expect(app.text('knife-point-count')).toBe('3');
  await app.click('end-here-impact-confirm');
  expect(app.has('end-here-impact')).toBe(false);
  expect(app.has('knife-draft-discard-confirm')).toBe(true);
  await app.click('knife-draft-discard-no');
  expect(app.store.getState().domain).toBe(before);
  expect(featureByIdAt(app.store.getState().domain, at, fid('e'))).toBeDefined();
  expect(app.text('knife-point-count')).toBe('3');

  // 対照: 全部に捨てると答えれば終わる。
  await app.click('end-here');
  await app.click('end-here-impact-confirm');
  await app.click('knife-draft-discard-yes');
  await app.click('draft-discard-drop');
  expect(featureByIdAt(app.store.getState().domain, at, fid('e'))).toBeUndefined();
  expect(app.text('knife-point-count')).toBe('0');
});

// B385 所有者の決まり（2026-12-20）: 終わらせる影響の確認を先に出し、決めてから
// 道具・右の欄の捨てる確認を聞く。影響でやめれば何も消えない。
it('B385: 影響の確認が道具・右の欄より先で、取り消せば全部残る', async () => {
  const e = leafTile('e', 0, 30, 10, 10, 'p');
  const world: DomainProject = {
    ...buildEmptyProject(),
    histories: eachInOwnSeries([
      history('p', [{
        year: 1000,
        features: [withName(aggregate('p', ['e']), 'ピー'), withName(e.feature, 'イー')],
        vertices: e.vertices,
      }]),
    ], CAL),
  };
  const app = await mount(world);
  await startEditing(app, 1150, 'e');
  await app.click('tool-edit.knife');
  for (const [lon, lat] of [[5, 35], [4, 41], [4, 29]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  const intact = (): void => {
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('knife-point-count')).toBe('2');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  };
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  expect(app.has('knife-draft-discard-confirm')).toBe(false);
  expect(app.has('draft-discard-confirm')).toBe(false);
  intact();
  await app.click('end-here-impact-cancel');
  intact();
  await app.click('end-here');
  await app.click('end-here-impact-confirm');
  expect(app.has('knife-draft-discard-confirm')).toBe(true);
  await app.click('knife-draft-discard-no');
  intact();
  await app.click('end-here');
  await app.click('end-here-impact-confirm');
  await app.click('knife-draft-discard-yes');
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('draft-discard-keep');
  intact();
  await app.click('end-here');
  await app.click('end-here-impact-confirm');
  await app.click('knife-draft-discard-yes');
  await app.click('draft-discard-drop');
  expect(app.has('end-here-impact')).toBe(false);
  expect(featureByIdAt(app.store.getState().domain, at, fid('e'))).toBeUndefined();
});

// 範囲5止める1: 影響を数えたあと確認を待つ間に記録が変わったら、数えた影響と
// 食い違う確定をせず、B400文で断る。記録の差し替え（ファイルを開く等）は確認自体を
// 閉じる配線（App.tsx の外部差し替え監視）があるので、ここでは確認の間に届く
// 取り消しで記録を変える（先に錨を1つ作っておき、確認中に編集メニューの「元に戻す」で戻す）。
function pBundlesOnlyEWorld(): DomainProject {
  const e = leafTile('e', 0, 30, 10, 10, 'p');
  return {
    ...buildEmptyProject(),
    histories: eachInOwnSeries([
      history('p', [{
        year: 1000,
        features: [withName(aggregate('p', ['e']), 'ピー'), withName(e.feature, 'イー')],
        vertices: e.vertices,
      }]),
    ], CAL),
  };
}

async function anchorHereOnE(app: AppBench): Promise<void> {
  act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-e')); });
  await app.flush();
  const item = screen.getAllByTestId('context-menu-item').find(
    (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
  );
  expect(item).toBeDefined();
  act(() => { fireEvent.click(item!); });
  await app.flush();
  act(() => app.store.getState().setActiveFeature(fid('e')));
  await app.flush();
}

async function undoViaMenu(app: AppBench): Promise<void> {
  await app.click('menu-edit');
  const item = [...document.querySelectorAll('[role="menuitem"]')].find((e) =>
    e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
  );
  expect(item).toBeDefined();
  act(() => { fireEvent.click(item!); });
  await app.flush();
}

it('範囲5止める1: 影響の確認の間に記録が変わったら、承認しても終わらせない', async () => {
  const app = await mount(pBundlesOnlyEWorld());
  await startEditing(app, 1150, 'e');
  const { domain: original, currentTime: at } = app.store.getState();
  await anchorHereOnE(app);
  expect(app.store.getState().domain).not.toBe(original);
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  await undoViaMenu(app);
  expect(app.store.getState().domain).toBe(original);
  expect(app.has('end-here-impact')).toBe(true);
  await app.click('end-here-impact-confirm');
  expect(app.store.getState().domain).toBe(original);
  expect(featureByIdAt(app.store.getState().domain, at, fid('e'))).toBeDefined();
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
  expect(app.text('app-can-undo')).toBe('0');
});

it('範囲5止める1: 捨てる確認の間に記録が変わったら、入力を残して断る', async () => {
  const app = await mount(pBundlesOnlyEWorld());
  await startEditing(app, 1150, 'e');
  const { domain: original, currentTime: at } = app.store.getState();
  await anchorHereOnE(app);
  await draftName(app);
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  await app.click('end-here-impact-confirm');
  expect(app.has('draft-discard-confirm')).toBe(true);
  await undoViaMenu(app);
  expect(app.store.getState().domain).toBe(original);
  await app.click('draft-discard-drop');
  expect(app.store.getState().domain).toBe(original);
  expect(featureByIdAt(app.store.getState().domain, at, fid('e'))).toBeDefined();
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
  expect(app.text('app-can-undo')).toBe('0');
});

// 別地物の行を終わらせる形は、master では確定の後に道具が聞き、［続ける］なら描きかけが
// 残っていた（何も失っていない）。この直しで新しく断る形であり、失う形の直しではない。
it('B430の残り: 別地物を掴んだ描きかけを捨てた後に描き直したら、右の欄の答えで断る', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-edit.ring');
  for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
    await app.tap('ring-edit-input-layer', lon, lat);
  }
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-c')); });
  await app.flush();
  const item = screen.getAllByTestId('context-menu-item').find(
    (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
  );
  expect(item).toBeDefined();
  act(() => { fireEvent.click(item!); });
  await app.flush();
  expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
  await app.click('ring-edit-draft-discard-yes');
  expect(app.text('ring-edit-vertex-count')).not.toBe('3');
  expect(app.has('draft-discard-confirm')).toBe(true);
  // 対象は掴んだままなので、中心を押さずに描き直す。
  for (const [lon, lat] of [[42, 32], [44, 32], [44, 34]] as const) {
    await app.tap('ring-edit-input-layer', lon, lat);
  }
  expect(app.text('ring-edit-vertex-count')).toBe('3');
  await app.click('draft-discard-drop');
  expect(app.store.getState().domain).toBe(before);
  expect(featureByIdAt(app.store.getState().domain, at, fid('c'))).toBeDefined();
  expect(app.text('ring-edit-vertex-count')).toBe('3');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
});

it('B430の残り: 対象を掴んだ終了は先に開いている右の欄の確認へ相乗りしない', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await draftName(app);
  const { domain: before, currentTime: at } = app.store.getState();
  act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
  await app.flush();
  const anchor = screen.getAllByTestId('context-menu-item').find(
    (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
  );
  expect(anchor).toBeDefined();
  act(() => { fireEvent.click(anchor!); });
  await app.flush();
  expect(app.has('draft-discard-confirm')).toBe(true);
  await app.click('tool-edit.knife');
  for (const [lon, lat] of [[45, 35], [44, 41], [44, 29]] as const) {
    await app.tap('knife-input-layer', lon, lat);
  }
  await app.click('end-here');
  expect(app.has('knife-draft-discard-confirm')).toBe(true);
  await app.click('knife-draft-discard-yes');
  expect(app.store.getState().domain).toBe(before);
  expect(app.text('knife-point-count')).toBe('2');
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  // B423: 先の確認が開いていることが理由で、「状況が変わった」とは言わない。
  expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
  // 先の操作は残っていて、答えればそちらだけが走る。
  await app.click('draft-discard-drop');
  expect(anchorStartsAt(app.store.getState().domain, fid('g'), at, CAL)).toBe(true);
  expect(featureByIdAt(app.store.getState().domain, at, fid('g'))).toBeDefined();
  expect(app.text('knife-point-count')).toBe('2');
});

describe('B385: 右の欄と道具の両方に打ちかけがあるとき', () => {
  it.each([
    ['tool-edit.ring', 'ring-edit', 'ring-edit-vertex-count', [[42, 32], [44, 32], [44, 34]], 'future'],
    ['tool-edit.knife', 'knife', 'knife-point-count', [[44, 41], [44, 29], [47, 32]], 'future'],
    ['tool-edit.drill', 'drill', 'drill-vertex-count', [[42, 32], [44, 32], [44, 34]], 'future'],
    ['tool-add.area', 'add', 'add-vertex-count', [[76, -4], [70, 10], [90, 10]], 'future'],
    ['tool-add.area', 'add', 'add-vertex-count', [[76, -4], [70, 10], [90, 10]], 'current'],
    ['tool-edit.ring', 'ring-edit', 'ring-edit-vertex-count', [[42, 32], [44, 32], [44, 34]], 'other-map'],
    ['tool-add.area', 'add', 'add-vertex-count', [[76, -4], [70, 10], [90, 10]], 'other-row'],
  ] as const)('終了で作図を失うときだけ道具から聞く: %s %s %s %j %s', async (tool, layer, count, points, route) => {
    const root = quietWorld();
    const at = timePointYear(1150);
    const later = timePointYear(1200);
    const world = route !== 'future' ? root : { ...root, histories: root.histories.map((h) =>
      h.featureId !== fid('g') ? h : { ...h, series: { ...h.series, entries: [
        { ...h.series.entries[0]!, end: later },
        { ...h.series.entries[0]!, start: later, anchor: { ...h.series.entries[0]!.anchor, id: asAnchorId('g-later') } },
      ] } }) };
    const app = await mount(world);
    await startEditing(app, at.year, 'g');
    await app.click(tool);
    if (layer !== 'add') await app.tap(`${layer}-input-layer`, 45, 35);
    for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon, lat);
    await draftName(app);
    const before = app.store.getState().domain;
    expect(app.text(count)).toBe('3');
    const request = async (): Promise<void> => {
      if (route === 'future') {
        const { readRailObservation } = await import('./e2e/rail-observation');
        const lane = screen.getByTestId('anchor-lane');
        const marks = readRailObservation()?.getAnchorMarkPositions();
        expect(marks?.length).toBe(2);
        act(() => { fireEvent.contextMenu(lane, { clientX: lane.getBoundingClientRect().left + marks![1]! }); });
        await app.flush();
        const item = document.querySelector<HTMLButtonElement>('[data-rail-item="endAtAnchor"]')!;
        expect(item).not.toBeNull();
        act(() => { fireEvent.click(item); });
        await app.flush();
      } else if (route === 'other-map' || route === 'other-row') {
        if (route === 'other-map') await app.rightClick(`${layer}-input-layer`, 65, 5);
        else {
          act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-c')); });
          await app.flush();
        }
        const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere)!;
        expect(item).toBeDefined();
        act(() => { fireEvent.click(item); });
        await app.flush();
      } else {
        await app.click('end-here');
      }
    };
    await request();
    if (route === 'other-map' || route === 'other-row') {
      expect(app.has(`${layer}-draft-discard-confirm`)).toBe(true);
      expect(app.has('draft-discard-confirm')).toBe(false);
      await app.click(`${layer}-draft-discard-no`);
      expect(app.store.getState().domain).toBe(before);
      expect(app.store.getState().activeFeature).toBe(fid('g'));
      expect(app.text(count)).toBe('3');
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
      await request();
      await app.click(`${layer}-draft-discard-yes`);
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(app.store.getState().domain).toBe(before);
      await app.click('draft-discard-drop');
      expect(app.has(`${layer}-draft-discard-confirm`)).toBe(false);
      expect(app.text(count)).toBe('0');
      expect(app.store.getState().activeFeature).toBe(fid('c'));
      expect(featureByIdAt(app.store.getState().domain, at, fid('c'))).toBeUndefined();
      return;
    }
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.has(`${layer}-draft-discard-confirm`)).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    await app.click('draft-discard-drop');
    const live = app.store.getState();
    expect(live.domain).not.toBe(before);
    expect(app.text(count)).toBe('3');
    const target = fid('g');
    expect(featureByIdAt(live.domain, route === 'future' ? later : at, target)).toBeUndefined();
    if (route !== 'current') expect(featureByIdAt(live.domain, at, fid('g'))).toBeDefined();
  });

  it('B424の残り: 選択を外している間に最後に選んでいた地物を終わらせても、追加の描きかけを聞かない', async () => {
    const app = await mount(quietWorld());
    const at = timePointYear(1150);
    await startEditing(app, at.year, 'g');
    await app.click('tool-add.area');
    for (const [lon, lat] of [[76, -4], [70, 10], [90, 10]] as const) {
      await app.tap('add-input-layer', lon, lat);
    }
    expect(app.text('add-vertex-count')).toBe('3');
    act(() => { app.store.getState().setActiveFeature(null); });
    await app.flush();
    act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
    )!;
    expect(item).toBeDefined();
    act(() => { fireEvent.click(item); });
    await app.flush();
    // 影響の板が出る形なら承認する。捨てる確認は出ない。
    if (app.has('end-here-impact')) await app.click('end-here-impact-confirm');
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(featureByIdAt(app.store.getState().domain, at, fid('g'))).toBeUndefined();
    expect(app.text('add-vertex-count')).toBe('3');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
  });

  it('B424の残りの対照: 未選択で描き始めてから終わらせると、追加の描きかけを聞く', async () => {
    const app = await mount(quietWorld());
    const at = timePointYear(1150);
    await startEditing(app, at.year, 'g');
    act(() => { app.store.getState().setActiveFeature(null); });
    await app.flush();
    await app.click('tool-add.area');
    for (const [lon, lat] of [[76, -4], [70, 10], [90, 10]] as const) {
      await app.tap('add-input-layer', lon, lat);
    }
    expect(app.text('add-vertex-count')).toBe('3');
    const before = app.store.getState().domain;
    act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
    )!;
    act(() => { fireEvent.click(item); });
    await app.flush();
    if (app.has('end-here-impact')) await app.click('end-here-impact-confirm');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    await app.click('add-draft-discard-no');
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('add-vertex-count')).toBe('3');
  });

  it.each(['keep-drawing', 'keep-name', 'end'] as const)('終了ボタンでは道具の確認が先: %s', async (answer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    await draftName(app);
    const { domain: before, currentTime: at } = app.store.getState();
    expect(app.text('ring-edit-vertex-count')).toBe('3');

    await app.click('end-here');
    expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().domain).toBe(before);
    if (answer === 'keep-drawing') {
      await app.click('ring-edit-draft-discard-no');
      expect(app.text('ring-edit-vertex-count')).toBe('3');
    } else {
      await app.click('ring-edit-draft-discard-yes');
      expect(app.has('ring-edit-draft-discard-confirm')).toBe(false);
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(app.store.getState().domain).toBe(before);
      await app.click(answer === 'keep-name' ? 'draft-discard-keep' : 'draft-discard-drop');
    }

    const live = app.store.getState();
    expect(live.currentTime).toEqual(at);
    expect(live.activeFeature).toBe(fid('g'));
    if (answer === 'end') {
      expect(featureByIdAt(live.domain, at, fid('g'))).toBeUndefined();
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(app.store.getState().domain).toEqual(before);
    } else {
      // 道具に捨てると答えても、右の欄でやめれば描きかけは残る（削除と同じ）。
      expect(app.text('ring-edit-vertex-count')).toBe('3');
      expect(live.domain).toBe(before);
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    }
  });

  const confirmations = (app: AppBench): string[] =>
    ['draft-discard-confirm', 'ring-edit-draft-discard-confirm', 'context-menu'].filter(app.has);

  const chooseAnchor = async (app: AppBench): Promise<void> => {
    const item = screen.getAllByTestId('context-menu-item').find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
    );
    expect(item).toBeDefined();
    act(() => { fireEvent.click(item!); });
    await app.flush();
  };
  const rowAnchor = async (app: AppBench, id: string): Promise<void> => {
    act(() => { fireEvent.contextMenu(screen.getByTestId(`ledger-row-${id}`)); });
    await app.flush();
    await chooseAnchor(app);
  };

  it('右の欄の確認中に道具を持ち替えても同じ年に錨を作る', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    await rowAnchor(app, 'g');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('tool-add.area');
    expect(app.store.getState().activeTool).toBe(TOOL_ID.AddArea);
    await app.click('draft-discard-drop');
    expect(anchorStartsAt(app.store.getState().domain, fid('g'), timePointYear(1150), CAL)).toBe(true);
  });


  it.each(['menu', 'shortcut'] as const)('%s から錨を作る前にも素性の打ちかけを聞く', async (entry) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    const { domain: before, currentTime: at } = app.store.getState();
    const request = async () => {
      if (entry === 'shortcut') {
        (screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLElement).blur();
        await app.key('k', { ctrlKey: true, code: 'KeyK' });
      } else {
        await app.click('menu-edit');
        const item = screen.getAllByRole('menuitem').find((e) =>
          e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditCreateAnchorHere]),
        );
        expect(item).toBeDefined();
        act(() => { fireEvent.click(item!); });
        await app.flush();
      }
    };
    await request();
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    await app.click('draft-discard-keep');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    await request();
    await app.click('draft-discard-drop');
    expect(anchorStartsAt(app.store.getState().domain, fid('g'), at, CAL)).toBe(true);
  });

  it.each(['keep', 'drop', 'stale'] as const)('レールから錨を作る前に時刻を動かさない: %s', async (answer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    const { domain: before, currentTime: at } = app.store.getState();
    act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 100 }); });
    await app.flush();
    await chooseAnchor(app);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().currentTime).toEqual(at);
    expect(app.store.getState().domain).toBe(before);
    if (answer === 'stale') {
      act(() => { app.store.getState().setActiveFeature(fid('c')); });
      await app.flush();
    }
    await app.click(answer === 'keep' ? 'draft-discard-keep' : 'draft-discard-drop');
    if (answer === 'drop') {
      const live = app.store.getState();
      expect(live.currentTime.year).toBe(1249);
      expect(anchorStartsAt(live.domain, fid('g'), live.currentTime, CAL)).toBe(true);
    } else {
      expect(app.store.getState().domain).toBe(before);
      expect(app.store.getState().currentTime).toEqual(at);
      if (answer === 'keep') expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    }
  });

  const resultText = () => screen.getByTestId('statusbar-result')
    .querySelector('.statusbar__result-text')?.textContent;
  const railAnchorResult = (time: ReturnType<typeof timePointYear>) =>
    RAIL_STRINGS.movedTo(formatTimePoint(time)) +
    RESULT_STRINGS.done(COMMAND_LABEL_TEXT.createAnchor) + SENTENCE_END;

  it.each([
    { tool: 'add.area', layer: 'add', count: 'add-vertex-count', points: [[76, -4], [70, 10], [90, 10]] },
    { tool: 'add.line', layer: 'add', count: 'add-vertex-count', points: [[76, -4], [70, 10]] },
    { tool: 'edit.ring', layer: 'ring-edit', count: 'ring-edit-vertex-count', points: [[42, 32], [44, 32], [44, 34]] },
    { tool: 'edit.knife', layer: 'knife', count: 'knife-point-count', points: [[44, 41], [44, 29], [47, 32]] },
    { tool: 'edit.drill', layer: 'drill', count: 'drill-vertex-count', points: [[42, 32], [44, 32], [44, 34]] },
  ] as const)('レールの錨を、描きかけを捨てた後で作る: $tool', async ({ tool, layer, count, points }) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click(`tool-${tool}`);
    if (layer !== 'add') await app.tap(`${layer}-input-layer`, 45, 35);
    for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon, lat);
    expect(app.text(count)).toBe(String(points.length));
    const { domain: before, currentTime: at } = app.store.getState();
    const request = async () => {
      act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 100 }); });
      await app.flush();
      await chooseAnchor(app);
      expect(app.has(`${layer}-draft-discard-confirm`)).toBe(true);
      expect(app.text(`${layer}-draft-discard-confirm`)).toContain(
        DRAFT_DISCARD_STRINGS.message(points.length, 'action'),
      );
    };
    await request();
    await app.click(`${layer}-draft-discard-no`);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime).toEqual(at);
    await request(); // 続けるを選んだ後も、確認が必要な点列が残る。
    await app.click(`${layer}-draft-discard-yes`);
    expect(app.has(`${layer}-draft-discard-confirm`)).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    const live = app.store.getState();
    expect(live.currentTime.year).toBe(1249);
    expect(live.activeFeature).toBe(fid('g'));
    expect(anchorStartsAt(live.domain, fid('g'), live.currentTime, CAL)).toBe(true);
    expect(resultText()).toBe(railAnchorResult(timePointYear(1249)) +
      DRAFT_DISCARD_STRINGS.trailer(DRAFT_DISCARD_STRINGS.discarded(points.length)));
    await app.click('menu-edit');
    const undo = screen.getAllByRole('menuitem').find((e) =>
      e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
    );
    expect(undo).toBeDefined();
    act(() => { fireEvent.click(undo!); });
    await app.flush();
    expect(app.store.getState().domain).toEqual(before);
  });

  it.each(['drop', 'keep-then-drop'] as const)('レールの錨を作る前に作図と素性欄の両方を聞く: %s', async (answer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    await draftName(app);
    const { domain: before, currentTime: at } = app.store.getState();
    const request = async () => {
      act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 100 }); });
      await app.flush();
      await chooseAnchor(app);
    };
    await request();
    expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
    await app.click('ring-edit-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime).toEqual(at);
    if (answer === 'keep-then-drop') {
      await app.click('draft-discard-keep');
      expect(app.store.getState().domain).toBe(before);
      expect(app.store.getState().currentTime).toEqual(at);
      expect(resultText()).not.toContain(RAIL_STRINGS.movedTo(formatTimePoint(timePointYear(1249))));
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');

      await request();
      expect(app.has('ring-edit-draft-discard-confirm')).toBe(false);
      expect(app.has('draft-discard-confirm')).toBe(true);
    }
    await app.click('draft-discard-drop');
    const live = app.store.getState();
    expect(live.currentTime.year).toBe(1249);
    expect(live.activeFeature).toBe(fid('g'));
    expect(anchorStartsAt(live.domain, fid('g'), live.currentTime, CAL)).toBe(true);
    expect(featureByIdAt(live.domain, live.currentTime, fid('g'))?.attributes.name).toBe('ジー');
    const trailer = answer === 'drop'
      ? DRAFT_DISCARD_STRINGS.trailer(DRAFT_DISCARD_STRINGS.discarded(3)) : '';
    expect(resultText()).toBe(railAnchorResult(timePointYear(1249)) + trailer);
  });

  describe.each(['timeline', 'menu'] as const)('%s の錨作成後の作図', (entry) => {
    it.each([
      ['ring', 'ring-edit', 'ring-edit-vertex-count'],
      ['knife', 'knife', 'knife-point-count'],
      ['drill', 'drill', 'drill-vertex-count'],
    ] as const)('%s の対象と入力を保つ', async (tool, layer, count) => {
      const app = await mount(quietWorld());
      await startEditing(app, 1150, 'g');
      await app.click(`tool-edit.${tool}`);
      await app.tap(`${layer}-input-layer`, 45, 35);
      const points = tool === 'knife' ? [[44, 41], [44, 29], [47, 32]] : [[42, 32], [44, 32], [44, 34]];
      for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon!, lat!);
      const { domain: before, activeTool } = app.store.getState();
      expect(Number(app.text(count))).toBeGreaterThanOrEqual(2);
      if (entry === 'timeline') {
        act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 100 }); });
        await app.flush();
        await chooseAnchor(app);
      } else {
        await app.click('menu-edit');
        const item = screen.getAllByRole('menuitem').find((e) =>
          e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditCreateAnchorHere]),
        );
        expect(item).toBeDefined();
        act(() => { fireEvent.click(item!); });
        await app.flush();
      }
      expect(app.has(`${layer}-draft-discard-confirm`)).toBe(true);
      if (entry === 'menu') {
        expect.soft(app.text(`${layer}-draft-discard-confirm`)).toContain(
          'この操作を行うには、描きかけを捨てる必要があります。捨てますか？',
        );
      }
      await app.click(`${layer}-draft-discard-yes`);
      const live = app.store.getState();
      expect(live.currentTime.year).toBe(entry === 'timeline' ? 1249 : 1150);
      expect(live.activeTool).toBe(activeTool);
      expect(live.activeFeature).toBe(fid('g'));
      expect(anchorStartsAt(live.domain, fid('g'), live.currentTime, CAL)).toBe(true);
      expect(app.text('option-bar-target')).toContain('ジー');
      expect(app.text(count)).toBe('0');
      const [lon, lat] = tool === 'knife' ? [44, 41] : [42, 32];
      await app.tap(`${layer}-input-layer`, lon!, lat!);
      expect(app.text(count)).toBe('1');
      act(() => { app.store.getState().setMode(EDIT_MODE.View); });
      await app.flush();
      expect(app.has(`${layer}-input-layer`)).toBe(false);
      await app.click('menu-edit');
      const undo = screen.getAllByRole('menuitem').find((e) =>
        e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
      );
      expect(undo).toBeDefined();
      // 読むだけでは編集できないので、開錠してから一度で取り消す。
      await app.key('Escape');
      act(() => { app.store.getState().setMode(EDIT_MODE.Edit); });
      await app.flush();
      await app.click('menu-edit');
      const unlockedUndo = screen.getAllByRole('menuitem').find((e) =>
        e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
      );
      act(() => { fireEvent.click(unlockedUndo!); });
      await app.flush();
      expect(app.store.getState().domain).toEqual(before);
    });
  });

  describe.each(['row', 'map'] as const)('%s で別の地物に錨を作る', (entry) => {
    const tools = [
      ['ring', 'ring-edit', 'ring-edit-vertex-count'],
      ['knife', 'knife', 'knife-point-count'],
      ['drill', 'drill', 'drill-vertex-count'],
    ] as const;
    it.each(tools.flatMap((tool) => [
      [...tool, 'approve'] as const, [...tool, 'cancel'] as const,
    ]))('%s (%s/%s): %s', async (tool, layer, count, answer) => {
      const app = await mount(quietWorld());
      await startEditing(app, 1150, 'g');
      await app.click(`tool-edit.${tool}`);
      await app.tap(`${layer}-input-layer`, 45, 35);
      const points: readonly (readonly [number, number])[] = tool === 'knife'
        ? [[44, 41], [44, 29], [47, 32]] : [[42, 32], [44, 32], [44, 34]];
      const draw = async () => {
        for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon, lat);
        expect(Number(app.text(count))).toBeGreaterThanOrEqual(2);
      };
      const target = entry === 'row' ? 'a' : 'c';
      const request = async () => {
        if (entry === 'row') await rowAnchor(app, target);
        else {
          await app.rightClick(`${layer}-input-layer`, 65, 5);
          await chooseAnchor(app);
        }
        expect(app.has(`${layer}-draft-discard-confirm`)).toBe(true);
        expect(app.has('draft-discard-confirm')).toBe(false);
      };
      await draw();
      await draftName(app);
      const { domain: before, currentTime: at, activeTool } = app.store.getState();
      await request();
      await app.click(`${layer}-draft-discard-no`);
      expect(app.store.getState().activeFeature).toBe(fid('g'));
      await request();
      await app.click(`${layer}-draft-discard-yes`);
      expect(app.has('draft-discard-confirm')).toBe(true);
      if (answer === 'cancel') {
        await app.click('draft-discard-keep');
        expect(app.store.getState().domain).toBe(before);
        expect(app.store.getState().activeFeature).toBe(fid('g'));
        expect(app.store.getState().activeTool).toBe(activeTool);
        expect(screen.getByTestId(`tool-edit.${tool}`)).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
        expect(app.text(count)).toBe('0');
        await draw();
        return;
      }
      await app.click('draft-discard-drop');
      const live = app.store.getState();
      expect(live.activeFeature).toBe(fid(target));
      expect(live.activeTool).toBeNull();
      expect(screen.getByTestId(`tool-edit.${tool}`)).toHaveAttribute('aria-pressed', 'false');
      expect(app.has(`${layer}-input-layer`)).toBe(false);
      expect(anchorStartsAt(live.domain, fid(target), at, CAL)).toBe(true);
      expect(anchorStartsAt(live.domain, fid('g'), at, CAL)).toBe(false);
    });
  });

  it.each([
    ['ring', 'tool-edit.ring', 'ring-edit'] as const,
    ['add', 'tool-add.area', 'add'] as const,
  ])('一覧で別の地物を選ぶと、道具で捨てるときだけ右の欄を聞く: %s', async (_name, tool, layer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click(tool);
    if (layer === 'ring-edit') await app.tap(`${layer}-input-layer`, 45, 35);
    const points = layer === 'ring-edit' ? [[42, 32], [44, 32], [44, 34]] : [[76, -4], [70, 10], [90, 10]];
    for (const [lon, lat] of points) await app.tap(`${layer}-input-layer`, lon!, lat!);
    const pointCount = () => app.text(`${layer}-vertex-count`);
    const board = `${layer}-draft-discard`;
    expect(pointCount()).toBe('3');
    await draftName(app);
    const before = app.store.getState().domain;
    const name = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
    const request = async (target: 'a' | 'b') => {
      await app.click(target === 'a' ? 'feature-list-item-a' : 'feature-list-item-b');
      expect(app.has('draft-discard-confirm')).toBe(false);
      expect(app.text(`${board}-confirm`)).toContain(DRAFT_DISCARD_STRINGS.message(3, 'select'));
      expect(app.store.getState().activeFeature).toBe(fid('g'));
      expect(app.store.getState().domain).toBe(before);
      expect(name).toHaveValue('編集中');
    };

    await request('a');
    await app.click(`${board}-no`);
    expect(app.has(`${board}-confirm`)).toBe(false);
    expect(confirmations(app)).toEqual([]);
    expect(name).toHaveValue('編集中');
    expect(pointCount()).toBe('3');
    expect(app.store.getState().activeFeature).toBe(fid('g'));

    await request('b');
    await app.click(`${board}-yes`);
    expect(confirmations(app)).toEqual(['draft-discard-confirm']);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(name).toHaveValue('編集中');
    expect(pointCount()).toBe('0');

    await app.click('draft-discard-drop');
    expect(confirmations(app)).toEqual([]);
    expect(app.store.getState().activeFeature).toBe(fid('b'));
    expect(app.store.getState().domain).toBe(before);
  });

  it('一覧の右クリックは、別の地物のメニューだけを開き、打ちかけを捨てない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-a')); });
    await app.flush();
    expect(confirmations(app)).toEqual(['context-menu']);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
  });

  it.each(['keep', 'drop', 'ring', 'ring-keep', 'same', 'view'] as const)('別の行に錨を作る前に入力を捨てるか聞く: %s', async (answer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    if (answer === 'ring' || answer === 'ring-keep') {
      await app.click('tool-edit.ring');
      for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
        await app.tap('ring-edit-input-layer', lon, lat);
      }
    }
    await draftName(app);
    const { domain: before, currentTime: at } = app.store.getState();
    expect(anchorStartsAt(before, fid('a'), at, CAL)).toBe(false);
    act(() => { fireEvent.contextMenu(screen.getByTestId(answer === 'same' ? 'ledger-row-g' : 'ledger-row-a')); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere,
    );
    act(() => { fireEvent.click(item!); });
    await app.flush();
    expect(anchorStartsAt(app.store.getState().domain, fid('a'), at, CAL)).toBe(false);
    if (answer === 'ring' || answer === 'ring-keep') {
      expect(confirmations(app)).toEqual(['ring-edit-draft-discard-confirm']);
      expect(app.store.getState().activeFeature).toBe(fid('g'));
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
      if (answer === 'ring-keep') {
        await app.click('ring-edit-draft-discard-no');
        expect(confirmations(app)).toEqual([]);
        expect(app.store.getState().domain).toBe(before);
        expect(app.store.getState().activeFeature).toBe(fid('g'));
        expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
        return;
      }
      await app.click('ring-edit-draft-discard-yes');
    }
    expect(confirmations(app)).toEqual(['draft-discard-confirm']);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    if (answer === 'view') {
      // 画面が切り替わる直前に、すでに出ていた確認に答える。
      act(() => {
        app.store.getState().setMode(EDIT_MODE.View);
        fireEvent.click(screen.getByTestId('draft-discard-drop'));
      });
      await app.flush();
    } else {
      await app.click((answer === 'keep' || answer === 'same') ? 'draft-discard-keep' : 'draft-discard-drop');
    }
    expect(confirmations(app)).toEqual([]);
    const { domain, activeFeature } = app.store.getState();
    if (answer === 'view') {
      expect(domain).toBe(before);
      expect(activeFeature).toBe(fid('g'));
    } else if (answer === 'keep' || answer === 'same') {
      expect(domain).toBe(before);
      expect(activeFeature).toBe(fid('g'));
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    } else {
      expect(activeFeature).toBe(fid('a'));
      expect(anchorStartsAt(domain, fid('a'), at, CAL)).toBe(true);
      expect(anchorStartsAt(domain, fid('g'), at, CAL)).toBe(false);
    }
  });

  it('地図から錨を作るとき、追加中でも道具を捨ててから素性欄を確認する', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-add.area');
    for (const [lon, lat] of [[76, -4], [70, 10], [90, 10]] as const) {
      await app.tap('add-input-layer', lon, lat);
    }
    await draftName(app);
    const { domain, currentTime } = app.store.getState();
    await app.rightClick('add-input-layer', 5, 5);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await chooseAnchor(app);
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().domain).toBe(domain);
    await app.click('add-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.store.getState().domain).toBe(domain);
    await app.click('draft-discard-drop');
    expect(anchorStartsAt(app.store.getState().domain, fid('a'), currentTime, CAL)).toBe(true);
  });

  it('素性欄に入力がある地図のメニューでも、削除の確認は右クリックした地物を指す', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    const before = app.store.getState().domain;
    await app.rightClick('map-input-layer', 65, 5);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    const item = screen.getAllByTestId('context-menu-item').find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.delete,
    );
    expect(item).toBeDefined();
    act(() => { fireEvent.click(item!); });
    await app.flush();
    expect(app.text('delete-impact')).toContain('「シー」を全部の年から消します');
    expect(app.store.getState().domain).toBe(before);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });

  it('関係のない錨を取り消しても、確認中の錨は同じ年・地物なら作れる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await rowAnchor(app, 'c');
    const at = app.store.getState().currentTime;
    expect(anchorStartsAt(app.store.getState().domain, fid('c'), at, CAL)).toBe(true);
    act(() => app.store.getState().setActiveFeature(fid('g')));
    await app.flush();
    await draftName(app);
    await rowAnchor(app, 'a');
    await app.click('menu-edit');
    const undo = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]));
    expect(undo).toBeDefined();
    act(() => { fireEvent.click(undo!); });
    await app.flush();
    expect(anchorStartsAt(app.store.getState().domain, fid('c'), at, CAL)).toBe(false);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await app.click('draft-discard-drop');
    expect(anchorStartsAt(app.store.getState().domain, fid('a'), at, CAL)).toBe(true);
  });

  it.each(['time', 'selection', 'reload'] as const)('確認が古くなったら錨を作らない: %s', async (change) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    await rowAnchor(app, 'a');
    const at = app.store.getState().currentTime;
    act(() => {
      if (change === 'time') app.store.setState({ currentTime: { ...at, year: 1160 } });
      else if (change === 'selection') app.store.getState().setActiveFeature(fid('c'));
      else app.store.setState({ projectLoadNonce: app.store.getState().projectLoadNonce + 1 });
      fireEvent.click(screen.getByTestId('draft-discard-drop'));
    });
    await app.flush();
    const live = app.store.getState();
    expect(anchorStartsAt(live.domain, fid('a'), at, CAL)).toBe(false);
    expect(anchorStartsAt(live.domain, fid('a'), live.currentTime, CAL)).toBe(false);
  });

  it('別の行を終わらせる前に聞き、戻ると記録も入力も残して確認を閉じる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    const before = app.store.getState().domain;
    act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-a')); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find(
      (e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.endHere,
    );
    act(() => { fireEvent.click(item!); });
    await app.flush();
    expect(confirmations(app)).toEqual(['draft-discard-confirm']);
    expect(app.store.getState().domain).toBe(before);
    await app.click('draft-discard-keep');
    expect(confirmations(app)).toEqual([]);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });

  it('確認中に別の経路から選んだ地物を古い要求で上書きしない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    await app.click('feature-list-item-a');
    act(() => app.store.getState().setActiveFeature(fid('c')));
    await app.flush();
    await app.click('draft-discard-drop');
    expect(app.store.getState().activeFeature).toBe(fid('c'));
  });

  it('確認中に続けて行を押しても最後の選択だけを実行する', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    const seen: unknown[] = [];
    const stop = app.store.subscribe((now, prev) => {
      if (now.activeFeature !== prev.activeFeature) seen.push(now.activeFeature);
    });
    await app.click('feature-list-item-a');
    await app.click('feature-list-item-b');
    await app.click('draft-discard-drop');
    stop();
    expect(seen).toEqual([fid('b')]);
  });

  it('B385: 束を作る・束を送る選択も右の欄の確認を通る', async () => {
    // 名前欄への焦点移動が呼ぶ（jsdom には無い）。
    Element.prototype.scrollIntoView = () => {};
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    act(() => {
      fireEvent.change(screen.getByTestId('bundle-expression'), {
        target: { value: '^(エー|ビー)$' },
      });
    });
    await app.flush();
    await app.click('bundle-make');
    // 束はできても、確認の答えまで選択は移らず打ちかけも残る。
    expect(app.store.getState().ledger.bundle?.members).toHaveLength(2);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    await app.click('draft-discard-keep');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    // 束の送りも同じ確認を通り、捨てると答えて初めて次の地物へ移る。
    await app.click('bundle-next');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await app.click('draft-discard-drop');
    expect(app.store.getState().activeFeature).toBe(fid('b'));
  });
});


describe('B399: 錨の削除の確定でも、その時点の上位領域の名前を言う', () => {
  it.each(['midyear', 'january', 'year', 'fallback'] as const)('%s', async (mode) => {
    const at = mode === 'january' ? timePointYearMonthDay(3000, 1, 1)
      : mode === 'year' ? timePointYear(3000) : timePointYearMonthDay(3000, 6, 17);
    const early = mode === 'midyear' || mode === 'fallback' ? timePointYear(3000) : timePointYear(2900);
    const f = leafTile('f', 0, 0, 10, 10);
    const child = leafTile('f', 0, 0, 10, 10, 'p');
    const sibling = leafTile('b', 30, 0, 10, 10, 'p');
    const timed = (id: string, rows: Parameters<typeof history>[1], dates: readonly { start?: typeof at; end?: typeof at }[]) => {
      const h = history(id, rows);
      return { ...h, series: { entries: h.series.entries.map((entry, i) => ({ ...entry, ...dates[i] })) } };
    };
    const root = { ...buildEmptyProject(), histories: [
      timed('p', [
        ...(mode === 'fallback' ? [] : [{ year: 2900, features: [withName(aggregate('p', ['b']), '旧名')], vertices: [] }]),
        { year: 3000, features: [withName(aggregate('p', ['f']), '新名')], vertices: [] },
      ], mode === 'fallback' ? [{ start: at }] : [{ start: early }, { start: at }]),
      ...(mode === 'fallback' ? [] : [timed('b', [
        { year: 2900, features: [sibling.feature], vertices: sibling.vertices },
      ], [{ start: early, end: at }])]),
      timed('f', [
        { year: 2800, features: [f.feature], vertices: f.vertices },
        { year: 3000, features: [child.feature], vertices: child.vertices },
      ], [{}, { start: at }]),
    ] };
    expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
    const app = await mount(root);
    await startEditing(app, 3001, 'f');
    await app.click('anchor-interval-summary-anchor-f-1');
    await app.click('anchor-interval-delete-anchor-f-1');
    expect(app.text('anchor-delete-impact-cascaded')).toContain('新名');
    expect(app.text('anchor-delete-impact-cascaded')).not.toContain('旧名');
    await app.click('anchor-delete-impact-confirm');
    const status = app.text('statusbar-result');
    expect(status).toContain('新名');
    expect(status).not.toContain('旧名');
    expect(checkConsistency(app.store.getState().domain, CAL).inconsistencies).toEqual([]);
  });
});


it.each([
  ['消える', false],
  ['後の年に戻る', true],
] as const)('B269: 錨を削除したときの上位領域への注目は歴史を見て扱う: %s', async (_case, returns) => {
  const child = leafTile('a', 0, 0, 10, 10, 'p');
  const independent = leafTile('a', 0, 0, 10, 10);
  const root: DomainProject = {
    ...buildEmptyProject(),
    histories: [
      history('p', [
        { year: 1000, end: 1500, features: [withName(aggregate('p', ['a']), '国 P')], vertices: [] },
        ...(returns ? [{ year: 2000, features: [withName(aggregate('p', ['a']), '国 P')], vertices: [] }] : []),
      ]),
      history('a', [
        { year: 1000, end: 1500, features: [child.feature], vertices: child.vertices },
        { year: 2000, features: [returns ? child.feature : independent.feature], vertices: returns ? child.vertices : independent.vertices },
      ]),
    ],
  };
  expect(checkConsistency(root, CAL).inconsistencies).toEqual([]);
  const app = await mount(root);
  await startEditing(app, 1100, 'a');
  act(() => { app.store.getState().setDisplayFocus({ originId: fid('p'), depth: 1, emphasize: true }); });
  await app.flush();
  expect(app.store.getState().displayControl.focus.originId).toBe(fid('p'));
  expect(app.store.getState().activeFeature).toBe(fid('a'));
  const before = app.store.getState().domain;
  await app.click('anchor-interval-summary-anchor-a-0');
  await app.click('anchor-interval-delete-anchor-a-0');
  expect(app.text('anchor-delete-impact-cascaded')).toContain('国 P');
  await app.click('anchor-delete-impact-confirm');
  const after = app.store.getState();
  expect(after.domain.histories.map((h) => h.featureId)).toEqual(returns ? [fid('p'), fid('a')] : [fid('a')]);
  expect(featureByIdAt(after.domain, timePointYear(1100), fid('p'))).toBeUndefined();
  expect(featureByIdAt(after.domain, timePointYear(2000), fid('p')) !== undefined).toBe(returns);
  expect(checkConsistency(after.domain, CAL).inconsistencies).toEqual([]);
  expect(after.displayControl.focus.originId).toBe(returns ? fid('p') : null);

  await app.click('menu-edit');
  const undo = screen.getAllByRole('menuitem').find(
    (e) => e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
  );
  expect(undo).toBeDefined();
  act(() => { fireEvent.click(undo!); });
  await app.flush();
  expect(app.store.getState().domain).toEqual(before);
});


describe('B58: 読み込みの構造修復だけで解けた重複の行を当てない', () => {
  it.each(['orphan', 'distinct-orphan', 'drop-orphan', 'duplicate-owner'] as const)(
    '修復を既定のまま開いても州 A は国 P の所属のまま: %s',
    async (source) => {
      const a = leafTile('a', 0, 0, 8, 8, 'p');
      const b = leafTile('b', 20, 0, 8, 8, 'p');
      const p = withName(aggregate('p', ['a', 'b']), '国 P');
      const owned = withName(a.feature, '州 A の正本');
      const guest = source === 'orphan' || source === 'drop-orphan' ? owned : withName(a.feature, '州 A の別版');
      const raw: DomainProject = {
        ...buildEmptyProject(),
        histories: [
          history('p', [{ year: 1000, features: [p], vertices: [] }]),
          history('a', [{ year: 1000, features: [owned], vertices: a.vertices }]),
          history('b', [{ year: 1000, features: [b.feature], vertices: b.vertices }]),
          source === 'duplicate-owner'
            ? history('p', [{ year: 1200, features: [p, guest], vertices: a.vertices }])
            : history('o', [{ year: 1200, features: [guest], vertices: a.vertices }]),
        ],
      };
      const app = await mount(raw);
      expect(app.has('repair-dialog')).toBe(true);
      if (source === 'duplicate-owner') {
        expect(screen.getByTestId('repair-list')).toHaveTextContent('同じ地物の歴史');
      } else {
        const orphanDefault = screen.getByTestId(`repair-option-0-${REPAIR_OPTION.MaterializeOrphanHistory}`);
        expect(orphanDefault).toBeChecked();
      }
      // 写しが2本目の歴史にある形（duplicate-owner）では、年ごとの検査は先の系列だけを
      // 見るので重複の行は出ない（B361）。重複そのものの行で2本目が落ちる。
      const duplicate = screen.queryAllByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DetachToTopLevel}$`));
      if (source === 'duplicate-owner') {
        expect(duplicate).toHaveLength(0);
      } else {
        expect(duplicate.some((option) => (option as HTMLInputElement).checked)).toBe(true);
      }

      if (source === 'drop-orphan') {
        await app.click(`repair-option-0-${REPAIR_OPTION.DropOrphanHistory}`);
      }
      await app.click('repair-apply');

      expect(app.has('repair-unresolved')).toBe(false);
      expect(app.has('repair-dialog')).toBe(false);
      if (source === 'distinct-orphan') {
        expect(app.text('statusbar-result')).toContain(REPAIR_STRINGS.discarded(1));
      }
      const loaded = app.store.getState().domain;
      expect(checkConsistency(loaded, CAL).inconsistencies).toEqual([]);
      expect(loaded.histories.some((h) => h.featureId === fid('o'))).toBe(false);
      expect(loaded.histories.filter((h) => h.featureId === fid('p'))).toHaveLength(1);
      for (const year of [1100, 1300]) {
        const at = timePointYear(year);
        const child = featureByIdAt(loaded, at, fid('a'));
        expect(child?.attributes.name).toBe('州 A の正本');
        expect(child?.parentId).toBe(fid('p'));
        const parent = featureByIdAt(loaded, at, fid('p'));
        expect(parent?.kind).toBe('aggregate');
        if (parent?.kind === 'aggregate') expect(parent.childIds).toEqual([fid('a'), fid('b')]);
      }

      await app.drop(loaded);
      expect(app.has('repair-dialog')).toBe(false);
      expect(serialize(app.store.getState().domain)).toEqual(serialize(loaded));
    },
  );
});

describe('B58: 解けた時点の除外を後の重複へ当てない', () => {
  it.each(['year', 'day'] as const)('%s: 後の重複だけを再確認し、州を全部の時点から消さない', async (precision) => {
    vi.spyOn(globalThis, 'alert').mockImplementation(() => {});
    const a = leafTile('a', 0, 0, 8, 8);
    const owned = withName(a.feature, '州 A');
    const start = precision === 'year' ? timePointYear(100) : timePointYearMonthDay(100, 1, 3);
    const later = precision === 'year' ? timePointYear(200) : timePointYearMonthDay(100, 1, 9);
    const aHistory = history('a', [
      {year:100, features:[owned], vertices:a.vertices},
      {year:200, features:[owned, owned], vertices:a.vertices},
    ]);
    const guest = history('orphan', [{year:100, features:[owned], vertices:a.vertices}]);
    const b = leafTile('b', 20, 0, 8, 8);
    const raw: DomainProject = { ...buildEmptyProject(), histories: [
      history('b', [{year:0, features:[b.feature], vertices:b.vertices}]),
      { ...aHistory, series: { entries: aHistory.series.entries.map((e,i) => ({...e,start:i===0?start:later})) } },
      { ...guest, series: {entries: [{...guest.series.entries[0]!,start,end:later}]} },
    ] };
    const app = await mount(raw);
    const old = app.store.getState().domain;
    expect(app.has('repair-dialog')).toBe(true);
    expect(screen.getByTestId(`repair-option-0-${REPAIR_OPTION.MaterializeOrphanHistory}`)).toBeChecked();
    const rows = screen.getAllByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DropTopologyFeature}$`));
    expect(rows).toHaveLength(2);
    expect(rows[0]?.closest('li')?.textContent).toContain(precision === 'year' ? '100年' : '100年1月3日');
    expect(rows[1]?.closest('li')?.textContent).toContain(precision === 'year' ? '200年' : '100年1月9日');
    act(() => { fireEvent.click(rows[0]!); });
    await app.flush();
    await app.click('repair-apply');

    // 後の行の既定の「最上位」は、同じ錨の重複自体を直さないので再び聞く。
    // 前の行の「除外」が誤って走ると州が全期間から無くなり、そのまま開いてしまう。
    expect(app.has('repair-unresolved')).toBe(true);
    expect(app.store.getState().domain).toBe(old);
    expect(screen.getByTestId('repair-list')).toHaveTextContent(precision === 'year' ? '200年' : '100年1月9日');
    expect(screen.getAllByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DropTopologyFeature}$`))).toHaveLength(1);
    // 今度は実際に残っている行の「除外」を選んだときだけ、その選択を適用する。
    const laterDrop = screen.getByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DropTopologyFeature}$`));
    act(() => { fireEvent.click(laterDrop); });
    await app.flush();
    await app.click('repair-apply');
    const loaded = app.store.getState().domain;
    expect(loaded).not.toBe(old);
    expect(app.has('repair-dialog')).toBe(false);
    expect(loaded.histories.map((h) => h.featureId)).toEqual([fid('b')]);
    expect(checkConsistency(loaded, CAL).ok).toBe(true);
  });
  it('同じ正規化日なら、表示粒度が変わっても生きている行の選択を当てる', async () => {
    const a = leafTile('a', 0, 0, 8, 8);
    const b = leafTile('b', 20, 0, 8, 8);
    const orphan = history('orphan', [{year:100, features:[], vertices:[]}]);
    const raw: DomainProject = { ...buildEmptyProject(), histories:[
      { ...orphan, series:{entries:[{...orphan.series.entries[0]!,start:timePointYearMonthDay(100,1,1)}]} },
      history('a', [{year:100, features:[a.feature,a.feature], vertices:a.vertices}]),
      history('b', [{year:0, features:[b.feature], vertices:b.vertices}]),
    ] };
    const app = await mount(raw);
    const drop = screen.getByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DropTopologyFeature}$`));
    expect(drop.closest('li')?.textContent).toContain('100年1月1日');
    act(() => { fireEvent.click(drop); });
    await app.flush();
    await app.click('repair-apply');
    expect(app.has('repair-dialog')).toBe(false);
    expect(app.store.getState().domain.histories.map((h) => h.featureId)).toEqual([fid('b')]);
  });

});

describe('B58: 時点を作った錨を除外しても、その時点で残る重複を見落とさない', () => {
  it.each(['missing-vertex', 'second-choice'] as const)('%s: 150年の生きている除外を全部適用する', async (scenario) => {
    const a = leafTile('a', 0, 0, 8, 8);
    const b = leafTile('b', 10, 0, 8, 8);
    const d = leafTile('d', 20, 0, 8, 8);
    const spared = leafTile('spared', 30, 0, 8, 8);
    const A = withName(a.feature, 'アルファ');
    const D = withName(d.feature, 'デルタ');
    const raw: DomainProject = {...buildEmptyProject(), histories:[
      history('a', [
        {year:100, features:[A,A], vertices:a.vertices},
        ...(scenario === 'second-choice' ? [{year:150, features:[A,A], vertices:a.vertices}] : []),
      ]),
      ...(scenario === 'second-choice'
        ? [history('d', [{year:130, features:[D,D], vertices:d.vertices}])]
        : [history('b', [{year:150, features:[b.feature], vertices:b.vertices.slice(1)}])]),
      history('spared', [{year:0, features:[spared.feature], vertices:spared.vertices}]),
    ]};
    const app = await mount(raw);
    expect(app.has('repair-dialog')).toBe(true);
    const choose = (name: string): void => {
      const options = screen.getAllByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DropTopologyFeature}$`));
      const at150 = options.find((option) => {
        const title = option.closest('li')?.textContent;
        return title?.includes(name) && title.includes('150年');
      });
      expect(at150).toBeDefined();
      act(() => { fireEvent.click(at150!); });
    };
    choose('アルファ');
    if (scenario === 'second-choice') choose('デルタ');
    await app.flush();
    await app.click('repair-apply');
    expect(app.has('repair-dialog')).toBe(false);
    const loaded = app.store.getState().domain;
    expect(loaded.histories.map((h) => h.featureId)).toEqual([fid('spared')]);
    expect(checkConsistency(loaded, CAL).ok).toBe(true);
  });
});

describe('B58: 前の修復で解けた重なりから地物を消さない', () => {
  it.each(['placement', 'no-placement', 'live-without-boundary'] as const)('%s: 既に解けた行だけ見送る', async (scenario) => {
    const a = leafTile('a', 0, 0, 10, 10);
    const b = leafTile('b', 5, 1, 10, 10);
    const r = leafTile('r', 40, 0, 8, 8);
    const c = leafTile('c', 60, 0, 8, 8, 'p');
    const q = leafTile('q', 80, 0, 8, 8);
    const live = scenario === 'live-without-boundary';
    const raw: DomainProject = {...buildEmptyProject(), histories:[
      history('a', [{year:100, features:[withName(a.feature,'アルファ')], vertices:a.vertices}]),
      history('b', [{year:live ? 100 : 150, features:[withName(b.feature,'ベータ')], vertices:live ? b.vertices : b.vertices.slice(1)}]),
      history('r', [{year:100, features:[r.feature], vertices:[...r.vertices,...b.vertices.slice(0,1)]}]),
      ...(live ? [history('q', [{year:150, features:[q.feature], vertices:q.vertices.slice(1)}])] : []),
      ...(scenario === 'placement' ? [
        history('p', [{year:100, features:[aggregate('p',['c'])], vertices:[]},{year:125, features:[aggregate('p',['c']),withName(c.feature,'別の版')], vertices:c.vertices}]),
        history('c', [{year:100, features:[withName(c.feature,'正本')], vertices:c.vertices}]),
      ] : []),
    ]};
    const app = await mount(raw);
    expect(app.has('repair-dialog')).toBe(true);
    const repairList = screen.getByTestId('repair-list');
    expect(repairList).toHaveTextContent('存在しない頂点参照');
    if (scenario === 'placement') {
      expect(repairList).toHaveTextContent('上位領域の歴史の錨の中にある下位領域の記録');
    } else {
      expect(repairList).not.toHaveTextContent('上位領域の歴史の錨の中にある下位領域の記録');
    }
    const overlap = screen.getAllByTestId(new RegExp(`^repair-option-\\d+-${REPAIR_OPTION.DropOverlappingFeature}$`)).find((option) => {
      const text = option.closest('li')?.textContent;
      // B91: 重なりの行は期間で言う。live では 100 年から終わりなし。
      return text?.includes('アルファ') && text.includes('ベータ') &&
        text.includes(live ? '100年から先' : '150年');
    });
    expect(overlap).toBeDefined();
    act(() => { fireEvent.click(overlap!); });
    await app.flush();
    await app.click('repair-apply');
    expect(app.has('repair-dialog')).toBe(false);
    const loaded = app.store.getState().domain;
    expect(loaded.histories.map((h) => h.featureId)).toEqual(
      live ? [fid('b'),fid('r')] : scenario === 'placement' ? [fid('a'),fid('r'),fid('p'),fid('c')] : [fid('a'),fid('r')],
    );
    expect(checkConsistency(loaded, CAL).ok).toBe(true);
  });
});

describe('B381: 所属変更で最後の州が去った国を開き直す', () => {
  it.each(['none', 'earlier', 'later', 'earlier-leaf', 'unrelated-empty', 'earlier-domain', 'later-domain'] as const)('動かさない州: %s', async (support) => {
    const t = leafTile('t',0,0,8,8,'p');
    const u = leafTile('u',20,0,8,8,'p');
    const q = leafTile('q',60,0,8,8);
    const pastP = leafTile('p', 40, 0, 8, 8);
    const d = leafTile('d', 40, 0, 8, 8);
    if (d.feature.kind !== FEATURE_KIND.Leaf) throw new Error('fixture needs a leaf');
    // 同じ地物への無関係な自動配色の書き込みを除き、所属と直轄領の二つの錨だけを比べる。
    const dColor = withAutoColorEnabled(d.feature.color, false);
    const ordinaryD = createLeafFeature(d.feature.id, d.feature.attributes, dColor, d.feature.shape);
    const domain = createLeafFeature(d.feature.id, d.feature.attributes, dColor, d.feature.shape, {
      parentId: fid('p'),
      directDomain: true,
    });
    const hiddenYear = support === 'earlier-domain' ? 950 : support === 'later-domain' ? 1350 : null;
    const state: DomainProject = {
      ...buildEmptyProject(), histories: [
        history('p', [
          ...(support === 'earlier-leaf' ? [{ year: 900, features: [pastP.feature], vertices: pastP.vertices }] : []),
          {year:1000, features:[aggregate('p',support==='earlier'?['u']:[])], vertices:[]},
          {year:1100, ...(support === 'later-domain' ? { end: 1300 } : {}), features:[aggregate('p',['t'])], vertices:[]},
          ...(support==='later'?[{year:1300, features:[aggregate('p',['t','u'])], vertices:[]}]:[]),
        ]),
        history('t', [{year:1100, ...(support === 'later-domain' ? { end: 1300 } : {}), features:[t.feature],vertices:t.vertices}]),
        history('q', [{year:hiddenYear === null ? 1000 : 900,features:[q.feature],vertices:q.vertices}]),
        ...(support === 'earlier-domain' ? [history('d', [
          { year: 900, end: 1000, features: [domain], vertices: d.vertices },
          { year: 1000, features: [ordinaryD], vertices: d.vertices },
        ])] : support === 'later-domain' ? [history('d', [
          { year: 900, end: 1300, features: [ordinaryD], vertices: d.vertices },
          { year: 1300, features: [domain], vertices: d.vertices },
        ])] : []),
        ...(support !== 'earlier' && support !== 'later' ? [] : [history('u',[support==='earlier'
          ? {year:1000,end:1100,features:[u.feature],vertices:u.vertices}
          : {year:1300,features:[u.feature],vertices:u.vertices}])]),
        ...(support === 'unrelated-empty' ? [history('n', [{ year: 900, features: [aggregate('n', [])], vertices: [] }])] : []),
      ],
    };
    const capturedManifests: ReturnType<typeof serialize>[] = [];
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
      state,
      (bench) => {
        const capture = async ({ manifest }: Parameters<typeof bench.api.save>[0]) => {
          capturedManifests.push(manifest);
          return { ok: true, path: '/tmp/bench.gimoza' } as const;
        };
        Object.assign(bench.api, { save: capture, saveAs: capture });
      },
    );
    const keepsUnrelated = support === 'unrelated-empty';
    if (keepsUnrelated) {
      expect(app.has('repair-dialog')).toBe(true);
      await app.click('repair-apply'); // もともと空の別の国は、通常どおり残して開く。
    }
    expect(app.has('repair-dialog')).toBe(false);
    await startEditing(app, 1100);
    const before = app.store.getState().domain;
    const beforeManifest = serialize(before);
    const directBefore = before.histories.find((h) => h.featureId === fid('d'));
    const idsAtHiddenTime = (value: DomainProject): string[] =>
      hiddenYear === null ? [] : featuresAt(value, timePointYear(hiddenYear)).map((f) => f.id);
    const previouslyVisible = idsAtHiddenTime(before);
    if (hiddenYear !== null) {
      expect(previouslyVisible).not.toContain(fid('d'));
      if (support === 'earlier-domain') expect(previouslyVisible).toEqual([fid('q')]);
      expect(directBefore?.series.entries).toHaveLength(2);
    }
    const unrelated = before.histories.find((h) => h.featureId === fid('n'));
    const preexisting = checkConsistency(before, CAL).inconsistencies;
    expect(preexisting.map((problem) => problem.featureIds)).toEqual(keepsUnrelated ? [[fid('n')]] : []);
    await app.click('tool-edit.reparent');
    await app.tap('reparent-input-layer', 4, 4);
    await app.tap('reparent-input-layer', 64, 4);
    await app.click('reparent-confirm');
    expect(app.has('reparent-options-dialog')).toBe(true);
    // B466: 試しの計算が終わったボタンを人が押す。計算中の押下は確定しない。
    await waitFor(() => expect(screen.getByTestId('reparent-options-confirm')).not.toBeDisabled());
    await app.click('reparent-options-confirm');
    await waitFor(() => expect(app.has('reparent-options-dialog')).toBe(false));
    const changed = app.store.getState().domain;
    expect(featureByIdAt(changed,timePointYear(1100),fid('t'))?.parentId).toBe(fid('q'));
    const commandFromMenu = async (menu: 'edit' | 'file', id: keyof typeof MENU_ITEM_LABELS) => {
      await app.click(`menu-${menu}`);
      const item = screen.getAllByRole('menuitem').find((e) => e.textContent?.startsWith(MENU_ITEM_LABELS[id]));
      expect(item).toBeDefined();
      act(() => { fireEvent.click(item!); });
      await app.flush();
    };
    await commandFromMenu('edit', COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(beforeManifest);
    await commandFromMenu('edit', COMMAND_ID.EditRedo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(changed));

    if (hiddenYear !== null) {
      expect.soft(idsAtHiddenTime(changed)).not.toContain(fid('d'));
      expect.soft(changed.histories.find((h) => h.featureId === fid('d'))).toEqual(directBefore);
      expect(featuresAt(changed, timePointYear(1200)).map((f) => f.id)).toContain(fid('d'));
    }
    const found = changed.histories.find((h) => h.featureId === fid('p'));
    expect.soft(found !== undefined).toBe(support !== 'none' && !keepsUnrelated);
    if (support === 'earlier' || support === 'later') {
      const year = support === 'earlier' ? 1050 : 1350;
      expect(featureByIdAt(changed, timePointYear(year), fid('u'))?.parentId).toBe(fid('p'));
    }
    if (support === 'earlier-leaf') {
      expect(featureByIdAt(changed, timePointYear(950), fid('p'))).toEqual(featureByIdAt(before, timePointYear(950), fid('p')));
    }
    if (keepsUnrelated) {
      expect(changed.histories.find((h) => h.featureId === fid('n'))).toBe(unrelated);
      expect(checkConsistency(changed, CAL).inconsistencies).toEqual(preexisting);
      return;
    }
    await commandFromMenu('file', COMMAND_ID.FileSave);
    // 既存の上書き・保存前の確認を通って、保存口が実際に受け取った記録を開き直す。
    let askedAboutRetainedCountry = false;
    for (let gate = 0; gate < 2 && capturedManifests.length === 0; gate += 1) {
      await waitFor(() => expect(
        app.has('pre-save-dialog') || app.has('overwrite-confirm') || capturedManifests.length > 0,
      ).toBe(true));
      if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
      else if (app.has('pre-save-dialog')) {
        askedAboutRetainedCountry = true;
        await app.click('pre-save-confirm');
      }
    }
    expect.soft(askedAboutRetainedCountry).toBe(hiddenYear !== null);
    await waitFor(() => expect(capturedManifests).toHaveLength(1));
    const manifest = capturedManifests[0]!;
    app.api.next = async () => ({ ...loadedResponse(changed), manifest });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    await waitFor(() => expect(app.has('repair-dialog') || app.store.getState().domain !== changed).toBe(true));
    expect.soft(app.has('repair-dialog')).toBe(hiddenYear !== null);
    if (app.has('repair-dialog')) await app.click('repair-apply'); // 既定の「そのまま残す」。
    await waitFor(() => expect(app.store.getState().domain).not.toBe(changed));
    const reopened = app.store.getState().domain;
    expect(checkConsistency(reopened, CAL).inconsistencies.map((issue) => ({
      featureIds: issue.featureIds, detail: issue.detail,
    }))).toEqual(hiddenYear === null ? [] : [{
      featureIds: [fid('p')], detail: NEVER_EXISTS_DETAIL.Aggregate,
    }]);
    expect.soft(reopened.histories.some((h) => h.featureId === fid('p'))).toBe(support !== 'none');
    if (hiddenYear !== null) {
      expect(idsAtHiddenTime(reopened)).toEqual(idsAtHiddenTime(changed));
      expect.soft(idsAtHiddenTime(reopened)).not.toContain(fid('d'));
      expect(reopened.histories.find((h) => h.featureId === fid('d'))).toEqual(directBefore);
    }
  });
});
describe('B374 audit nested effective existence', () => {
  it.each([
    ['xae', 'panel'], ['xae', 'timeline'], ['xae', 'map'], ['xae', 'command'],
    ['later-q', 'panel'], ['safe-early', 'panel'],
  ] as const)('%s %s', async (kind, route) => {
    const t = leafTile('t', 0, 0, 8, 8, 'p');
    const j = leafTile('j', 20, 0, 8, 8, 'q');
    const w = leafTile('w', 60, 0, 8, 8);
    const p = (children: readonly string[]) => ({ ...aggregate('p', children), parentId: fid('q') });
    const q = (children: readonly string[]) => withName(aggregate('q', children), '国 Q');
    const fixture: DomainProject = {...buildEmptyProject(), histories:[
      history('p',[
        { year: 1000, features: [], vertices: [] },
        { year: 1100, features: [p(['t'])], vertices: [] },
        { year: 1200, ...(kind === 'later-q' ? {end:1300} : {}), features: [p([])], vertices: [] },
      ]),
      history('q',[
        ...(kind === 'safe-early' ? [{ year: 900, end: 1100, features: [q(['j'])], vertices: [] }] : []),
        { year: 1100, features: [q(['p'])], vertices: [] },
        ...(kind === 'later-q' ? [{ year: 1300, features: [q(['j'])], vertices: [] }] : []),
      ]),
      history('t',[{year:1100,end:1200,features:[t.feature],vertices:t.vertices}]),
      ...(kind === 'xae' ? [] : [history('j',[{year:kind==='later-q'?1300:900,...(kind==='safe-early'?{end:1100}:{}),features:[j.feature],vertices:j.vertices}])]),
      history('w',[{year:900,features:[w.feature],vertices:w.vertices}]),
    ]};
    const saved: ReturnType<typeof serialize>[] = [];
    const app = await mountApp(() => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>, fixture, ({api}) => {
      const capture = async ({manifest}: Parameters<typeof api.save>[0]) => {
        saved.push(manifest);
        return {ok:true,path:'/tmp/bench.gimoza'} as const;
      };
      Object.assign(api,{save:capture,saveAs:capture});
    });
    expect(app.has('repair-dialog')).toBe(false);
    await startEditing(app, route === 'timeline' ? 1150 : 1100, 'p');
    const before = app.store.getState().domain;
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    const exists = (root: DomainProject, id:string, year:number) => Boolean(featureByIdAt(root,timePointYear(year),fid(id)));
    expect([exists(before,'q',1100),exists(before,'q',1200),exists(before,'q',1300)]).toEqual([true,false,kind==='later-q']);
    if (route === 'command') {
      const entry = before.histories.find(h=>h.featureId===fid('p'))!.series.entries[1]!;
      const intent = buildEndHereIntent(fid('p'),entry.anchor.id,entry.start);
      const preview=previewAnchorIntervalForRoot(before,intent);
      const built=createAnchorIntervalCommandForRoot(before,intent);
      expect.soft(preview).toMatchObject({ok:false,reason:{code:'endHereNoSurvivingPeriod'}});
      expect.soft(built).toMatchObject({ok:false,reason:{code:'endHereNoSurvivingPeriod'}});
      expect(app.store.getState().domain).toBe(before);
      return;
    }
    let item: HTMLButtonElement;
    if (route === 'timeline') {
      const {readRailObservation}=await import('./e2e/rail-observation');
      const marks = readRailObservation()?.getAnchorMarkPositions();
      const lane=screen.getByTestId('anchor-lane');
      act(()=>{fireEvent.contextMenu(lane,{clientX:lane.getBoundingClientRect().left+marks![1]!});});
      await app.flush();
      item=document.querySelector<HTMLButtonElement>('[data-rail-item="endAtAnchor"]')!;
    } else if (route === 'map') {
      act(()=>app.store.getState().setFilterDepthThreshold(1));
      await app.flush();
      await app.rightClick('map-input-layer',4,4);
      item=screen.getAllByTestId<HTMLButtonElement>('context-menu-item').find(entry=>entry.textContent===CONTEXT_MENU_ITEM_MESSAGES.endHere)!;
      expect(app.store.getState().activeFeature).toBe(fid('p'));
    } else {
      item=screen.getByTestId<HTMLButtonElement>('end-here');
    }
    expect(item).toBeDefined();
    const disabled = item.disabled || item.getAttribute('aria-disabled') === 'true';
    expect(disabled).toBe(kind === 'xae');
    act(()=>{fireEvent.click(item);});
    await app.flush();
    if (disabled) {
      expect(app.has('end-here-impact')).toBe(false);
      expect(app.store.getState().domain).toBe(before);
      return;
    }
    expect(app.has('end-here-impact')).toBe(true);
    if (kind==='later-q') {
      const text=app.text('end-here-impact-cascaded');
      expect.soft(text).toContain(PROPERTY_STRINGS.endHereImpactCascadedReturns('国 Q','1300年'));
      expect.soft(text).not.toContain(PROPERTY_STRINGS.endHereImpactCascadedReturns('国 Q','1200年'));
    }
    await app.click('end-here-impact-confirm');
    const after=app.store.getState().domain;
    expect(after).not.toBe(before);
    expect([exists(after,'q',1050),exists(after,'q',1100),exists(after,'q',1200),exists(after,'q',1300)]).toEqual([kind==='safe-early',false,false,kind==='later-q']);
    if (kind==='later-q') {
      expect.soft(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDoneCascadedReturns('国 Q','1300年'));
    }
    const problems=checkConsistency(after,CAL).inconsistencies;
    expect(problems).toEqual([]);
    const command=async(menu:'edit'|'file', id:keyof typeof MENU_ITEM_LABELS)=>{
      await app.click(`menu-${menu}`);
      const button=screen.getAllByRole('menuitem').find(e=>e.textContent?.startsWith(MENU_ITEM_LABELS[id]));
      expect(button).toBeDefined();
      act(()=>{fireEvent.click(button!);});
      await app.flush();
    };
    await command('edit',COMMAND_ID.EditUndo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    await command('edit',COMMAND_ID.EditRedo);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
    await command('file',COMMAND_ID.FileSave);
    await waitFor(()=>expect(app.has('pre-save-confirm') || app.has('overwrite-confirm') || saved.length===1).toBe(true));
    expect(app.has('pre-save-confirm')).toBe(false);
    if(app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    await waitFor(()=>expect(saved).toEqual([serialize(after)]));
    app.api.next=async()=>({...loadedResponse(after),manifest:saved[0]!});
    await app.key('o',{ctrlKey:true,code:'KeyO'});
    expect(app.has('repair-dialog')).toBe(false);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
  });
});


describe('B322: 競合解決後の存続期間の編集', () => {
  it.each(['broken', 'alternate', 'valid', 'legacy'] as const)('%s', async (mode) => {
    const q = leafOf('q', ['q0', 'q1', 'q2', 'q3', 'qm']);
    const a = leafOf('a', ['a0', 'a1', 'a2', 'a3']);
    const w = leafOf('w', ['w0', 'w1', 'w2', 'w3', 'w4']);
    const fixture = { ...buildEmptyProject(), histories: [
      history('q', [
        { year: 2500, features: [q], vertices: verts([
          ['q0', 20, 0], ['q1', 40, 0], ['q2', 40, 20], ['q3', 20, 20], ['qm', 20, 10],
        ]) },
        { year: 3000, features: [q], vertices: verts([
          ['q0', 20, (mode === 'broken' || mode === 'alternate') ? 19 : 0], ['q1', 40, 0], ['q2', 40, 20],
          ['q3', 20, 20], ['qm', 20, (mode === 'broken' || mode === 'alternate') ? 19.5 : 19],
        ]) },
      ]),
      history('a', [{ year: 1000, end: 2400, features: [a], vertices: verts([
        ['a0', 0, 0], ['a1', 25, 0], ['a2', 25, 18], ['a3', 0, 18],
      ]) }]),
      ...(mode !== 'legacy' ? [] : [history('w', [{ year: 1000, features: [w], vertices: verts([
        ['w0', 58, 0], ['w1', 65, 0], ['w2', 65, 12], ['w3', 65, 9], ['w4', 58, 9],
      ]) }])]),
    ] };
    const saved: ReturnType<typeof serialize>[] = [];
    const app = await mountApp(
      () => captured.stores.at(-1) as StoreApi<SessionStore<DomainProject>>,
      fixture,
      ({ api }) => {
        const capture: typeof api.save = async ({ manifest }) => {
          saved.push(manifest);
          return { ok: true, path: '/tmp/bench.gimoza' };
        };
        Object.assign(api, { save: capture, saveAs: capture });
      },
    );
    expect(app.has('repair-dialog')).toBe(false);
    await startEditing(app, 1100, 'a');
    const before = app.store.getState().domain;
    expect(checkConsistency(before, CAL).inconsistencies).toEqual([]);
    const beforeBreaks = ringShapeViolationsIntroduced(buildEmptyProject(), before);
    expect(beforeBreaks.map(({ featureId }) => featureId)).toEqual(mode === 'legacy' ? [fid('w')] : []);
    const undoTitle = screen.getByTestId('statusbar-undo').getAttribute('title');
    const id = String(before.histories.find((entry) => entry.featureId === fid('a'))!.series.entries[0]!.anchor.id);
    await app.click(`anchor-interval-summary-${id}`);
    await app.click(`anchor-interval-end-${id}-clear`);
    expect(app.has('conflict-dialog')).toBe(true);
    const priority = document.querySelector(`[data-testid^="policy-"][data-testid$="-${mode === 'alternate' ? 'a' : 'q'}"]`);
    expect(priority).not.toBeNull();
    act(() => { fireEvent.click(priority!); });
    await app.flush();
    await app.click('conflict-apply');
    if (mode === 'broken') {
      expect(app.text('conflict-rejection')).toContain('輪郭が自分自身と交わる');
      expect(app.text('conflict-rejection')).toContain('「aの名」の3000年の形');
      expect(app.text('conflict-rejection')).not.toContain('動かした形');
      expect(app.store.getState().domain).toBe(before);
      expect(screen.getByTestId('statusbar-undo').getAttribute('title')).toBe(undoTitle);
      expect(saved).toEqual([]);
      await app.click('conflict-cancel');
    }
    expect(app.has('conflict-dialog')).toBe(false);
    const after = app.store.getState().domain;
    if (mode === 'broken') expect(after).toBe(before);
    else expect(after).not.toBe(before);
    expect(ringShapeViolationsIntroduced(before, after)).toEqual([]);
    expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
    const menu = async (name: 'edit' | 'file', command: keyof typeof MENU_ITEM_LABELS) => {
      await app.click(`menu-${name}`);
      const item = screen.getAllByRole('menuitem').find((entry) => entry.textContent?.startsWith(MENU_ITEM_LABELS[command]));
      expect(item).toBeDefined();
      act(() => { fireEvent.click(item!); });
      await app.flush();
    };
    if (mode !== 'broken') {
      await menu('edit', COMMAND_ID.EditUndo);
      expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
      await menu('edit', COMMAND_ID.EditRedo);
      expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
    }
    await menu('file', mode === 'broken' ? COMMAND_ID.FileSaveAs : COMMAND_ID.FileSave);
    if (app.has('overwrite-confirm')) await app.click('overwrite-confirm');
    expect(app.has('pre-save-confirm')).toBe(false);
    expect(saved).toEqual([serialize(after)]);
    app.api.next = async () => ({ ...loadedResponse(after), manifest: saved[0]! });
    await app.key('o', { ctrlKey: true, code: 'KeyO' });
    expect(app.has('repair-dialog')).toBe(false);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
  });
});


describe('B407: 読むだけのときの元に戻す枠', () => {
  it('鍵を閉じると理由を出し、元に戻す・やり直すの履歴は開け直すまで動かさない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    const before = app.store.getState().domain;
    await app.key('k', { ctrlKey: true });
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    const unlocked = app.text('statusbar-undo');
    expect(unlocked).toContain(STATUS_STRINGS.undoAvailablePrefix);

    const checkMenu = async (command: keyof typeof MENU_ITEM_LABELS, disabled: boolean) => {
      await app.click('menu-edit');
      const item = screen.getAllByRole('menuitem').find(e => e.textContent?.startsWith(MENU_ITEM_LABELS[command]));
      expect(item).toHaveAttribute('aria-disabled', String(disabled));
      await app.key('Escape');
    };
    await app.click('mode-view');
    expect.soft(app.text('statusbar-undo')).toBe(STATUS_STRINGS.undoLocked);
    expect.soft(screen.getByTestId('statusbar-undo')).toHaveAttribute('title', STATUS_STRINGS.undoLocked);
    await checkMenu(COMMAND_ID.EditUndo, true);
    await app.key('z', { ctrlKey: true });
    expect(app.store.getState().domain).toBe(after);
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.historyViewOnly);

    await app.click('mode-view');
    expect(app.text('statusbar-undo')).toBe(unlocked);
    await checkMenu(COMMAND_ID.EditUndo, false);
    await app.key('z', { ctrlKey: true });
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    expect(app.text('statusbar-undo')).toBe(STATUS_STRINGS.undoUnavailable);

    await app.click('mode-view');
    expect.soft(app.text('statusbar-undo')).toBe(STATUS_STRINGS.undoLocked);
    await checkMenu(COMMAND_ID.EditRedo, true);
    await app.key('y', { ctrlKey: true });
    expect(app.text('statusbar-result')).toContain(STATUS_STRINGS.historyViewOnly);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));

    await app.click('mode-view');
    await checkMenu(COMMAND_ID.EditRedo, false);
    await app.key('y', { ctrlKey: true });
    expect(serialize(app.store.getState().domain)).toEqual(serialize(after));
    expect(app.text('statusbar-undo')).toBe(unlocked);
  });
});

describe('B407: 読むだけで消した測量の線', () => {
  it('Ctrl+Z では地図を変えず、横の戻すボタンだけを案内する', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    const before = app.store.getState().domain;
    await app.key('k', { ctrlKey: true });
    const after = app.store.getState().domain;
    expect(after).not.toBe(before);
    await app.click('mode-view');
    await app.click('survey-toggle');
    await app.tap('survey-input-layer', 43, 38);
    await app.tap('survey-input-layer', 47, 38);
    expect(app.text('survey-line-count')).toBe('1');
    const remove = async () => {
      await app.rightClick('survey-input-layer', 45, 38);
      const item = screen.getByTestId('context-menu').querySelector('[data-survey-line-id]');
      expect(item).not.toBeNull();
      act(() => { fireEvent.click(item!); });
      await app.flush();
      expect(app.text('survey-line-count')).toBe('0');
      expect(app.text('statusbar-result-action')).toBe(SURVEY_STRINGS.restoreLineAction);
    };
    await remove();
    const undo = () => app.key('z', { ctrlKey: true });
    const result = () => screen.getByTestId('statusbar-result').querySelector('.statusbar__result-text')?.textContent;
    const lock = () => app.click('mode-view');
    await undo();
    expect(result()).toBe(SURVEY_STRINGS.restoreLineViewOnly);
    await undo();
    expect(result()).toBe(SURVEY_STRINGS.restoreLineViewOnly);
    expect(app.text('statusbar-undo')).toBe(STATUS_STRINGS.undoLocked);
    expect(app.text('survey-line-count')).toBe('0');
    expect(app.store.getState().domain).toBe(after);
    for (const [key, shiftKey] of [['y', false], ['z', true]] as const) {
      await app.key(key, { ctrlKey: true, shiftKey });
      // やり直せる物は無い（取り消し前）ので鍵の案内はせず、［戻す］は残す。
      expect(result()).toContain(STATUS_STRINGS.redoNothing);
      expect(result()).not.toContain(STATUS_STRINGS.historyViewOnly);
      expect(app.has('statusbar-result-action')).toBe(true);
    }
    await undo();
    await app.click('statusbar-result-action');
    expect(result()).toContain(SURVEY_STRINGS.lineRestored);
    expect(app.text('survey-line-count')).toBe('1');
    expect(app.store.getState().domain).toBe(after);
    expect(app.has('statusbar-result-action')).toBe(false);
    await undo();
    expect(result()).toContain(STATUS_STRINGS.historyViewOnly);

    // やり直せる物があり、測量の線の［戻す］も見えている間の Ctrl+Y は、
    // やり直しと線の復旧を分けて言う（［戻す］と取り違えない）。
    await lock();
    await undo();
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    await lock();
    await remove();
    await app.key('y', { ctrlKey: true });
    expect(result()).toBe(STATUS_STRINGS.redoViewOnlyWithSurveyRestore);
    expect(app.has('statusbar-result-action')).toBe(true);
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));
    await app.click('statusbar-result-action');
    expect(app.text('survey-line-count')).toBe('1');

    await remove();
    await app.key('k', { ctrlKey: true });
    expect(app.has('statusbar-result-action')).toBe(false);
    expect(app.store.getState().survey.removed).not.toBeNull();
    await undo();
    expect(result()).toBe(SURVEY_STRINGS.restoreLineHiddenViewOnly);
    await app.click('statusbar-result-dismiss');
    expect(app.store.getState().survey.removed).not.toBeNull();
    await undo();
    expect(result()).toBe(SURVEY_STRINGS.restoreLineHiddenViewOnly);
    expect(app.has('statusbar-result-action')).toBe(false);
    await lock();
    expect(result()).toBe(SURVEY_STRINGS.restoreLineHiddenViewOnly);
    expect(app.store.getState().survey.removed).toBeNull();
    expect(app.text('survey-line-count')).toBe('0');
    await undo();
    expect(app.text('survey-line-count')).toBe('0');
    expect(serialize(app.store.getState().domain)).toEqual(serialize(before));

    // 今度は案内とボタンが表示されたまま鍵を開ける。
    await lock();
    await app.tap('survey-input-layer', 43, 38);
    await app.tap('survey-input-layer', 47, 38);
    await remove();
    await undo();
    expect(result()).toBe(SURVEY_STRINGS.restoreLineViewOnly);
    await lock();
    expect(app.store.getState().survey.removed).toBeNull();
    expect(app.has('statusbar-result-action')).toBe(false);
    expect(result()).toBe(SURVEY_STRINGS.restoreLineUnavailable);
    expect(app.text('survey-line-count')).toBe('0');

    // ［戻す］が見えている間に別の打鍵が読むだけで止まっても、鍵を開ければ断りの文は残らない。
    await lock();
    await app.tap('survey-input-layer', 43, 38);
    await app.tap('survey-input-layer', 47, 38);
    await remove();
    await app.key('Delete');
    expect(result()).toBe(STATUS_STRINGS.viewOnlyRefusal);
    expect(app.has('statusbar-result-action')).toBe(true);
    await lock();
    expect(result()).not.toBe(STATUS_STRINGS.viewOnlyRefusal);
    expect(app.has('statusbar-result-action')).toBe(false);
    expect(app.store.getState().survey.removed).toBeNull();
  });
});

describe('B413: 輪郭の道具を持ったまま切り替える', () => {
  it.each(['delete', 'different-tool'] as const)('%s', async (entry) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    await app.tap('ring-edit-input-layer', 45, 35);
    for (const [lon, lat] of [[42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    const before = app.store.getState().domain;
    const button = entry === 'delete' ? 'ring-edit-submode' : 'tool-edit.knife';
    await app.click(button);
    expect.soft(app.text('ring-edit-draft-discard-confirm')).toContain(
      entry === 'delete'
        ? 'この操作を行うには、描きかけを捨てる必要があります。捨てますか？'
        : DRAFT_DISCARD_STRINGS.message(3, 'tool'),
    );
    await app.click('ring-edit-draft-discard-no');
    expect(app.text('ring-edit-submode')).toBe(RING_EDIT_STRINGS.switchToDelete);
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    expect(app.store.getState().activeTool).toBe(TOOL_ID.EditRing);
    expect(app.store.getState().domain).toBe(before);
    await app.click(button);
    await app.click('ring-edit-draft-discard-yes');
    expect(app.store.getState().activeTool).toBe(entry === 'delete' ? TOOL_ID.EditRing : TOOL_ID.EditKnife);
    if (entry === 'delete') expect(app.text('ring-edit-submode')).toBe(RING_EDIT_STRINGS.switchToAdd);
    expect(app.store.getState().domain).toBe(before);
  });
});

describe('B413: 道具の持ち替えで捨てた点を知らせる', () => {
  it.each([
    ['edit.ring', 'ring-edit', 1],
    ['edit.ring', 'ring-edit', 2],
    ['edit.knife', 'knife', 1],
    ['edit.drill', 'drill', 2],
    ['add.area', 'add', 2],
    ['edit.ring', 'ring-edit', 0],
    ['edit.ring', 'ring-edit', 3],
  ] as const)('%s %s %d 点', async (tool, layer, count) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click(`tool-${tool}`);
    if (layer !== 'add') await app.tap(`${layer}-input-layer`, 45, 35);
    const points = layer === 'knife' ? [[44, 41]] : layer === 'add' ? [[76, -4], [70, 10]] : [[42, 32], [44, 32], [44, 34]];
    for (const [x, y] of points.slice(0, count)) await app.tap(`${layer}-input-layer`, x!, y!);
    const before = app.store.getState().domain;
    const notices = vi.spyOn(StatusMessageStore.prototype, 'notice');
    await app.click('tool-edit.select');
    expect(app.has(`${layer}-draft-discard-confirm`)).toBe(count === 3);
    if (count === 3) await app.click(`${layer}-draft-discard-yes`);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().activeTool).toBe(TOOL_ID.EditSelect);
    const discarded = DRAFT_DISCARD_STRINGS.discarded(count);
    expect(notices.mock.calls.filter(([text]) => text === discarded)).toHaveLength(count > 0 ? 1 : 0);
    if (count > 0) {
      expect(app.text('statusbar-result')).toBe(DRAFT_DISCARD_STRINGS.discarded(count) + '×');
    } else {
      expect(app.text('statusbar-result')).not.toContain('捨てました');
    }
  });
});

it('B413: 同じ道具を構え直すために一度外すときは、持ち替えの知らせを出さない', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-edit.ring');
  await app.tap('ring-edit-input-layer', 45, 35);
  await app.tap('ring-edit-input-layer', 42, 32);
  expect(app.text('ring-edit-vertex-count')).toBe('1');
  const before = app.store.getState().domain;
  const result = app.text('statusbar-result');
  act(() => app.store.getState().setActiveTool(null));
  await app.flush();
  act(() => app.store.getState().setActiveTool(TOOL_ID.EditRing));
  await app.flush();
  expect(app.text('statusbar-result')).toBe(result);
  expect(app.store.getState().domain).toBe(before);
});

it('B418: 同じ道具を外すときも、確定できる下書きは承認後に一度だけ知らせる', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  const button = 'tool-edit.ring';
  await app.click(button);
  await app.tap('ring-edit-input-layer', 45, 35);
  for (const [x, y] of [[42, 32], [44, 32], [44, 34]] as const) {
    await app.tap('ring-edit-input-layer', x, y);
  }
  expect(app.text('ring-edit-vertex-count')).toBe('3');
  const before = app.store.getState().domain;
  const notices = vi.spyOn(StatusMessageStore.prototype, 'notice');
  const discarded = () => notices.mock.calls.filter(([text]) => text === DRAFT_DISCARD_STRINGS.discarded(3));
  await app.click(button);
  expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
  expect(discarded()).toHaveLength(0);
  await app.click('ring-edit-draft-discard-no');
  expect(app.text('ring-edit-vertex-count')).toBe('3');
  expect(app.store.getState().activeTool).toBe(TOOL_ID.EditRing);
  expect(discarded()).toHaveLength(0);
  await app.click(button);
  await app.click('ring-edit-draft-discard-yes');
  expect(app.store.getState().activeTool).toBeNull();
  expect(app.store.getState().domain).toBe(before);
  expect(discarded()).toHaveLength(1);
});

it('B418: 追加の道具を内部で構え直すときは、ツールバーで外したとは言わない', async () => {
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await app.click('tool-add.area');
  await app.tap('add-input-layer', 76, -4);
  expect(app.text('add-vertex-count')).toBe('1');
  const before = app.store.getState().domain;
  const result = app.text('statusbar-result');
  act(() => app.store.getState().setActiveTool(null));
  await app.flush();
  act(() => app.store.getState().setActiveTool(TOOL_ID.AddArea));
  await app.flush();
  expect(app.text('statusbar-result')).toBe(result);
  expect(app.store.getState().domain).toBe(before);
});

it.each(['exact', 'pinned', 'unpinned', 'non-color', 'clean', 'stale'] as const)(
  'B400: 設定の配色で素性の入力が消えるときだけ、記録より前に聞く (%s)', async (mode) => {
    const { PROJECT_FIELD_STRINGS } = await import('./settings/strings');
    const app = await mount(quietWorld());
    const at = mode === 'pinned' || mode === 'unpinned' ? 1150 : 1100;
    await startEditing(app, at, 'g');
    if (mode === 'pinned') {
      await app.click('anchor-section-summary');
      await app.click('anchor-row-anchor-g-0');
      act(() => app.store.getState().setCurrentTime(timePointYear(at), TIME_CHANGE_SOURCE.Slider));
      await app.flush();
      expect(screen.getByTestId('anchor-row-anchor-g-0')).toHaveAttribute('aria-selected', 'true');
    }
    if (mode !== 'clean') await draftName(app);
    const before = app.store.getState().domain;
    await app.click('menu-tools');
    const settings = screen.getByTestId('menu-items-tools').querySelector('[data-command="tools.settings"]');
    expect(settings).not.toBeNull();
    act(() => { fireEvent.click(settings!); });
    await app.flush();
    await app.click('settings-tab-project');
    if (mode === 'non-color') {
      act(() => { fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.projectName),
        { target: { value: '設定の名' } }); });
    } else await app.click('settings-palette-add');
    const nameInput = () => screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
    if (mode !== 'clean') expect(nameInput()).toHaveValue('編集中');

    await app.click('settings-save');
    const protectedSave = mode === 'exact' || mode === 'pinned' || mode === 'stale';
    expect(app.has('settings-property-consent')).toBe(protectedSave);
    if (protectedSave) {
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('app-can-undo')).toBe('0');
      expect(nameInput()).toHaveValue('編集中');
      expect(app.has('settings-dialog')).toBe(true);
      if (mode === 'exact') {
        const keep = screen.getByTestId('settings-property-keep');
        expect(keep).toHaveFocus();
        fireEvent.keyDown(keep, { key: 'Tab', shiftKey: true });
        const cancel = screen.getByTestId('settings-cancel');
        expect(cancel).toHaveFocus();
        fireEvent.keyDown(cancel, { key: 'Tab' });
        expect(keep).toHaveFocus();
        fireEvent.keyDown(keep, { key: 'Escape' });
        await app.flush();
        expect(screen.getByTestId('settings-save')).toHaveFocus();
      } else await app.click('settings-property-keep');
      expect(app.has('settings-dialog')).toBe(true);
      expect(app.has('settings-palette-remove-0')).toBe(true);
      expect(app.store.getState().domain).toBe(before);
      expect(nameInput()).toHaveValue('編集中');
      await app.click('settings-save');
      if (mode === 'stale') {
        act(() => { fireEvent.change(nameInput(), { target: { value: '返事の前に変えた名' } }); });
        await app.flush();
      }
      await app.click('settings-property-discard');
      if (mode === 'stale') {
        expect(app.has('settings-dialog')).toBe(true);
        expect(app.store.getState().domain).toBe(before);
        expect(app.text('app-can-undo')).toBe('0');
        expect(nameInput()).toHaveValue('返事の前に変えた名');
        expect(app.text('settings-property-consent-notice')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
        return;
      }
    }

    const after = app.store.getState().domain;
    expect(app.has('settings-dialog')).toBe(false);
    expect(app.text('app-can-undo')).toBe('1');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(featureByIdAt(after, timePointYear(at), fid('g'))?.color.fillColor).toBe(mode === 'non-color' ? '#102030' : '#000000');
    expect(nameInput()).toHaveValue(mode === 'non-color' || mode === 'unpinned' ? '編集中' : 'ジー');
    expect(app.has('draft-discard-confirm')).toBe(mode === 'unpinned');
    if (mode === 'pinned') {
      const anchors = after.histories.find((h) => h.featureId === fid('g'))?.series.entries;
      expect(anchors?.map((entry) => entry.anchor.id)).toEqual(['anchor-g-0', 'anchor:g@1150']);
      expect(screen.getByTestId('anchor-row-anchor-g-0')).toHaveAttribute('aria-selected', 'true');
    }
    if (protectedSave) {
      await app.key('z', { ctrlKey: true, code: 'KeyZ' });
      expect(app.store.getState().domain).toEqual(before);
      expect(app.text('app-can-undo')).toBe('0');
    }
  },
);

it('B400: 錨の無い年でも右の欄の確認を開いたままの配色保存は断り、捨てるは1回で通る', async () => {
  const { SETTINGS_STRINGS } = await import('./settings/strings');
  const app = await mount(quietWorld());
  // ジーの錨は1100年だけ。1150年は錨の無い年。
  await startEditing(app, 1150, 'g');
  await draftName(app);
  const before = app.store.getState().domain;
  await app.click('feature-list-item-c');
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(app.store.getState().activeFeature).toBe(fid('g'));

  await app.click('menu-tools');
  const settings = screen.getByTestId('menu-items-tools').querySelector('[data-command="tools.settings"]');
  expect(settings).not.toBeNull();
  act(() => { fireEvent.click(settings!); });
  await app.flush();
  await app.click('settings-tab-project');
  await app.click('settings-palette-add');
  await app.click('settings-save');
  // 確認が開いている間は配色を保存しない（錨のある年と同じ）。保存が通ると
  // 1150年に新しい錨ができ、確認の照合が古くなって［捨てる］が1回断られる。
  expect(app.has('settings-dialog')).toBe(true);
  expect(app.text('settings-property-consent-notice'))
    .toContain(SETTINGS_STRINGS.finishPropertyConfirmationBeforePaletteSave);
  expect(app.store.getState().domain).toBe(before);
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');

  await app.click('settings-cancel');
  await app.click('draft-discard-drop');
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(app.store.getState().activeFeature).toBe(fid('c'));
});

it.each(['widen', 'discard'] as const)('B417: 設定で打ちかけの時点が範囲から外れる: %s', async (resolution) => {
  const { PROJECT_FIELD_STRINGS } = await import('./settings/strings');
  const app = await mount(quietWorld());
  await startEditing(app, 1150, 'g');
  await draftName(app);
  const setMax = async (year: number): Promise<void> => {
    await app.click('menu-tools');
    const command = screen.getByTestId('menu-items-tools').querySelector('[data-command="tools.settings"]');
    expect(command).not.toBeNull();
    act(() => { fireEvent.click(command!); });
    await app.flush();
    await app.click('settings-tab-project');
    act(() => { fireEvent.change(screen.getByLabelText(PROJECT_FIELD_STRINGS.timelineMaxYear),
      { target: { value: String(year) } }); });
    await app.click('settings-save');
  };

  const boundary = 1100;
  await setMax(boundary);
  const afterClamp = app.store.getState().domain;
  expect(app.store.getState().currentTime).toEqual(timePointYear(boundary));
  expect(app.has('draft-discard-confirm')).toBe(true);
  expect(screen.getByTestId('draft-discard-keep')).toBeDisabled();
  expect(app.text('draft-discard-keep-reason')).toBe(PROPERTY_STRINGS.draftDiscardKeepOutsideTimeline);
  if (resolution === 'widen') {
    await setMax(1150);
    expect(screen.getByTestId('draft-discard-keep')).toBeEnabled();
    expect(app.has('draft-discard-keep-reason')).toBe(false);
    await app.click('draft-discard-keep');
    expect(app.store.getState().currentTime).toEqual(timePointYear(1150));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  } else {
    await app.click('draft-discard-drop');
    expect(app.store.getState().currentTime).toEqual(timePointYear(boundary));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).not.toHaveValue('編集中');
  }
  expect(app.has('draft-discard-confirm')).toBe(false);
  expect(app.store.getState().domain.histories).toBe(afterClamp.histories);
});

it('B355(5): 下位領域のない錨ではなく、地物が地図に戻る年を知らせる', async () => {
  const a = leafTile('a', 0, 0, 8, 8, 'n');
  const d = leafTile('d', 20, 0, 8, 8, 'n');
  const f = leafTile('f', 40, 0, 8, 8, 'n');
  const app = await mount({ ...buildEmptyProject(), histories: [
    history('n', [
      { year: 800, end: 1000, features: [aggregate('n', ['a'])], vertices: [] },
      { year: 1500, features: [aggregate('n', ['d'])], vertices: [] },
      { year: 2000, features: [aggregate('n', ['d', 'f'])], vertices: [] },
    ]),
    history('a', [{ year: 800, end: 1000, features: [a.feature], vertices: a.vertices }]),
    history('d', [
      { year: 1000, features: [], vertices: [] },
      { year: 1500, features: [d.feature], vertices: d.vertices },
    ]),
    history('f', [{ year: 2000, features: [f.feature], vertices: f.vertices }]),
  ] });
  expect(app.has('repair-dialog')).toBe(false);
  await startEditing(app, 1550, 'd');
  await app.click('anchor-section-summary');
  await app.click('anchor-interval-summary-anchor-d-1');
  fireEvent.change(screen.getByTestId('anchor-interval-start-anchor-d-1-year'), { target: { value: '2500' } });
  await app.click('anchor-interval-start-anchor-d-1-confirm');
  expect(featureByIdAt(app.store.getState().domain, timePointYear(1500), fid('n'))).toBeUndefined();
  await app.moveTo(900);
  act(() => app.store.getState().setActiveFeature(fid('n')));
  await app.flush();
  const before = app.store.getState().domain;
  await app.click('end-here');
  expect(app.text('end-here-impact')).toContain(PROPERTY_STRINGS.endHereImpactReappears('2000年'));
  await app.click('end-here-impact-cancel');
  expect(app.store.getState().domain).toBe(before);
  await app.click('end-here');
  await app.click('end-here-impact-confirm');
  const after = app.store.getState().domain;
  expect(featureByIdAt(after, timePointYear(900), fid('n'))).toBeUndefined();
  expect(featureByIdAt(after, timePointYear(1999), fid('n'))).toBeUndefined();
  expect(featureByIdAt(after, timePointYear(2000), fid('n'))).toBeDefined();
  expect(checkConsistency(after, CAL).inconsistencies).toEqual([]);
});

describe('B423: 全年削除の確認中は作図と素性の入力を残す', () => {
  it.each(['bulk-first', 'delete-first'] as const)('素性の確認が競合したら理由を出して先の確認だけ残す (%s)', async (order) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    await draftName(app);
    await app.click('ledger-mark-g');
    await app.click('ledger-mark-c');
    const beginBulk = async () => {
      act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
      await app.flush();
      const bulk = screen.getAllByTestId('context-menu-item').find((e) => e.textContent?.includes('まとめて種別を付ける'))!;
      act(() => { fireEvent.click(bulk); });
      await app.flush();
      act(() => { fireEvent.change(screen.getByTestId('bulk-kind-input'), { target: { value: '州' } }); });
      await app.click('bulk-kind-confirm');
      await waitFor(() => expect(app.has('bulk-kind-dialog')).toBe(false));
    };
    const beginDelete = async () => {
      await app.click('menu-edit');
      const remove = screen.getAllByRole('menuitem').find((e) => e.getAttribute('data-command') === COMMAND_ID.EditDelete);
      expect(remove).toBeDefined();
      act(() => { fireEvent.click(remove!); });
      await app.flush();
      await app.click('delete-impact-confirm');
      expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
      await app.click('ring-edit-draft-discard-yes');
    };
    const before = app.store.getState();
    const undoBefore = app.text('app-can-undo');
    if (order === 'delete-first') {
      await beginDelete();
      expect(app.has('draft-discard-confirm')).toBe(true);
      act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
      await app.flush();
      expect(app.has('context-menu')).toBe(false);
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(app.store.getState().domain).toBe(before.domain);
      expect(app.text('ring-edit-vertex-count')).toBe('3');
      await app.click('draft-discard-keep');
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
      return;
    }
    await beginBulk();
    expect(app.has('draft-discard-confirm')).toBe(true);
    await beginDelete();

    expect(app.has('ring-edit-draft-discard-confirm')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.store.getState().ledger.marked).toBe(before.ledger.marked);
    expect(app.store.getState().undoRedoNonce).toBe(before.undoRedoNonce);
    expect(app.text('app-can-undo')).toBe(undoBefore);
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    // B423: 先の確認が開いていることが理由で、「状況が変わった」とは言わない。
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
    // 先の種別変更だけを続けても、断った削除をひそかに再開しない。
    await app.click('draft-discard-drop');
    const after = app.store.getState();
    expect(after.domain).not.toBe(before.domain);
    const feature = featureByIdAt(after.domain, after.currentTime, fid('g'));
    expect(feature?.kindLabel).toBe('州');
    expect(app.text('ring-edit-vertex-count')).toBe('3');
  });

  it.each(['changed-draft', 'tool-only', 'unrelated'] as const)('%s', async (mode) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    if (mode === 'changed-draft') await draftName(app);
    const before = app.store.getState().domain;
    const target = mode === 'unrelated' ? 'c' : 'g';
    act(() => { fireEvent.contextMenu(screen.getByTestId(`ledger-row-${target}`)); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.delete)!;
    act(() => { fireEvent.click(item); });
    await app.flush();
    await app.click('delete-impact-confirm');
    if (mode === 'unrelated') {
      expect(app.has('ring-edit-draft-discard-confirm')).toBe(false);
      expect(app.text('ring-edit-vertex-count')).toBe('3');
      expect(featureByIdAt(app.store.getState().domain, timePointYear(1150), fid('c'))).toBeUndefined();
      return;
    }
    expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
    await app.click('ring-edit-draft-discard-yes');
    if (mode === 'changed-draft') {
      expect(app.has('draft-discard-confirm')).toBe(true);
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('ring-edit-vertex-count')).toBe('3');
      const input = screen.getByLabelText(PROPERTY_STRINGS.nameLabel);
      // 保留した確認に答える前に、同じ地物の素性を別の入力で差し替える。
      act(() => { fireEvent.change(input, { target: { value: '新しい入力' } }); });
      await app.flush();
      await app.click('draft-discard-drop');
      expect(app.store.getState().domain).toBe(before);
      expect(app.text('ring-edit-vertex-count')).toBe('3');
      expect(input).toHaveValue('新しい入力');
      return;
    }
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(1150), fid('g'))).toBeUndefined();
  });

  // B423 の残り: 確認を待つ間に描きかけを自分で捨てただけなら、削除は進む。
  // 別の描きかけに替わっていたら、今までどおり断って全部残す。
  async function ringDrawingOnG(withDraft: boolean): Promise<AppBench> {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    expect(app.text('ring-edit-vertex-count')).toBe('3');
    if (withDraft) await draftName(app);
    return app;
  }

  async function beginDeleteG(app: AppBench): Promise<void> {
    act(() => { fireEvent.contextMenu(screen.getByTestId('ledger-row-g')); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item')
      .find((e) => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.delete)!;
    act(() => { fireEvent.click(item); });
    await app.flush();
  }

  it.each(['cancel', 'tool-switch', 'redrawn'] as const)(
    '素性の確認の間に描きかけを%sしたら、捨てた場合だけ削除が進む',
    async (mode) => {
      const app = await ringDrawingOnG(true);
      const before = app.store.getState().domain;
      await beginDeleteG(app);
      await app.click('delete-impact-confirm');
      expect(app.has('ring-edit-draft-discard-confirm')).toBe(true);
      await app.click('ring-edit-draft-discard-yes');
      expect(app.has('draft-discard-confirm')).toBe(true);
      if (mode === 'cancel') {
        await app.click('ring-edit-cancel');
        expect(app.text('ring-edit-vertex-count')).not.toBe('3');
      } else if (mode === 'tool-switch') {
        await app.click('tool-edit.vertex');
        if (app.has('ring-edit-draft-discard-confirm')) {
          await app.click('ring-edit-draft-discard-yes');
        }
      } else {
        await app.tap('ring-edit-input-layer', 43, 33);
      }
      await app.click('draft-discard-drop');
      if (mode === 'redrawn') {
        expect(app.store.getState().domain).toBe(before);
        expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
        expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
      } else {
        expect(featureByIdAt(app.store.getState().domain, timePointYear(1150), fid('g')))
          .toBeUndefined();
      }
    },
  );

  it.each(['tool-switch', 'redrawn'] as const)(
    '影響の確認の間に描きかけを%sしたら、捨てた場合だけ削除が進む',
    async (mode) => {
      const app = await ringDrawingOnG(false);
      const before = app.store.getState().domain;
      await beginDeleteG(app);
      expect(app.has('delete-impact-confirm')).toBe(true);
      if (mode === 'tool-switch') {
        await app.click('tool-edit.vertex');
        if (app.has('ring-edit-draft-discard-confirm')) {
          await app.click('ring-edit-draft-discard-yes');
        }
      } else {
        await app.tap('ring-edit-input-layer', 43, 33);
      }
      await app.click('delete-impact-confirm');
      if (mode === 'redrawn') {
        expect(app.store.getState().domain).toBe(before);
        expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
      } else {
        expect(featureByIdAt(app.store.getState().domain, timePointYear(1150), fid('g')))
          .toBeUndefined();
      }
    },
  );

  it('削除の確認が開いている間に別の行を選ぶと、開いている確認が理由になる', async () => {
    const app = await ringDrawingOnG(true);
    const before = app.store.getState().domain;
    await beginDeleteG(app);
    await app.click('delete-impact-confirm');
    await app.click('ring-edit-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.click('feature-list-item-c');
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
    expect(app.text('statusbar-result')).not.toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
  });
});


it.each(['stale', 'source', 'draft'] as const)('B411: 確認中の文脈と素性の入力を守る (%s)', async (mode) => {
  const { b411Project } = await import('./fixtures-anchor-replacement');
  const app = await mount(b411Project());
  await startEditing(app, 1600, 'B');
  await draftName(app);
  const before = app.store.getState().domain;
  const source = before.histories.find(h => h.featureId === fid('B'))!.series.entries.find(e => e.start.year === 1500)!.anchor.id;
  await app.click('anchor-section-summary');
  await app.click(`anchor-interval-summary-${source}`);
  act(() => {
    fireEvent.change(screen.getByTestId(`anchor-interval-start-${source}-year`), { target: { value: '2500' } });
  });
  await app.click(`anchor-interval-start-${source}-confirm`);
  expect(app.has('anchor-replace-impact')).toBe(true);
  if (mode === 'stale') {
    // 外から時刻が動いた場合をモデル化する。板は通常のポインタ・打鍵を止める。
    act(() => app.store.setState({ currentTime: timePointYear(1601) }));
    await app.flush();
  }
  if (mode === 'draft') {
    // 確認が開いている間に右の欄の入力が変わったら、確認したときの入力ではないので進めない。
    act(() => {
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), { target: { value: '確認中に変更' } });
    });
    await app.flush();
  }
  await app.click('anchor-replace-impact-confirm');
  if (mode === 'draft') {
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('確認中に変更');
    return;
  }
  if (mode === 'stale') {
    expect(app.store.getState().domain).toBe(before);
    expect(app.text('app-can-undo')).toBe('0');
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
  } else {
    expect(app.store.getState().domain).not.toBe(before);
    expect(featureByIdAt(app.store.getState().domain, timePointYear(2500), fid('B'))?.parentId).toBeUndefined();
    expect(app.has('draft-discard-confirm')).toBe(true);
  }
  expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
});

// 第6便 B385: 地図のメニューは確認を重ねず、プロパティ編集の選択は道具から聞く。
describe('B385 第6便・右クリックのプロパティ編集', () => {
  const openRowProperties = async (app: AppBench, id: string): Promise<void> => {
    act(() => { fireEvent.contextMenu(screen.getByTestId(`ledger-row-${id}`)); });
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find(e => e.textContent === CONTEXT_MENU_ITEM_MESSAGES.editProperties);
    expect(item).toBeDefined();
    act(() => { fireEvent.click(item!); });
    await app.flush();
  };
  it('右の欄だけ打ちかけのある地図右クリックでは選択・確認を動かさない', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    await app.rightClick('map-input-layer',65,5);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(screen.getAllByTestId('context-menu-item').length).toBeGreaterThan(0);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });
  it('別地物のプロパティ編集では道具の確認だけを先に開き、続けるなら両方残す', async () => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-edit.knife');
    for (const [lon,lat] of [[45,35],[44,41],[44,29]] as const) await app.tap('knife-input-layer',lon,lat);
    await draftName(app);
    const before=app.store.getState().domain;
    await openRowProperties(app,'c');
    expect(app.has('knife-draft-discard-confirm')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await app.click('knife-draft-discard-no');
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.text('knife-point-count')).toBe('2');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });
  it.each(['keep','drop'] as const)('道具を捨てる答えの後も右欄の返事までは両方保つ: %s', async answer => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-edit.knife');
    for (const [lon,lat] of [[45,35],[44,41],[44,29]] as const) await app.tap('knife-input-layer',lon,lat);
    await draftName(app);
    const before=app.store.getState().domain;
    await openRowProperties(app,'c');
    expect(app.has('draft-discard-confirm')).toBe(false);
    await app.click('knife-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.has('knife-draft-discard-confirm')).toBe(false);
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.text('knife-point-count')).toBe('2');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    await app.click(`draft-discard-${answer}`);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('knife-draft-discard-confirm')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().activeFeature).toBe(fid(answer==='keep'?'g':'c'));
    expect(app.text('knife-point-count')).toBe(answer==='keep'?'2':'0');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue(answer==='keep'?'編集中':'シー');
  });
  it.each(['keep','drop'] as const)('追加も両方を残して右欄の返事まで待つ: %s', async answer => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-add.area');
    for (const [lon,lat] of [[76,-4],[70,10],[90,10]] as const) await app.tap('add-input-layer',lon,lat);
    await draftName(app);
    const before=app.store.getState().domain;
    await openRowProperties(app,'c');
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    await app.click('add-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.text('add-vertex-count')).toBe('3');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await app.click(`draft-discard-${answer}`);
    expect(app.store.getState().domain).toBe(before);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    expect(app.store.getState().activeFeature).toBe(fid(answer==='keep'?'g':'c'));
    expect(app.text('add-vertex-count')).toBe(answer==='keep'?'3':'0');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue(answer==='keep'?'編集中':'シー');
  });
  it.each(['keep','drop'] as const)('別地物の分割を選んでも、右欄の返事までは道具・選択を替えない: %s', async answer => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-add.area');
    for (const [lon,lat] of [[76,-4],[70,10],[90,10]] as const) await app.tap('add-input-layer',lon,lat);
    await draftName(app);
    act(()=>fireEvent.contextMenu(screen.getByTestId('ledger-row-c')));
    await app.flush();
    const item=screen.getAllByTestId('context-menu-item').find(e=>e.textContent===CONTEXT_MENU_ITEM_MESSAGES.split)!;
    act(()=>fireEvent.click(item));
    await app.flush();
    expect(app.has('add-draft-discard-confirm')).toBe(true);
    expect(app.has('draft-discard-confirm')).toBe(false);
    await app.click('add-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.text('app-active-tool')).toBe('add.area');
    expect(app.text('add-vertex-count')).toBe('3');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    await app.click(`draft-discard-${answer}`);
    expect(app.text('app-active-tool')).toBe(answer==='keep'?'add.area':'edit.knife');
    expect(app.store.getState().activeFeature).toBe(fid(answer==='keep'?'g':'c'));
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    if(answer==='keep') expect(app.text('add-vertex-count')).toBe('3');
  });
  it('承認した作図を右欄の返事の前に描き替えたときは、両方残して理由を告げる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-edit.knife');
    for (const [lon,lat] of [[45,35],[44,41],[44,29]] as const) await app.tap('knife-input-layer',lon,lat);
    await draftName(app);
    await openRowProperties(app,'c');
    await app.click('knife-draft-discard-yes');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.tap('knife-input-layer',47,32);
    expect(app.text('knife-point-count')).toBe('3');
    await app.click('draft-discard-drop');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.text('knife-point-count')).toBe('3');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
  });
  it('右欄の確認中に年月を動かして古くなった行選択を受け付けないなら理由を知らせる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await draftName(app);
    await app.click('feature-list-item-c');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await app.moveTo(1151);
    if (!app.has('draft-discard-confirm')) throw new Error('pending row confirmation disappeared');
    await app.click('draft-discard-drop');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardChangedContext);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
  });
});

describe('B385 第6便・結果の通知', () => {
  it('掴んだ面自身を終わらせた結果と手放しの文を両方残す', async () => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-edit.knife');
    await app.tap('knife-input-layer',45,35);
    expect(app.text('option-bar-target')).toContain('ジー');
    await app.click('end-here');
    expect(featureByIdAt(app.store.getState().domain,timePointYear(1150),fid('g'))).toBeUndefined();
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.endHereDone('ジー','1150年'));
    expect(app.text('statusbar-result')).toContain(APP_STRINGS.toolTargetGoneByTime);
  });
  it('一覧の別地物に錨を作るとき、捨てた描きかけと作成の両方を知らせる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app,1150,'g');
    await app.click('tool-edit.knife');
    for (const [lon,lat] of [[45,35],[44,41],[44,29]] as const) await app.tap('knife-input-layer',lon,lat);
    act(()=>fireEvent.contextMenu(screen.getByTestId('ledger-row-c')));
    await app.flush();
    const item=screen.getAllByTestId('context-menu-item').find(e=>e.textContent===CONTEXT_MENU_ITEM_MESSAGES.createAnchorHere)!;
    act(()=>fireEvent.click(item));
    await app.flush();
    await app.click('knife-draft-discard-yes');
    expect(anchorStartsAt(app.store.getState().domain,fid('c'),timePointYear(1150),CAL)).toBe(true);
    expect(app.text('statusbar-result')).toContain(RESULT_STRINGS.done(COMMAND_LABEL_TEXT.createAnchor));
    expect(app.text('statusbar-result')).toContain(DRAFT_DISCARD_STRINGS.discarded(2));
  });
});

it('B245: 旧いFの錨に書かれた子を読み込みの揃えで移し、終了の板は2件を言う', async () => {
  const e=leafTile('e',0,0,10,10,'p'),c=leafTile('c',20,0,10,10,'p'),q=leafTile('q',40,0,10,10,'f');
  const root: DomainProject={...buildEmptyProject(),histories:[
    history('f',[{year:1000,features:[withName(aggregate('f',['p','q']),'連合'),withName(e.feature,'イー'),withName(q.feature,'キュー')],vertices:[...e.vertices,...q.vertices]}]),
    history('p',[{year:1000,features:[withName(aggregate('p',['e','c'],'f'),'ピー')],vertices:[]}]),
    history('c',[{year:1000,features:[withName(c.feature,'シー')],vertices:c.vertices}]),
  ]};
  const app=await mount(root);
  const normalized=app.store.getState().domain;
  expect(normalized.histories.find(h=>h.featureId===fid('e'))).toBeDefined();
  expect(checkConsistency(normalized,CAL).inconsistencies).toEqual([]);
  await startEditing(app,3500,'p');
  await app.click('end-here');
  expect(app.has('end-here-impact')).toBe(true);
  expect(app.text('end-here-impact')).toContain('下位領域 2 件');
  expect(app.text('end-here-impact')).toContain('イー');
  expect(app.text('end-here-impact')).toContain('シー');
  await app.click('end-here-impact-confirm');
  const result=app.store.getState().domain;
  expect(featureByIdAt(result,timePointYear(3500),fid('p'))).toBeUndefined();
  expect(featureByIdAt(result,timePointYear(3500),fid('e'))?.parentId).toBe(fid('p'));
  expect(checkConsistency(result,CAL).inconsistencies).toEqual([]);
  await app.key('z',{ctrlKey:true});
  expect(app.store.getState().domain).toEqual(normalized);
});

describe('B385: 右欄の確認中に鍵を閉じる', () => {
  async function tryLock(app: AppBench, entry: 'button' | 'menu'): Promise<void> {
    if (entry === 'button') {
      await app.click('mode-view');
      return;
    }
    await app.click('menu-view');
    const item = screen.getByTestId('menu-items-view')
      .querySelector(`[data-command="${COMMAND_ID.ViewToggleViewMode}"]`)!;
    act(() => { fireEvent.click(item); });
    await app.flush();
  }
  it.each(['button', 'menu'] as const)('右欄だけが聞いているときは鍵を閉じず理由を言い、元の返事を待つ: %s', async entry => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await draftName(app);
    const before = app.store.getState();
    await app.click('feature-list-item-c');
    expect(app.has('draft-discard-confirm')).toBe(true);
    await tryLock(app, entry);
    expect(app.store.getState().mode).toBe(before.mode);
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
    await app.click('draft-discard-keep');
    expect(app.store.getState().activeFeature).toBe(fid('g'));
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    await tryLock(app, entry);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.store.getState().mode).toBe(before.mode);
    await app.click('draft-discard-drop');
    expect(app.store.getState().mode).toBe(EDIT_MODE.View);
    expect(app.has('draft-discard-confirm')).toBe(false);
  });
  it.each([['knife', 'keep'], ['knife', 'drop'], ['add', 'keep'], ['add', 'drop']] as const)(
    '道具→右欄の返事を待つ間に鍵を閉じても、2枚目の道具の確認は出ない: %s / %s', async (tool, answer) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    const isAdd = tool === 'add';
    const count = isAdd ? 'add-vertex-count' : 'knife-point-count';
    const points = isAdd ? [[76, -4], [70, 10], [90, 10]] as const : [[45,35],[44,41],[44,29]] as const;
    await app.click(isAdd ? 'tool-add.area' : 'tool-edit.knife');
    for (const [lon,lat] of points) await app.tap(`${tool}-input-layer`, lon, lat);
    await draftName(app);
    act(()=>fireEvent.contextMenu(screen.getByTestId('ledger-row-c')));
    await app.flush();
    const item = screen.getAllByTestId('context-menu-item').find(e=>e.textContent===CONTEXT_MENU_ITEM_MESSAGES.editProperties)!;
    act(()=>fireEvent.click(item));
    await app.flush();
    expect(app.has(`${tool}-draft-discard-confirm`)).toBe(true);
    await app.click(`${tool}-draft-discard-yes`);
    expect(app.has('draft-discard-confirm')).toBe(true);
    const before = app.store.getState();
    await tryLock(app, isAdd ? 'menu' : 'button');
    expect(app.store.getState().mode).toBe(before.mode);
    expect(app.has(`${tool}-draft-discard-confirm`)).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(true);
    expect(app.text(count)).toBe(isAdd ? '3' : '2');
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(app.store.getState().domain).toBe(before.domain);
    expect(app.text('statusbar-result')).toContain(PROPERTY_STRINGS.draftDiscardConfirmAlreadyOpen);
    await app.click(`draft-discard-${answer}`);
    expect(app.store.getState().mode).toBe(before.mode);
    expect(app.store.getState().activeFeature).toBe(fid(answer === 'keep' ? 'g' : 'c'));
    if (answer === 'keep') {
      expect(app.text(count)).toBe(isAdd ? '3' : '2');
      expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    }
  });
});

describe('B198 (ア): 先に優先面の中点を後の年に動かしてから削る', () => {
  it('頂点の追加・移動・面の追加と競合解決を画面で行い、後の年の境を合わせる', async () => {
    const q = leafTile('Q', 20, 0, 20, 20);
    const app = await mount({ ...buildEmptyProject(), histories: [history('Q', [{ year: 1000, features: [q.feature], vertices: q.vertices }])] });
    await startEditing(app, 1000, 'Q');
    await app.click('tool-edit.vertex');
    const corners = (at: number): readonly (readonly [number, number])[] =>
      leafShapeAt(app.store.getState().domain, timePointYear(at), fid('Q'))![0]![0]!.map(p => [p.lon, p.lat]);
    await app.drag([20, 10], [20, 13]);
    expect(corners(1000)).toHaveLength(5);
    expect(corners(1000)).toContainEqual([20, 13]);
    await app.drag([20, 13], [20, 10]);
    expect(corners(1000)).toContainEqual([20, 10]);
    await app.moveTo(1500);
    await app.drag([20, 10], [23, 10]);
    expect(corners(1500)).toContainEqual([23, 10]);
    expect(corners(1200)).toContainEqual([20, 10]);

    await app.moveTo(1200);
    await app.click('tool-add.area');
    await app.click('option-snap-button');
    if ((screen.getByTestId('snap-enabled') as HTMLInputElement).checked) await app.click('snap-enabled');
    if (app.has('add-grid-snap') && (screen.getByTestId('add-grid-snap') as HTMLInputElement).checked) await app.click('add-grid-snap');
    if (screen.getByTestId('option-snap-button').getAttribute('aria-expanded') === 'true') await app.click('option-snap-button');
    expect(screen.getByTestId('option-snap-button')).toHaveAttribute('aria-expanded', 'false');
    await app.tap('add-input-layer', 0, 2);
    // 記載の A のもう2点は Q の内側。FR-29 の入口では置けない。
    await app.tap('add-input-layer', 25, 2);
    await app.tap('add-input-layer', 25, 18);
    expect(app.text('add-vertex-count')).toBe('1');
    expect(app.text('add-message')).toContain('内側');
    // Q の東まで跨ぐ描き方だと、4点とも面の外に置ける。同じ隙間が生じる。
    for (const [lon, lat] of [[45,2],[45,18],[0,18]] as const) {
      await app.tap('add-input-layer', lon, lat);
    }
    expect(app.text('add-vertex-count')).toBe('4');
    await app.click('add-complete');
    await waitFor(() => expect(app.has('add-name')).toBe(true));
    act(() => fireEvent.change(screen.getByTestId('add-name'), { target: { value: 'A' } }));
    await app.click('add-save');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(true));
    const keepQ = document.querySelector('[data-testid="conflict-dialog"] [data-testid^="policy-"][data-testid$="-Q"]');
    expect(keepQ).not.toBeNull();
    act(() => { fireEvent.click(keepQ!); });
    await app.flush();
    await app.click('conflict-apply');
    await waitFor(() => expect(app.has('conflict-dialog')).toBe(false));
    const root = app.store.getState().domain;
    const a = featuresAt(root, timePointYear(1200)).find(f => f.attributes.name === 'A');
    expect(a).toBeDefined();
    const areas = (at: number) => [fid('Q'), a!.id].map(id => netLonLatArea(leafShapeAt(root, timePointYear(at), id)!));
    expect(areas(1200)).toEqual([400, 400]);
    expect(areas(1500)[0]).toBeCloseTo(370, 6);
    expect(areas(1500)[1]).toBeCloseTo(428.8, 6);
    const time = timePointYear(1500);
    const atQ = featureByIdAt(root, time, fid('Q'));
    const atA = featureByIdAt(root, time, a!.id);
    if (atQ?.kind !== 'leaf' || atA?.kind !== 'leaf') throw Error('両方の面がない');
    const store = verticesAt(root, time);
    const qIds = new Set(atQ.shape.rings.flatMap(r => r.vertexIds));
    const aIds = atA.shape.rings.flatMap(r => r.vertexIds);
    for (const lat of [2, 18]) {
      const shared = aIds.find(id => {
        const v = store.byId.get(id);
        return v?.coordinate.lon === 20.6 && v.coordinate.lat === lat;
      });
      expect(shared).toBeDefined();
      expect(qIds.has(shared!)).toBe(true);
    }
    expect(checkConsistency(root, CAL).ok).toBe(true);
  });
});
