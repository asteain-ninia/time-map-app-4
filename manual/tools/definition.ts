// 見本の定義（`manual/samples/<見本の id>/sample.json`）の形と、読み込みの検査。
//
// 定義は「どの元データのどの地物を、どの地物にし、どう束ね、いつから存在させるか」だけを書く。
// 座標・頂点 id・色・歴史の錨の組み立ては生成器（build.ts）がアプリの関数で行う。

import { z } from 'zod';

import { getCalendar } from '../../src/domain/time/calendar';
import { compare } from '../../src/domain/time/normalized';
import { timePointYear, timePointYearMonth, timePointYearMonthDay, type TimePoint } from '../../src/domain/time/time-point';
import { validate } from '../../src/domain/time/validate';

import { isDatasetKey } from './sources';

const year = z.number().int();

const CALENDAR = getCalendar('gregorian');

/**
 * 歴上点。年だけなら数（`1889`、紀元前は負の数）、月日まで分かるなら文字列（`"1889-11-02"`、月までなら
 * `"1889-11"`）で書く。出典で確かめられない月日は書かず、年だけにする。
 */
const when = z.union([year, z.string()]).transform((raw, ctx): TimePoint => {
  if (typeof raw === 'number') return timePointYear(raw);
  const m = /^(-?\d{1,7})-(\d{2})(?:-(\d{2}))?$/.exec(raw);
  if (m !== null) {
    const point =
      m[3] === undefined
        ? timePointYearMonth(Number(m[1]), Number(m[2]))
        : timePointYearMonthDay(Number(m[1]), Number(m[2]), Number(m[3]));
    if (validate(point, CALENDAR).ok) return point;
  }
  ctx.addIssue({ code: z.ZodIssueCode.custom, message: `歴上点「${raw}」は、年の数か、暦にある "年-月" か "年-月-日" で書く` });
  return z.NEVER;
});

/** 元データの地物の選び方: 属性の値が一致するもの（値の配列なら、どれかに一致するもの）。 */
const whereSchema = z.record(z.string(), z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]));

const lonLat = z.tuple([z.number(), z.number()]);

const partSchema = z
  .object({
    /** `sources` の別名。 */
    source: z.string(),
    where: whereSchema,
    /**
     * 選んだ地物の多角形のうち、この経度・緯度の点を内側に含むものを除く（今の州に入っているが、当時は
     * 別の単位だった島など）。どの多角形にも入らない点は書き誤りとしてエラーにする。
     */
    omit: z.array(lonLat).min(1).optional(),
  })
  .strict();

const common = {
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/, '地物の id は小文字の英数字とハイフン'),
  name: z.string().min(1),
  /** 存在の始まり（歴史の錨の開始）。 */
  from: when,
  /** 存在の終わり（歴史の錨の終了。書かなければ続く）。 */
  to: when.optional(),
  kindLabel: z.string().optional(),
  /** 作業メモ（出典など）。 */
  memo: z.string().optional(),
};

/** 面（area・aggregate）だけが持つ欄。点と線は上位領域を持たない（FR-34）。 */
const areaCommon = {
  ...common,
  /** 上位領域（集約地物）の id。 */
  parent: z.string().optional(),
};

const aggregateSchema = z
  .object({
    kind: z.literal('aggregate'),
    ...areaCommon,
    /**
     * 塗りの色をパレットの何番目にするか（0 から）。書かなければ、どの集約地物も同じ灰色。
     * 隣り合う国を、深さ 0 の地図で塗り分けたいときに書く。
     */
    colorIndex: z.number().int().nonnegative().optional(),
  })
  .strict();

const areaSchema = z
  .object({
    kind: z.literal('area'),
    ...areaCommon,
    /** 面の元。2 つ以上なら和を 1 つの面にする（その間の境は消える）。`outline` とどちらか一方だけを書く。 */
    parts: z.array(partSchema).min(1).optional(),
    /**
     * 外周の経度・緯度の列（最初の点は繰り返さない）。経線と緯線で決まる区画など、元データの層が無い面に使う。
     * 経度は連続の値で書く（160 → 210 は日付変更線をまたいで東へ 50 度）。
     */
    outline: z.array(lonLat).min(3).optional(),
    /**
     * 塗りの色をパレットの何番目にするか（0 から）。書かなければ自動配色の計画の色。自動配色は同じ
     * 上位領域に属する隣どうしだけを塗り分けるので、上位領域が違う隣（係争地の両側など）を塗り
     * 分けたいときに書く。パレットの色なので、後で塗り直されない（現状.md の B178）。
     */
    colorIndex: z.number().int().nonnegative().optional(),
  })
  .strict();

const pointSchema = z
  .object({
    kind: z.literal('point'),
    ...common,
    /** 元データの点（1 つに絞れること）か、経度・緯度。 */
    at: z.union([partSchema, lonLat]),
  })
  .strict();

const lineSchema = z
  .object({
    kind: z.literal('line'),
    ...common,
    /**
     * 経度・緯度の列。経度は連続の値で書く（170 → 190 は日付変更線をまたいで東へ 20 度）。
     * `parts` とどちらか一方だけを書く。
     */
    path: z.array(lonLat).min(2).optional(),
    /**
     * 元データの線（LineString・MultiLineString）。選んだ線の部品を端どうしでつなぎ、1 本の線にする
     * （つながらない・枝分かれする・輪になるならエラーにする。アプリの線情報は 1 本の線で、同じ点を 2
     * 回通れない）。
     */
    parts: z.array(partSchema).min(1).optional(),
    /** 辺をこの度数以下に刻む（緯線など、まっすぐ描きたい長い辺）。 */
    stepDeg: z.number().positive().optional(),
  })
  .strict();

export const sampleFeatureSchema = z.discriminatedUnion('kind', [aggregateSchema, areaSchema, pointSchema, lineSchema]);

/** 上位領域の id（点と線は持たない）。 */
export function parentIdOf(f: z.infer<typeof sampleFeatureSchema>): string | undefined {
  return 'parent' in f ? f.parent : undefined;
}

const referenceSchema = z
  .object({
    /** 何を確かめたか（年・境など）。 */
    claim: z.string(),
    source: z.string(),
    url: z.string().optional(),
  })
  .strict();

export const sampleDefinitionSchema = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]*$/),
    title: z.string().min(1),
    /** プロジェクトの名前（設定の「プロジェクト名」）。 */
    projectName: z.string().min(1),
    /** 時間軸の範囲（設定の「タイムラインの範囲」）。 */
    timeline: z.object({ min: year, max: year }).strict(),
    /**
     * 設定の「最大ズーム倍率」（書かなければ新規作成の既定）。数十 km の範囲に点が集まる見本で、既定の倍率では
     * 寄り切れないときに上げる。範囲（0.1〜10000）はアプリの読み込み処理で検査する。
     */
    zoomMax: z.number().positive().optional(),
    /** 別名 → 元データの鍵（`sources.ts` の DATASETS）。 */
    sources: z.record(z.string(), z.string().refine(isDatasetKey, '元データの鍵が sources.ts に無い')),
    features: z.array(sampleFeatureSchema).min(1),
    references: z.array(referenceSchema).default([]),
    notes: z.array(z.string()).default([]),
  })
  .strict()
  .superRefine((d, ctx) => {
    if (d.timeline.min >= d.timeline.max) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['timeline'], message: 'min は max より小さく' });
    }
    const ids = new Set<string>();
    for (const [i, f] of d.features.entries()) {
      if (ids.has(f.id)) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['features', i, 'id'], message: `id ${f.id} が重複` });
      ids.add(f.id);
      if (f.to !== undefined && compare(f.to, f.from, CALENDAR) <= 0) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['features', i, 'to'], message: 'to は from より新しく' });
      }
      // 時間軸の上限は max 年の初め。max 年の途中から始まる地物は、表示できる歴上点が無い。
      // （from の書き方が誤っているときは、ここでは何も言わない。上の when の検査が断る。）
      const fromMonth = 'month' in f.from ? f.from.month : 1;
      const fromDay = 'day' in f.from ? f.from.day : 1;
      if (f.from.year > d.timeline.max || (f.from.year === d.timeline.max && (fromMonth > 1 || fromDay > 1))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['features', i, 'from'],
          message: `from は時間軸の上限（${d.timeline.max} 年の初め）より新しくできない`,
        });
      }
    }
    for (const [i, f] of d.features.entries()) {
      const parentId = parentIdOf(f);
      if (parentId !== undefined) {
        const parent = d.features.find((p) => p.id === parentId);
        if (parent === undefined || parent.kind !== 'aggregate') {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['features', i, 'parent'], message: `上位領域 ${parentId} は集約地物の id で` });
        }
      }
      if (f.kind === 'line' && (f.path === undefined) === (f.parts === undefined)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['features', i], message: '線は path と parts のどちらか一方だけを書く' });
      }
      if (f.kind === 'area' && (f.outline === undefined) === (f.parts === undefined)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['features', i], message: '面は outline と parts のどちらか一方だけを書く' });
      }
      const parts =
        f.kind === 'area' || f.kind === 'line' ? (f.parts ?? []) : f.kind === 'point' && !Array.isArray(f.at) ? [f.at] : [];
      for (const p of parts) {
        if (!(p.source in d.sources)) {
          ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['features', i], message: `sources に別名 ${p.source} が無い` });
        }
      }
    }
  });

export type SampleDefinition = z.infer<typeof sampleDefinitionSchema>;
export type SampleFeature = z.infer<typeof sampleFeatureSchema>;
export type SamplePart = z.infer<typeof partSchema>;

/** 定義を検査して返す。合わなければ、どこが合わないかを書いた例外を投げる。 */
export function parseSampleDefinition(raw: unknown): SampleDefinition {
  const r = sampleDefinitionSchema.safeParse(raw);
  if (!r.success) {
    const lines = r.error.issues.map((i) => `  ${i.path.join('.')}: ${i.message}`);
    throw new Error(`見本の定義が合わない:\n${lines.join('\n')}`);
  }
  return r.data;
}
