// E2E 専用の操作口（合成データの投入・規模の集計・末端地物の報告）を、組み立て（App.tsx）の決まった位置で
// 登録する hook。E2E ブリッジが無い本番のビルドでは、登録は何もしない。

import { useEffect } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import { registerE2eHarnessAction } from './harness';
import {
  buildSyntheticAnchorProject,
  buildSyntheticAggregateMoveProject,
  buildSyntheticNestedProject,
  buildSyntheticProject,
} from './synthetic-project';
import { leafReport } from './leaf-report';
import { projectStats } from './project-stats';

export function useAppE2eHarness(store: ReturnType<typeof createSessionStore<DomainRoot>>): void {
  // E2E 専用の規模観測（T-2）。受け入れ条件が実データの規模で書かれている（775 地物・
  // 表示名の重複 12 件・2,230 頂点の地物・錨 689 件）のに、そのどれも画面からは数えられない
  // ——一覧の行は名前しか運ばず、頂点数はどこにも出ない。ドメインの値をそのまま数える口を
  // 1 つだけ開ける。E2E ブリッジが無い本番ビルドでは何も生えない（登録が no-op になる）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'getProjectStats', () =>
        projectStats(store.getState().domain),
      ),
    [store],
  );

  // 増分 4: **5,000 行の合成データ**の投入口（T-2）。受け入れ条件が「5,000 行で台帳の
  // DOM ノードが 20 個以下」なので、その規模を実アプリで作れないと測れない。読み込みと
  // 同じ 1 本（`reflectLoadedProject`）を通すので、載ったあとの画面は「開いたとき」と
  // まったく同じ状態になる（一覧の絞り込み・束・選択も捨てられる）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticProject', (count) => {
        const s = store.getState();
        s.reflectLoadedProject(buildSyntheticProject(s.domain, count), {});
      }),
    [store],
  );

  // 増分 6: **1 地物が 5 万錨**の投入口（T-2）。設計書 §F.2 の受け入れ条件がその規模で
  // 書かれている。集約地物の下位領域の形も作れる ―― 系列を引く経路が違うので別に測る。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticAnchors', (count, options) => {
        const s = store.getState();
        s.reflectLoadedProject(
          buildSyntheticAnchorProject(s.domain, count, options),
          {},
        );
      }),
    [store],
  );

  // 増分 8B の手直し: 末端地物の中身を表示と独立に読む口（T-2）。分割の E2E が片の数・
  // 元の地物の id と素性・年表・片の重なり・点の持ち主をドメインの値で確かめる。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'getLeafReport', (query) => {
        const s = store.getState();
        return leafReport(s.domain, s.currentTime, query);
      }),
    [store],
  );

  // 記録の置き場の検査のための入れ子（増分 7 の手直し A）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticNested', (childCount, years, options) => {
        const s = store.getState();
        s.reflectLoadedProject(
          buildSyntheticNestedProject(s.domain, childCount, years ?? [1000, 1200], options),
          {},
        );
      }),
    [store],
  );

  // 集約地物を［動かす］で引く検査の合成データ（隣どうしが頂点を共有する）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticAggregateMove', () => {
        const s = store.getState();
        s.reflectLoadedProject(buildSyntheticAggregateMoveProject(s.domain), {});
      }),
    [store],
  );
}
