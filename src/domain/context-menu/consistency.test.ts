// U36 — compose ↔ dispatch CONSISTENCY invariant (出す=発火できる, 教訓 5.6).
//
// The core drift this fixes: the composer must never offer an ENABLED item that
// the pure dispatch then refuses for a missing target. This file drives the REAL
// composer over every actionable selection state and asserts every enabled item
// dispatches to an intent (never a NoFeatureTarget / NoSharedVertices block).

import { describe, expect, it } from 'vitest';

import {
  EMPTY_CONTEXT,
  analyzeVertexContext,
  ownerLookupFromMap,
} from '../selection/index';
import { asFeatureId, asVertexId, type FeatureId, type VertexId } from '../ids';
import { FEATURE_KIND, type FeatureKind } from '../feature';

import {
  MENU_TOOL_KIND,
  axisEmphasisLookupFromSet,
  featureKindLookupFromMap,
  sharedLookupFromSet,
  type MenuToolKind,
} from './contracts';
import { composeContextMenu, NO_MENU, type ComposeInput } from './compose';
import { dispatchMenuItem, isBlocked, DISPATCH_BLOCKED_KIND } from './dispatch';

const fid = (s: string): FeatureId => asFeatureId(s);
const vid = (s: string): VertexId => asVertexId(s);
const POS = { x: 0, y: 0 };

interface BuildOpts {
  readonly activeFeature?: FeatureId | null;
  readonly vertexIds?: ReadonlySet<VertexId>;
  readonly kinds?: ReadonlyMap<FeatureId, FeatureKind>;
  readonly owners?: ReadonlyMap<VertexId, FeatureId>;
  readonly shared?: ReadonlySet<VertexId>;
  readonly toolKind?: MenuToolKind;
  /** FR-113 Phase 2: the session's per-feature 強調集合 (drives 強調 vs 強調解除). */
  readonly emphasized?: ReadonlySet<FeatureId>;
  /** FR-113 Phase 2: features already emphasized by the 種別/深度軸 (drives 無効化). */
  readonly emphasizedByAxis?: ReadonlySet<FeatureId>;
}

function build(opts: BuildOpts): ComposeInput {
  const vertexIds = opts.vertexIds ?? new Set<VertexId>();
  const ownerLookup = ownerLookupFromMap(opts.owners ?? new Map());
  const vertexContext =
    vertexIds.size === 0 ? EMPTY_CONTEXT : analyzeVertexContext(vertexIds, ownerLookup);
  return {
    activeFeature: opts.activeFeature ?? null,
    vertexIds,
    vertexContext,
    hitVertexId: null,
    position: POS,
    toolKind: opts.toolKind ?? MENU_TOOL_KIND.Select,
    canEdit: true,
    featureKindLookup: featureKindLookupFromMap(opts.kinds ?? new Map()),
    sharedLookup: sharedLookupFromSet(opts.shared ?? new Set()),
    emphasizedFeatureIds: opts.emphasized ?? new Set<FeatureId>(),
    axisEmphasisLookup: axisEmphasisLookupFromSet(
      opts.emphasizedByAxis ?? new Set<FeatureId>(),
    ),
  };
}

// Every actionable selection state the composer can produce a menu for.
const CASES: ReadonlyArray<{ readonly name: string; readonly input: ComposeInput }> = [
  {
    name: 'active point',
    input: build({ activeFeature: fid('p'), kinds: new Map([[fid('p'), FEATURE_KIND.Point]]) }),
  },
  {
    name: 'active line',
    input: build({ activeFeature: fid('l'), kinds: new Map([[fid('l'), FEATURE_KIND.Line]]) }),
  },
  {
    name: 'active leaf (full leaf items)',
    input: build({ activeFeature: fid('a'), kinds: new Map([[fid('a'), FEATURE_KIND.Leaf]]) }),
  },
  {
    name: 'active aggregate',
    input: build({ activeFeature: fid('g'), kinds: new Map([[fid('g'), FEATURE_KIND.Aggregate]]) }),
  },
  {
    name: 'active leaf with shared vertex (unshare offered)',
    input: build({
      activeFeature: fid('a'),
      kinds: new Map([[fid('a'), FEATURE_KIND.Leaf]]),
      vertexIds: new Set([vid('v1'), vid('v2')]),
      owners: new Map([
        [vid('v1'), fid('a')],
        [vid('v2'), fid('a')],
      ]),
      shared: new Set([vid('v2')]),
    }),
  },
  {
    name: 'single-owner vertex context (leaf) — no active feature',
    input: build({
      vertexIds: new Set([vid('v1'), vid('v2')]),
      owners: new Map([
        [vid('v1'), fid('a')],
        [vid('v2'), fid('a')],
      ]),
      kinds: new Map([[fid('a'), FEATURE_KIND.Leaf]]),
      shared: new Set([vid('v2')]),
    }),
  },
  {
    name: 'single-owner vertex context (line)',
    input: build({
      vertexIds: new Set([vid('v1')]),
      owners: new Map([[vid('v1'), fid('a')]]),
      kinds: new Map([[fid('a'), FEATURE_KIND.Line]]),
    }),
  },
  {
    // FR-113 Phase 2: an ALREADY-emphasized target swaps 強調 → 強調解除; that item must
    // dispatch too (the un-emphasize arm is not a dead offer).
    name: 'active leaf ALREADY emphasized (強調解除 offered)',
    input: build({
      activeFeature: fid('a'),
      kinds: new Map([[fid('a'), FEATURE_KIND.Leaf]]),
      emphasized: new Set([fid('a')]),
    }),
  },
  {
    name: 'single-owner vertex context, owner ALREADY emphasized',
    input: build({
      vertexIds: new Set([vid('v1')]),
      owners: new Map([[vid('v1'), fid('a')]]),
      kinds: new Map([[fid('a'), FEATURE_KIND.Line]]),
      emphasized: new Set([fid('a')]),
    }),
  },
  {
    // FR-113 Phase 2 (overlap): the 種別/深度軸 already emphasizes the target, so the
    // 強調 item comes back DISABLED. Included so the invariant scan also covers a state
    // where a 表示制御 item is shown-but-disabled — the remaining enabled items must all
    // still dispatch (the disabled one is skipped by the loop, never a dead ENABLED offer).
    name: 'active leaf emphasized by the 種別軸 (強調項目が無効化される)',
    input: build({
      activeFeature: fid('a'),
      kinds: new Map([[fid('a'), FEATURE_KIND.Leaf]]),
      emphasizedByAxis: new Set([fid('a')]),
    }),
  },
  // NOTE: multi-owner / unknown-owner shared selections are NO LONGER actionable menus
  // (共有解除 is owner-qualified; without a confirmed owner the composer returns NO_MENU),
  // so they are not among the CASES the "every enabled item dispatches" invariant scans.
];

describe('compose ↔ dispatch — 出す=発火できる (受け入れ基準 5.6/6/8, drift なし)', () => {
  for (const { name, input } of CASES) {
    it(`every ENABLED item dispatches (never a missing-target block): ${name}`, () => {
      const model = composeContextMenu(input);
      expect(model).not.toBe(NO_MENU);
      if (model.kind !== 'menu') return;
      for (const item of model.items) {
        if (!item.enabled) continue;
        const r = dispatchMenuItem(item.kind, model);
        // The two "missing target" blocks are the drift this fixes: an enabled
        // item must never hit them.
        if (isBlocked(r)) {
          expect(r.blocked).not.toBe(DISPATCH_BLOCKED_KIND.NoFeatureTarget);
          expect(r.blocked).not.toBe(DISPATCH_BLOCKED_KIND.NoSharedVertices);
          // Any block at all is a failure for an enabled item.
          throw new Error(`enabled item ${item.kind} blocked: ${r.blocked}`);
        }
      }
    });
  }
});

