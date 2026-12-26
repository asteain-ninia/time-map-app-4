// B227: existing load benchmark plus in-memory instrumentation. No source or input file writes.
// node scripts/profile-consistency-load-pairs.mjs --profile=pairs --file=copy.gimoza --repeats=5
// pairs は普通の面の overlapArea とその内側の runKernel の頂点数別集計（親子の時間は重複）。
// 時間の比較本体には従来どおり off を使う。
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve, relative, dirname, sep } from 'node:path';

// Vite が使う esbuild を同じインストールから読む（依存を追加しない）。
const localRequire = createRequire(resolve(process.cwd(), 'package.json'));
const ts = localRequire('typescript');
const viteRequire = createRequire(localRequire.resolve('vite/package.json'));
const { build } = viteRequire('esbuild');
const profile = process.argv.find(arg => arg.startsWith('--profile='))?.slice(10) ?? 'coarse';
if (!['off', 'coarse', 'fine', 'pairs'].includes(profile)) throw Error('profile: off/coarse/fine/pairs');
const root = process.cwd();
const coarse = {
  'src/domain/persistence/consistency.ts': [
    'checkRepairConsistency', 'runConsistency', 'checkTimeSlice', 'computeSliceGeometry',
    'computeSliceBasis', 'detectTerminalOverlapPairs', 'findRingHierarchyViolations',
    'ringHierarchyFindingOf', 'detectMissingVertices', 'detectVertexDivergence', 'detectTreeTopology',
    'detectShapePreservation',
  ],
  'src/domain/spatial/terminals.ts': ['extractTerminalShapes', 'resolveTerminalGeometry'],
  'src/domain/spatial/overlap.ts': ['detectTerminalOverlaps'],
  'src/domain/hierarchy/resolve-shape.ts': ['resolveOwnLeafArea'],
};
const fine = {
  'src/domain/spatial/overlap.ts': [
    'seamContinuousShape', 'placedShape', 'shapeReachesRect', 'overlapArea', 'worldOverlapArea',
  ],
  'src/domain/geometry/boolean-ops.ts': ['settledIntersection', 'overlapIsBelowGrid', 'runKernel'],
  'src/domain/ring-hierarchy.ts': ['validateRingHierarchy', 'validateGeometry', 'resolveRing', 'containmentIn'],
  'src/domain/hierarchy/resolve-shape.ts': ['resolveFeatureArea', 'resolveLeafShape', 'resolveRingCoords'],
  'src/domain/hierarchy/forest.ts': ['buildForest'],
};
const planned = new Map(Object.entries(coarse).map(([file, names]) => [file, new Set(names)]));
if (profile === 'fine' || profile === 'pairs') for (const [file, names] of Object.entries(fine)) {
  const set = planned.get(file) ?? new Set(); names.forEach(name => set.add(name)); planned.set(file, set);
}
const stack = [], rounds = [], pairRounds = [];
let stats, pairStats;
// 入力座標そのものは出さない。輪配列の要素数（ライブラリへ渡る閉じ点も含む）だけを数える。
const pointCount = shape => shape.reduce((n, poly) => n + poly.reduce((m, ring) => m + ring.length, 0), 0);
const limits = [64, 128, 256, 512, 1024, 2048, 4096, 8192, 16384];
const recordPair = (frame, elapsed) => {
  const limit = limits.find(n => frame.pairSize <= n);
  const bin = limit === undefined ? '>16384' : '<=' + limit;
  const name = frame.name + ':' + bin;
  const value = pairStats.get(name) ?? { calls: 0, totalVertices: 0, totalMs: 0, maxMs: 0 };
  value.calls++;
  value.totalVertices += frame.pairSize;
  value.totalMs += elapsed;
  value.maxMs = Math.max(value.maxMs, elapsed);
  pairStats.set(name, value);
};
const key = Symbol.for('gimoza.b227.profile');
globalThis[key] = {
  enter(name, a, b) {
    if (name === 'checkRepairConsistency') {
      if (stack.length) throw Error('nested checkRepairConsistency');
      stats = new Map();
      pairStats = new Map();
    }
    if (!stats) return undefined;
    const parent = stack.at(-1);
    const path = parent ? parent.path + '/' + name : name;
    const pairSize = profile === 'pairs' && (name === 'overlapArea' ||
      (name === 'runKernel' && path.includes('/overlapArea/'))) ? pointCount(a) + pointCount(b) : undefined;
    const frame = { name, path, pairSize, child: 0, start: performance.now() };
    stack.push(frame);
    return frame;
  },
  leave(frame) {
    if (frame === undefined) return;
    const elapsed = performance.now() - frame.start;
    if (stack.pop() !== frame) throw Error('profile stack mismatch');
    const value = stats.get(frame.path) ?? { calls: 0, inclusiveMs: 0, exclusiveMs: 0 };
    value.calls++; value.inclusiveMs += elapsed; value.exclusiveMs += elapsed - frame.child;
    stats.set(frame.path, value);
    if (frame.pairSize !== undefined) recordPair(frame, elapsed);
    const parent = stack.at(-1);
    if (parent) parent.child += elapsed;
    else { rounds.push(Object.fromEntries(stats)); pairRounds.push(Object.fromEntries(pairStats)); stats = undefined; pairStats = undefined; }
  },
};
const used = new Set();
const plugin = {
  name: 'b227-profile',
  setup(b) {
    b.onLoad({ filter: /\.ts$/ }, ({ path }) => {
      const rel = relative(root, path).split(sep).join('/');
      const names = planned.get(rel);
      if (profile === 'off' || names === undefined) return;
      const code = readFileSync(path, 'utf8');
      const ast = ts.createSourceFile(path, code, ts.ScriptTarget.Latest, true);
      const edits = [];
      const found = new Set();
      for (const statement of ast.statements) {
        if (!ts.isFunctionDeclaration(statement) || !statement.name || !statement.body ||
            statement.asteriskToken || !names.has(statement.name.text)) continue;
        const name = statement.name.text;
        found.add(name);
        // pairs だけに引数を渡す。普通の fine 計時では数えない。
        const args = profile !== 'pairs' ? '' : name === 'overlapArea' ? ', a, b' :
          name === 'runKernel' ? ', subjectLib, clipLib' : '';
        edits.push([statement.body.getStart(ast) + 1,
          `const __b227 = (globalThis as any)[Symbol.for('gimoza.b227.profile')]; const __frame = __b227.enter(${JSON.stringify(name)}${args}); try {`],
          [statement.body.end - 1, '} finally { __b227.leave(__frame); }']);
      }
      if (found.size !== names.size) throw Error(rel + ': missing ' + [...names].filter(n => !found.has(n)));
      let contents = code;
      for (const [at, insertion] of edits.sort((a, b) => b[0] - a[0]))
        contents = contents.slice(0, at) + insertion + contents.slice(at);
      used.add(rel);
      return { contents, loader: 'ts', resolveDir: dirname(path) };
    });
  },
};
let output;
const log = console.log;
try {
  const bundle = await build({ entryPoints: [resolve(root, 'scripts/measure-consistency-load.ts')],
    bundle: true, write: false, platform: 'node', format: 'esm', plugins: [plugin], logLevel: 'silent' });
  if (profile !== 'off' && used.size !== planned.size) throw Error('profile module missing');
  console.log = value => { output = JSON.parse(value); };
  await import('data:text/javascript;base64,' + Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
} finally {
  console.log = log; delete globalThis[key];
}
if (!output || (profile !== 'off' && rounds.length !== output.runs.length + 1)) throw Error('profile/report mismatch');
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const i = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[i - 1] + sorted[i]) / 2 : sorted[i];
};
const warm = rounds.slice(1);
const paths = new Set(warm.flatMap(round => Object.keys(round)));
const byPath = Object.fromEntries([...paths].sort().map(path => {
  const values = warm.map(round => round[path] ?? { calls: 0, inclusiveMs: 0, exclusiveMs: 0 });
  return [path, Object.fromEntries(['calls', 'inclusiveMs', 'exclusiveMs'].map(k => [k, median(values.map(v => v[k]))]))];
}));
// 計時の重複を避けるため、主要3区間は互いに内包しない外側の関数だけを集計する。
// 複数断面では環の外側の一括呼出しが無いので、各輪の finding を計上する。
const phases = warm.map(round => {
  const sum = (name, except) => Object.entries(round)
    .filter(([path]) => path.endsWith('/' + name) && (except === undefined || !path.includes('/' + except + '/')))
    .reduce((n, [, value]) => n + value.inclusiveMs, 0);
  const overlap = sum('detectTerminalOverlaps');
  const extraction = sum('extractTerminalShapes');
  const ownAreaComparison = sum('resolveOwnLeafArea', 'extractTerminalShapes');
  const rings = sum('findRingHierarchyViolations') + sum('ringHierarchyFindingOf', 'findRingHierarchyViolations');
  const check = round.checkRepairConsistency.inclusiveMs;
  return { check, overlap, extraction, ownAreaComparison, rings, other: check - overlap - extraction - ownAreaComparison - rings };
});
const medianPhases = warm.length ? Object.fromEntries(Object.keys(phases[0]).map(k => [k, median(phases.map(v => v[k]))])) : {};
// round 0 は初回、以降の warm rounds だけを中央値に使う。byPath の親子は内包関係にある。
if (profile === 'pairs') for (let i = 0; i < rounds.length; i++) {
  for (const name of ['overlapArea', 'runKernel']) {
    const expected = Object.entries(rounds[i]).filter(([path]) =>
      path.endsWith('/' + name) && (name === 'overlapArea' || path.includes('/overlapArea/')))
      .reduce((n, [, value]) => n + value.calls, 0);
    const actual = Object.entries(pairRounds[i]).filter(([bin]) => bin.startsWith(name + ':'))
      .reduce((n, [, value]) => n + value.calls, 0);
    if (expected !== actual) throw Error('pair counts differ: ' + name);
  }
}
const warmPairs = pairRounds.slice(1);
const pairKeys = new Set(warmPairs.flatMap(round => Object.keys(round)));
const pairBuckets = Object.fromEntries([...pairKeys].sort().map(name => {
  const values = warmPairs.map(round => round[name] ?? { calls: 0, totalVertices: 0, totalMs: 0, maxMs: 0 });
  return [name, Object.fromEntries(['calls', 'totalVertices', 'totalMs', 'maxMs'].map(k => [k, median(values.map(v => v[k]))]))];
}));
console.log(JSON.stringify({ ...output, profile, medianPhases, byPath, rounds,
  ...(profile === 'pairs' ? { pairBuckets, pairRounds } : {}) }, null, 2));
