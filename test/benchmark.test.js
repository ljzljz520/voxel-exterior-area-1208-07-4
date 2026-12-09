import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countSkin, measureSkin, buildCount8mAssembly } from '../src/core/index.js';

// 与 scripts/bench.mjs 相同的硬性门限，纳入 npm test 以便回归。
const COUNT_LIMIT_MS = 1800;
const EXTRA_RSS_LIMIT_BYTES = 240 * 1024 * 1024;
const MIB = 1024 * 1024;

function peakRssBytes() {
  try {
    const m = /VmHWM:\s+(\d+)\s+kB/.exec(readFileSync('/proc/self/status', 'utf8'));
    if (m) return Number(m[1]) * 1024;
  } catch {
    // 非 Linux 忽略
  }
  return process.memoryUsage().rss;
}

test('双核量级工作负载：800 万坐标清点 < 1.8s，额外峰值 RSS < 240MiB', { timeout: 30000 }, () => {
  const blocks = buildCount8mAssembly();
  const baseRss = process.memoryUsage().rss;

  countSkin(blocks); // 预热
  const t0 = performance.now();
  const result = countSkin(blocks);
  const elapsed = performance.now() - t0;

  assert.ok(
    result.summedCells >= 8_000_000,
    `展开坐标数应 >= 800 万，实际 ${result.summedCells}`,
  );
  assert.equal(result.cells, 8_040_000);
  assert.equal(result.totalFaces, 240_800);
  assert.equal(result.outerFaces, 240_800);
  assert.equal(result.cavityFaces, 0);
  assert.ok(elapsed < COUNT_LIMIT_MS, `清点耗时 ${elapsed.toFixed(1)}ms 超过 ${COUNT_LIMIT_MS}ms`);

  // 完整面计量也跑一遍，使峰值 RSS 覆盖面记录分配。
  const full = measureSkin(blocks);
  assert.equal(full.faces.length, 240_800);

  const hwm = peakRssBytes();
  const extra = hwm - baseRss;
  assert.ok(
    extra < EXTRA_RSS_LIMIT_BYTES,
    `额外峰值 RSS ${(extra / MIB).toFixed(1)}MiB 超过 240MiB（总 HWM ${(hwm / MIB).toFixed(1)}MiB）`,
  );
});
