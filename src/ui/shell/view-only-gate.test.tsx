// 「読むだけ」で変更経路が編集を通さず、読むための部品は使えることを、経路ごとの表で固定する。
// 判定が `permissions.ts` の `canEdit(mode)` 1本でも、経路がその判定を通らなければ編集が残るため、
// 申告ではなく経路ごとに実際に試す。表の行を増やすことが、新しい編集経路を足したときの手続きになる。
// 設定はプロジェクト設定（保存ファイルの中身）を止め、アプリ全体設定は止めない（所有者裁定）。
//
// 禁止側は「読むだけ」で通らないことと「直せる」で通ることの両方を見る（後者が無いと、全部
// false を返す壊れ方でも緑になる）。許可側は「読むだけ」でも使えることを見る。
// 経路の件数は固定しない（増やすと落ちる検査になり、表を育てる妨げになる）。空でないことだけ固定する
// （`it.each([])` は1件も実行せずに通る）。

import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { StoreApi } from 'zustand/vanilla';
import { describe, expect, it, vi } from 'vitest';

import { createAnchor, createAnchorSnapshot } from '../../domain/anchor';
import { type AnchorSeries, createAnchorEntry } from '../../domain/anchor-series';
import { createBasicAttributes, createColorInfo, pointLineColorOf } from '../../domain/attributes';
import {
  EMPTY_CONTEXT,
  ownerLookupFromMap,
  type VertexOwnerLookup,
} from '../../domain/selection';
import { createPointFeature, type Feature } from '../../domain/feature';
import { asAnchorId, asFeatureId, asVertexId, type FeatureId } from '../../domain/ids';
import { getCalendar } from '../../domain/time/calendar';
import { timePointYearMonthDay } from '../../domain/time/time-point';
import { createVertexStore } from '../../domain/vertex';
import {
  FEATURE_KIND,
  MENU_ITEM_KIND,
  MENU_TOOL_KIND,
  NO_AXIS_EMPHASIS,
  NO_MENU,
  composeContextMenu,
  featureKindLookupFromMap,
  sharedLookupFromSet,
  type ContextMenuItem,
} from '../../domain/context-menu';

import type { DomainProject } from '../../domain/persistence/index';

import { JumpPalette } from '../discovery/JumpPalette';
import { buildEmptyProject } from '../file-ops/index';
import { HelpToolsController } from '../help-tools/HelpToolsController';
import { DISPATCH_TARGET, POINTER_BUTTON, decideDispatch } from '../map/dispatch';
import { HIT_KIND } from '../../domain/selection/contracts';
import { GridToggleControl } from '../map/index';
import { PROJECT_FIELD_STRINGS } from '../settings/index';
import { PropertyPanel } from '../property/PropertyPanel';
import { PROPERTY_STRINGS } from '../property/messages';
import { existenceIndexOfSeries } from '../property/fixtures-existence-lookup';
import type {
  AnchorIntervalEditDispatch,
  AnchorSeriesLookup,
  EditDispatch,
  FeatureLookup,
  PropertyEditIntent,
} from '../property/contracts';
import { EDIT_MODE, type EditMode } from '../state/session';
import { createSessionStore, type SessionStore } from '../state/store';

import { AppShellForTest } from './fixtures-app-shell';
import { CommandRegistry, COMMAND_ID, type CommandId } from './commands';
import { canEdit, resolveCommandEnabled } from './permissions';
import { MENU_ITEM_LABELS } from './strings';
import { TOOL_ID } from './tools';

const cal = getCalendar('gregorian');
const color = createColorInfo(true, '#111111', '#222222', '#333333');
const fA = asFeatureId('A');
const vA1 = asVertexId('A-v1');

function featureA(): Feature {
  return createPointFeature(fA, createBasicAttributes('織田領', 1560, 1582), pointLineColorOf(color), vA1);
}

function seriesFor(): AnchorSeries {
  const snap = createAnchorSnapshot([], createVertexStore([]));
  return {
    entries: [
      createAnchorEntry(
        createAnchor(asAnchorId('a1'), snap),
        timePointYearMonthDay(1560, 1, 1),
        null,
      ),
    ],
  };
}

const featureLookup: FeatureLookup = { featureAt: (id) => (id === fA ? featureA() : null) };
const anchorLookup: AnchorSeriesLookup = {
  anchorSeriesOf: (id) => (id === fA ? seriesFor() : null),
  existenceIndex: () => existenceIndexOfSeries(cal, [seriesFor()]),
};
const ownerLookup: VertexOwnerLookup = ownerLookupFromMap(new Map([[vA1, fA]]));

function sessionStore(mode: EditMode) {
  return createSessionStore<Record<string, never>>({
    initialDomain: {},
    initial: { mode, activeFeature: fA },
  });
}

interface PanelWiring {
  readonly editDispatch?: EditDispatch;
  readonly anchorIntervalDispatch?: AnchorIntervalEditDispatch;
  readonly onDeleteFeature?: (id: FeatureId) => void;
  /** 別窓での「詳細表示」要求（読むだけでも押せる側の観測口）。 */
  readonly onOpenDetail?: (id: FeatureId) => void;
  /** 歴史の錨の列の差し替え（「編集対象の切替」を確認するために、歴史の錨 2 本の列を使う行がある）。 */
  readonly anchorLookup?: AnchorSeriesLookup;
}

function renderPanel(mode: EditMode, wiring: PanelWiring = {}): void {
  render(
    <PropertyPanel
      store={sessionStore(mode)}
      featureLookup={featureLookup}
      anchorLookup={wiring.anchorLookup ?? anchorLookup}
      editDispatch={wiring.editDispatch ?? { dispatchEdit: () => {} }}
      calendar={cal}
      ownerLookup={ownerLookup}
      {...(wiring.anchorIntervalDispatch
        ? { anchorIntervalDispatch: wiring.anchorIntervalDispatch }
        : {})}
      {...(wiring.onDeleteFeature ? { onDeleteFeature: wiring.onDeleteFeature } : {})}
      {...(wiring.onOpenDetail ? { onOpenDetail: wiring.onOpenDetail } : {})}
    />,
  );
}

// 設定まわりは `SettingsDialog` を直接描画せず、合成ルートと同じ経路で開く。手で `canEdit` を渡すと
// 「誰も渡していない」接続漏れを見逃す。

function projectStore(mode: EditMode): StoreApi<SessionStore<DomainProject>> {
  return createSessionStore<DomainProject>({
    initialDomain: buildEmptyProject(),
    initial: { mode },
  });
}

function openSettingsDialog(
  mode: EditMode,
  wiring: { readonly onRequestBasemapReplace?: () => void } = {},
): StoreApi<SessionStore<DomainProject>> {
  const store = projectStore(mode);
  const registry = new CommandRegistry();
  render(
    <HelpToolsController
      store={store}
      registry={registry}
      {...(wiring.onRequestBasemapReplace
        ? { onRequestBasemapReplace: wiring.onRequestBasemapReplace }
        : {})}
    />,
  );
  act(() => {
    registry.dispatch(COMMAND_ID.ToolsSettings);
  });
  return store;
}

/**
 * 「検索して移動」を開いて `> コマンド名` を入力し、候補を押して実行されたかを返す。候補に出たのに
 * 実行されなければ例外を投げる。
 */
function runFromJumpPalette(mode: EditMode, id: CommandId): boolean {
  const store = projectStore(mode);
  const registry = new CommandRegistry();
  const run = vi.fn();
  registry.register(id, { run });
  render(
    <JumpPalette
      store={store}
      registry={registry}
      getRoot={() => store.getState().domain}
      getTime={() => store.getState().currentTime}
      open
      onClose={() => {}}
    />,
  );
  fireEvent.change(screen.getByTestId('jump-palette-input'), {
    target: { value: `>${MENU_ITEM_LABELS[id]}` },
  });
  const item = screen.queryByTestId(`jump-palette-item-${id}`);
  if (item === null) return false;
  fireEvent.click(item);
  if (run.mock.calls.length === 0) throw new Error(`候補に出たのに走らない: ${id}`);
  return true;
}

/** 右クリックメニューの項目のうち「編集」に当たるもの（表示制御は View でも出る＝仕様）。 */
const EDITING_MENU_ITEMS: ReadonlySet<string> = new Set<string>([
  MENU_ITEM_KIND.Delete,
  MENU_ITEM_KIND.DeleteVertex,
  MENU_ITEM_KIND.EditProperties,
  // 「この年に歴史の錨を作成」も保存形式を書き換えるので編集項目に数える。
  MENU_ITEM_KIND.CreateAnchorHere,
  MENU_ITEM_KIND.Unshare,
  MENU_ITEM_KIND.Split,
  MENU_ITEM_KIND.ChangeAffiliation,
  MENU_ITEM_KIND.Merge,
]);

interface ChangePath {
  readonly name: string;
  readonly canChange: (mode: EditMode) => boolean;
  /** 「通る」側を試すモード。既定は編集モード（道具の経路だけ追加モード）。 */
  readonly editableMode?: EditMode;
}

const CHANGE_PATHS: readonly ChangePath[] = [
  {
    name: '① メニュー（編集 → 削除）',
    canChange: (mode) => {
      const registry = new CommandRegistry();
      registry.register(COMMAND_ID.EditDelete, { run: vi.fn() });
      render(<AppShellForTest store={sessionStore(mode)} registry={registry} />);
      fireEvent.click(screen.getByTestId('menu-edit'));
      const item = screen
        .getByTestId('menu-items-edit')
        .querySelector(`[data-command="${COMMAND_ID.EditDelete}"]`) as HTMLButtonElement | null;
      return item !== null && !item.disabled;
    },
  },
  {
    name: '② ツールバー（編集の道具を持つ）',
    canChange: (mode) => {
      // ツールは編集ロックが掛かっていても灰色で表示されるので、出ているかどうかではなく、押して選択できるかを
      // 確認する。
      const store = sessionStore(mode);
      render(<AppShellForTest store={store} />);
      const knife = screen.getByTestId(`tool-${TOOL_ID.EditKnife}`) as HTMLButtonElement;
      if (knife.disabled) return false;
      fireEvent.click(knife);
      return store.getState().activeTool === TOOL_ID.EditKnife;
    },
  },
  {
    name: '③ ショートカット（Ctrl+Z）',
    canChange: (mode) => {
      const registry = new CommandRegistry();
      const run = vi.fn();
      registry.register(COMMAND_ID.EditUndo, { run });
      render(<AppShellForTest store={sessionStore(mode)} registry={registry} />);
      fireEvent.keyDown(window, { key: 'z', ctrlKey: true });
      return run.mock.calls.length > 0;
    },
  },
  {
    // この行は純関数だけを確認している。実 UI を経由しないので、合成ルートが `composeContextMenu` を
    // 通さずに直に呼ぶ迂回があっても検査を通過してしまう。右クリックの中身を触るときは実 UI を経由する
    // 形に変更すること。
    name: '④ 右クリック（地図の文脈メニュー）',
    canChange: (mode) => {
      const model = composeContextMenu({
        activeFeature: fA,
        vertexIds: new Set(),
        vertexContext: EMPTY_CONTEXT,
        position: { x: 10, y: 10 },
        toolKind: MENU_TOOL_KIND.Select,
        canEdit: canEdit(mode),
        featureKindLookup: featureKindLookupFromMap(new Map([[fA, FEATURE_KIND.Leaf]])),
        sharedLookup: sharedLookupFromSet(new Set()),
        emphasizedFeatureIds: new Set(),
        axisEmphasisLookup: NO_AXIS_EMPHASIS,
      });
      if (model.kind === NO_MENU.kind) return false;
      return (model as { items: readonly ContextMenuItem[] }).items.some((item) =>
        EDITING_MENU_ITEMS.has(item.kind),
      );
    },
  },
  {
    name: '⑤ 地図ドラッグ（左ボタンの行き先）',
    canChange: (mode) => {
      const target = decideDispatch({
        mode,
        button: POINTER_BUTTON.Left,
        hit: { kind: HIT_KIND.Empty },
      });
      // 編集処理に届くのは Add（作図）と SelectEdit（選択・頂点ドラッグ）だけ。
      return target === DISPATCH_TARGET.Add || target === DISPATCH_TARGET.SelectEdit;
    },
  },
  {
    name: '⑥ 道具の確定（面の道具を構える）',
    editableMode: EDIT_MODE.Add,
    canChange: (mode) => {
      // ②と同じ理由で「構えられるか」を見る。構えられれば内部の mode は add になる。
      const store = sessionStore(mode);
      render(<AppShellForTest store={store} />);
      const area = screen.getByTestId(`tool-${TOOL_ID.AddArea}`) as HTMLButtonElement;
      if (area.disabled) return false;
      fireEvent.click(area);
      return store.getState().activeTool === TOOL_ID.AddArea;
    },
  },
  {
    name: '⑦ 素性欄の保存（名前を直して保存）',
    canChange: (mode) => {
      const intents: unknown[] = [];
      renderPanel(mode, { editDispatch: { dispatchEdit: (i) => intents.push(i) } });
      // 歴史の錨の行を押すと現在時刻がその開始時点へ移動する。歴史の錨を選ぶことは編集ではない。
      fireEvent.click(screen.getByTestId('anchor-row-a1'));
      const save = screen.queryByTestId('save-button') as HTMLButtonElement | null;
      if (save === null) return false;
      // 値を変えるまで保存ボタンは押せないので、押せるかは名前を直したあとに確認する。
      fireEvent.change(screen.getByLabelText(PROPERTY_STRINGS.nameLabel), {
        target: { value: '羽柴領' },
      });
      // 押せない保存ボタンを押しても処理が動かず、この行が空振りする。
      if (save.disabled) return false;
      fireEvent.click(save);
      return intents.length > 0;
    },
  },
  {
    name: '⑧ 存続期間の編集（錨の開始年を動かす）',
    canChange: (mode) => {
      const intents: unknown[] = [];
      renderPanel(mode, {
        anchorIntervalDispatch: {
          dispatchAnchorInterval: (i) => intents.push(i),
          dispatchPropertySave: (steps) => intents.push(...steps),
        },
      });
      // 存続期間のエディタは選んでいる歴史の錨 1 本分だけ出る。歴史の錨を選ぶことは編集ではない。
      fireEvent.click(screen.getByTestId('anchor-row-a1'));
      const year = screen.queryByTestId('anchor-interval-start-a1-year');
      const save = screen.queryByTestId('save-button');
      if (year === null || save === null) return false;
      fireEvent.change(year, { target: { value: '1500' } });
      fireEvent.click(save);
      return intents.length > 0;
    },
  },
  {
    // 作業メモも同じ保存列から確定するが、メモだけ直したときにも判定が効くかを確認するため分ける。
    name: '⑨ 作業メモの保存（素性欄の保存列から）',
    canChange: (mode) => {
      const intents: PropertyEditIntent[] = [];
      renderPanel(mode, { editDispatch: { dispatchEdit: (i) => intents.push(i) } });
      const textarea = screen.queryByTestId('detail-doc-textarea');
      if (textarea === null) return false;
      fireEvent.change(textarea, { target: { value: '書き足した本文' } });
      const save = screen.queryByTestId('save-button') as HTMLButtonElement | null;
      if (save === null || save.disabled) return false;
      fireEvent.click(save);
      // 名前と同じ 1 つの意図に本文が載って飛ぶ（取り消しも 1 手）。
      return intents.some((i) => i.attributes.detailDocument === '書き足した本文');
    },
  },
  {
    name: '⑩ 削除ボタン（地物を削除）',
    canChange: (mode) => {
      const deleted: FeatureId[] = [];
      renderPanel(mode, { onDeleteFeature: (id) => deleted.push(id) });
      const button = within(screen.getByTestId('delete-feature')).getByRole('button', {
        name: PROPERTY_STRINGS.deleteAllYearsLabel,
      }) as HTMLButtonElement;
      if (button.disabled) return false;
      fireEvent.click(button);
      const confirm = screen.queryByRole('button', { name: '削除を確定' });
      if (confirm === null) return false;
      fireEvent.click(confirm);
      return deleted.length > 0;
    },
  },
  // ここからプロジェクト設定（保存ファイルの中身）を書き換える経路。所有者裁定「読むだけの間は保存
  // ファイルの中身を書き換える操作をすべて止める」に従い禁止側に載せる。アプリ全体設定は
  // 変更可なので載せない（別途 SettingsDialog.test.tsx で保証している）。
  {
    name: '⑪ 設定ダイアログの確定（カスタムパレットに色を足す）',
    canChange: (mode) => {
      const store = openSettingsDialog(mode);
      const add = screen.getByTestId('settings-palette-add') as HTMLButtonElement;
      if (add.disabled) return false;
      fireEvent.click(add);
      fireEvent.click(screen.getByTestId('settings-save'));
      return store.getState().projectSettings.customPalette.length > 0;
    },
  },
  {
    name: '⑫ ベースマップの差し替え（設定ダイアログの差し替えボタン）',
    canChange: (mode) => {
      // 差し替えの実処理は別にあるので、ここでは起動要求が送られるかを確認する（要求以外の
      // 入口はない）。
      const requests: number[] = [];
      openSettingsDialog(mode, { onRequestBasemapReplace: () => requests.push(1) });
      const button = screen.getByTestId('settings-basemap-replace') as HTMLButtonElement;
      if (button.disabled) return false;
      fireEvent.click(button);
      return requests.length > 0;
    },
  },
  {
    name: '⑬ 時間軸の範囲（設定ダイアログの時間軸の最大年）',
    canChange: (mode) => {
      const store = openSettingsDialog(mode);
      const input = screen.getByLabelText(
        PROJECT_FIELD_STRINGS.timelineMaxYear,
      ) as HTMLInputElement;
      if (input.disabled) return false;
      fireEvent.change(input, { target: { value: '4000' } });
      fireEvent.click(screen.getByTestId('settings-save'));
      return store.getState().projectSettings.timelineMaxYear === 4000;
    },
  },
  {
    // `>` のコマンドは、読むだけでは候補に出さない（出た候補は、押せば走る）。
    name: '⑭ 検索して移動（Ctrl+P）の「> 削除」',
    canChange: (mode) => runFromJumpPalette(mode, COMMAND_ID.EditDelete),
  },
  {
    name: '⑮ 検索して移動（Ctrl+P）の「> 面を描く」',
    canChange: (mode) => runFromJumpPalette(mode, COMMAND_ID.ToolsAddFace),
  },
  {
    // F2 は保存ファイルへ書く操作なので、読むだけでは実行されてはいけない。打ちかけの無い欄
    // （`data-pristine`）からの F2 は、下の専用の検査で確認する。
    name: '⑯ 一覧の F2（その場で名前を変える）',
    canChange: (mode) => {
      const registry = new CommandRegistry();
      const run = vi.fn();
      registry.register(COMMAND_ID.ListRename, { run });
      render(<AppShellForTest store={sessionStore(mode)} registry={registry} />);
      fireEvent.keyDown(window, { key: 'F2' });
      return run.mock.calls.length > 0;
    },
  },
  {
    // 素性欄の Enter は保存なので、欄が操作できないことと、キー入力が保存につながらないことを
    // 確認する。
    name: '⑰ 素性欄の Enter（保存）',
    canChange: (mode) => {
      const dispatchEdit = vi.fn();
      renderPanel(mode, { editDispatch: { dispatchEdit } });
      const name = screen.getByLabelText(PROPERTY_STRINGS.nameLabel) as HTMLInputElement;
      if (name.disabled) return false;
      fireEvent.change(name, { target: { value: '新しい名前' } });
      fireEvent.keyDown(name, { key: 'Enter' });
      return dispatchEdit.mock.calls.length > 0;
    },
  },
];

// 許可側の表（読むだけでも使えるべき部品）。所有者裁定の「読むだけ」＝選べる・読める・直せないの
// 前半を固定する。分かれ目は保存ファイルに書くかどうかである。
//
// 上部バーのグリッド表示トグルは許可側にいる。起動直後は常に読むだけなので、止めると開いて眺める
// だけの人がグリッドを消せない。トグルはセッション限りの上書き（`gridVisibleOverride`）だけを書き、
// 保存ファイルへ書く経路（設定ダイアログのグリッド項目）は禁止側のまま。

interface AllowedPath {
  readonly name: string;
  readonly canUse: (mode: EditMode) => boolean;
}

/** 歴史の錨 2 本の列（「編集対象の切替」が動いたことを、歴史の錨の選択状態で確認するため）。 */
function twoAnchorSeries(): AnchorSeries {
  const snap = createAnchorSnapshot([], createVertexStore([]));
  return {
    entries: [
      createAnchorEntry(
        createAnchor(asAnchorId('a1'), snap),
        timePointYearMonthDay(1560, 1, 1),
        null,
      ),
      createAnchorEntry(
        createAnchor(asAnchorId('a2'), snap),
        timePointYearMonthDay(1600, 1, 1),
        null,
      ),
    ],
  };
}

const ALLOWED_PATHS: readonly AllowedPath[] = [
  {
    // `U` は編集可否の判定に載せない。載せるとレールの「📏 測る」は押せるのにキー入力だけ効かない。
    name: '打鍵 U（測るを持つ／終える）',
    canUse: (mode) => {
      const registry = new CommandRegistry();
      const run = vi.fn();
      registry.register(COMMAND_ID.ToolsSurvey, { run });
      render(<AppShellForTest store={sessionStore(mode)} registry={registry} />);
      fireEvent.keyDown(window, { key: 'u' });
      return (
        run.mock.calls.length === 1 &&
        resolveCommandEnabled(COMMAND_ID.ToolsSurvey, { runnable: true, mode })
      );
    },
  },
  {
    name: '上部バーのグリッド表示トグル（セッション限りの見え方。保存ファイルに書かない）',
    canUse: (mode) => {
      const store = sessionStore(mode);
      render(<GridToggleControl store={store} />);
      const button = screen.getByTestId('grid-toggle') as HTMLButtonElement;
      if (button.disabled) return false;
      const before = store.getState().gridVisibleOverride ?? store.getState().projectSettings.gridVisible;
      fireEvent.click(button);
      const after = store.getState().gridVisibleOverride;
      return (
        after === !before &&
        store.getState().projectSettings.gridVisible === true &&
        store.getState().projectDirty === false
      );
    },
  },
  {
    name: '素性欄の「詳細表示」（別窓で読む）',
    canUse: (mode) => {
      const opened: FeatureId[] = [];
      renderPanel(mode, { onOpenDetail: (id) => opened.push(id) });
      const button = screen.getByTestId('open-detail-button') as HTMLButtonElement;
      if (button.disabled) return false;
      fireEvent.click(button);
      return opened.length > 0;
    },
  },
  {
    name: '錨の行を押して編集対象を切り替える（どの錨を見るかを選ぶ）',
    canUse: (mode) => {
      const twoAnchorLookup: AnchorSeriesLookup = {
        anchorSeriesOf: (id) => (id === fA ? twoAnchorSeries() : null),
        existenceIndex: () => existenceIndexOfSeries(cal, [twoAnchorSeries()]),
      };
      renderPanel(mode, { anchorLookup: twoAnchorLookup });
      const row = screen.getByTestId('anchor-row-a2') as HTMLButtonElement;
      if (row.disabled) return false;
      // 前提: 押す前は a2 が編集対象ではない（そうでないと押しても変化を確認できない）。
      if (row.getAttribute('aria-selected') === 'true') return false;
      fireEvent.click(row);
      return screen.getByTestId('anchor-row-a2').getAttribute('aria-selected') === 'true';
    },
  },
  {
    name: '右クリックの表示切替・強調（この地物を非表示 / この地物を強調）',
    canUse: (mode) => {
      const model = composeContextMenu({
        activeFeature: fA,
        vertexIds: new Set(),
        vertexContext: EMPTY_CONTEXT,
        position: { x: 10, y: 10 },
        toolKind: MENU_TOOL_KIND.Select,
        canEdit: canEdit(mode),
        featureKindLookup: featureKindLookupFromMap(new Map([[fA, FEATURE_KIND.Leaf]])),
        sharedLookup: sharedLookupFromSet(new Set()),
        emphasizedFeatureIds: new Set(),
        axisEmphasisLookup: NO_AXIS_EMPHASIS,
      });
      if (model.kind === NO_MENU.kind) return false;
      const items = (model as { items: readonly ContextMenuItem[] }).items;
      const hide = items.find((i) => i.kind === MENU_ITEM_KIND.HideFeature);
      const emphasize = items.find((i) => i.kind === MENU_ITEM_KIND.EmphasizeFeature);
      return (
        hide !== undefined && hide.enabled && emphasize !== undefined && emphasize.enabled
      );
    },
  },
];

describe('K-6 — 「読むだけ」では変更経路がひとつも編集を通さない（教訓 5.13 / 5.36, 設計書 §A.1）', () => {
  it('表が空でない（空の表は何も検査せずに緑になる）', () => {
    expect(CHANGE_PATHS.length).toBeGreaterThan(0);
  });

  it('経路の名前が重複していない（同じ行を二度書くと片方の壊れ方が隠れる）', () => {
    expect(new Set(CHANGE_PATHS.map((p) => p.name)).size).toBe(CHANGE_PATHS.length);
  });

  it.each(CHANGE_PATHS)('$name は「読むだけ」で変更を通さない', ({ canChange }) => {
    expect(canChange(EDIT_MODE.View)).toBe(false);
  });

  it.each(CHANGE_PATHS)(
    '$name は「直せる」で変更を通す（検査が空振りしていない証）',
    ({ canChange, editableMode }) => {
      expect(canChange(editableMode ?? EDIT_MODE.Edit)).toBe(true);
    },
  );
});

// 打ちかけの無い欄（`data-pristine="true"`）では、決めた少数のキー入力だけがグローバルな
// ショートカットへ通る（`useShortcuts.ts` の緩和）。その緩和で権限のチェックまで通過しないことを
// 確認する。F2 は緩和の対象ではないので、欄から押しても「直せる」状態でも始まらない。緩和そのものが
// 機能していることは、対象である Ctrl+Z で確かめる（対象でないキー入力が通らないことだけでは、欄の
// 作り方が壊れていても検査を通過してしまうため）。

function renderWithPristineField(mode: EditMode, registry: CommandRegistry): HTMLElement {
  render(
    <>
      <AppShellForTest store={sessionStore(mode)} registry={registry} />
      <input data-testid="pristine-field" data-pristine="true" />
    </>,
  );
  const input = screen.getByTestId('pristine-field');
  input.focus();
  return input;
}

describe('K-6 — 打ちかけの無い欄からの打鍵', () => {
  it.each([EDIT_MODE.View, EDIT_MODE.Edit])(
    '欄に焦点があるときの F2 は名前の変更を始めない（%s）',
    (mode) => {
      const registry = new CommandRegistry();
      const run = vi.fn();
      registry.register(COMMAND_ID.ListRename, { run });
      const input = renderWithPristineField(mode, registry);
      fireEvent.keyDown(input, { key: 'F2' });
      expect(run).not.toHaveBeenCalled();
    },
  );

  it.each([
    [EDIT_MODE.Edit, 1],
    [EDIT_MODE.View, 0],
  ] as const)('欄からの Ctrl+Z は緩和を通るが、「読むだけ」では取り消しが走らない（%s）', (mode, expected) => {
    const registry = new CommandRegistry();
    const run = vi.fn();
    registry.register(COMMAND_ID.EditUndo, { run });
    const input = renderWithPristineField(mode, registry);
    fireEvent.keyDown(input, { key: 'z', ctrlKey: true });
    expect(run.mock.calls.length).toBe(expected);
  });
});

describe('K-6 — 「読むだけ」でも読むための部品は使える（所有者裁定: 選べる・読める・直せない）', () => {
  it('表が空でない（空の表は何も検査せずに緑になる）', () => {
    expect(ALLOWED_PATHS.length).toBeGreaterThan(0);
  });

  it.each(ALLOWED_PATHS)('$name は「読むだけ」でも使える', ({ canUse }) => {
    expect(canUse(EDIT_MODE.View)).toBe(true);
  });

  it.each(ALLOWED_PATHS)(
    '$name は「直せる」でも当然使える（モードで挙動が変わっていない証）',
    ({ canUse }) => {
      expect(canUse(EDIT_MODE.Edit)).toBe(true);
    },
  );
});
