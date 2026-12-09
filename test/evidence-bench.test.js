import { test } from 'node:test';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  buildEvidenceWorkload,
  evidenceCrackWindow,
  evidenceSectionPick,
  EVIDENCE_CRACK_FACE_COUNT,
  extractCrackFacesNative,
  extractCrackFacesReference,
  createDefectStore,
} from '../src/core/index.js';

// 轻量化回归门限：完整 800 件门限见 scripts/bench-evidence.mjs（npm run bench:evidence）。
// 这里用 40 个证物位把同一套断言压进秒级，保证逻辑与性能不回退。
const REGRESSION_SITES = 40;
const RATIO_LIMIT = 0.4;
const ROUND_LIMIT_MS = 2000;
const RESIDUAL_LIMIT_BYTES = 24 * 1024 * 1024;

test('回归门限1：40 个 64³ 证物位双入口面集合一致、零拼缝泄漏，原生用时 < 参照 40%', () => {
  const sites = buildEvidenceWorkload(REGRESSION_SITES);
  let nativeMs = 0;
  let refMs = 0;
  let nativeFaces = 0;
  let refFaces = 0;
  for (const site of sites) {
    let t0 = performance.now();
    const n = extractCrackFacesNative(site.blocks, site.window);
    nativeMs += performance.now() - t0;
    t0 = performance.now();
    const r = extractCrackFacesReference(site.blocks, site.window);
    refMs += performance.now() - t0;
    nativeFaces += n.faceIds.length;
    refFaces += r.faceIds.length;
    assert.deepEqual(n.faceIds, r.faceIds, `证物位 ${site.index} 面元集合一致`);
    assert.deepEqual(n.seamFaceIds, r.seamFaceIds, `证物位 ${site.index} 拼缝参照一致`);
    const seamSet = new Set(n.seamFaceIds);
    for (const id of n.faceIds) assert.ok(!seamSet.has(id), `证物位 ${site.index} 拼缝面 ${id} 被误领`);
  }
  assert.equal(nativeFaces, refFaces);
  assert.ok(nativeFaces > 0);
  assert.ok(nativeMs / refMs < RATIO_LIMIT, `原生/参照用时比 ${(nativeMs / refMs).toFixed(3)} 应 < ${RATIO_LIMIT}`);
});

test('回归门限2：两入口各领一半证物，整轮（领取+清退后回看）< 2 秒', () => {
  const sites = buildEvidenceWorkload(REGRESSION_SITES);
  const half = sites.length / 2;
  const store = createDefectStore();
  for (const site of sites) store.addVersion({ versionId: `v-${site.index}`, blocks: site.blocks });

  const t0 = performance.now();
  const registry = [];
  const section = [];
  for (const site of sites.slice(0, half)) {
    const crack = store.registerCrack({ versionId: `v-${site.index}`, window: evidenceCrackWindow(site.index), axis: 'y', layer: 32 });
    registry.push(store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' }));
  }
  for (const site of sites.slice(half)) {
    const crack = store.registerCrack({ versionId: `v-${site.index}`, window: evidenceCrackWindow(site.index), axis: 'y', layer: 32 });
    section.push(store.claimFromSection({ crackId: crack.crackId, reviewer: '评阅乙', section: evidenceSectionPick(site.index) }));
  }
  const claimMs = performance.now() - t0;
  assert.equal(registry.length, half);
  assert.equal(section.length, half);

  store.clearCaches();
  const t1 = performance.now();
  let faces = 0;
  for (const t of [...registry, ...section]) {
    const re = store.rehydrateTicket(t.ticketId);
    assert.equal(re.preserved, true);
    assert.equal(re.seamLeakCount, 0);
    faces += re.faceCount;
  }
  const roundMs = claimMs + (performance.now() - t1);
  assert.equal(faces, REGRESSION_SITES * EVIDENCE_CRACK_FACE_COUNT);
  assert.ok(roundMs < ROUND_LIMIT_MS, `整轮 ${roundMs.toFixed(1)}ms 应 < ${ROUND_LIMIT_MS}ms`);
});

test('回归门限3：缓存清退后紧凑驻留净残留 < 24 MiB', () => {
  const sites = buildEvidenceWorkload(REGRESSION_SITES);
  const store = createDefectStore();
  for (const site of sites) store.addVersion({ versionId: `v-${site.index}`, blocks: site.blocks });
  for (const site of sites) {
    const crack = store.registerCrack({ versionId: `v-${site.index}`, window: evidenceCrackWindow(site.index), axis: 'y', layer: 32 });
    store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  }
  store.clearCaches();
  if (global.gc) global.gc();
  assert.ok(store.residentBytes() < RESIDUAL_LIMIT_BYTES, `净残留 ${store.residentBytes()} 应 < ${RESIDUAL_LIMIT_BYTES}`);
  assert.ok(store.cachedExtractions() === 0);
});
