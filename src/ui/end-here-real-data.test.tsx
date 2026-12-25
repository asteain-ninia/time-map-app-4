// 実データで「集約地物を終わらせても、子が後の年に移った別の親との所属は外れない」を固定する
// （増分 7 の手直し 2 回目。反証 #1 の実データの再現そのもの）。
//
// 正統ノル王国の州「正統ノル王国領海01」を 1700 年にハルナ君主国の下へ移し（所属変更の確定と
// 同じ道）、王国を 1500 年で終わらせる（「この年で終了する」と同じ道）。直す前は
// 1700 年の親が「なし」になり、王国が 1700 年の錨で子の居ない殻として現れ、整合検査が 3 件
// 出ていた。手直し 2 回目のあとは、王国が 1700 年に 13 州を連れて再び現れていた（1700 年の錨は
// 領海01 の所属変更が作った帳簿の記録）。手直し 3 回目で、途切れずに続く記録はまとめて終わる。
//
// 実データは `derle-import/`（または `DERLE_TMAP_DIR`）にあるときだけ読む。**読むだけ**で
// 保存はしない（正準のファイルを書き換える経路を通らない）。無ければ飛ばす。

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { resolveAt } from '../domain/anchor-series';
import { parentExisting } from '../domain/affiliation/decision';
import { planEnding, recordChangeFlags } from '../domain/affiliation/interval-edit';
import { buildAffiliationProposalForTargets } from '../domain/affiliation/proposal';
import {
  applyAffiliationProposal,
  toAffiliationEditProposal,
} from '../domain/editing/apply-affiliation-proposal';
import type { Feature } from '../domain/feature';
import { createIdGeneratorState } from '../domain/id-generator';
import { effectiveParentId } from '../domain/hierarchy/effective-parent';
import { checkConsistency } from '../domain/persistence/consistency';
import { checkBeforeSave } from '../domain/persistence/pre-save';
import { manifestToProject, type DomainProject } from '../domain/persistence/serialize';
import { getCalendar } from '../domain/time/calendar';
import { timePointYear } from '../domain/time/time-point';
import { createVertexStore, type Vertex } from '../domain/vertex';
import { autoRepairOnLoad } from '../domain/persistence/repair';
import { loadTmapBytes } from '../shell/io/load';

import { createAnchorIntervalCommandForRoot } from './consistency-interval-binding';
import { buildEndHereIntent } from './property/index';

const REAL_DATA_FILE = 'derle-world-full-2026-08-16.gimoza';
const dataDir =
  process.env['DERLE_TMAP_DIR'] ??
  resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', 'derle-import');
const realPath = join(dataDir, REAL_DATA_FILE);
const calendar = getCalendar('gregorian');

/** アプリの「開く」と同じく、下位領域の記録を下位領域ごとの歴史の錨へ揃えてから使う（B58）。 */
function load(): DomainProject {
  const res = loadTmapBytes(realPath, new Uint8Array(readFileSync(realPath)));
  if (!res.ok) throw new Error(`load failed: ${res.reason}`);
  return autoRepairOnLoad(manifestToProject(res.manifest), calendar).project;
}

function at(p: DomainProject, year: number): { features: Feature[]; vertices: Vertex[] } {
  const features: Feature[] = [];
  const vertices: Vertex[] = [];
  for (const h of p.histories) {
    const r = resolveAt(h.series, timePointYear(year), calendar);
    if (r.kind !== 'present') continue;
    features.push(...r.entry.anchor.snapshot.features);
    vertices.push(...r.entry.anchor.snapshot.vertices.byId.values());
  }
  return { features, vertices };
}

describe.skipIf(!existsSync(realPath))('実データ — 王国を終わらせても、1700 年に移した州の親はハルナ君主国のまま', () => {
  it('領海01 を 1700 年にハルナ君主国へ → 王国を 1500 年で終わらせる', () => {
    const root = load();
    const w1700 = at(root, 1700);
    const king = w1700.features.find((f) => f.kind === 'aggregate' && f.attributes.name === '正統ノル王国');
    const sea = w1700.features.find((f) => f.attributes.name === '正統ノル王国領海01');
    const harna = w1700.features.find((f) => f.attributes.name === 'ハルナ君主国');
    expect(king).toBeDefined();
    expect(sea?.parentId).toBe(king?.id);
    expect(harna).toBeDefined();

    // 1700 年に領海01 をハルナ君主国の下へ（所属変更の確定と同じ道）。
    const prop = buildAffiliationProposalForTargets(w1700.features, [sea!.id], parentExisting(harna!.id), {
      idState: createIdGeneratorState(),
      now: () => 1,
      vertexStore: createVertexStore(w1700.vertices),
    });
    if (prop.status !== 'proposal') throw new Error(JSON.stringify(prop).slice(0, 300));
    const moved = applyAffiliationProposal(root, toAffiliationEditProposal(prop.proposal, timePointYear(1700)), calendar);
    expect(checkConsistency(moved, calendar).inconsistencies).toEqual([]);

    // 1500 年に王国を終わらせる（押す前の板の数え上げと、存続期間の確定）。
    const plan = planEnding(moved.histories, king!.id, timePointYear(1500), calendar);
    // 領海01 は 1500〜1700 年はまだ王国の子なので、その間は最上位になる（数える）。
    expect(plan?.promoted).toContain(sea!.id);
    // 1700 年の錨は途切れずに続いている（帳簿の記録）ので一緒に終わり、王国は再び現れない。
    expect(plan?.reappearsAt).toBeNull();
    // 王国の 1700 年の錨は、領海01 が抜けたことだけが前の錨と違う。押す前の予告の「一緒に終わる後の年の錨」の件数は
    // 中身の変わる記録だけを数え（`recordChangeFlags`。結合のダイアログの後の年の錨の一覧と同じ見分け方）、下位領域が
    // 加わった・抜けた錨も中身の変わる記録なので、1 件になる（B261）。
    const kingHistory = moved.histories.find((h) => h.featureId === king!.id)!;
    expect(kingHistory.series.entries.some((e) => e.start.year === 1700)).toBe(true);
    expect(
      recordChangeFlags(kingHistory.series.entries, king!.id, moved.histories, calendar).filter(
        (changed, i) => changed && kingHistory.series.entries[i]!.start.year > 1500,
      ),
    ).toHaveLength(1);
    expect(plan?.trimmedLaterRecords).toBe(1);
    // 後の年に王国の下へ加わる地物は無い。
    expect(plan?.laterChildren).toEqual([]);
    const effective = resolveAt(kingHistory.series, timePointYear(1500), calendar);
    if (effective.kind !== 'present') throw new Error('王国が 1500 年に居ない');
    const built = createAnchorIntervalCommandForRoot(
      moved,
      buildEndHereIntent(king!.id, effective.entry.anchor.id, timePointYear(1500)),
    );
    if (!built.ok) throw new Error(JSON.stringify(built.reason));
    const ended = built.command.execute(moved).state;

    // 1700 年の親はハルナ君主国のまま。1600 年は最上位。王国は 1700 年にも居ない（再び現れない）。
    // 復活裁定 5 のとおり、王国が居ない年の記録の parentId は王国を指したまま残り、実効の所属が
    // 無しになる。所属は実効の所属（effectiveParentId）で見る。
    const seaAt = (year: number) => {
      const features = at(ended, year).features;
      const seaFeature = features.find((f) => f.id === sea!.id);
      return seaFeature === undefined
        ? undefined
        : effectiveParentId(seaFeature, new Set(features.map((f) => f.id)));
    };
    expect(seaAt(1700)).toBe(harna!.id);
    expect(seaAt(1600)).toBeUndefined();
    expect(at(ended, 1600).features.some((f) => f.id === king!.id)).toBe(false);
    expect(at(ended, 1700).features.some((f) => f.id === king!.id)).toBe(false);
    const at3000 = at(ended, 3000).features;
    const present3000 = new Set(at3000.map((f) => f.id));
    expect(present3000.has(king!.id)).toBe(false);
    expect(at3000.some((f) => effectiveParentId(f, present3000) === king!.id)).toBe(false);
    // 王国の子だった州は 1700 年にも最上位で居る（道連れにならない）。
    expect(at(ended, 1700).features.filter((f) => at(moved, 1700).features.some((g) => g.id === f.id && g.parentId === king!.id)).length).toBeGreaterThanOrEqual(13);
    // 読み込みの検査も保存前の検査も何も言わない（開き直しで修復を聞かれない）。
    expect(checkConsistency(ended, calendar).inconsistencies).toEqual([]);
    expect(checkBeforeSave(ended, calendar)).toEqual([]);
  }, 120_000);
});
