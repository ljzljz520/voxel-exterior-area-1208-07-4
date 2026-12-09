// 六个可手算小样的核对：k=1 与放大 k=2/3 下，
// 原生引擎与逐面核查参照都必须等于手算期望值。
// 同时验证重复载入、倒序载入结果相同。退出码 0 = 全部正确。

import {
  SAMPLES,
  expectedAtScale,
  measureSkin,
  referenceMeasure,
  scaleBlocks,
} from '../src/core/index.js';

let failures = 0;
const line = (s) => console.log(s);

line('═══════════════════════════════════════════════════════════');
line(' 六个手算小样 · 外露面核对（原生 vs 逐面核查 vs 手算）');
line('═══════════════════════════════════════════════════════════');

for (const sample of SAMPLES) {
  line(`\n● ${sample.name}（${sample.id}，${sample.size}）`);
  line(`  手算: ${sample.formula}`);
  for (const k of [1, 2, 3]) {
    const blocks = k === 1 ? sample.blocks : scaleBlocks(sample.blocks, k);
    const native = measureSkin(blocks);
    const ref = referenceMeasure(blocks);
    const want = expectedAtScale(sample, k);
    const keys = ['cells', 'totalFaces', 'outerFaces', 'cavityFaces'];
    const nativeOk = keys.every((key) => native.counts[key] === want[key]);
    const refOk = keys.every((key) => ref.counts[key] === want[key]);
    const agree = JSON.stringify(native.counts) === JSON.stringify(ref.counts);
    const tag = `k=${k}`.padEnd(5);
    line(
      `  ${tag} 实测 格${native.counts.cells} / 总面${native.counts.totalFaces} ` +
        `可触${native.counts.outerFaces} / 腔壁${native.counts.cavityFaces}   ` +
        `手算 格${want.cells} / 总面${want.totalFaces} 可触${want.outerFaces} / 腔壁${want.cavityFaces}   ` +
        `${nativeOk ? '原生OK' : '原生FAIL'} ${refOk ? '参照OK' : '参照FAIL'} ${agree ? '一致' : '不一致'}`,
    );
    if (!nativeOk || !refOk || !agree) failures += 1;

    // 重复载入（整组复制一遍）与倒序载入。
    const dup = measureSkin([...blocks, ...blocks]);
    const rev = measureSkin([...blocks].reverse());
    const sameCounts = (r) =>
      keys.every((key) => r.counts[key] === native.counts[key]);
    const sameFaceSet = (r) => {
      const a = new Set(native.faces.map((f) => f.id));
      const b = new Set(r.faces.map((f) => f.id));
      return a.size === b.size && [...a].every((id) => b.has(id));
    };
    const dupOk = sameCounts(dup) && sameFaceSet(dup);
    const revOk = sameCounts(rev) && sameFaceSet(rev);
    line(`       重复载入相同: ${dupOk ? 'OK' : 'FAIL'} · 倒序载入相同: ${revOk ? 'OK' : 'FAIL'}`);
    if (!dupOk || !revOk) failures += 1;
  }
}

line('\n═══════════════════════════════════════════════════════════');
if (failures === 0) {
  line('六个小样（含放大件、重复与倒序载入）全部核对通过。');
  process.exit(0);
}
line(`发现 ${failures} 组失败。`);
process.exit(1);
