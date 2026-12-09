// 六个可手算的空心/实心小样。
// 每个小样都是若干轴对齐整数试块的并集；expected 为 k=1 时逐面手算结果，
// 放大 k 倍后所有面数按 k^2 缩放、实格数按 k^3 缩放（见测试与自检脚本）。

export const SAMPLES = [
  {
    id: 'solid-1',
    name: '单格实心块',
    kind: 'solid',
    size: '1×1×1',
    formula: '6 个单位面 → 外露 6，全部可达',
    expected: { cells: 1, totalFaces: 6, outerFaces: 6, cavityFaces: 0 },
    blocks: [{ id: 's1-main', x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 1 }],
  },
  {
    id: 'solid-2',
    name: '二倍实心立方',
    kind: 'solid',
    size: '2×2×2',
    formula: '盒面公式 2(ab+ac+bc)=2(4+4+4)=24',
    expected: { cells: 8, totalFaces: 24, outerFaces: 24, cavityFaces: 0 },
    blocks: [{ id: 's2-main', x: 0, y: 0, z: 0, sx: 2, sy: 2, sz: 2 }],
  },
  {
    id: 'slab-3x3x1',
    name: '实心薄板 3×3×1',
    kind: 'solid',
    size: '3×3×1',
    formula: '2(3·3+3·1+3·1)=30',
    expected: { cells: 9, totalFaces: 30, outerFaces: 30, cavityFaces: 0 },
    blocks: [{ id: 's3-slab', x: 0, y: 0, z: 0, sx: 3, sy: 3, sz: 1 }],
  },
  {
    id: 'shell-3',
    name: '封闭空心壳 3³',
    kind: 'hollow-sealed',
    size: '外 3³ / 腔 1³',
    formula: '外壁 6·3²=54；中心封闭腔六壁 6；合计 60（腔壁不可达）',
    expected: { cells: 26, totalFaces: 60, outerFaces: 54, cavityFaces: 6 },
    blocks: [
      { id: 's4-bottom', x: 0, y: 0, z: 0, sx: 3, sy: 3, sz: 1 },
      { id: 's4-top', x: 0, y: 0, z: 2, sx: 3, sy: 3, sz: 1 },
      { id: 's4-west', x: 0, y: 0, z: 1, sx: 1, sy: 3, sz: 1 },
      { id: 's4-east', x: 2, y: 0, z: 1, sx: 1, sy: 3, sz: 1 },
      { id: 's4-south-mid', x: 1, y: 0, z: 1, sx: 1, sy: 1, sz: 1 },
      { id: 's4-north-mid', x: 1, y: 2, z: 1, sx: 1, sy: 1, sz: 1 },
    ],
  },
  {
    id: 'tunnel-3',
    name: '贯通孔块 3³',
    kind: 'hollow-through',
    size: '3³ 含 1×1 通孔',
    formula: '外壁 6·9−2 个洞口=52；孔壁 4 面×3 层=12；合计 64，孔道连通外部故均为可触外皮',
    expected: { cells: 24, totalFaces: 64, outerFaces: 64, cavityFaces: 0 },
    blocks: [
      { id: 's5-z0-w', x: 0, y: 0, z: 0, sx: 1, sy: 3, sz: 1 },
      { id: 's5-z0-e', x: 2, y: 0, z: 0, sx: 1, sy: 3, sz: 1 },
      { id: 's5-z0-s', x: 1, y: 0, z: 0, sx: 1, sy: 1, sz: 1 },
      { id: 's5-z0-n', x: 1, y: 2, z: 0, sx: 1, sy: 1, sz: 1 },
      { id: 's5-z1-w', x: 0, y: 0, z: 1, sx: 1, sy: 3, sz: 1 },
      { id: 's5-z1-e', x: 2, y: 0, z: 1, sx: 1, sy: 3, sz: 1 },
      { id: 's5-z1-s', x: 1, y: 0, z: 1, sx: 1, sy: 1, sz: 1 },
      { id: 's5-z1-n', x: 1, y: 2, z: 1, sx: 1, sy: 1, sz: 1 },
      { id: 's5-z2-w', x: 0, y: 0, z: 2, sx: 1, sy: 3, sz: 1 },
      { id: 's5-z2-e', x: 2, y: 0, z: 2, sx: 1, sy: 3, sz: 1 },
      { id: 's5-z2-s', x: 1, y: 0, z: 2, sx: 1, sy: 1, sz: 1 },
      { id: 's5-z2-n', x: 1, y: 2, z: 2, sx: 1, sy: 1, sz: 1 },
    ],
  },
  {
    id: 'shell-4',
    name: '厚壁封闭壳 4³',
    kind: 'hollow-sealed',
    size: '外 4³ / 腔 2³',
    formula: '外壁 6·4²=96；封闭内腔 6·2²=24；合计 120（腔壁与外壁分开计数）',
    expected: { cells: 56, totalFaces: 120, outerFaces: 96, cavityFaces: 24 },
    blocks: [
      { id: 's6-bottom', x: 0, y: 0, z: 0, sx: 4, sy: 4, sz: 1 },
      { id: 's6-top', x: 0, y: 0, z: 3, sx: 4, sy: 4, sz: 1 },
      { id: 's6-z1-w', x: 0, y: 0, z: 1, sx: 1, sy: 4, sz: 1 },
      { id: 's6-z1-e', x: 3, y: 0, z: 1, sx: 1, sy: 4, sz: 1 },
      { id: 's6-z1-s', x: 1, y: 0, z: 1, sx: 2, sy: 1, sz: 1 },
      { id: 's6-z1-n', x: 1, y: 3, z: 1, sx: 2, sy: 1, sz: 1 },
      { id: 's6-z2-w', x: 0, y: 0, z: 2, sx: 1, sy: 4, sz: 1 },
      { id: 's6-z2-e', x: 3, y: 0, z: 2, sx: 1, sy: 4, sz: 1 },
      { id: 's6-z2-s', x: 1, y: 0, z: 2, sx: 2, sy: 1, sz: 1 },
      { id: 's6-z2-n', x: 1, y: 3, z: 2, sx: 2, sy: 1, sz: 1 },
    ],
  },
];

export function getSample(id) {
  return SAMPLES.find((s) => s.id === id) ?? null;
}

// 放大样例的期望计数：面数 ×k²，格数 ×k³。
export function expectedAtScale(sample, k) {
  const e = sample.expected;
  return {
    cells: e.cells * k * k * k,
    totalFaces: e.totalFaces * k * k,
    outerFaces: e.outerFaces * k * k,
    cavityFaces: e.cavityFaces * k * k,
  };
}
