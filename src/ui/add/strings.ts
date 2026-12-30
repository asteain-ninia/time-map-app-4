// U23 — add-tool Japanese UI strings (FR-115 / FR-117, 日本語のみ UI / NFR 5.7).
//
// All user-facing text for the add flow is collected here as constants (技術方針
// §5.5: 文言を定数モジュールへ集約). The rejection mapping turns the domain's
// machine-readable reject kinds into Japanese messages; a serious internal
// inconsistency appends the「開発者へ報告してください」guidance (FR-117).

import {
  SHAPE_REJECT,
  type ShapeRejection,
} from '../../domain/add/index';
import { POLE_SIDE, type PoleSide } from '../../domain/ring';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';

/**
 * 保存の進み具合の間に頼まれて、行わなかった操作の種類（B446・B489）。`other` は、持ち替え・
 * 年の移動・鍵のどれでもない頼み（測量を始める、右の欄の操作など）。
 */
export type SaveNavigationKind = 'tool' | 'time' | 'lock' | 'other';

/** 極の側の呼び方。 */
export const poleSideName = (side: PoleSide): string => (side === POLE_SIDE.North ? '北極側' : '南極側');

export const ADD_STRINGS = {
  noParentLand: '描いた範囲に上位領域の土地がないため、追加できません。上位領域を選び直してください。',
  cropFailed: '上位領域との境界を計算できないため、追加できません。描く範囲を変更してください。',
  // 確定欄（176px）のラベル。**設計書 §C.4 の語**に揃える（増分 3 の手直し C1）。
  // 実測で［面を閉じて確定］＋［追加をキャンセル］は 176px からはみ出していた。
  // 欄の名前が「確定」なので、ラベルに「確定」を繰り返さず、その道具で何が起きるかだけを言う。
  completeLine: '線を確定',
  completeFace: '閉じて確定',
  completePoint: '点を確定',
  cancel: 'キャンセル',
  /** 保存が断られた画面から、点を打つ局面へ戻るボタン（B491）。分割・穴あけも同じ文を使う（B508）。 */
  backToDrawing: '戻って編集',
  undoVertex: '1 つ戻す',
  // property form
  formTitle: '新しい地物',
  fieldName: '名前',
  // 欄名は素性欄（`ui/property/messages.ts`）と揃えて「種別」にする（増分 3 の手直し F2）。
  // 同じ値（FR-40 の種別ラベル）を画面の 2 か所で違う名前で呼んでいた。
  fieldKindLabel: '種別',
  fieldKindLabelHint: '国・州・島 など',
  // 用語集（要件定義書 §6）の語は「上位領域」「最上位」である。「親領域／親なし／上位領域なし」は使わない（B44）。
  fieldParent: '上位領域',
  parentNone: '最上位（上位領域を持たない）',
  /** その年に存在しない集約地物の候補への添え書き（所属変更と同じ言い方）。 */
  parentAbsentNote: (name: string, thisTime: string): string => `${name}（${thisTime}は存在しません）`,
  /** B893: 子を追加すると存続期間も変わり得るので、追加前の記録についての表示とする。 */
  parentEndNote: (name: string, end: string, withChildren: boolean): string =>
    `${name}（現在の記録では${end}で${withChildren ? '下位領域も一緒に' : ''}終了）`,
  save: '保存',
  /** 保存が走っている間の［保存］の文（B39 の直し。分割の「分割しています…」と同じ器）。 */
  saving: '保存しています…',
  /** 保存で捨てる確認が不要になり、待っていた操作は実行しなかった（B446・B489）。 */
  saveNavigationNotApplied: (kind: SaveNavigationKind): string => {
    switch (kind) {
      case 'tool':
        return '保存中のため、ツールの切り替えは行いませんでした。保存が終わってから、もう一度切り替えてください。';
      case 'time':
        return '保存中のため、年の移動は行いませんでした。もう一度移動してください。';
      case 'lock':
        return '保存中のため、「閲覧のみ」への切り替えは行いませんでした。もう一度切り替えてください。';
      case 'other':
        return '保存中のため、操作は実行されませんでした。もう一度行ってください。';
    }
  },
  // FR-62 の一時停止。「空間的な競合」は内部語なので、起きたことをそのまま言う。
  conflictPaused:
    '他の地物と重なっています。重なりの解決を行ってください。',

  // --- 増分 3（吸着・拒否理由・N-51）。オプションバーの「次の一手」欄へ出す文 ---

  /** 面を描いている間の案内（設計書 §C.4 の表）。窓の幅が 1280px でも 1 行に収まる長さにする（B779）。 */
  nextStepFace: '点を追加するか、Enter キーで閉じて確定します',
  /** 面を描き始める前（頂点 0 個）の案内。 */
  nextStepFaceEmpty: '地図をクリックして頂点を配置します',
  /** 面がまだ閉じられない（頂点 1〜2 個）ときの案内。`n` は足りない数。「一周の輪郭」は隣の［一周の輪郭にする］のこと。1 行に収まる長さにする。 */
  nextStepFaceMore: (n: number): string => `あと ${String(n)} 点か一周の輪郭で閉じる`,
  nextStepLine: 'Enter キーで確定します',
  /** 線がまだ確定できない（頂点 1 個）ときの案内。`n` は足りない数。 */
  nextStepLineMore: (n: number): string => `あと ${String(n)} 点で確定できます`,
  nextStepLineEmpty: '地図をクリックして頂点を配置します',
  nextStepPointEmpty: '地図をクリックして点を配置します',
  /** 点を置いた後の案内。 */
  nextStepPoint: '［点を確定］を押すか、Enter キーで確定します',
  /** 道具名（オプションバーの 112px の区画）。 */
  toolNameFace: '▱ 面を描く',
  toolNameLine: '╱ 線を描く',
  toolNamePoint: '· 点を配置',
  /** 対象欄（240px）。`n` は打った頂点の数。 */
  targetVertices: (n: number): string => `頂点 ${n} 個（未確定）`,
  /** 対象欄（240px）。土地の側を選べる輪郭のとき。`state` は {@link circlingState} か {@link poleSpanState} の文。 */
  targetLandSide: (n: number, state: string): string => `頂点 ${n} 個・${state}`,
  /** 対象欄（240px）。形を確定したあと（素性を入力している局面）。 */
  targetVerticesConfirmed: (n: number): string => `頂点 ${n} 個（確定済み）`,
  /** 素性を入力している局面の「次の一手」（設計 S3-4）。 */
  nextStepPropertyForm: '名前を入力して［保存］を押してください',
  /** D1: 打ちかけが捨てられたことの報せ（状態行の「直前の結果」）。 */
  draftDiscarded: DRAFT_DISCARD_STRINGS.discarded,

  /** 設定欄に出す「何年の姿として記録されるか」（G-8 / W-2）。 */
  recordYear: (year: string): string => `記録する年: ${year}`,

  /**
   * FR-29 の拒否（現状は `return current` の無反応 ＝ 現状分析 C1）。
   * **他の面の内側には面の頂点を置けない**。名前が分かるときは名前を出す。
   */
  insideTerminalRefused: (where: string): string =>
    `ここは${where}の内側です。面の頂点は他の面の内側に配置できません。外側をクリックするか、分割ツールを使用してください。`,
  insideTerminalRefusedUnnamed:
    'ここは既存の面の内側です。面の頂点は他の面の内側に配置できません。外側をクリックするか、分割ツールを使用してください。',

  /** 同じ頂点へ 2 回続けて吸着しようとしたとき（長さ 0 の辺を作らない）。 */
  snapAlreadyUsed: 'その頂点はすでに使用しています。別の場所をクリックしてください。',

  /**
   * 緯度 ±90 度の外（増分 3 の手直し A6。バグ狩り #3）。北極の上にも南極の下にも場所は無い。
   * 状態行が同じ場所で座標を「—」と出しているのに、クリックだけ通っていた。
   */
  outsideWorldRefused:
    '世界の外には配置できません（北緯 90 度より上、南緯 90 度より下）。地図内をクリックしてください。',

  /**
   * 入れ子（親の中に子を描く）だと分かったときの案内。カーソルを乗せている間に
   * 「次の一手」へ出して、**次の一手を予告する**（増分 3 の手直し B3）。
   */
  insideTerminalNesting: (name: string): string =>
    `ここは「${name}」の内側です。すべての頂点を内側に配置すると、「${name}」内の領域になります。`,
  insideTerminalNestingUnnamed:
    'ここは既存の面の内側です。すべての頂点を内側に配置すると、その面内の領域になります。',

  /**
   * 面積が無い形（増分 3 の手直し D7。バグ狩り #11）。一直線に並んだ 3 点で
   * 「自己交差しています」と案内されると、何を直せばよいのか分からない。
   */
  noAreaRefused: '面積がありません（3 点が一直線上にあります）。いずれか 1 点を移動してください。',

  /** N-51: 1 辺で経度 180 度以上を渡る辺（技術方針 §6.8）。 */
  longEdgeRefused:
    'この辺は世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',

  // --- 世界を一周する輪郭（FR-07） ---
  /** 点が 1〜2 個のとき、一周の輪郭と決めるボタン。 */
  circleWorld: '一周の輪郭にする',
  /** 土地になる側を入れ替えるボタン。一周の輪郭と、北極から南極まで届く面で使う。 */
  flipCirclingSide: '反対側にする',
  /** 一周の輪郭と、土地になっている側。 */
  circlingState: (side: PoleSide): string => `一周（${poleSideName(side)}が土地）`,
  /** 北極から南極まで届く面と、土地になっている側。 */
  poleSpanState: (narrow: boolean): string => `両極まで（${narrow ? '狭い' : '広い'}ほうが土地）`,
  /** 土地の側を選べる輪郭を描いている間の案内。隣に［反対側にする］が並ぶので、窓の幅が 1280px のとき使えるのは 160px である。 */
  nextStepLandSide: '土地の側を確認して確定',
  /** 極に頂点がある一周の輪郭。 */
  polePointRefused:
    '北極か南極（緯度 90 度）に頂点があるため、一周の輪郭を確定できません。極の頂点を取り消してください。極を含む面でも、極に頂点を配置する必要はありません。',
  /** 極に触れる輪郭を読めない理由（`pole-corner.ts` の `POLE_CORNER_PROBLEM`）。 */
  polesAdjacentRefused:
    '北極の頂点と南極の頂点が隣り合い、極へ向かう経線が決まらないため、確定できません。北極と南極の間に頂点を配置してください。',
  polesUnclosedRefused:
    '北極か南極に触れる輪郭が世界を一周し、囲む範囲が決まらないため、確定できません。北極か南極に配置する頂点を 1 か所だけにしてください。北極から南極まで届く面で、両側が同じ広さのときは、頂点を少しずらしてください。',
  /** 2 点の経度が同じで、一周する向きが決まらない。 */
  sameLongitudeRefused:
    '2 つの頂点の経度が同じため、一周の輪郭にできません。どちらかを取り消すか、経度の違う場所に頂点を追加してください。',

  /** 吸着したことの予告（設計書 §E.1 の V2「◯◯の頂点に合わせます」）。 */
  snapPreview: (name: string): string => `「${name}」の頂点に合わせます`,
  snapPreviewUnnamed: '既存の頂点に合わせます',

  // --- 吸着 ▾ ポップオーバー（設計書 §C.4） ---
  snapMenuLabel: '吸着',
  snapEnabled: '吸着する',
  snapVertex: '頂点',
  snapEdge: '辺',
  snapIntersection: '交点',
  snapNotYet: '現在は使用できません',
  snapTolerance: '許容範囲',
  snapToleranceUnit: 'px',
  gridSnapLabel: 'グリッド',

  carveEndNotice: (end: string): string => `新しい地物は${end}で終了します。`,
  carveMayEndEarlier: 'より古い年で重なりが見つかったときは、その解決のしかたによって、もっと早く終了することがあります。',
  /** G-8: 年代は「いま見ている年」を継ぐ。何年に記録されるかを押す前に見せる。 */
  eraFromCurrent: (year: string): string => `年代: ${year}（表示中の年から存在する地物として記録します）`,
} as const;

/**
 * Map a {@link ShapeRejection} to a Japanese message (FR-115). The too-few-
 * vertices message names the required minimum so the user knows what to do.
 */
/**
 * 吸着の予告の文（「次の一手」欄）。`name` は吸着先の頂点を持つ地物の名前で、引けなければ名前を言わない。
 * 地物の追加と、穴・飛び地の追加が同じ文を出す。
 */
export function snapPreviewText(name: string | null): string {
  return name === null || name === '' ? ADD_STRINGS.snapPreviewUnnamed : ADD_STRINGS.snapPreview(name);
}

export function shapeRejectionMessage(rejection: ShapeRejection): string {
  switch (rejection.kind) {
    case SHAPE_REJECT.TooFewVertices: {
      const required = rejection.required ?? 0;
      return `頂点が足りません。確定には${required}個以上の頂点が必要です。`;
    }
    case SHAPE_REJECT.SelfIntersecting:
      return '面の輪郭が自己交差しています。交差しない形状にしてください。';
    case SHAPE_REJECT.NoArea:
      return ADD_STRINGS.noAreaRefused;
    case SHAPE_REJECT.RepeatedSharedLineVertex:
      return '線情報の隣り合う頂点が同じ位置にあります。最後に配置した点を取り消すなどして修正してください。';
    case SHAPE_REJECT.LongEdge:
      return ADD_STRINGS.longEdgeRefused;
    case SHAPE_REJECT.PolePoint:
      return ADD_STRINGS.polePointRefused;
    case SHAPE_REJECT.SameLongitude:
      return ADD_STRINGS.sameLongitudeRefused;
    case SHAPE_REJECT.PolesAdjacent:
      return ADD_STRINGS.polesAdjacentRefused;
    case SHAPE_REJECT.Unclosed:
      return ADD_STRINGS.polesUnclosedRefused;
  }
}

/** 地物の呼び方（`snap-ports.ts` / `useAddTool.ts`）と、吸着の範囲の案内（`SnapOptions.tsx`）。 */
export const ADD_TEXT = {
  quotedName: (name: string): string => `「${name}」`,
  kindQuotedName: (kind: string, name: string): string => `${kind}「${name}」`,
  parentQuotedName: (parent: string, name: string): string => `${parent}の「${name}」`,
  parentKindQuotedName: (parent: string, kind: string, name: string): string =>
    `${parent}の${kind}「${name}」`,
  snapToleranceRange: (min: number, max: number): string => `${min}〜${max}px`,
} as const;
