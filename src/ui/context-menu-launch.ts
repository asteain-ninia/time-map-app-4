// 右クリックメニューで選んだ項目を、対応する既存の処理へ渡す。
//
// `dispatchMenuItem` は、開いたときの項目の可否しか調べない。開いている間に対象が
// 存在しなくなることがあるので、右サイドバーを開く項目とツールを選ぶ項目は、いまの根と年で存在を
// 確かめてから選択する。ほかの項目は、渡した先で確かめる。

import { assertNever } from '../domain/assert-never';
import {
  FLOW_KIND,
  dispatchMenuItem,
  isBlocked,
  type ContextMenuModel,
  type MenuItemKind,
} from '../domain/context-menu/index';
import type { FeatureId, VertexId } from '../domain/ids';
import type { DomainProject } from '../domain/persistence/index';
import type { TimePoint } from '../domain/time/time-point';

import { featureExistsAt } from './live-lookup';
import { TOOL_ID } from './shell/tools';
import type { ToolId } from './state/session';

/** メニューの項目から呼ぶ処理。画面のほかのボタンと同じもの。 */
export interface MenuLaunchPorts {
  readonly getRoot: () => DomainProject;
  readonly getTime: () => TimePoint;
  /**
   * 地物をすべての年から削除する（影響の確認を通す）。メニューを開いた対象の ID を渡す。
   * 描きかけがある間の右クリックは選択を変えないので、いまの選択を消すと別の地物が対象になる。
   */
  readonly deleteFeature: (featureId: FeatureId) => void;
  readonly deleteVertices: (
    ownerFeatureId: FeatureId,
    vertexIds: ReadonlySet<VertexId>,
  ) => void;
  /** 対象を選択し、プロパティのタブへ移る。対象が存在するときだけ呼ぶ。 */
  readonly openProperties: (featureId: FeatureId) => void;
  /**
   * いま見ている年に、形を変えずに歴史の錨を足す。できるかどうかの判定は、コマンド
   * `EditCreateAnchorHere` が 1 か所で行う。省略すると何もしない。
   */
  readonly createAnchorHere?: ((featureId: FeatureId) => void) | undefined;
  /**
   * メニューを開いた対象を選択して、ツールを切り替える。描きかけがある間の右クリックは選択を
   * 変えないので、対象の選択も一緒に行う。
   */
  readonly armEditTool: (tool: ToolId, featureId: FeatureId) => void;
  readonly unshare: (
    vertexIds: ReadonlySet<VertexId>,
    ownerFeatureId: FeatureId | null,
  ) => void;
  /** 表示だけを変えるので、存在は確かめない。存在しない ID は、次の編集で取り除かれる。 */
  readonly hideFeature: (featureId: FeatureId) => void;
  /** 表示だけを変えるので、{@link hideFeature} と同じく存在は確かめない。 */
  readonly setFeatureEmphasized: (featureId: FeatureId, emphasized: boolean) => void;
  /**
   * チェックを 1 件つけ外しする。存在しない ID はストアが取り除くので、存在は確かめない。
   * 省略すると何もしない。
   */
  readonly setFeatureMarked?: ((featureId: FeatureId, marked: boolean) => void) | undefined;
  /** 集約地物の全部の下位領域にチェックを付ける。 */
  readonly markSubtree?: ((featureId: FeatureId) => void) | undefined;
  /** 印を付けた地物の所属をまとめて変える。 */
  readonly reparentMarked?: ((featureIds: ReadonlySet<FeatureId>) => void) | undefined;
  /** 印を付けた地物へ種別ラベルを一括設定。 */
  readonly bulkKindLabel?: ((featureIds: ReadonlySet<FeatureId>) => void) | undefined;
  readonly endHere?: ((featureId: FeatureId) => void) | undefined;
}

/** 選んだ項目を、対応する既存の処理へ渡す。項目とツールの対応はここだけに置く。 */
export function launchMenuItem(
  itemKind: MenuItemKind,
  model: ContextMenuModel,
  ports: MenuLaunchPorts,
): void {
  const intent = dispatchMenuItem(itemKind, model);
  if (isBlocked(intent)) return;
  switch (intent.kind) {
    case FLOW_KIND.Delete:
      ports.deleteFeature(intent.featureId);
      return;
    case FLOW_KIND.DeleteVertex:
      ports.deleteVertices(intent.ownerFeatureId, intent.vertexIds);
      return;
    case FLOW_KIND.EditProperties: {
      // メニューを開いている間に対象が消えることがある。存在しない ID を選択すると、右サイドバーが
      // 何も指さなくなるので、存在しなければ何もしない。
      const alive = featureExistsAt(ports.getRoot(), ports.getTime(), intent.featureId);
      if (!alive) return;
      ports.openProperties(intent.featureId);
      return;
    }
    case FLOW_KIND.CreateAnchorHere:
      ports.createAnchorHere?.(intent.featureId);
      return;
    case FLOW_KIND.Split:
      armToolOnLive(TOOL_ID.EditKnife, intent.featureId, ports);
      return;
    case FLOW_KIND.ChangeAffiliation:
      armToolOnLive(TOOL_ID.EditReparent, intent.featureId, ports);
      return;
    case FLOW_KIND.Merge:
      armToolOnLive(TOOL_ID.EditMerge, intent.seedFeatureId, ports);
      return;
    case FLOW_KIND.Unshare:
      ports.unshare(intent.vertexIds, intent.ownerFeatureId);
      return;
    case FLOW_KIND.HideFeature:
      ports.hideFeature(intent.featureId);
      return;
    case FLOW_KIND.SetFeatureEmphasis:
      ports.setFeatureEmphasized(intent.featureId, intent.emphasized);
      return;
    case FLOW_KIND.SetFeatureMark:
      ports.setFeatureMarked?.(intent.featureId, intent.marked);
      return;
    case FLOW_KIND.MarkSubtree:
      ports.markSubtree?.(intent.featureId);
      return;
    case FLOW_KIND.ReparentMarked:
      ports.reparentMarked?.(intent.featureIds);
      return;
    case FLOW_KIND.BulkKindLabel:
      ports.bulkKindLabel?.(intent.featureIds);
      return;
    case FLOW_KIND.EndHere:
      // 存在しない対象は、存続期間のコマンドの側が断る。
      ports.endHere?.(intent.featureId);
      return;
    default:
      return assertNever(intent);
  }
}

/** 選択も移すので、存在しない地物なら何もしない。 */
function armToolOnLive(tool: ToolId, featureId: FeatureId, ports: MenuLaunchPorts): void {
  if (!featureExistsAt(ports.getRoot(), ports.getTime(), featureId)) return;
  ports.armEditTool(tool, featureId);
}
