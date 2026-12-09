// 基准工作进程：在独立进程中测量一种引擎路径，避免参照版本的 Set 内存污染 RSS 门限。
// 用法: node scripts/bench-worker.mjs count|native-full|reference|evidence-extract|evidence-claim
// 末尾输出一行 JSON 报告。

import { readFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { countSkin, measureSkin } from '../src/core/native.js';
import { referenceMeasure } from '../src/core/reference.js';
import { buildCount8mAssembly, buildEvidenceWorkload, evidenceSectionPick, evidenceCrackWindow } from '../src/core/benchwork.js';
import {
  extractCrackFacesNative,
  extractCrackFacesReference,
  crossCheckExtraction,
  createDefectStore,
} from '../src/core/defects.js';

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
} else if (mode === 'evidence-extract') {
  // 冷缓存逐证物位提取：800 个 64³ 局部场景，原生与逐格判面参照各跑一遍并计时。
  const sites = buildEvidenceWorkload(800);
  global.gc?.();
  const nativeTimes = [];
  const refTimes = [];
  let nativeFaces = 0;
  let refFaces = 0;
  let leakTotal = 0;
  for (const site of sites) {
    let t0 = performance.now();
    const n = extractCrackFacesNative(site.blocks, site.window);
    nativeTimes.push(performance.now() - t0);
    t0 = performance.now();
    const r = extractCrackFacesReference(site.blocks, site.window);
    refTimes.push(performance.now() - t0);
    nativeFaces += n.faceIds.length;
    refFaces += r.faceIds.length;
    leakTotal += crossCheckExtraction(site.blocks, site.window).leak.length;
  }
  const sum = (a) => a.reduce((x, y) => x + y, 0);
  report = {
    mode,
    nativeMs: Number(sum(nativeTimes).toFixed(2)),
    referenceMs: Number(sum(refTimes).toFixed(2)),
    ratio: Number((sum(nativeTimes) / sum(refTimes)).toFixed(4)),
    siteCount: sites.length,
    nativeFaces,
    refFaces,
    leakTotal,
    hwmBytes: peakRssBytes(),
    baseRssBytes: baseRss,
  };
} else if (mode === 'evidence-claim') {
  // 四核机型的领取整轮：两种入口各领 400 个 64³ 局部证物（合计 800），
  // 随后清退缓存，测量 2 秒回看门限与 24 MiB 净残留门限。
  const sites = buildEvidenceWorkload(800);
  const store = createDefectStore();
  for (const site of sites) {
    store.addVersion({ versionId: `v-${site.index}`, blocks: site.blocks });
  }
  global.gc?.();
  const heapBefore = process.memoryUsage().heapUsed;

  const t0 = performance.now();
  const registryTickets = [];
  const sectionTickets = [];
  for (const site of sites.slice(0, 400)) {
    // 登记表入口：登记裂口局部窗口（位于 64³ 证物位中央的 8×8 裂面区）。
    const crack = store.registerCrack({
      versionId: `v-${site.index}`,
      window: evidenceCrackWindow(site.index),
      axis: 'y',
      layer: 32,
    });
    registryTickets.push(store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' }));
  }
  for (const site of sites.slice(400, 800)) {
    // 剖切面入口：在 64³ 证物位的切面上圈出同一裂口区。
    const crack = store.registerCrack({
      versionId: `v-${site.index}`,
      window: evidenceCrackWindow(site.index),
      axis: 'y',
      layer: 32,
    });
    sectionTickets.push(
      store.claimFromSection({
        crackId: crack.crackId,
        reviewer: '评阅乙',
        section: evidenceSectionPick(site.index),
      }),
    );
  }
  const claimMs = performance.now() - t0;

  // 清退缓存后的回看：每张签单按冻结版次全分辨率复算面元。
  store.clearCaches();
  global.gc?.();
  const t1 = performance.now();
  let rehydratedFaces = 0;
  for (const t of [...registryTickets, ...sectionTickets]) {
    rehydratedFaces += store.rehydrateTicket(t.ticketId).faceCount;
  }
  const reviewMs = performance.now() - t1;
  global.gc?.();
  const heapAfter = process.memoryUsage().heapUsed;
  const netResident = store.residentBytes();

  report = {
    mode,
    claimMs: Number(claimMs.toFixed(2)),
    reviewMs: Number(reviewMs.toFixed(2)),
    roundMs: Number((claimMs + reviewMs).toFixed(2)),
    registryCount: registryTickets.length,
    sectionCount: sectionTickets.length,
    rehydratedFaces,
    residentBytes: netResident,
    heapDeltaBytes: heapAfter - heapBefore,
    hwmBytes: peakRssBytes(),
    baseRssBytes: baseRss,
  };
} else {
  throw new Error(`未知模式: ${mode}`);
}

process.stdout.write(`${JSON.stringify(report)}\n`);
