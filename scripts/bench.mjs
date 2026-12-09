// 性能门限总控：
//   1) 同一组有序拼装序列（8 块重叠长试块，展开 832 万坐标 / 并集 804 万实格）；
//   2) 原生清点、原生完整计量、逐面核查参照分别在独立子进程计时、测峰值 RSS；
//   3) 断言：原生清点中位数 < 1.8s；原生完整计量用时 <= 参照的 40%；
//      清点路径额外峰值 RSS < 240MiB；两边计数与面数完全一致。
// 退出码 0 表示全部门限通过。

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const worker = join(here, 'bench-worker.mjs');

const COUNT_LIMIT_MS = 1800;
const RATIO_LIMIT = 0.4;
const EXTRA_RSS_LIMIT_BYTES = 240 * 1024 * 1024;
const MIB = 1024 * 1024;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = (sorted.length / 2) | 0;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function runWorker(mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, mode], {
      cwd: join(here, '..'),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => {
      out += d.toString();
    });
    child.stderr.on('data', (d) => {
      err += d.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`bench-worker(${mode}) 退出码 ${code}\n${err}`));
        return;
      }
      const line = out.trim().split('\n').pop();
      try {
        resolve(JSON.parse(line));
      } catch (e) {
        reject(new Error(`无法解析 ${mode} 工作进程输出: ${line}\n${err}`));
      }
    });
  });
}

const fmtMs = (v) => `${v.toFixed(1)} ms`;
const fmtMiB = (bytes) => `${(bytes / MIB).toFixed(1)} MiB`;

const count = await runWorker('count');
const nativeFull = await runWorker('native-full');
const reference = await runWorker('reference');

const countMedian = median(count.countMs);
const nativeFullMedian = median(nativeFull.fullMs);
const ratio = nativeFullMedian / reference.refMs;
const extraRss = count.hwmBytes - count.baseRssBytes;

const countOk = countMedian < COUNT_LIMIT_MS;
const ratioOk = ratio <= RATIO_LIMIT;
const rssOk = extraRss < EXTRA_RSS_LIMIT_BYTES;
const countsAgree = JSON.stringify(count.countCounts) === JSON.stringify(reference.countCounts);
const fullCountsAgree = JSON.stringify(nativeFull.countCounts) === JSON.stringify(reference.countCounts);
const facesAgree = nativeFull.fullFaces === reference.fullFaces;

console.log('═══════════════════════════════════════════════════════════');
console.log(' 表皮测量器 · 原生外露面计量 性能门限报告');
console.log('═══════════════════════════════════════════════════════════');
console.log(`  Node ${process.version}  ·  逻辑核 ${os.cpus().length}  ·  ${os.platform()} ${os.arch}`);
console.log('  拼装序列: 8 块 200×200×26 长试块按 slab0..slab7 顺序载入');
console.log(`  展开坐标 ${count.summedCells.toLocaleString('en-US')} 条 · 并集实格 ${count.countCounts.cells.toLocaleString('en-US')} 个`);
console.log('───────────────────────────────────────────────────────────');
console.log(`  [门限1] 原生清点 800 万坐标（三次）: ${count.countMs.map(fmtMs).join(' / ')}`);
console.log(`          中位 ${fmtMs(countMedian)}，要求 < ${COUNT_LIMIT_MS} ms        ${countOk ? 'PASS' : 'FAIL'}`);
console.log('───────────────────────────────────────────────────────────');
console.log(`  [门限2] 原生完整计量（含 ${nativeFull.fullFaces} 个面记录，中位）: ${fmtMs(nativeFullMedian)}`);
console.log(`          逐面核查参照（Set 版，单次）: ${fmtMs(reference.refMs)}`);
console.log(`          同一拼装顺序，用时比值 原生/参照 = ${ratio.toFixed(4)}（要求 ≤ ${RATIO_LIMIT}）  ${ratioOk ? 'PASS' : 'FAIL'}`);
console.log('───────────────────────────────────────────────────────────');
console.log(`  [门限3] 清点进程峰值 RSS(VmHWM) ${fmtMiB(count.hwmBytes)}，基线 ${fmtMiB(count.baseRssBytes)}`);
console.log(`          额外峰值 ≈ ${fmtMiB(extraRss)}，要求 < 240 MiB                 ${rssOk ? 'PASS' : 'FAIL'}`);
console.log(`          （完整面计量进程峰值 ${fmtMiB(nativeFull.hwmBytes)}，仅供参考）`);
console.log('───────────────────────────────────────────────────────────');
console.log(`  [一致] 清点计数 vs 逐面核查: ${countsAgree ? '一致 PASS' : '不一致 FAIL'}`);
console.log(`  [一致] 完整计量计数 vs 参照: ${fullCountsAgree ? '一致 PASS' : '不一致 FAIL'}`);
console.log(`  [一致] 面数 (原生 ${nativeFull.fullFaces} / 参照 ${reference.fullFaces}): ${facesAgree ? 'PASS' : 'FAIL'}`);
console.log('  计数明细:', JSON.stringify(count.countCounts));
console.log('═══════════════════════════════════════════════════════════');

if (!countOk || !ratioOk || !rssOk || !countsAgree || !fullCountsAgree || !facesAgree) {
  console.error('性能门限未通过。');
  process.exit(1);
}
console.log('全部性能门限通过。');
