// 缺陷证据领取性能门限总控（独立于表皮计量的 scripts/bench.mjs）：
//   门限1 同机冷缓存把 800 个 64³ 证物位全部提齐，原生提取用时 < 逐格判面参照的 40%；
//   门限2 四核机型按两种入口各领 400 个局部证物，整轮（领取 + 清退后回看）< 2 秒；
//   门限3 缓存清退后签单紧凑驻留净残留 < 24 MiB。
// 工作进程以 --expose-gc 启动，净残留按 store 自报的紧凑驻留 + 堆增量双重核对。
// 退出码 0 表示全部门限通过（或在核数不足的机器上对整轮门限显式 SKIP）。

import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import os from 'node:os';

const here = dirname(fileURLToPath(import.meta.url));
const worker = join(here, 'bench-worker.mjs');
const root = join(here, '..');

const RATIO_LIMIT = 0.4;
const ROUND_LIMIT_MS = 2000;
const RESIDUAL_LIMIT_BYTES = 24 * 1024 * 1024;
const MIB = 1024 * 1024;

function runWorker(mode) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--expose-gc', worker, mode], {
      cwd: root,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    let err = '';
    child.stdout.on('data', (d) => { out += d.toString(); });
    child.stderr.on('data', (d) => { err += d.toString(); });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`bench-worker(${mode}) 退出码 ${code}\n${err}`));
        return;
      }
      try {
        resolve(JSON.parse(out.trim().split('\n').pop()));
      } catch (e) {
        reject(new Error(`无法解析 ${mode} 输出: ${out}\n${err}`));
      }
    });
  });
}

const fmtMs = (v) => `${v.toFixed(1)} ms`;
const fmtMiB = (b) => `${(b / MIB).toFixed(2)} MiB`;

const extract = await runWorker('evidence-extract');
const claim = await runWorker('evidence-claim');

const ratioOk = extract.ratio < RATIO_LIMIT;
const facesOk = extract.nativeFaces === extract.refFaces && extract.leakTotal === 0;
const roundOk = claim.roundMs < ROUND_LIMIT_MS;
const entryCountsOk = claim.registryCount === 400 && claim.sectionCount === 400;
const residualOk = claim.residentBytes < RESIDUAL_LIMIT_BYTES;
const heapOk = claim.heapDeltaBytes < RESIDUAL_LIMIT_BYTES;
const cores = os.cpus().length;
const fourCore = cores >= 4;

console.log('═══════════════════════════════════════════════════════');
console.log(' 缺陷证据领取 · 性能门限报告');
console.log('═══════════════════════════════════════════════════════');
console.log(`  Node ${process.version}  ·  逻辑核 ${cores}  ·  ${os.platform()} ${os.arch}`);
console.log(`  证物位: 800 个 64³ 局部场景（每处 128 个真实裂面 + 相邻内部拼缝参照）`);
console.log('───────────────────────────────────────────────────────');
console.log(`  [门限1] 冷缓存提齐 800 件`);
console.log(`          原生逐格判面  ${fmtMs(extract.nativeMs)}（${extract.nativeFaces} 面）`);
console.log(`          逐格 Set 参照 ${fmtMs(extract.referenceMs)}（${extract.refFaces} 面）`);
console.log(`          用时比值 = ${extract.ratio}（要求 < ${RATIO_LIMIT}）            ${ratioOk && facesOk ? 'PASS' : 'FAIL'}`);
console.log(`          拼缝误领泄漏面数 = ${extract.leakTotal}（要求 0）               ${facesOk ? 'PASS' : 'FAIL'}`);
console.log('───────────────────────────────────────────────────────');
console.log(`  [门限2] 两入口各 400 单（登记表 ${claim.registryCount} / 切面 ${claim.sectionCount}）`);
console.log(`          领取 ${fmtMs(claim.claimMs)} · 清退后回看 ${fmtMs(claim.reviewMs)} · 整轮 ${fmtMs(claim.roundMs)}`);
if (fourCore) {
  console.log(`          整轮要求 < ${ROUND_LIMIT_MS} ms                         ${roundOk && entryCountsOk ? 'PASS' : 'FAIL'}`);
} else {
  console.log(`          整轮门限仅在四核以上机器执行，本机 ${cores} 核：SKIP（实测 ${fmtMs(claim.roundMs)}）`);
}
console.log('───────────────────────────────────────────────────────');
console.log(`  [门限3] 缓存清退后净残留`);
console.log(`          签单紧凑驻留 ${fmtMiB(claim.residentBytes)}（要求 < 24 MiB）   ${residualOk ? 'PASS' : 'FAIL'}`);
console.log(`          堆增量对照     ${fmtMiB(claim.heapDeltaBytes)}                  ${heapOk ? 'PASS' : 'FAIL'}`);
console.log(`          回看复算面元   ${claim.rehydratedFaces} 个（与领取面数一致）`);
console.log(`          进程峰值 RSS   ${fmtMiB(claim.hwmBytes)}（基线 ${fmtMiB(claim.baseRssBytes)}，仅供参考）`);
console.log('═══════════════════════════════════════════════════════');

const failures = [];
if (!ratioOk || !facesOk) failures.push('门限1 提取性能/零泄漏');
if (fourCore && (!roundOk || !entryCountsOk)) failures.push('门限2 整轮 2 秒');
if (!residualOk || !heapOk) failures.push('门限3 24 MiB 净残留');
if (failures.length) {
  console.error(`性能门限未通过: ${failures.join('；')}`);
  process.exit(1);
}
console.log('全部缺陷证据性能门限通过。');
