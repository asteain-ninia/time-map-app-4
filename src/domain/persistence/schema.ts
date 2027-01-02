// 保存するファイルの形。型は、この Zod の定義から作る。ここでは形だけを調べ、中身の誤りは
// `consistency.ts` が調べる。
//
// どの項目も、知らない欄があれば断る（`.strict()`）。省略できる欄は、値が無ければ欄ごと書かない。

import { z } from 'zod';

import { MAX_COORDINATE_MAGNITUDE } from '../coordinate';
import { quantizeScalar } from '../geometry/quantize';
import { MAX_DETAIL_DOCUMENT_LENGTH } from '../feature';
import { ORIGIN_KIND } from '../feature-origin';
import { POINT_ICON, POINT_SIZE } from '../point-appearance';
import { POLE_SIDE } from '../ring';
import { getCalendar } from '../time/calendar';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from '../time/time-point';
import { MAX_YEAR, validate as validateTimePoint } from '../time/validate';
import { isRgbHexColor } from './color-constraints';
import {
  isValidEquatorKm,
  FLATTENING_MAX,
  FLATTENING_MIN,
  isValidFlattening,
  isValidGridSpacing,
  isValidTimelineOrder,
  isValidUnitFraction,
  isValidZoomOrder,
  isWithinZoomBoundary,
} from './settings-constraints';

/**
 * 対応している版。違う版のファイルは開かず、移行もしない。
 *
 * `tmap` は開発時の名前で、利用者には見えない。所有者の実データと、それを作る
 * `derle-map-visualizer/gimoza.js` も同じ文字列を書くので、変えるなら両方を変える。
 * 変えるかどうかは決まっていない（docs/現状.md）。
 */
export const SCHEMA_VERSION = 'tmap/1' as const;

/** 空でない id。 */
const idSchema = z.string().min(1);

/** 有限の数。 */
const finiteNumber = z.number().finite();

/**
 * 座標（度）。大きさにも上限を付ける。大きすぎる値は、座標の目盛りに直すときに無限大になり、
 * 後の計算が例外を投げる。`createCoordinate` と同じ上限を使う。
 */
const coordinateScalar = finiteNumber
  .min(-MAX_COORDINATE_MAGNITUDE)
  .max(MAX_COORDINATE_MAGNITUDE);

/**
 * 年。負の数は紀元前。{@link MAX_YEAR} を超える年は、日数が正確に表せず、1 年ずつ数える処理も
 * 終わらなくなる。
 */
const yearSchema = z.number().int().min(-MAX_YEAR).max(MAX_YEAR);

export const coordinateSchema = z
  .object({
    lon: coordinateScalar,
    lat: coordinateScalar,
  })
  .strict();

export const vertexSchema = z
  .object({
    id: idSchema,
    coordinate: coordinateSchema,
  })
  .strict();

export const basicAttributesSchema = z
  .object({
    name: z.string(),
    startYear: yearSchema,
    endYear: yearSchema,
  })
  .strict();

/** 透明度（0〜1）。 */
const opacitySchema = z.number().min(0).max(1);

const colorHexSchema = z.string().refine(isRgbHexColor);

const commonColorFields = {
  fillColor: colorHexSchema,
  // 通常時の塗りの透明度。
  fillOpacity: opacitySchema,
  selectedColor: colorHexSchema,
  // 選択時の塗りの透明度。
  selectedOpacity: opacitySchema,
};

/** 点情報と線情報の色。境界色や自動配色の許可があれば断る。 */
const pointLineColorSchema = z.object(commonColorFields).strict();

/** 面情報の色。 */
export const colorInfoSchema = z.object({
  autoColorEnabled: z.boolean(), ...commonColorFields, borderColor: colorHexSchema,
}).strict();

// 輪。穴には、必ず親の輪がある。領土と穴が交互になっているかは `consistency.ts` が調べる。

/** 世界を一周する輪郭の、内側が広がる極の側（技術方針 §6.27）。無ければ普通の輪郭。 */
const circlingSideSchema = z.enum([POLE_SIDE.North, POLE_SIDE.South]).optional();

export const territoryRingSchema = z
  .object({
    kind: z.literal('territory'),
    id: idSchema,
    vertexIds: z.array(idSchema),
    parentRingId: idSchema.optional(),
    circlingSide: circlingSideSchema,
  })
  .strict();

export const holeRingSchema = z
  .object({
    kind: z.literal('hole'),
    id: idSchema,
    vertexIds: z.array(idSchema),
    parentRingId: idSchema,
    circlingSide: circlingSideSchema,
  })
  .strict();

export const ringSchema = z.discriminatedUnion('kind', [
  territoryRingSchema,
  holeRingSchema,
]);

/** 同じ id が 2 つあれば、後のほうを誤りにする。 */
function addDuplicateIdIssues<T>(
  items: readonly T[],
  idOf: (item: T) => string,
  pathOf: (index: number) => (string | number)[],
  label: string,
  ctx: z.RefinementCtx,
): void {
  const seen = new Set<string>();
  items.forEach((item, index) => {
    const id = idOf(item);
    if (seen.has(id)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: pathOf(index), message: `${label}: ${id}` });
    } else {
      seen.add(id);
    }
  });
}

export const shapeSchema = z
  .object({
    rings: z.array(ringSchema),
  })
  .strict()
  // 輪の id の重複を拒否する。穴の親を輪の id で指すので、重複すると、どの輪を指すかが決まらない。
  // 後の処理では先の輪が通知なく消えるので、ここで止める。
  .superRefine((shape, ctx) => {
    addDuplicateIdIssues(
      shape.rings,
      (ring) => ring.id,
      (i) => ['rings', i, 'id'],
      'duplicate ring id in shape',
      ctx,
    );
    // 点の無い一周の輪郭は、世界の全部を囲む外周だけに許可する。普通の輪郭の点の不足は、読み込みを
    // 止めずに通知する（`detectTerritoryRingNotices`）。
    shape.rings.forEach((ring, i) => {
      if (ring.circlingSide === undefined || ring.vertexIds.length > 0) return;
      if (ring.kind === 'territory' && ring.parentRingId === undefined && ring.circlingSide === POLE_SIDE.North) return;
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rings', i, 'vertexIds'],
        message: `only a top-level north territory ring may circle the world without vertices: ${ring.id}`,
      });
    });
  });

// 地物。集約地物は形を持たず、末端地物は形を持つ。`parentId` は、面情報だけの欄である。

// 作業メモの長さの上限。地物を作るときの検査と同じ値を使う。
export { MAX_DETAIL_DOCUMENT_LENGTH } from '../feature';

const featureCommon = {
  id: idSchema,
  attributes: basicAttributesSchema,
  kindLabel: z.string().optional(),
  // 作業メモ。欄の名前は、詳細文書と呼んでいた頃のまま。
  detailDocument: z.string().max(MAX_DETAIL_DOCUMENT_LENGTH).optional(),
  // 参照名。アプリの外にある資料を指す名前。
  referenceName: z.string().optional(),
};

/** 点情報と線情報に共通の欄。 */
const pointLineCommon = { ...featureCommon, color: pointLineColorSchema };

/** 面情報の欄。`parentId` より下と境界色は、点情報と線情報にあれば断る。 */
const areaCommon = {
  ...featureCommon,
  color: colorInfoSchema,
  parentId: idSchema.optional(),
  // 直轄領の印。値は true だけで、印が無ければ欄ごと書かない。
  directDomain: z.literal(true).optional(),
  // 利用者が直轄領に名前を付けた印。値は true だけ。印の無い直轄領の名前は、上位領域の名前に
  // 合わせる。
  directDomainNamedByUser: z.literal(true).optional(),
  // 利用者が直轄領の色を直した印。名前の印と同じ規律。
  directDomainColorByUser: z.literal(true).optional(),
  // 利用者が所属の変更で最上位にした印。値は true だけ。印の無い最上位の記録は、上位領域が
  // 終わったため外れたと解釈する。
  topLevelByUser: z.literal(true).optional(),
};

export const pointFeatureSchema = z
  .object({
    kind: z.literal('point'),
    ...pointLineCommon,
    vertexId: idSchema,
    pointIcon: z.nativeEnum(POINT_ICON).optional(),
    pointSize: z.nativeEnum(POINT_SIZE).optional(),
  })
  .strict();

export const lineFeatureSchema = z
  .object({
    kind: z.literal('line'),
    ...pointLineCommon,
    vertexIds: z.array(idSchema),
  })
  .strict();

export const leafFeatureSchema = z
  .object({
    kind: z.literal('leaf'),
    ...areaCommon,
    shape: shapeSchema,
  })
  .strict();

/**
 * 集約地物。下位領域は、下位領域の側の `parentId` だけで決まる。
 *
 * 読むときに `childIds` があっても、中身を見ずに捨てる。所有者の実データと、それを作る
 * `derle-map-visualizer/gimoza.js` がまだ書いているので、断ると実データが開けない。
 * 生成側が書かなくなり、実データを作り直したら、`childIds` の行を消してよい。値を残さないのは、
 * 深い入れ子の値があると、メインプロセスから画面へ渡すところで失敗するためである。
 */
export const aggregateFeatureSchema = z
  .object({
    kind: z.literal('aggregate'),
    ...areaCommon,
    childIds: z.unknown().transform((): undefined => undefined).optional(),
  })
  .strict();

export const featureSchema = z.discriminatedUnion('kind', [
  pointFeatureSchema,
  lineFeatureSchema,
  leafFeatureSchema,
  aggregateFeatureSchema,
]);

// 月と日の範囲は、この後で暦と合わせて確かめる（`validate`）。範囲の外の日付を通すと、
// 別の日になるか、例外になる。
const timePointStructuralSchema = z.discriminatedUnion('granularity', [
  z.object({ granularity: z.literal('year'), year: yearSchema }).strict(),
  z
    .object({ granularity: z.literal('yearMonth'), year: yearSchema, month: z.number().int() })
    .strict(),
  z
    .object({
      granularity: z.literal('yearMonthDay'),
      year: yearSchema,
      month: z.number().int(),
      day: z.number().int(),
    })
    .strict(),
]);

// 保存できる暦は、いまはグレゴリオ暦だけ。
const GREGORIAN_CALENDAR = getCalendar('gregorian');

/** ファイルの時刻を {@link TimePoint} に直す。 */
export function toTimePoint(tp: z.infer<typeof timePointStructuralSchema>): TimePoint {
  switch (tp.granularity) {
    case 'year':
      return timePointYear(tp.year);
    case 'yearMonth':
      return timePointYearMonth(tp.year, tp.month);
    case 'yearMonthDay':
      return timePointYearMonthDay(tp.year, tp.month, tp.day);
  }
}

export const timePointSchema = timePointStructuralSchema.superRefine((tp, ctx) => {
  const result = validateTimePoint(toTimePoint(tp), GREGORIAN_CALENDAR);
  if (!result.ok) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      message: `time point out of range for calendar: ${result.error}`,
    });
  }
});

// 歴史の錨の中身。その年の地物と、それが使う頂点を全部持つ。最上位かどうかは、`parentId` の有無で
// 決まるので書かない。

export const anchorSnapshotSchema = z
  .object({
    features: z.array(featureSchema),
    vertices: z.array(vertexSchema),
  })
  .strict()
  // 頂点の id の重複を拒否する。読み込むと後の頂点だけが残り、座標が違っていたことが
  // 分からなくなる。
  .superRefine((snapshot, ctx) => {
    // 座標が目盛りの上にない頂点を拒否する。保存のときと同じ丸めで確認する。
    snapshot.vertices.forEach(({ coordinate }, i) => {
      for (const axis of ['lon', 'lat'] as const) {
        if (quantizeScalar(coordinate[axis]) !== coordinate[axis]) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['vertices', i, 'coordinate', axis] });
        }
      }
    });
    addDuplicateIdIssues(
      snapshot.vertices,
      (vertex) => vertex.id,
      (i) => ['vertices', i, 'id'],
      'duplicate vertex id in snapshot',
      ctx,
    );
  });

export const anchorSchema = z
  .object({
    id: idSchema,
    snapshot: anchorSnapshotSchema,
  })
  .strict();

export const anchorEntrySchema = z
  .object({
    anchor: anchorSchema,
    start: timePointSchema,
    // null は、終了なし。欄は必ず書く。
    end: timePointSchema.nullable(),
    // この終了で下位領域も一緒に終わることを示す印。印がなければ欄ごと書かない。
    endsWithChildren: z.literal(true).optional(),
    // 二次錨の印。歴史の錨には欄ごと書かない（欄の無い記録は歴史の錨として読む）。
    secondary: z.literal(true).optional(),
  })
  .strict()
  .refine((entry) => entry.endsWithChildren === undefined || entry.end !== null, {
    message: 'endsWithChildren requires an end',
    path: ['endsWithChildren'],
  });

/** 地物 1 つの歴史。 */
export const featureHistorySchema = z
  .object({
    featureId: idSchema,
    entries: z.array(anchorEntrySchema),
  })
  .strict()
  // 歴史の錨の id の重複を拒否する。編集時は id で歴史の錨を選ぶため、重複すると先のものだけが
  // 変わってしまう。
  .superRefine((history, ctx) => {
    addDuplicateIdIssues(
      history.entries,
      (entry) => entry.anchor.id,
      (i) => ['entries', i, 'anchor', 'id'],
      'duplicate anchor id in series',
      ctx,
    );
  });

/**
 * 吸着の記録（`domain/snap-mark.ts`）。`at` の年に、頂点 `from` が頂点 `to` に付け替わった。
 * `trackedBefore` は、省略なら吸着、`null` なら同じ角の id を変えただけ、年なら元の地物の側にだけ
 * 適用する条件。`undoesSnap` は、`to` から離れた角だけが `to` へ戻る記録。
 */
export const snapMarkSchema = z
  .object({
    at: timePointSchema,
    from: idSchema,
    to: idSchema,
    trackedBefore: timePointSchema.nullable().optional(),
    undoesSnap: z.literal(true).optional(),
  })
  .strict()
  .refine((m) => m.from !== m.to, { message: 'snap mark points a vertex to itself' })
  .refine((m) => m.undoesSnap === undefined || m.trackedBefore === undefined, { message: 'snap mark both renames and undoes a snap' });

/** 地物が、どの地物からできたか（`domain/feature-origin.ts`）。元の地物は、もう無くてもよい。 */
const featureOriginSchema = z
  .object({
    featureId: idSchema,
    kind: z.nativeEnum(ORIGIN_KIND),
    sources: z.array(z.object({ id: idSchema, name: z.string() }).strict()).min(1),
  })
  .strict();

/** 共有解除時の選択処理だけが参照する所有者別の番号対応。形の吸着・後追いには渡さない。 */
const selectionRenameSchema = z.object({
  ownerFeatureId: idSchema,
  at: timePointSchema,
  from: idSchema,
  to: idSchema,
}).strict().refine((m) => m.from !== m.to, { message: 'selection rename points a vertex to itself' });

/**
 * プロジェクトの設定。赤道長と扁平率は、ここではなく `ui.project` に置く。
 *
 * 読むときに `geo` があっても、中身を見ずに捨てる。実データを作る
 * `derle-map-visualizer/gimoza.js` がまだ書いているので、断ると実データが開けない。
 * 生成側が書かなくなったら、`geo` の行と変換を消してよい。
 */
export const projectSettingsSchema = z
  .object({
    calendarId: z.literal('gregorian'),
    geo: z.unknown().optional(),
    gridSpacingDeg: finiteNumber,
    snapDistancePx: finiteNumber,
  })
  .strict()
  .transform(({ calendarId, gridSpacingDeg, snapDistancePx }) => ({
    calendarId,
    gridSpacingDeg,
    snapDistancePx,
  }));

/** アプリ全体の設定。 */
export const appSettingsSchema = z
  .object({
    autoColorDefault: z.boolean(),
  })
  .strict();

export const settingsSchema = z
  .object({
    project: projectSettingsSchema,
    app: appSettingsSchema,
  })
  .strict();

// 設定画面で変える、プロジェクトの設定。型もこのスキーマから作る。

// 範囲と大小の順も確かめる。逆の年の範囲や 0.99 を超える扁平率を通すと、タイムラインや面積の計算が
// 壊れる。制約は `./settings-constraints` にあり、設定画面も同じものを使う。

export const uiProjectSettingsSchema = z
  .object({
    projectName: z.string(),
    projectDescription: z.string(),
    /** 赤道の長さ（km）。 */
    equatorLengthKm: finiteNumber,
    /** 扁平率。0 は完全な球。 */
    flattening: finiteNumber,
    /** 時間軸の範囲の始まり（年。この年を含む。負もある）。 */
    timelineMinYear: yearSchema,
    /** 時間軸の範囲の終わり（年。この年を含む）。 */
    timelineMaxYear: yearSchema,
    /** グリッドを表示するか。 */
    gridVisible: z.boolean(),
    /** グリッドの間隔（度）。 */
    gridSpacingDeg: finiteNumber,
    /** 色（16 進の文字列）。 */
    gridColor: colorHexSchema,
    /** グリッドの不透明度（0〜1）。 */
    gridOpacity: finiteNumber,
    /** 赤道・0 度・180 度線の色と不透明度（0〜1）。 */
    gridEmphasisColor: colorHexSchema,
    gridEmphasisOpacity: finiteNumber,
    /** 背景地図の id。 */
    baseMapId: z.string(),
    /** 面の名前を出す、画面に占める割合の下限（0〜1）。 */
    areaLabelOccupancyThreshold: finiteNumber,
    /** 新しい面の自動配色を、既定で許すか。 */
    newAreaAutoColorDefault: z.boolean(),
    customPalette: z.array(colorHexSchema),
    /** 拡大率の下限。設定できる範囲は settings-constraints の ZOOM_LIMIT_FLOOR〜ZOOM_LIMIT_CEIL で、常に zoomMin ≤ zoomMax。 */
    zoomMin: finiteNumber,
    /** 拡大率の上限。 */
    zoomMax: finiteNumber,
  })
  .strict()
  .superRefine((s, ctx) => {
    if (!isValidEquatorKm(s.equatorLengthKm)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['equatorLengthKm'],
        message: 'equator length must be a finite positive km value',
      });
    }
    if (!isValidFlattening(s.flattening)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['flattening'],
        message: `flattening must be in [${String(FLATTENING_MIN)}, ${String(FLATTENING_MAX)}]`,
      });
    }
    if (!isValidTimelineOrder(s.timelineMinYear, s.timelineMaxYear)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['timelineMinYear'],
        message: 'timeline min year must be strictly less than max year',
      });
    }
    if (!isValidGridSpacing(s.gridSpacingDeg)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['gridSpacingDeg'],
        message: 'grid spacing must be one of the allowed spacings (5/10/15/30)',
      });
    }
    if (!isValidUnitFraction(s.gridOpacity)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['gridOpacity'],
        message: 'grid opacity must be in [0, 1]',
      });
    }
    if (!isValidUnitFraction(s.gridEmphasisOpacity)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['gridEmphasisOpacity'],
        message: 'grid opacity must be in [0, 1]',
      });
    }
    if (!isValidUnitFraction(s.areaLabelOccupancyThreshold)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['areaLabelOccupancyThreshold'],
        message: 'area-label occupancy threshold must be in [0, 1]',
      });
    }
    if (!isWithinZoomBoundary(s.zoomMin)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['zoomMin'],
        message: 'zoomMin must be within [0.1, 10000]',
      });
    }
    if (!isWithinZoomBoundary(s.zoomMax)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['zoomMax'],
        message: 'zoomMax must be within [0.1, 10000]',
      });
    }
    if (!isValidZoomOrder(s.zoomMin, s.zoomMax)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['zoomMin'],
        message: 'zoomMin must be less than or equal to zoomMax',
      });
    }
  });

type ParsedUiProjectSettings = z.infer<typeof uiProjectSettingsSchema>;

/** 設定画面で読むプロジェクト設定。配列も読み取り専用にし、実行時の値は凍結しない。 */
export type UiProjectSettings = {
  readonly [K in keyof ParsedUiProjectSettings]: Readonly<ParsedUiProjectSettings[K]>;
};

// 設定画面の設定。アプリ全体の設定はここに入れず、アプリの設定ファイル（`shell/io/app-prefs.ts`）に
// 置く。プロジェクトに入れると、別のファイルを開いただけで変わる。
//
// 読むときに `app` があっても、中身を見ずに捨てる。実データを作る
// `derle-map-visualizer/gimoza.js` がまだ書いているので、断ると実データが開けない。
// 生成側が書かなくなったら、`app` の行を消してよい。
export const uiSettingsSchema = z
  .object({
    project: uiProjectSettingsSchema,
    app: z.unknown().optional(),
  })
  .strict()
  .transform(({ project }) => ({ project }));

// 背景地図の参照と、画像を貼る範囲。画像の中身は、ここでは調べない。

export const equirectangularMetaSchema = z
  .object({
    lonWest: coordinateScalar,
    lonEast: coordinateScalar,
    latNorth: finiteNumber.min(-90).max(90),
    latSouth: finiteNumber.min(-90).max(90),
  })
  .strict()
  .superRefine((meta, ctx) => {
    // 連続した経度で表す。170→190 は日付変更線をまたぐ 20 度の範囲。
    const span = meta.lonEast - meta.lonWest;
    if (!(span > 0 && span <= 360)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['lonEast'], message: 'longitude span must be in (0, 360]' });
    }
    if (!(meta.latSouth < meta.latNorth)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['latNorth'], message: 'north latitude must exceed south latitude' });
    }
  });

export const baseMapReferenceSchema = z
  .object({
    /** ファイルの中の相対パスか、同梱の出界図を表す id。 */
    source: z.string(),
    meta: equirectangularMetaSchema,
  })
  .strict();

/** ファイルの中身のうち、`version` 以外。 */
const manifestV1Body = {
  histories: z.array(featureHistorySchema),
  settings: settingsSchema,
  baseMap: baseMapReferenceSchema,
  // 画面のプロジェクト設定は保存ファイルに必ず書く。
  ui: uiSettingsSchema,
  // 吸着の書き置き。任意の節で、無ければ書き置きが無いだけ（吸着し直していない）。
  snapMarks: z.array(snapMarkSchema).optional(),
  selectionRenames: z.array(selectionRenameSchema).optional(),
  // 分割・穴あけ・合体（結合）でできた地物の元。任意の節で、無ければ記録が無いだけ。
  origins: z.array(featureOriginSchema).optional(),
};

export const manifestV1Schema = z
  .object({
    version: z.literal(SCHEMA_VERSION),
    ...manifestV1Body,
  })
  .strict();

/** ファイル全体の形。版ごとに分けられるように、`version` で分岐する。 */
export const manifestSchema = z.discriminatedUnion('version', [manifestV1Schema]);

export type PersistedCoordinate = z.infer<typeof coordinateSchema>;
export type PersistedVertex = z.infer<typeof vertexSchema>;
export type PersistedBasicAttributes = z.infer<typeof basicAttributesSchema>;
export type PersistedColorInfo = z.infer<typeof colorInfoSchema>;
export type PersistedRing = z.infer<typeof ringSchema>;
export type PersistedShape = z.infer<typeof shapeSchema>;
export type PersistedFeature = z.infer<typeof featureSchema>;
export type PersistedTimePoint = z.infer<typeof timePointSchema>;
export type PersistedAnchorSnapshot = z.infer<typeof anchorSnapshotSchema>;
export type PersistedAnchor = z.infer<typeof anchorSchema>;
export type PersistedAnchorEntry = z.infer<typeof anchorEntrySchema>;
export type PersistedFeatureHistory = z.infer<typeof featureHistorySchema>;
export type PersistedSettings = z.infer<typeof settingsSchema>;
export type PersistedUiSettings = z.infer<typeof uiSettingsSchema>;
export type PersistedSnapMark = z.infer<typeof snapMarkSchema>;
export type Manifest = z.infer<typeof manifestSchema>;
