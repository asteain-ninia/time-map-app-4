// E2E の操作（合成データを載せる・規模を数える・末端地物の中身を読む）を登録する。
// 本番では何もしない。

import { useCallback, useEffect } from 'react';
import { createSessionStore } from '../state/store';
import type { DomainRoot } from '../consistency-context';
import type { StatusMessageStore } from '../shell/status-message';
import { registerE2eHarnessAction } from './harness';
import {
  buildSyntheticAnchorProject,
  buildSyntheticAggregateMoveProject,
  buildSyntheticNestedProject,
  buildSyntheticProject,
} from './synthetic-project';
import { leafReport } from './leaf-report';
import { projectStats } from './project-stats';

export function useAppE2eHarness(
  store: ReturnType<typeof createSessionStore<DomainRoot>>,
  statusMessages?: Pick<StatusMessageStore, 'clear'>,
): void {
  // 載せる前に、状態行の文を消す。残すと、捨てたものの知らせが前の文の後ろに続く。
  const reflectSynthetic = useCallback(
    (project: DomainRoot) => {
      statusMessages?.clear();
      store.getState().reflectLoadedProject(project, {});
    },
    [store, statusMessages],
  );
  // 規模を数える。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'getProjectStats', () =>
        projectStats(store.getState().domain),
      ),
    [store],
  );

  // 地物の多い合成データ。読み込みと同じ手順（`reflectLoadedProject`）で反映する。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticProject', (count) => {
        reflectSynthetic(buildSyntheticProject(store.getState().domain, count));
      }),
    [store, reflectSynthetic],
  );

  // 歴史の錨の多い合成データ。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticAnchors', (count, options) => {
        reflectSynthetic(buildSyntheticAnchorProject(store.getState().domain, count, options));
      }),
    [store, reflectSynthetic],
  );

  // 末端地物の中身を読む。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'getLeafReport', (query) => {
        const s = store.getState();
        return leafReport(s.domain, s.currentTime, query);
      }),
    [store],
  );

  // 記録の置き場の検査のための入れ子。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticNested', (childCount, years, options) => {
        reflectSynthetic(
          buildSyntheticNestedProject(store.getState().domain, childCount, years ?? [1000, 1200], options),
        );
      }),
    [store, reflectSynthetic],
  );

  // 集約地物を［動かす］で引く検査の合成データ（隣どうしが頂点を共有する）。
  useEffect(
    () =>
      registerE2eHarnessAction(globalThis, 'loadSyntheticAggregateMove', () => {
        reflectSynthetic(buildSyntheticAggregateMoveProject(store.getState().domain));
      }),
    [store, reflectSynthetic],
  );
}
