// 逐面核查参照版本（朴素、直观、可手推核对）。
//
// 与 native.js 给出完全相同的结果结构，但：
//  - 占用集合是 Set<整数线性下标>，每个试块逐坐标展开后 add；
//  - 对集合中的每个实格逐一核查 6 个邻面（“逐面核查”）；
//  - 可达性用 Set<下标> 的 BFS 泛洪。
// 它既是测试里的独立预言机，也是 bench 中“参照版本”的计时对象。

import { DIRS, computeBounds, faceIdOf, normalizeBlocks } from './geometry.js';

// 世界格坐标 -> 与 native 相同布局的网格线性下标（含 1 格空边）。
function worldToP(x, y, z, b) {
  const { ox, oy, oz, nx, ny, nxy } = b;
  return (z - oz) * nxy + (y - oy) * nx + (x - ox);
}

export function referenceMeasure(inputBlocks, opts = {}) {
  const cellSize = Number(opts.cellSize ?? 1);
  if (!(cellSize > 0)) throw new RangeError('cellSize 必须为正数');
  const blocks = normalizeBlocks(inputBlocks);
  const bounds = computeBounds(blocks);
  const g = {
    ...bounds,
    ox: bounds.minX - 1,
    oy: bounds.minY - 1,
    oz: bounds.minZ - 1,
    nx: bounds.maxX - (bounds.minX - 1) + 1,
    ny: bounds.maxY - (bounds.minY - 1) + 1,
    nz: bounds.maxZ - (bounds.minZ - 1) + 1,
  };
  g.nxy = g.nx * g.ny;

  // 1) 逐坐标展开并集；重复/相交坐标在 Set 中只保留一个。
  const occupied = new Set();
  let summedCells = 0;
  for (const b of blocks) {
    summedCells += b.sx * b.sy * b.sz;
    for (let dz = 0; dz < b.sz; dz += 1) {
      for (let dy = 0; dy < b.sy; dy += 1) {
        for (let dx = 0; dx < b.sx; dx += 1) {
          occupied.add(worldToP(b.x + dx, b.y + dy, b.z + dz, g));
        }
      }
    }
  }

  const offs = [1, -1, g.nx, -g.nx, g.nxy, -g.nxy];

  // 2) 从角点泛洪外部可达空格（Set 版 BFS）。
  const reachable = new Set([0]);
  const queue = [0];
  let head = 0;
  while (head < queue.length) {
    const p = queue[head];
    head += 1;
    const k = Math.floor(p / g.nxy);
    const rem = p - k * g.nxy;
    const j = Math.floor(rem / g.nx);
    const i = rem - j * g.nx;
    const candidates = [];
    if (i > 0) candidates.push(p - 1);
    if (i + 1 < g.nx) candidates.push(p + 1);
    if (j > 0) candidates.push(p - g.nx);
    if (j + 1 < g.ny) candidates.push(p + g.nx);
    if (k > 0) candidates.push(p - g.nxy);
    if (k + 1 < g.nz) candidates.push(p + g.nxy);
    for (const q of candidates) {
      if (!occupied.has(q) && !reachable.has(q)) {
        reachable.add(q);
        queue.push(q);
      }
    }
  }

  // 3) 逐实格、逐方向核查邻面。
  const faces = [];
  let totalFaces = 0;
  let outerFaces = 0;
  let cavityFaces = 0;
  const area = cellSize * cellSize;
  for (const p of occupied) {
    const k = Math.floor(p / g.nxy);
    const rem = p - k * g.nxy;
    const j = Math.floor(rem / g.nx);
    const i = rem - j * g.nx;
    const x = g.ox + i;
    const y = g.oy + j;
    const z = g.oz + k;
    for (let d = 0; d < 6; d += 1) {
      const q = p + offs[d];
      if (occupied.has(q)) continue;
      totalFaces += 1;
      const kind = reachable.has(q) ? 'outer' : 'cavity';
      if (kind === 'outer') outerFaces += 1;
      else cavityFaces += 1;
      const dir = DIRS[d];
      faces.push({
        id: faceIdOf(x, y, z, d),
        x, y, z,
        dir: d,
        direction: dir.name,
        axis: dir.axis,
        sign: dir.sign,
        kind,
        area,
      });
    }
  }
  faces.sort((u, v) => (u.id < v.id ? -1 : u.id > v.id ? 1 : 0));

  return {
    ok: true,
    engine: 'reference-face-by-face-set',
    cellSize,
    blockCount: blocks.length,
    summedCells,
    bounds: {
      min: [g.minX, g.minY, g.minZ],
      max: [g.maxX, g.maxY, g.maxZ],
    },
    counts: {
      cells: occupied.size,
      totalFaces,
      outerFaces,
      cavityFaces,
      totalArea: totalFaces * area,
      outerArea: outerFaces * area,
      cavityArea: cavityFaces * area,
    },
    faces,
  };
}
