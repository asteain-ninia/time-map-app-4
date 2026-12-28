// 結合ツールの初期化（`createMergeBootstrap`）で、主体の角の id を使い回すかを結合用の判定
// （`createMergeVertexReuseCheck`）によって決めることの検査（B515）。分割・穴あけの判定を渡すと、より新しい年に
// 歴史の錨がある主体の角が作り直され、それより古い年で主体を動かしたとき、結合の結果の輪郭が一部だけ動く。

import { expect, it } from 'vitest';

import { createAnchorEntry } from '../../domain/anchor-series';
import { anchorOf, fid, leafTile } from '../../domain/deletion/fixtures';
import type { DomainProject } from '../../domain/persistence/index';
import { timePointYear } from '../../domain/time/time-point';
import { createMergeBootstrap, createSharedIdMint } from '../tool-bootstraps';
import { DEFAULT_UI_SETTINGS } from '../../domain/persistence/fixtures';

it('後の年の歴史の錨に同じ座標で出てくる主体の角を使い回す', () => {
  const a = leafTile('A', 0, 0, 10, 10);
  const entry = (year: number): ReturnType<typeof createAnchorEntry> =>
    createAnchorEntry(anchorOf(`anc-A-${String(year)}`, [a.feature], a.vertices), timePointYear(year), null);
  const root: DomainProject = {
    histories: [{ featureId: fid('A'), series: { entries: [entry(1000), entry(3000)] } }],
    settings: { calendarId: 'gregorian', gridSpacingDeg: 10, snapDistancePx: 50, autoColorDefault: true },
    baseMap: { source: 's', meta: { lonWest: -180, lonEast: 180, latNorth: 90, latSouth: -90 } },
    uiSettings: DEFAULT_UI_SETTINGS,
  };
  const bootstrap = createMergeBootstrap(() => root, () => timePointYear(2000), createSharedIdMint(() => root), () => ({}));

  const reusable = bootstrap.reusableVertex();
  expect(a.vertices.map((v) => reusable(v, true))).toEqual([true, true, true, true]);
});
