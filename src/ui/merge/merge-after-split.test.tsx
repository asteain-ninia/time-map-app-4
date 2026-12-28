// B135 — 分けてできた片を、切った年より後の年で結ぶ（`docs/現状.md` の B135、2026-11-01 の探索）。
//
// 症状: 3000 年に国を分けると、新しい片の飾りの開始年／終了年（`attributes.startYear /
// endYear`）は名前を入れる欄が「いま見ている年」を書くので 3000 / 3000 になる。3200 年へ
// 動いて片どうしを結ぼうとすると、結合の前提の判定が錨ではなくこの飾りの年を読んで
// 「対象時間に存在しない」と断り、［結合を確定］が押せなかった。
//
// 正本は錨である（素性欄の「飾りの開始年／終了年」の注記＝裁定 §N-5 の (A)、追加の欄の
// 「実際の存続は錨が決める」）。結合の判定へ渡す地物の集まりは `featuresAt`（錨を
// `resolveAt` で引いたその年の切り口）なので、そこに居る地物は全部その年に存在する。
// この検査は、実際の分割の経路（刃物の組み立て → 生の結合）で片を作り、3200 年の切り口で
// 前提の判定と編集案の組み立てが通ることを確かめる。直す前のコードでは赤になる。

import { describe, expect, it } from 'vitest';

import { createBasicAttributes } from '../../domain/attributes';
import { createCoordinate } from '../../domain/coordinate';
import { PROCESS_STATUS } from '../../domain/consistency/index';
import { applyAddProposal } from '../../domain/editing/apply-add-proposal';
import { COLOR, freshIdPorts, unitSquare } from '../../domain/knife/fixtures';
import { createOpenKnifeLine } from '../../domain/knife/knife-line';
import {
  INHERITANCE_SIDE,
  createInheritanceChoice,
  toEditProposal,
} from '../../domain/knife/proposal';
import { executeSplit } from '../../domain/knife/split-geometry';
import { MERGE_STATUS } from '../../domain/merge/proposal';
import { validateMergePreconditions } from '../../domain/merge/precondition';
import { allowedMergeParentCandidates } from '../../domain/merge/candidates';
import { parentNone, propertyInherit } from '../../domain/merge/decision';
import { timePointYear } from '../../domain/time/time-point';
import { asFeatureId, type FeatureId } from '../../domain/ids';

import { createLiveKnifeBinding } from '../consistency-binding';
import type { DomainRoot } from '../consistency-context';
import { featuresAt, verticesAt } from '../live-lookup';
import { mergeOnScreen, splitOnScreen } from '../../test-support/screen-proposals';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

function emptyProject(): DomainRoot {
  return {
    histories: [],
    settings: {
      calendarId: 'gregorian',
      gridSpacingDeg: 10,
      snapDistancePx: 50,
      autoColorDefault: true,
    },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
}

const CUT_YEAR = 3000;
const LATER_YEAR = 3200;

/**
 * 0 年から続く正方形の国を 3000 年に縦に分け、確定した状態を返す。新しい片の飾りの年は、
 * 名前を入れる欄（`AddPropertyForm`）が書くのと同じ「切った年 / 切った年」にする。
 */
function splitAtCutYear(): { root: DomainRoot; inheritorId: FeatureId; pieceId: FeatureId } {
  // [0,10]² の国。飾りの年は実データの元からある国と同じ 0 / 9999 にする。
  const { feature: square, store } = unitSquare('kuni');
  const feature = { ...square, attributes: createBasicAttributes('国', 0, 9999) };
  let root: DomainRoot = applyAddProposal(emptyProject(), {
    featureId: feature.id,
    anchorTime: timePointYear(0),
    snapshot: { feature, vertices: [...store.byId.values()], sharedCandidateIds: new Map() },
  });

  const line = createOpenKnifeLine([createCoordinate(4, -5), createCoordinate(4, 15)]);
  const result = executeSplit(feature, store, line);
  if (result === undefined) throw new Error('分割できる線のはず');
  const split = splitOnScreen(root, timePointYear(CUT_YEAR), {
    target: feature,
    store: store.byId,
    result,
    choice: createInheritanceChoice(INHERITANCE_SIDE.A),
    nonInherited: { attributes: createBasicAttributes('片', CUT_YEAR, CUT_YEAR), color: COLOR },
    ids: freshIdPorts(),
  });
  const binding = createLiveKnifeBinding({ getRoot: () => root });
  const outcome = binding.startProcess(toEditProposal(split, timePointYear(CUT_YEAR)));
  if (outcome.status !== PROCESS_STATUS.Committed) {
    throw new Error(`分割が確定しなかった: ${outcome.status}`);
  }
  root = outcome.state;
  return { root, inheritorId: feature.id, pieceId: split.newFeature.id };
}

describe('B135: 3000 年に分けた片を 3200 年に結ぶ', () => {
  it('3200 年の切り口に両方の片が居る（錨が正本）', () => {
    const { root, inheritorId, pieceId } = splitAtCutYear();
    const ids = featuresAt(root, timePointYear(LATER_YEAR)).map((f) => f.id);
    expect(ids).toContain(inheritorId);
    expect(ids).toContain(pieceId);
    // 飾りの年は切った年のまま（値は直さない。読む側が錨に寄る）。
    const piece = featuresAt(root, timePointYear(LATER_YEAR)).find((f) => f.id === pieceId);
    expect(piece?.attributes.startYear).toBe(CUT_YEAR);
    expect(piece?.attributes.endYear).toBe(CUT_YEAR);
  });

  it('切った年（3000 年）なら前提の判定が通る（症状の出ない入力）', () => {
    const { root, inheritorId, pieceId } = splitAtCutYear();
    const features = featuresAt(root, timePointYear(CUT_YEAR));
    expect(validateMergePreconditions(features, [inheritorId, pieceId]).ok).toBe(true);
  });

  it('後の年（3200 年）でも前提の判定が通り、編集案が組み上がる（症状の出る入力）', () => {
    const { root, inheritorId, pieceId } = splitAtCutYear();
    const at = timePointYear(LATER_YEAR);
    const features = featuresAt(root, at);
    const verdict = validateMergePreconditions(features, [inheritorId, pieceId]);
    expect(verdict).toEqual({ ok: true });

    const proposal = mergeOnScreen(root, at, {
      features,
      vertices: verticesAt(root, at),
      targetIds: [inheritorId, pieceId],
      parentDecision: parentNone,
      propertyDecision: propertyInherit(inheritorId),
      ids: freshIdPorts(),
    });
    expect(proposal.status).toBe(MERGE_STATUS.Proposal);
  });

  it('切り口に居ない地物は「その年に存在しない」として断る', () => {
    const { root, inheritorId } = splitAtCutYear();
    const features = featuresAt(root, timePointYear(LATER_YEAR));
    const verdict = validateMergePreconditions(features, [inheritorId, asFeatureId("居ない")]);
    expect(verdict.ok).toBe(false);
    if (!verdict.ok) expect(verdict.featureIds).toEqual([asFeatureId('居ない')]);
  });

  it('上位領域の候補も飾りの年で隠れない（0 年に加えた国が 3200 年の候補に出る）', () => {
    const { root, inheritorId, pieceId } = splitAtCutYear();
    const at = timePointYear(LATER_YEAR);
    // 飾りの年が 0 / 0 の別の国を 0 年に加える（追加の欄が 0 年に書く値と同じ）。
    const { feature: other, store } = unitSquare('tonari');
    const otherFeature = { ...other, attributes: createBasicAttributes('隣', 0, 0) };
    const withOther = applyAddProposal(root, {
      featureId: otherFeature.id,
      anchorTime: timePointYear(0),
      snapshot: { feature: otherFeature, vertices: [...store.byId.values()], sharedCandidateIds: new Map() },
    });
    const candidates = allowedMergeParentCandidates(featuresAt(withOther, at), [inheritorId, pieceId]);
    expect(candidates.map((c) => c.featureId)).toContain(otherFeature.id);
  });
});
