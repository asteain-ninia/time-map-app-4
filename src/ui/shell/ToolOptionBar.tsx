// 追加モードと測量のとき以外に、オプションバーへツール名・対象・次の一手の案内を渡す部品。描画する
// ものは無い。
//
// 帯を持てるのは 1 つだけで、持った瞬間に中身は空になる（`option-bar.ts` の `claim`）。追加モードは
// `AddToolController`、測量中は `SurveyOptionBar` が持つ。

import { useEffect } from 'react';
import { useStore } from 'zustand';
import type { StoreApi } from 'zustand/vanilla';

import { FEATURE_KIND, featureDisplayName, type Feature } from '../../domain/feature';
import type { FeatureId } from '../../domain/ids';
import type { TimePoint } from '../../domain/time/time-point';
// `ui/property/index.ts` から読むと循環参照になるので、`messages.ts` を直接読む。
import { featureKindJaLabel } from '../property/messages';
import { EDIT_MODE, type ToolId } from '../state/session';
import type { SessionStore } from '../state/store';

import type { OptionBarStore } from './option-bar';
import { useOptionBarEpoch } from './useToolBarChrome';
import { EDIT_TOOL_STRINGS } from './strings';
import { TOOL_ID, editToolName } from './tools';

/**
 * 対象欄を自ら書き込むツール。ここから `activeFeature` の名前を書き込むと、ツールが書き込んだ対象を
 * 消してしまう。
 */
const TOOLS_WITH_OWN_TARGET: ReadonlySet<ToolId> = new Set<ToolId>([
  TOOL_ID.EditReparent,
  TOOL_ID.EditMerge,
  // 分割・輪郭・穴あけは、ツールで対象を選ぶまで空にする。`activeFeature` の名前を出すと、
  // まだ選んでいないのに選んだように見える。
  TOOL_ID.EditKnife,
  TOOL_ID.EditRing,
  TOOL_ID.EditDrill,
]);

export interface ToolOptionBarProps<S> {
  /** セッションストア。道具・モード・選択・年・ドメインをここから読む。 */
  readonly store: StoreApi<SessionStore<S>>;
  readonly optionBar: OptionBarStore;
  /** いまの年に存在する地物を id から引く。渡し忘れると対象欄が空のままになるので必須。 */
  readonly resolveFeature: (
    domain: S,
    time: TimePoint,
    featureId: FeatureId,
  ) => Feature | undefined;
  /**
   * 選択したまま、いまの年には存在しない地物の名前を引く。名前が無ければ `{ name: null }`、
   * 分からなければ null。
   */
  readonly describeAbsent?: (
    domain: S,
    time: TimePoint,
    featureId: FeatureId,
  ) => { readonly name: string | null } | null;
}

/** 対象欄の文。例「アアウェン州（面・州）」。 */
export function describeOptionBarTarget(feature: Feature): string {
  const name = featureDisplayName(feature);
  const kind = featureKindJaLabel(feature.kind);
  const kindLabel = feature.kindLabel;
  // 空かどうかは長さで決める（空文字の種別ラベルで「・」だけが残らないように）。
  if (kindLabel === undefined || kindLabel.length === 0) {
    return EDIT_TOOL_STRINGS.target(name, kind);
  }
  return EDIT_TOOL_STRINGS.targetWithKindLabel(name, kind, kindLabel);
}

export function ToolOptionBar<S>(props: ToolOptionBarProps<S>): null {
  const { store, optionBar, resolveFeature, describeAbsent } = props;

  // 必要な値だけを選ぶ。カメラやカーソルが動いても描き直さない。
  const mode = useStore(store, (s) => s.mode);
  const activeTool = useStore(store, (s) => s.activeTool);
  const activeFeature = useStore(store, (s) => s.activeFeature);
  const domain = useStore(store, (s) => s.domain);
  const currentTime = useStore(store, (s) => s.currentTime);

  // オプションバーを保持するのは、追加モードでも測量中でもないとき。ツールを選んでいないときや閲覧
  // モードでも、選んだ地物の名前を表示するために保持する。
  const surveyActive = useStore(store, (s) => s.survey.active);
  const holdsBar = mode !== EDIT_MODE.Add && !surveyActive;

  // ツール名。無ければ null を渡し、帯の既定の表示に任せる。
  const toolName = holdsBar && activeTool !== null ? editToolName(activeTool) : null;

  // 対象をツールの側が書いている間は、ここでは触らない。
  const toolPushesOwnTarget = activeTool !== null && TOOLS_WITH_OWN_TARGET.has(activeTool);

  // 選んでいる地物の説明。無ければ null。
  const showsTarget = holdsBar && !toolPushesOwnTarget && activeFeature !== null;
  const feature = showsTarget ? resolveFeature(domain, currentTime, activeFeature) : undefined;
  const targetName = showsTarget
    ? describeTargetOf(feature, describeAbsent?.(domain, currentTime, activeFeature) ?? null)
    : null;
  const idleNextStep = feature === undefined ? null : dragGuideOf(activeTool, feature);

  // ツールが替わるたびに作り直し、前のツールの中身を空にする。ツールを外しただけでは解放しない。
  useEffect(() => {
    if (!holdsBar) return;
    const owner = {};
    return optionBar.claim(owner);
    // `activeTool` が依存に要るのは、ツールの切り替えで持ち直すため。
  }, [optionBar, holdsBar, activeTool]);

  // ツール名と対象を渡す。選択を外したときも、前の名前が残らないように null を渡す。
  // オプションバーが作り直されて空になったら渡し直す。
  const optionBarEpoch = useOptionBarEpoch(optionBar);
  useEffect(() => {
    if (!holdsBar) return;
    optionBar.setToolName(toolName);
    if (toolPushesOwnTarget) return;
    // 段階表示（「手順 1/3」）を持つのは複数段の道具だけなので、ここでは常に null。
    optionBar.setTarget(null, targetName);
    optionBar.setIdleNextStep(idleNextStep);
  }, [optionBar, optionBarEpoch, holdsBar, toolName, toolPushesOwnTarget, targetName, idleNextStep]);

  return null;
}

/** 地物を選んだ後の、［頂点］［移動］の案内。ほかのツールは null。 */
function dragGuideOf(tool: ToolId | null, feature: Feature): string | null {
  if (tool === TOOL_ID.EditMove) return EDIT_TOOL_STRINGS.nextStepMove;
  if (tool !== TOOL_ID.EditVertex) return null;
  switch (feature.kind) {
    case FEATURE_KIND.Aggregate:
      return EDIT_TOOL_STRINGS.nextStepVertexAggregate;
    case FEATURE_KIND.Point:
      return EDIT_TOOL_STRINGS.nextStepVertexPoint;
    case FEATURE_KIND.Line:
    case FEATURE_KIND.Leaf:
      return EDIT_TOOL_STRINGS.nextStepVertex;
  }
}

/** 引けなかった地物は名前を出さない。内部の id は見せない。 */
function describeTargetOf(
  feature: Feature | undefined,
  absent: { readonly name: string | null } | null,
): string | null {
  if (feature !== undefined) return describeOptionBarTarget(feature);
  // 選んだまま存在しない年。状態行・右の欄では「選んだまま」と表記するので、それに揃える。
  return absent === null ? null : EDIT_TOOL_STRINGS.targetAbsent(absent.name);
}
