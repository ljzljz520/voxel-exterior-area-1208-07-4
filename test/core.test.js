import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLES,
  expectedAtScale,
  measureSkin,
  countSkin,
  referenceMeasure,
  scaleBlocks,
  sectionModel,
  pickSection,
  sectionFaceRefs,
  faceIdOf,
  parseFaceId,
} from '../src/core/index.js';

const COUNT_KEYS = ['cells', 'totalFaces', 'outerFaces', 'cavityFaces'];

function assertCountsEqual(actual, expected, msg) {
  for (const key of COUNT_KEYS) {
    assert.equal(actual.counts[key], expected[key], `${msg ?? key}: ${key}`);
  }
}

function faceIdSet(result) {
  return new Set(result.faces.map((f) => f.id));
}

test('六个手算小样 k=1 的计数与手算值完全一致', () => {
  assert.equal(SAMPLES.length, 6);
  const kinds = SAMPLES.map((s) => s.kind);
  assert.ok(kinds.includes('solid'));
  assert.ok(kinds.includes('hollow-sealed'));
  assert.ok(kinds.includes('hollow-through'));
  for (const sample of SAMPLES) {
    const native = measureSkin(sample.blocks);
    const ref = referenceMeasure(sample.blocks);
    assertCountsEqual(native, sample.expected, sample.id);
    assertCountsEqual(ref, sample.expected, `${sample.id}-ref`);
    assert.deepEqual(native.counts, ref.counts, `${sample.id} 原生/参照计数一致`);
  }
});

test('六个小样的放大件 k=2/3/4 得到正确的面数缩放', () => {
  for (const sample of SAMPLES) {
    for (const k of [2, 3, 4]) {
      const blocks = scaleBlocks(sample.blocks, k);
      const native = measureSkin(blocks);
      const ref = referenceMeasure(blocks);
      const want = expectedAtScale(sample, k);
      assertCountsEqual(native, want, `${sample.id} x${k}`);
      assertCountsEqual(ref, want, `${sample.id} x${k} ref`);
      assert.equal(native.faces.length, want.totalFaces);
    }
  }
});

test('封闭孔壁与可达外壁被分开计数（shell-3 / shell-4 / tunnel-3）', () => {
  const shell3 = measureSkin(SAMPLES.find((s) => s.id === 'shell-3').blocks);
  assert.equal(shell3.counts.outerFaces, 54);
  assert.equal(shell3.counts.cavityFaces, 6);
  assert.equal(shell3.counts.totalFaces, 60);
  const cavityIds = shell3.faces.filter((f) => f.kind === 'cavity').map((f) => f.id).sort();
  assert.deepEqual(cavityIds, [
    '0,1,1:+X',
    '1,0,1:+Y',
    '1,1,0:+Z',
    '1,1,2:-Z',
    '1,2,1:-Y',
    '2,1,1:-X',
  ].sort());
  assert.equal(shell3.faces.filter((f) => f.kind === 'cavity').length, 6);

  const shell4 = measureSkin(SAMPLES.find((s) => s.id === 'shell-4').blocks);
  assert.equal(shell4.counts.outerFaces, 96);
  assert.equal(shell4.counts.cavityFaces, 24);

  // 通孔孔道与外部连通：12 个孔壁面全部归为可触外皮，无封闭腔壁。
  const tunnel = measureSkin(SAMPLES.find((s) => s.id === 'tunnel-3').blocks);
  assert.equal(tunnel.counts.outerFaces, 64);
  assert.equal(tunnel.counts.cavityFaces, 0);
  // 法向垂直于 Z 的面共 48：四侧外壁 4×9=36 + 孔道壁 12；
  // 法向沿 Z 的面为两端口环各 8，共 16。
  const transverse = tunnel.faces.filter((f) => f.axis === 'x' || f.axis === 'y');
  assert.equal(transverse.length, 48);
  const axial = tunnel.faces.filter((f) => f.axis === 'z');
  assert.equal(axial.length, 16);
  const holeWallIds = ['0,1,0:+X', '2,1,0:-X', '1,0,0:+Y', '1,2,0:-Y',
    '0,1,1:+X', '2,1,1:-X', '1,0,1:+Y', '1,2,1:-Y',
    '0,1,2:+X', '2,1,2:-X', '1,0,2:+Y', '1,2,2:-Y'];
  for (const id of holeWallIds) assert.ok(tunnel.faces.some((f) => f.id === id), `孔壁 ${id}`);
});

test('重复载入同一拼装（整组复制多份）结果不变', () => {
  for (const sample of SAMPLES) {
    const base = measureSkin(sample.blocks);
    for (const copies of [2, 3]) {
      const dup = measureSkin(Array.from({ length: copies }, () => sample.blocks).flat());
      assert.deepEqual(dup.counts, base.counts, `${sample.id} x${copies} 重复`);
      assert.deepEqual([...faceIdSet(dup)].sort(), [...faceIdSet(base)].sort(), `${sample.id} x${copies} 面集合`);
    }
  }
});

test('倒序与任意排列载入结果相同', () => {
  const rng = mulberry32(20261209);
  for (const sample of SAMPLES) {
    const base = measureSkin(sample.blocks);
    const reversed = measureSkin([...sample.blocks].reverse());
    assert.deepEqual(reversed.counts, base.counts, `${sample.id} 倒序计数`);
    assert.deepEqual([...faceIdSet(reversed)].sort(), [...faceIdSet(base)].sort(), `${sample.id} 倒序面`);
    for (let trial = 0; trial < 5; trial += 1) {
      const perm = [...sample.blocks];
      for (let i = perm.length - 1; i > 0; i -= 1) {
        const j = Math.floor(rng() * (i + 1));
        [perm[i], perm[j]] = [perm[j], perm[i]];
      }
      const shuffled = measureSkin(perm);
      assert.deepEqual(shuffled.counts, base.counts, `${sample.id} 排列 ${trial}`);
    }
  }
});

test('重叠坐标只占一个实格，相交试块并集正确', () => {
  // 完全重复的两块 2³：仍是 8 格 24 面。
  const identical = measureSkin([
    { x: 0, y: 0, z: 0, sx: 2, sy: 2, sz: 2 },
    { x: 0, y: 0, z: 0, sx: 2, sy: 2, sz: 2 },
  ]);
  assert.equal(identical.counts.cells, 8);
  assert.equal(identical.summedCells, 16);
  assert.equal(identical.counts.totalFaces, 24);

  // 两个 2³ 错位 1 格相交：交集为 1³=1 格，并集 8+8-1=15 格；原生与参照一致。
  const overlapping = [
    { x: 0, y: 0, z: 0, sx: 2, sy: 2, sz: 2 },
    { x: 1, y: 1, z: 1, sx: 2, sy: 2, sz: 2 },
  ];
  const n = measureSkin(overlapping);
  const r = referenceMeasure(overlapping);
  assert.equal(n.counts.cells, 15);
  assert.equal(n.summedCells, 16);
  assert.deepEqual(n.counts, r.counts);
  assert.equal(n.faces.length, n.counts.totalFaces);
});

test('相邻试块的封闭内部接缝不增加外表', () => {
  // 两块 2×2×1 沿 z 拼成 2×2×2：接缝 8 个接触面全部消失。
  const seam = measureSkin([
    { x: 0, y: 0, z: 0, sx: 2, sy: 2, sz: 1 },
    { x: 0, y: 0, z: 1, sx: 2, sy: 2, sz: 1 },
  ]);
  assert.equal(seam.counts.cells, 8);
  assert.equal(seam.counts.totalFaces, 24);
  assert.equal(seam.counts.outerFaces, 24);

  // 四块拼成 3×3×3 实心：内部接缝同样不计。
  const tiled = [
    { x: 0, y: 0, z: 0, sx: 3, sy: 3, sz: 1 },
    { x: 0, y: 0, z: 1, sx: 3, sy: 3, sz: 1 },
    { x: 0, y: 0, z: 2, sx: 3, sy: 3, sz: 1 },
  ];
  assert.equal(measureSkin(tiled).counts.totalFaces, 54);
});

test('cellSize 改变面积读数但不改变面数', () => {
  const blocks = SAMPLES[1].blocks; // 2³ -> 24 面
  const s1 = measureSkin(blocks, { cellSize: 1 });
  const s2 = measureSkin(blocks, { cellSize: 2 });
  assert.equal(s2.counts.totalFaces, 24);
  assert.equal(s2.counts.totalArea, 96);
  assert.equal(s2.counts.outerArea, 96);
  assert.equal(s2.faces[0].area, 4);
  assert.equal(s1.counts.totalArea, 24);
});

test('面标识可解析且稳定', () => {
  const id = faceIdOf(-2, 3, 0, 4);
  assert.equal(id, '-2,3,0:+Z');
  assert.deepEqual(parseFaceId(id), { x: -2, y: 3, z: 0, dir: 4 });
  assert.equal(parseFaceId('bad'), null);
});

test('随机相交拼装：原生与逐面核查在计数和面集合上完全一致', () => {
  const rng = mulberry32(424242);
  for (let caseIdx = 0; caseIdx < 40; caseIdx += 1) {
    const nBlocks = 1 + Math.floor(rng() * 12);
    const blocks = [];
    for (let i = 0; i < nBlocks; i += 1) {
      blocks.push({
        id: `r${caseIdx}-${i}`,
        x: Math.floor(rng() * 8) - 4,
        y: Math.floor(rng() * 8) - 4,
        z: Math.floor(rng() * 8) - 4,
        sx: 1 + Math.floor(rng() * 4),
        sy: 1 + Math.floor(rng() * 4),
        sz: 1 + Math.floor(rng() * 4),
      });
    }
    const native = measureSkin(blocks);
    const ref = referenceMeasure(blocks);
    assert.deepEqual(native.counts, ref.counts, `随机组 ${caseIdx} 计数: ${JSON.stringify(blocks)}`);
    const a = faceIdSet(native);
    const b = faceIdSet(ref);
    assert.equal(a.size, b.size, `随机组 ${caseIdx} 面数集合大小`);
    for (const id of a) assert.ok(b.has(id), `随机组 ${caseIdx} 缺少面 ${id}`);
    // 分类标签在两边也一致。
    const refKind = new Map(ref.faces.map((f) => [f.id, f.kind]));
    for (const f of native.faces) assert.equal(f.kind, refKind.get(f.id), `分类一致 ${f.id}`);
  }
});

test('空拼装返回零结果而不抛错', () => {
  const r = measureSkin([]);
  assert.equal(r.counts.cells, 0);
  assert.equal(r.counts.totalFaces, 0);
  assert.deepEqual(r.faces, []);
});

// 确定性伪随机，避免测试依赖外部库。
function mulberry32(seed) {
  let a = seed >>> 0;
  return function next() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

test('超大规模网格在类型数组分配前被拒绝，800 万量级不受闸门影响', () => {
  const huge = [{ x: 0, y: 0, z: 0, sx: 10 ** 12, sy: 1, sz: 1 }];
  assert.throws(
    () => measureSkin(huge),
    (e) => e instanceof RangeError && /上限/.test(e.message),
    'measureSkin 应抛出可捕获的 RangeError',
  );
  assert.throws(() => countSkin(huge), /上限/);
  assert.throws(() => sectionModel(huge, 'z', 0), /上限/);

  // 恰好 800 万坐标的 200³ 实心块：填充网格约 824 万格，低于 3200 万闸门。
  const big = countSkin([{ x: 0, y: 0, z: 0, sx: 200, sy: 200, sz: 200 }]);
  assert.equal(big.cells, 8_000_000);
  assert.equal(big.totalFaces, 240_000);
  assert.equal(big.outerFaces, 240_000);
});
