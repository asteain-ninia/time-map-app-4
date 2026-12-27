// U25 — ring-edit (穴 / 飛び地 の追加・削除) UI strings (FR-22 / FR-24 / FR-92 /
// FR-115, NFR 5.7).
//
// All user-facing ring-edit text lives here as a single source so the controller /
// hook select by key and the copy is testable (教訓 5.19 / 5.26 同一文言を UI とテスト
// で共有). No component embeds a bare literal inline.

import type { PoleSide } from '../../domain/ring';
import { ADD_STRINGS, poleSideName } from '../add/strings';

export const RING_EDIT_STRINGS = {
  /** Guide: pick the target face whose rings to edit (no face selected yet). */
  guideSelectTarget: '穴・飛び地を追加する面をクリック',
  /** Guide while placing the new ring's vertices (add sub-mode, face chosen). */
  guideDrawRing:
    '頂点をクリックして配置（面の内側なら穴、外側なら飛び地。3 点以上で確定できます）',
  /** 1〜2 点置いた後の案内。`n` は足りない数。「一周の輪郭」は隣の［一周の輪郭にする］のこと。1 行に収まる長さにする。 */
  guideDrawRingMore: (n: number): string => `あと ${String(n)} 点か一周の輪郭で閉じる`,
  /** 確定できる点数になった後の案内。角括弧の中は `confirmRing` と同じ名前。 */
  guideDrawRingReady: '頂点を追加するか、［リングを確定］を押してください。',
  /** 描いた輪が世界を一周するときの案内（FR-07）。`side` は内側（穴なら穴、飛び地なら土地）になる極の側。 */
  guideDrawRingCircling: (hole: boolean, side: PoleSide): string =>
    `一周（${poleSideName(side)}が${hole ? '穴' : '土地'}）。頂点を追加するか、［リングを確定］を押してください。`,
  /**
   * 描いている輪が穴・飛び地の制約（FR-25）に反しているときの知らせ。頂点が 1〜2 個の間も出るので、{@link guideDrawRingMore}
   * と同じくらい短くし、窓の幅が 1280px でも 1 行に収める。飛び地が重なる相手は外周のことも別の飛び地のこともあるので、
   * 「この面」と言う。
   */
  breaks: {
    'hole-leaves-outer': '穴が外周からはみ出しています',
    'enclave-leaves-hole': '飛び地が穴からはみ出しています',
    'holes-cross': '穴と穴が重なっています',
    'enclaves-cross': '飛び地がこの面と重なっています',
  },
  /** 置いた線は制約に反していないが、最後の頂点と最初の頂点をつなぐと反するときの知らせ。 */
  breaksOnClosing: {
    'hole-leaves-outer': 'このまま閉じると、穴が外周からはみ出します',
    'enclave-leaves-hole': 'このまま閉じると、飛び地が穴からはみ出します',
    'holes-cross': 'このまま閉じると、穴と穴が重なります',
    'enclaves-cross': 'このまま閉じると、飛び地がこの面と重なります',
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
  // 「領土リング」は内部語である。画面の第一表記は §H.1 のとおり「外周／穴／飛び地」で、
  // 消せるのは穴と飛び地だけなので、その 2 つを名指しする（増分 5 の手直し E2）。
  /** Guide: pick the face whose ring to delete (delete sub-mode, no face chosen yet). */
  guideSelectDeleteTarget: '穴・飛び地を削除する面をクリック',
  /** Guide in the delete sub-mode: click inside a ring to remove it. */
  guideDeleteRing: '削除したい穴または飛び地の内側をクリックしてください。',
  /** 世界を一周する海岸線を持つ面での {@link guideDeleteRing}。海岸線の外側の海も削除できる。 */
  guideDeleteRingOrSea: '削除する穴・飛び地・海の内側をクリック',
  /**
   * The target-selection click missed every face (教訓 5.12: 無反応にしない). The
   * production hit-test is 穴透過, so the 面 must be picked on its SOLID fill — a
   * click in a hole void or off the map surfaces this instead of doing nothing.
   */
  faceNotFound: '面が見つかりませんでした。対象の面の塗りつぶし部分をクリックしてください。',
  /** The clicked feature was not an individual leaf face (aggregate / point / line). */
  selectLeafTarget: '末端地物を選択してください。',
  /** Confirm the drafted ring (穴 / 飛び地)。語は設計書 §C.4 の［輪郭を確定］を「リング」へ寄せた（2026-11-03 の裁定）。 */
  confirmRing: 'リングを確定',
  /** 頂点取り消し (FR-78)。語は設計書 §C.4 の［1 つ戻す］に揃える（増分 5 の手直し E2）。 */
  undoVertex: '1 つ戻す',
  /**
   * Grid snap toggle (FR-78)。同じオプションバーの右に、グリッドの表示を切り替える［グリッド］があるので、
   * 吸着のほうだと分かる名前にする（B777）。
   */
  gridSnap: 'グリッドに吸着',
  /**
   * Cancel the whole ring-edit operation。確定欄（176px）の語は **5 道具とも「キャンセル」**に
   * 揃える（増分 5 の手直し E2。`ui/add/strings.ts` の `ADD_STRINGS.cancel` が先例）。
   */
  cancel: 'キャンセル',
  /**
   * Toggle between add (穴 / 飛び地追加) and delete (穴 / 飛び地削除) sub-modes.
   * 「リング」「モード」はどちらも §H.1 に無い内部語なので、**何が起きるか**をそのまま言う
   * （増分 5 の手直し E2）。
   */
  switchToDelete: '穴・飛び地を削除',
  switchToAdd: '穴・飛び地を追加',
  /**
   * 対象欄（240px）の頭に出す段階表示（設計書 §C.4 / バグ狩り #9）。**「手順」の 2 文字を
   * 必ず前に付ける** ―― 「1/2」だけだと「2 件中 1 件」と読み違えられる（§O の B-23）。
   *
   * 輪郭の道具の段は {@link RING_EDIT_STEP_COUNT} 個（1 = 面を選ぶ / 2 = 輪郭を描く・
   * 消す輪郭を押す）。設計書 §C.4 の「手順 1/2 対象の面: バアカ」と同じ数である。
   */
  stage: (step: number): string => `手順 ${String(step)}/${String(RING_EDIT_STEP_COUNT)}`,
  /**
   * リングの種類の画面表記（設計書 §H.1: 外周／穴／飛び地）。**「領土リング」は内部語**
   * なので出さない。消す前の確認（増分 7 の中身 7）で使う。
   */
  ringKindHole: '穴',
  ringKindTerritory: '外周・飛び地',
  /** ConflictPaused status (FR-62). 分ける・穴あけと同じ文。 */
  conflictPaused: '重なりの解決待ちです。',
} as const;

/** 輪郭の道具の段数（設計書 §C.4 の「手順 n/m」の m）。1 = 面を選ぶ / 2 = 輪郭を描く。 */
export const RING_EDIT_STEP_COUNT = 2;

/**
 * Map a domain {@link RingRejectKind} to a user-facing Japanese message (教訓 5.12 /
 * 5.26). Every reject reason the add / delete commands can return is covered so a
 * refusal always surfaces an honest reason rather than a raw enum (FR-115).
 */
export const RING_REJECT_MESSAGES = {
  'too-few-vertices': 'リングには 3 点以上の頂点が必要です。',
  'no-enclosing-territory': '穴を作成できる領土が見つかりませんでした。領土の内側をクリックしてください。',
  'hierarchy-invalid': 'リングの階層構造が不正になるため、この形は確定できません。',
  'target-not-found': '対象のリングが見つかりませんでした。',
  // N-51 / 技術方針 §6.8。この道具は利用者が頂点を打つ道具なので、追加の道具と同じ
  // 「途中に点を打つ」という次の手をそのまま案内できる (文言も追加と同趣旨で揃える)。
  'long-edge':
    'この辺は世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',
  // 世界を一周する輪郭（FR-07）を確定できない理由。
  'pole-point': ADD_STRINGS.polePointRefused,
  'same-longitude': ADD_STRINGS.sameLongitudeRefused,
  // 極に触れる輪を読めない理由。
  'no-area': ADD_STRINGS.noAreaRefused,
  'poles-adjacent': ADD_STRINGS.polesAdjacentRefused,
  'poles-unclosed': ADD_STRINGS.polesUnclosedRefused,
  'self-intersecting': '輪郭が自己交差しています。交差しない形状にしてください。',
  // 増分 3 の手直し 2 回目: 確定の関門（U24）が断ったときの理由。これまでは黙って
  // 下書きを捨てていたので、利用者から見ると「確定を押しても何も起きない」だった。
  'confirm-long-drag':
    'この形には世界を半周以上する辺が含まれるため、保存できません（1 辺で経度 180 度以上）。頂点をより近くに配置してください。',
  'confirm-outside-world':
    '世界の外には配置できません（北緯 90 度より上、南緯 90 度より下）。地図内に移動してください。',
} as const;
