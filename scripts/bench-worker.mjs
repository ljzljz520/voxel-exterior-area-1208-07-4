// 基准工作进程：在独立进程中测量一种引擎路径，避免参照版本的 Set 内存污染 RSS 门限。
// 用法: node scripts/bench-worker.mjs count|native-full|reference
// 末尾输出一行 JSON 报告。

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { countSkin, measureSkin } from '../src/core/native.js';
import { referenceMeasure } from '../src/core/reference.js';
import { buildCount8mAssembly } from '../src/core/benchwork.js';

const mode = process.argv[2];
const blocks = buildCount8mAssembly();

function peakRssBytes() {
  try {
    const status = readFileSync('/proc/self/status', 'utf8');
    const m = /VmHWM:\s+(\d+)\s+kB/.exec(status);
    if (m) return Number(m[1]) * 1024;
  } catch {
    // 非 Linux 回退到当前 RSS
  }
  return process.memoryUsage().rss;
}

const baseRss = process.memoryUsage().rss;
const timed = (fn, runs) => {
  const times = [];
  let last;
  for (let i = 0; i < runs; i += 1) {
    const t0 = performance.now();
    last = fn();
    times.push(performance.now() - t0);
  }
  return { times, last };
};

const normalizeCounts = (result) => {
  const c = result.counts ?? result;
  return {
    cells: c.cells,
    totalFaces: c.totalFaces,
    outerFaces: c.outerFaces,
    cavityFaces: c.cavityFaces,
    totalArea: c.totalArea,
    outerArea: c.outerArea,
    cavityArea: c.cavityArea,
  };
};

let report;
if (mode === 'count') {
  // 800 万坐标清点热路径：只建网格、扫描、泛洪、计数，不物化面记录。
  countSkin(blocks);
  const run = timed(() => countSkin(blocks), 3);
  report = {
    mode,
    countMs: run.times.map((v) => Number(v.toFixed(2))),
    fullMs: null,
    refMs: null,
    countCounts: normalizeCounts(run.last),
    summedCells: run.last.summedCells,
    fullFaces: null,
    hwmBytes: peakRssBytes(),
    baseRssBytes: baseRss,
  };
} else if (mode === 'native-full') {
  measureSkin(blocks); // 预热
  const run = timed(() => measureSkin(blocks), 3);
  report = {
    mode,
    countMs: null,
    fullMs: run.times.map((v) => Number(v.toFixed(2))),
    refMs: null,
    countCounts: normalizeCounts(run.last),
    summedCells: run.last.summedCells,
    fullFaces: run.last.faces.length,
    hwmBytes: peakRssBytes(),
    baseRssBytes: baseRss,
  };
} else if (mode === 'reference') {
  referenceMeasure(blocks); // 预热（参照版本单次已很重）
  const run = timed(() => referenceMeasure(blocks), 1);
  report = {
    mode,
    countMs: null,
    fullMs: run.times.map((v) => Number(v.toFixed(2))),
    refMs: run.times[0],
    countCounts: normalizeCounts(run.last),
    summedCells: run.last.summedCells,
    fullFaces: run.last.faces.length,
    hwmBytes: peakRssBytes(),
    baseRssBytes: baseRss,
  };
} else {
  throw new Error(`未知模式: ${mode}`);
}

process.stdout.write(`${JSON.stringify(report)}\n`);
