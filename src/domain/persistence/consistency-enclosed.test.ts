// 集約地物の中の、どの下位領域にも属さない所（囲まれた外国の土地・最上位の面・誰も居ない所）は隙間と数えない
// （所有者の答え 2026-12-11 の問 6・仮決定 25。要件 FR-39 の書き直し）。集約地物の形は下位領域の和なので、和の中の穴は
// 正しい記録として扱う。読み込みの検査（データ整合性チェック）・全部の年から削除の判定・所属変更の提案のどれも、
// この形を食い違いと言わない（言うと、確定も保存も通るのに開き直すと修復を聞かれる。問 19）。

import { describe, expect, it } from 'vitest';

import { parentCreate, parentNone } from '../affiliation/decision';
import { buildAffiliationProposalForTargets } from '../affiliation/proposal';
import { createIdGeneratorState } from '../id-generator';
import { deleteFeatureFromHistories } from '../deletion/bundle';
import { aggregate, history, leafTile, ownSeriesOfSlices } from '../deletion/fixtures';
import { DELETE_VERDICT, judgeDeletion } from '../deletion/eligibility';
import type { Feature } from '../feature';
import { asFeatureId } from '../ids';
import { createVertexStore, type Vertex } from '../vertex';

import { checkConsistency } from './consistency';
import { CAL, DEFAULT_BASEMAP, DEFAULT_SETTINGS } from './fixtures';
import type { FeatureHistory } from './serialize';

type Tile = { feature: Feature; vertices: Vertex[] };

/** 3×3 の升目（10 度角）。`parentOf(col,row)` が上位領域（undefined は最上位）。真ん中は `center`。 */
function grid(parentOf: (col: number, row: number) => string | undefined): Tile[] {
  const tiles: Tile[] = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 3; col += 1) {
      const id = row === 1 && col === 1 ? 'center' : `t-${String(col)}-${String(row)}`;
      tiles.push(leafTile(id, col * 10, row * 10, 10, 10, parentOf(col, row), tiles));
    }
  }
  return tiles;
}

const isCenter = (col: number, row: number) => col === 1 && row === 1;
const ringIds = (tiles: readonly Tile[]) => tiles.map((t) => String(t.feature.id)).filter((id) => id !== 'center');

function project(histories: FeatureHistory[]) {
  return { histories, settings: DEFAULT_SETTINGS, baseMap: DEFAULT_BASEMAP };
}

function tileHistory(t: Tile, end?: number): FeatureHistory {
  return history(String(t.feature.id), [{ year: 0, ...(end === undefined ? {} : { end }), features: [t.feature], vertices: t.vertices }]);
}

describe('集約地物の下位領域に囲まれた、どの下位領域にも属さない所は隙間と数えない（問 6）', () => {
  it('囲まれた外国の土地: 国 P の州 8 つが、国 Q の州を囲む', () => {
    const tiles = grid((c, r) => (isCenter(c, r) ? 'Q' : 'P'));
    const report = checkConsistency(
      project([
        ...tiles.map((t) => tileHistory(t)),
        history('P', [{ year: 0, features: [aggregate('P', ringIds(tiles))], vertices: [] }]),
        history('Q', [{ year: 0, features: [aggregate('Q', ['center'])], vertices: [] }]),
      ]),
      CAL,
    );
    expect(report.inconsistencies).toEqual([]);
  });

  it('囲まれた最上位の面（B283 の形）: 集約地物 G の下位領域 8 つが、上位領域に属さない面を囲む', () => {
    const tiles = grid((c, r) => (isCenter(c, r) ? undefined : 'G'));
    const report = checkConsistency(
      project([
        ...tiles.map((t) => tileHistory(t)),
        history('G', [{ year: 0, features: [aggregate('G', ringIds(tiles))], vertices: [] }]),
      ]),
      CAL,
    );
    expect(report.inconsistencies).toEqual([]);
  });

  it('州が終わって空いた所（B286 の形）: 国 P の真ん中の州が 2000 年に終わる', () => {
    const tiles = grid(() => 'P');
    const all = tiles.map((t) => String(t.feature.id));
    const report = checkConsistency(
      project([
        ...tiles.map((t) => tileHistory(t, String(t.feature.id) === 'center' ? 2000 : undefined)),
        history('P', [
          { year: 0, end: 2000, features: [aggregate('P', all)], vertices: [] },
          { year: 2000, features: [aggregate('P', ringIds(tiles))], vertices: [] },
        ]),
      ]),
      CAL,
    );
    expect(report.inconsistencies).toEqual([]);
  });

  it('誰も居ない所（B351 の形）: U の字に並んだ下位領域の口を閉じる下位領域がある', () => {
    const tiles = grid((c, r) => (isCenter(c, r) ? undefined : 'P')).filter((t) => String(t.feature.id) !== 'center');
    const report = checkConsistency(
      project([
        ...tiles.map((t) => tileHistory(t)),
        history('P', [{ year: 0, features: [aggregate('P', ringIds(tiles))], vertices: [] }]),
      ]),
      CAL,
    );
    expect(report.inconsistencies).toEqual([]);
  });

  it('全部の年から削除: 下位領域に囲まれた下位領域を消しても「再編不能」と言わない（B286 の削除の形）', () => {
    const tiles = grid(() => 'P');
    const features: Feature[] = [aggregate('P', tiles.map((t) => String(t.feature.id))), ...tiles.map((t) => t.feature)];
    const histories = ownSeriesOfSlices(CAL, { features, vertices: tiles.flatMap((t) => t.vertices) });
    const center = asFeatureId('center');
    const after = deleteFeatureFromHistories(histories, center, CAL);
    expect(after?.deleted).toEqual(new Set([center]));
    const verdict = judgeDeletion(histories, after!.histories, center, CAL);
    expect(verdict.kind).toBe(DELETE_VERDICT.Allowed);
  });

  it('所属変更: 最上位の面を囲む 2 つの面を新しい上位領域の下へまとめる形を断らない（B283 の所属変更の形）', () => {
    // 左右 2 つの面（コの字と逆コの字）が真ん中の最上位の面を囲む。2 つを新しい上位領域の下へまとめる。
    const tiles = grid(() => undefined);
    const vertices = createVertexStore(tiles.flatMap((t) => t.vertices));
    const ring = tiles.filter((t) => String(t.feature.id) !== 'center').map((t) => t.feature.id);
    const proposal = buildAffiliationProposalForTargets(
      tiles.map((t) => t.feature),
      ring,
      parentCreate({ name: '新しい国' }, parentNone),
      { idState: createIdGeneratorState(0, 100), now: () => 1, vertexStore: vertices },
    );
    expect(proposal.status).toBe('proposal');
  });
});
