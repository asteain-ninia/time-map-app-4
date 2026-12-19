// 道具の途中・ダイアログの途中で、ほかの操作（年の移動・別のファイルを落とす・右の欄の編集）が割り込んだときの
// 画面の状態。App の配線そのもの（どのダイアログを誰が閉じるか・どの道具を構え直すか）を見るので、App を丸ごと描く。

import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoreApi } from 'zustand/vanilla';

import { CONTEXT_MENU_ITEM_MESSAGES } from '../domain/context-menu/item-messages';
import { aggregate, eachInOwnSeries, fid, history, leafTile } from '../domain/deletion/fixtures';
import { asVertexId } from '../domain/ids';
import { checkConsistency, type DomainProject } from '../domain/persistence/index';
import { getCalendar } from '../domain/time/calendar';
import { buildEmptyProject } from './file-ops/save-context';
import { loadedResponse, mountApp, withName, type AppBench } from './fixtures-app-bench';
import { hist, leafOf, project, verts } from './fixtures-vanish-shape';
import { KNIFE_TOOL_TEXT } from './knife/strings';
import { RING_EDIT_STRINGS } from './ring-edit/strings';
import { featureByIdAt, featuresAt, leafShapeAt } from './live-lookup';
import { anchorStartsAt } from './property/save-result';
import { PROPERTY_STRINGS } from './property/messages';
import { COMMAND_ID } from './shell/commands';
import { APP_STRINGS, MENU_ITEM_LABELS } from './shell/strings';
import { TOOL_ID } from './shell/tools';
import { EDIT_MODE } from './state/session';
import type { SessionStore } from './state/store';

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
  it('「終わったことにする」のダイアログの上に別のファイルを落としたら、ダイアログも閉じる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'p');
    await app.click('end-here');
    expect(app.has('end-here-impact')).toBe(true);
    await app.drop(quietWorld());
    expect(app.store.getState().mode).toBe(EDIT_MODE.View);
    expect(app.has('end-here-impact')).toBe(false);
    expect(app.text('app-focus-owner')).toBe('map');
  });

  it('全部の年から消すダイアログの上に別のファイルを落としたら、ダイアログも閉じる', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1250, 'a');
    await app.key('Delete', { code: 'Delete' });
    expect(app.has('delete-impact')).toBe(true);
    await app.drop(quietWorld());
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

  it('名前を入れている面の追加の途中でも、聞く相手の居ない確認を残さずに道具を替える', async () => {
    const app = await drawArea(3);
    await app.key('Enter');
    await openRowMenu(app, 'c');
    await choose(app, CONTEXT_MENU_ITEM_MESSAGES.split);
    expect(app.has('add-draft-discard-confirm')).toBe(false);
    expect(app.text('app-active-tool')).toBe('edit.knife');
    expect(app.store.getState().activeFeature).toBe(fid('c'));
    expect(app.text('app-focus-owner')).toBe('map');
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

describe('B385: 右の欄と道具の両方に打ちかけがあるとき', () => {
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

  it.each(['add', 'ring-edit'] as const)('レールの錨を、描きかけを捨てた後で作る: %s', async (tool) => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click(tool === 'add' ? 'tool-add.area' : 'tool-edit.ring');
    if (tool === 'ring-edit') await app.tap('ring-edit-input-layer', 45, 35);
    const points: readonly (readonly [number, number])[] = tool === 'add' ? [[76, -4], [70, 10], [90, 10]] : [[42, 32], [44, 32], [44, 34]];
    for (const [lon, lat] of points) await app.tap(`${tool}-input-layer`, lon, lat);
    const { domain: before, currentTime: at } = app.store.getState();
    const request = async () => {
      act(() => { fireEvent.contextMenu(screen.getByTestId('anchor-lane'), { clientX: 100 }); });
      await app.flush();
      await chooseAnchor(app);
      expect(app.has(`${tool}-draft-discard-confirm`)).toBe(true);
    };
    await request();
    await app.click(`${tool}-draft-discard-no`);
    expect(app.store.getState().domain).toBe(before);
    expect(app.store.getState().currentTime).toEqual(at);
    await request(); // 続けるを選んだ後も、確認が必要な点列が残る。
    await app.click(`${tool}-draft-discard-yes`);
    expect(app.has(`${tool}-draft-discard-confirm`)).toBe(false);
    expect(app.has('draft-discard-confirm')).toBe(false);
    const live = app.store.getState();
    expect(live.currentTime.year).toBe(1249);
    expect(live.activeFeature).toBe(fid('g'));
    expect(anchorStartsAt(live.domain, fid('g'), live.currentTime, CAL)).toBe(true);
    await app.click('menu-edit');
    const undo = screen.getAllByRole('menuitem').find((e) =>
      e.textContent?.startsWith(MENU_ITEM_LABELS[COMMAND_ID.EditUndo]),
    );
    expect(undo).toBeDefined();
    act(() => { fireEvent.click(undo!); });
    await app.flush();
    expect(app.store.getState().domain).toEqual(before);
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

  it('一覧で別の地物を選ぶと、右の欄を聞いてから道具を聞く', async () => {
    const app = await mount(quietWorld());
    await startEditing(app, 1150, 'g');
    await app.click('tool-edit.ring');
    for (const [lon, lat] of [[45, 35], [42, 32], [44, 32], [44, 34]] as const) {
      await app.tap('ring-edit-input-layer', lon, lat);
    }
    await draftName(app);
    await app.click('feature-list-item-a');
    expect(confirmations(app)).toEqual(['draft-discard-confirm']);
    expect(app.store.getState().activeFeature).toBe(fid('g'));

    await app.click('draft-discard-keep');
    expect(confirmations(app)).toEqual([]);
    expect(screen.getByLabelText(PROPERTY_STRINGS.nameLabel)).toHaveValue('編集中');
    expect(app.store.getState().activeFeature).toBe(fid('g'));

    await app.click('feature-list-item-a');
    await app.click('draft-discard-drop');
    expect(confirmations(app)).toEqual(['ring-edit-draft-discard-confirm']);
    await app.click('ring-edit-draft-discard-yes');
    expect(confirmations(app)).toEqual([]);
    expect(app.store.getState().activeFeature).toBe(fid('a'));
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
});
