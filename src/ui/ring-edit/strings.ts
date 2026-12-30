// 穴と飛び地を追加・削除するツールの文。

import type { PoleSide } from '../../domain/ring';
import { ADD_STRINGS, poleSideName } from '../add/strings';

export const RING_EDIT_STRINGS = {
  /** 面を選ぶ前の案内。 */
  guideSelectTarget: '穴・飛び地を追加する面をクリック',
  /** 輪を描いている間の案内。 */
  guideDrawRing:
    '頂点をクリックして配置（面の内側なら穴、外側なら飛び地。3 点以上で確定できます）',
  /**
   * 点が 1〜2 個のときの案内。`n` は足りない数。「一周の輪郭」は、隣の［一周の輪郭にする
   * ］のこと。1 行に収まる長さにする。
   */
  guideDrawRingMore: (n: number): string => `あと ${String(n)} 点か一周の輪郭で閉じる`,
  /** 確定できる点数になった後の案内。角括弧の中は `confirmRing` と同じ名前。 */
  guideDrawRingReady: '頂点を追加するか、［リングを確定］を押してください。',
  /** 描いた輪が世界を一周するときの案内。`side` は、内側になる極の側。 */
  guideDrawRingCircling: (hole: boolean, side: PoleSide): string =>
    `一周（${poleSideName(side)}が${hole ? '穴' : '土地'}）。頂点を追加するか、［リングを確定］を押してください。`,
  /**
   * 描いている輪が、穴・飛び地の決まりに反しているときの知らせ。点が 1〜2 個でも出るので、
   * 窓の幅が 1280px でも 1 行に収める。重なる相手は外周のことも別の飛び地のこともあるので、
   * 「この面」と言う。
   */
  breaks: {
    'hole-leaves-outer': '穴が外周からはみ出しています',
    'enclave-leaves-hole': '飛び地が穴からはみ出しています',
    'holes-cross': '穴と穴が重なっています',
    'enclaves-cross': '飛び地がこの面と重なっています',
  },
  /** 最後の点と最初の点をつなぐと反するときの知らせ。1 行に収まるのは 14 字まで。 */
  breaksOnClosing: {
    'hole-leaves-outer': '閉じると外周からはみ出します',
    'enclave-leaves-hole': '閉じると穴からはみ出します',
    'holes-cross': '閉じるとほかの穴と重なります',
    'enclaves-cross': '閉じるとこの面と重なります',
  },
  /** 制約に反したまま［リングを確定］を押したときに出す、確定できない理由。 */
  breakReasons: {
    'hole-leaves-outer': '穴が外周からはみ出すため、確定できません。',
    'enclave-leaves-hole': '飛び地が穴からはみ出すため、確定できません。',
    'holes-cross': '穴と穴が重なるため、確定できません。',
    'enclaves-cross': '飛び地がこの面と重なるため、確定できません。',
  },
  /** {@link breakReasons} の続き。 */
  breakRemedy: '［1 つ戻す］を押し、頂点を配置し直してください。',
  breakRemedyOnClosing: '頂点を追加するか、［1 つ戻す］を押して配置し直してください。',
  /** 削除する輪のある面を選ぶ前の案内。 */
  guideSelectDeleteTarget: '穴・飛び地を削除する面をクリック',
  /** 削除する輪を押す前の案内。 */
  guideDeleteRing: '削除したい穴または飛び地の内側をクリックしてください。',
  /** 世界を一周する海岸線のある面での {@link guideDeleteRing}。海岸線の外側の海も消せる。 */
  guideDeleteRingOrSea: '削除する穴・飛び地・海の内側をクリック',
  /** 面が無い所を押した。穴は通り抜けるので、塗った所を押してもらう。 */
  faceNotFound: '面が見つかりませんでした。対象の面の塗りつぶし部分をクリックしてください。',
  /** 末端の地物の面ではなかった。 */
  selectLeafTarget: '末端地物を選択してください。',
  /** 描いた輪を確定する。 */
  confirmRing: 'リングを確定',
  /** 点を 1 つ戻す。 */
  undoVertex: '1 つ戻す',
  /** 同じオプションバーに、グリッドの表示の［グリッド］もあるので、吸着だと分かる名前にする。 */
  gridSnap: 'グリッドに吸着',
  /** 全部やめる。 */
  cancel: 'キャンセル',
  /** 追加と削除を切り替える。 */
  switchToDelete: '穴・飛び地を削除',
  switchToAdd: '穴・飛び地を追加',
  /** 対象の欄の頭に出す段階。「1/2」だけだと「2 件中 1 件」と読めるので、「手順」を付ける。 */
  stage: (step: number): string => `手順 ${String(step)}/${String(RING_EDIT_STEP_COUNT)}`,
  /** 輪の種類の名前。 */
  ringKindHole: '穴',
  ringKindTerritory: '外周・飛び地',
  /** 重なりの解決を待っているとき。 */
  conflictPaused: '重なりの解決待ちです。',
} as const;

/** 段の数。1 = 面を選ぶ、2 = 輪郭を描くか、消す輪を押す。 */
export const RING_EDIT_STEP_COUNT = 2;

/** 追加と削除が断られた理由。{@link RingRejectKind} の全部に文がある。 */
export const RING_REJECT_MESSAGES = {
  'too-few-vertices': 'リングには 3 点以上の頂点が必要です。',
  'no-enclosing-territory': '穴を作成できる領土が見つかりませんでした。領土の内側をクリックしてください。',
  'hierarchy-invalid': 'リングの階層構造が不正になるため、この形は確定できません。',
  'target-not-found': '対象のリングが見つかりませんでした。',
  // 面の追加と同じく、途中に点を打つよう案内する。
  'long-edge':
    'この辺は世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',
  // 世界を一周する輪郭を確定できない理由。
  'pole-point': ADD_STRINGS.polePointRefused,
  'same-longitude': ADD_STRINGS.sameLongitudeRefused,
  // 極に触れる輪を読めない理由。
  'no-area': ADD_STRINGS.noAreaRefused,
  'poles-adjacent': ADD_STRINGS.polesAdjacentRefused,
  'poles-unclosed': ADD_STRINGS.polesUnclosedRefused,
  'self-intersecting': '輪郭が自己交差しています。交差しない形状にしてください。',
  // 確定の検査で断られた理由。
  'confirm-long-drag':
    'この形には世界を半周以上する辺が含まれるため、保存できません（1 辺で経度 180 度以上）。頂点をより近くに配置してください。',
  'confirm-outside-world':
    '世界の外には配置できません（北緯 90 度より上、南緯 90 度より下）。地図内に移動してください。',
} as const;
