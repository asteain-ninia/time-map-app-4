// 追加ツールの文言。

import {
  SHAPE_REJECT,
  type ShapeRejection,
} from '../../domain/add/index';
import { POLE_SIDE, type PoleSide } from '../../domain/ring';
import { DRAFT_DISCARD_STRINGS } from '../shell/strings';

/**
 * 保存の間に頼まれて、行わなかった操作の種類。`other` は、ツールの切り替え・年の
 * 移動・ロックのほか（測量、右サイドバーの操作など）。
 */
export type SaveNavigationKind = 'tool' | 'time' | 'lock' | 'other';

/** 極の側の呼び方。 */
export const poleSideName = (side: PoleSide): string => (side === POLE_SIDE.North ? '北極側' : '南極側');

export const ADD_STRINGS = {
  noParentLand: '描いた範囲に上位領域の土地がないため、追加できません。上位領域を選び直してください。',
  cropFailed: '上位領域との境界を計算できないため、追加できません。描く範囲を変更してください。',
  // 確定欄は幅 176px なので、短くする。
  completeLine: '線を確定',
  completeFace: '閉じて確定',
  completePoint: '点を確定',
  cancel: 'キャンセル',
  /** 保存が断られた画面から、点を打つ所へ戻るボタン。分割・穴あけも同じ文を使う。 */
  backToDrawing: '戻って編集',
  undoVertex: '1 つ戻す',
  formTitle: '新しい地物',
  fieldName: '名前',
  fieldKindLabel: '種別',
  fieldKindLabelHint: '国・州・島 など',
  fieldParent: '上位領域',
  parentNone: '最上位（上位領域を持たない）',
  /** その年に存在しない集約地物の候補への添え書き（所属変更と同じ言い方）。 */
  parentAbsentNote: (name: string, thisTime: string): string => `${name}（${thisTime}は存在しません）`,
  /** 子を追加すると存続期間も変わり得るので、追加前の記録についての表示とする。 */
  parentEndNote: (name: string, end: string, withChildren: boolean): string =>
    `${name}（現在の記録では${end}で${withChildren ? '下位領域も一緒に' : ''}終了）`,
  save: '保存',
  /** 保存している間の［保存］の文。 */
  saving: '保存しています…',
  /** 保存で捨てる確認が不要になり、待っていた操作は実行しなかった。 */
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
  // 重なりで止まったとき。「空間的な競合」は内部の語なので使わない。
  conflictPaused:
    '他の地物と重なっています。重なりの解決を行ってください。',

  /** 面を描いている間の案内。幅 1280px のウィンドウでも 1 行に収まる長さにする。 */
  nextStepFace: '点を追加するか、Enter キーで閉じて確定します',
  /** 面を描き始める前（頂点 0 個）の案内。 */
  nextStepFaceEmpty: '地図をクリックして頂点を配置します',
  /** 面をまだ閉じられないときの案内。`n` は足りない点の数。1 行に収まる長さにする。 */
  nextStepFaceMore: (n: number): string => `あと ${String(n)} 点か一周の輪郭で閉じる`,
  nextStepLine: 'Enter キーで確定します',
  /** 線がまだ確定できない（頂点 1 個）ときの案内。`n` は足りない数。 */
  nextStepLineMore: (n: number): string => `あと ${String(n)} 点で確定できます`,
  nextStepLineEmpty: '地図をクリックして頂点を配置します',
  nextStepPointEmpty: '地図をクリックして点を配置します',
  /** 点を置いた後の案内。 */
  nextStepPoint: '［点を確定］を押すか、Enter キーで確定します',
  /** ツール名（オプションバーの 112px の区画）。 */
  toolNameFace: '▱ 面を描く',
  toolNameLine: '╱ 線を描く',
  toolNamePoint: '· 点を配置',
  /** 対象欄（240px）。`n` は打った頂点の数。 */
  targetVertices: (n: number): string => `頂点 ${n} 個（未確定）`,
  /**
   * 土地の側を選べる輪郭のときの対象欄。`state` は {@link circlingState} か
   * {@link poleSpanState} の文。
   */
  targetLandSide: (n: number, state: string): string => `頂点 ${n} 個・${state}`,
  /** 対象欄（240px）。形を確定し、名前などを入力している間。 */
  targetVerticesConfirmed: (n: number): string => `頂点 ${n} 個（確定済み）`,
  /** 名前などを入力している間の案内。 */
  nextStepPropertyForm: '名前を入力して［保存］を押してください',
  /** 描いている途中の形を捨てたことの知らせ（ステータスバー）。 */
  draftDiscarded: DRAFT_DISCARD_STRINGS.discarded,

  /** 設定欄に出す、記録する年。 */
  recordYear: (year: string): string => `記録する年: ${year}`,

  /** ほかの面の内側に点を置こうとした。 */
  insideTerminalRefused: (where: string): string =>
    `ここは${where}の内側です。面の頂点は他の面の内側に配置できません。外側をクリックするか、分割ツールを使用してください。`,
  insideTerminalRefusedUnnamed:
    'ここは既存の面の内側です。面の頂点は他の面の内側に配置できません。外側をクリックするか、分割ツールを使用してください。',

  /** 同じ頂点へ 2 回続けて吸着しようとしたとき（長さ 0 の辺を作らない）。 */
  snapAlreadyUsed: 'その頂点はすでに使用しています。別の場所をクリックしてください。',

  /** 地図の外（緯度 ±90 度の外）を押した。 */
  outsideWorldRefused:
    '世界の外には配置できません（北緯 90 度より上、南緯 90 度より下）。地図内をクリックしてください。',

  /** 面の中に下位領域を描くときの予告。 */
  insideTerminalNesting: (name: string): string =>
    `ここは「${name}」の内側です。すべての頂点を内側に配置すると、「${name}」内の領域になります。`,
  insideTerminalNestingUnnamed:
    'ここは既存の面の内側です。すべての頂点を内側に配置すると、その面内の領域になります。',

  /** 面積の無い形。 */
  noAreaRefused: '面積がありません（3 点が一直線上にあります）。いずれか 1 点を移動してください。',

  /** 1 本の辺が、経度で 180 度以上にわたる。 */
  longEdgeRefused:
    'この辺は世界を半周以上するため、保存できません（1 辺で経度 180 度以上）。途中に頂点を配置してください。',

  // --- 世界を一周する輪郭 ---
  /** 点が 1〜2 個のとき、一周の輪郭と決めるボタン。 */
  circleWorld: '一周の輪郭にする',
  /** 土地になる側を入れ替えるボタン。一周の輪郭と、北極から南極まで届く面で使う。 */
  flipCirclingSide: '反対側にする',
  /** 一周の輪郭と、土地になっている側。 */
  circlingState: (side: PoleSide): string => `一周（${poleSideName(side)}が土地）`,
  /** 北極から南極まで届く面と、土地になっている側。 */
  poleSpanState: (narrow: boolean): string => `両極まで（${narrow ? '狭い' : '広い'}ほうが土地）`,
  /** 土地の側を選べる輪郭を描いている間の案内。使える幅は 160px。 */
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

  /** 吸着の予告。 */
  snapPreview: (name: string): string => `「${name}」の頂点に合わせます`,
  snapPreviewUnnamed: '既存の頂点に合わせます',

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
  /** 年代は「いま見ている年」を継ぐ。何年に記録されるかを押す前に見せる。 */
  eraFromCurrent: (year: string): string => `年代: ${year}（表示中の年から存在する地物として記録します）`,
} as const;

/**
 * 吸着の予告の文。`name` は吸着先の地物の名前で、分からなければ名前を出さない。穴・飛び地の
 * 追加でも使う。
 */
export function snapPreviewText(name: string | null): string {
  return name === null || name === '' ? ADD_STRINGS.snapPreviewUnnamed : ADD_STRINGS.snapPreview(name);
}

/** 形を断った理由の文。 */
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

/** 地物の呼び方と、吸着の範囲の案内。 */
export const ADD_TEXT = {
  quotedName: (name: string): string => `「${name}」`,
  kindQuotedName: (kind: string, name: string): string => `${kind}「${name}」`,
  parentQuotedName: (parent: string, name: string): string => `${parent}の「${name}」`,
  parentKindQuotedName: (parent: string, kind: string, name: string): string =>
    `${parent}の${kind}「${name}」`,
  snapToleranceRange: (min: number, max: number): string => `${min}〜${max}px`,
} as const;
