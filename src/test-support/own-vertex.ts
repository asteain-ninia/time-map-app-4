// 隣と共有する角を、同じ位置にある独立した頂点に分けた記録を作る（共有解除（FR-33）の後と同じ形）。画面での
// 追加や移動では、隣の角とちょうど同じ位置に置いた頂点は同じ頂点として扱われる（原則 8）ため、分離した角が必要な
// 場合は確定の後にここで分ける。

import { createAnchorSnapshot } from '../domain/anchor';
import { withEntrySnapshot } from '../domain/anchor-series';
import { repointThroughRemap } from '../domain/editing/vertex-repoint';
import { asFeatureId, asVertexId } from '../domain/ids';
import type { FeatureHistory } from '../domain/persistence/serialize';
import { createVertex, createVertexStore, getVertex } from '../domain/vertex';

/** 地物 `owner` のどの歴史の錨でも、頂点 `from` を同じ位置の `to` に替える。`from` を参照していなければ失敗する。 */
export function withOwnVertex<T extends { readonly histories: readonly FeatureHistory[] }>(root: T, owner: string, from: string, to: string): T {
  const [old, own] = [asVertexId(from), asVertexId(to)];
  let changed = false;
  const histories = root.histories.map((h) => h.featureId !== asFeatureId(owner) ? h : {
    ...h,
    series: {
      ...h.series,
      entries: h.series.entries.map((entry) => {
        const { features, vertices } = entry.anchor.snapshot;
        const body = getVertex(vertices, old);
        if (body === undefined) return entry;
        changed = true;
        const bodies = [...vertices.byId.values()].map((v) => (v.id === old ? createVertex(own, body.coordinate) : v));
        return withEntrySnapshot(entry, createAnchorSnapshot(
          features.map((f) => repointThroughRemap(f, new Map([[old, own]]))), createVertexStore(bodies),
        ));
      }),
    },
  });
  if (!changed) throw new Error(`${owner} は ${from} を引いていない`);
  return { ...root, histories };
}
