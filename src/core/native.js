// 原生外露面计量引擎。
//
// 思路（与 reference.js 的逐面 Set 核查互为对照）：
//  1. 把同一组拼装试块写入一个带 1 格空边的 Uint8Array 占用网格；
//     重叠坐标只写同一个字节，天然“只占一个实格”，内部接缝因两侧皆实而消失。
//  2. 从网格角点对所有空格做 6 邻接泛洪，得到“外部可达”标记；
//     被实格包围、泛洪到不了的空分量就是封闭孔腔。
//  3. 线性扫描每个实格的 6 个邻格：邻空即一个外露单位面；
//     邻格可达 -> 可触外皮(outer)，否则 -> 封闭孔壁(cavity)。
// 全程类型化数组 + 整数线性下标，800 万坐标量级为亚秒级。

import { DIRS, computeBounds, faceIdOf, normalizeBlocks } from './geometry.js';

// 分配前规模闸门：网格/可达标记/泛洪队列三类类型数组约占 6 字节/格，
// 防止手误输入天文尺寸时直接 OOM 拖垮页面或进程。800 万坐标基准约占 830 万格。
const ENV_CAP = typeof process !== 'undefined' && process.env ? Number(process.env.SKIN_MAX_GRID_CELLS) : NaN;
export const MAX_GRID_CELLS = Number.isSafeInteger(ENV_CAP) && ENV_CAP > 0 ? ENV_CAP : 32_000_000;

// 方向 d 对应的线性下标偏移（在 buildGrid 的布局下）。
export function offsetsFor(dims) {
  const { nx, ny, nxy } = dims;
  return [1, -1, nx, -nx, nxy, -nxy];
}

// 构建占用网格。网格下标 0 对应世界坐标 (minX-1, minY-1, minZ-1)，
// 即四周各留 1 格空边，保证任何实格的 6 个邻居都在数组内。
export function buildGrid(inputBlocks) {
  const blocks = normalizeBlocks(inputBlocks);
  const bounds = computeBounds(blocks);
  const { minX, minY, minZ, maxX, maxY, maxZ } = bounds;
  const ox = minX - 1;
  const oy = minY - 1;
  const oz = minZ - 1;
  const nx = maxX - ox + 1;
  const ny = maxY - oy + 1;
  const nz = maxZ - oz + 1;
  const nxy = nx * ny;
  const length = nxy * nz;
  if (!Number.isSafeInteger(length) || length <= 0) {
    throw new RangeError('拼装范围过大，无法建立网格');
  }
  if (length > MAX_GRID_CELLS) {
    throw new RangeError(
      `拼装网格规模 ${length} 格超过单次上限 ${MAX_GRID_CELLS} 格；请减小试块尺寸、缩小坐标跨度或分批拼装`,
    );
  }
  const grid = new Uint8Array(length);
  for (const b of blocks) {
    const i0 = b.x - ox;
    const j0 = b.y - oy;
    const k0 = b.z - oz;
    for (let k = 0; k < b.sz; k += 1) {
      for (let j = 0; j < b.sy; j += 1) {
        const start = (k0 + k) * nxy + (j0 + j) * nx + i0;
        grid.fill(1, start, start + b.sx);
      }
    }
  }
  return {
    grid,
    nx, ny, nz, nxy,
    ox, oy, oz,
    minX, minY, minZ, maxX, maxY, maxZ,
    summedCells: bounds.summedCells,
    blockCount: blocks.length,
    blocks,
  };
}

// 从角点 (0,0,0) 泛洪所有与外部连通的空格。角点位于空边环上，
// 空边环本身 6-连通，因此一次 BFS 即可标记全部可达空域。
export function floodOutside(g) {
  const { grid, nx, ny, nz, nxy } = g;
  const reach = new Uint8Array(grid.length);
  const queue = new Int32Array(grid.length);
  let head = 0;
  let tail = 0;
  reach[0] = 1;
  queue[tail] = 0;
  tail += 1;
  while (head < tail) {
    const p = queue[head];
    head += 1;
    const k = (p / nxy) | 0;
    const rem = p - k * nxy;
    const j = (rem / nx) | 0;
    const i = rem - j * nx;

    if (i > 0) {
      const q = p - 1;
      if (reach[q] === 0 && grid[q] === 0) {
        reach[q] = 1;
        queue[tail] = q;
        tail += 1;
      }
    }
    if (i + 1 < nx) {
      const q = p + 1;
      if (reach[q] === 0 && grid[q] === 0) {
        reach[q] = 1;
        queue[tail] = q;
        tail += 1;
      }
    }
    if (j > 0) {
      const q = p - nx;
      if (reach[q] === 0 && grid[q] === 0) {
        reach[q] = 1;
        queue[tail] = q;
        tail += 1;
      }
    }
    if (j + 1 < ny) {
      const q = p + nx;
      if (reach[q] === 0 && grid[q] === 0) {
        reach[q] = 1;
        queue[tail] = q;
        tail += 1;
      }
    }
    if (k > 0) {
      const q = p - nxy;
      if (reach[q] === 0 && grid[q] === 0) {
        reach[q] = 1;
        queue[tail] = q;
        tail += 1;
      }
    }
    if (k + 1 < nz) {
      const q = p + nxy;
      if (reach[q] === 0 && grid[q] === 0) {
        reach[q] = 1;
        queue[tail] = q;
        tail += 1;
      }
    }
  }
  return reach;
}

// 扫描网格，返回计数与（可选的）紧凑面编码 code = p*6 + dir。
export function analyzeGrid(g, { collect = false } = {}) {
  const { grid, nx, ny, nz, nxy } = g;
  const reach = floodOutside(g);
  const offs = offsetsFor(g);
  const codes = collect ? [] : null;
  let cells = 0;
  let totalFaces = 0;
  let outerFaces = 0;
  let cavityFaces = 0;
  for (let k = 0; k < nz; k += 1) {
    const kBase = k * nxy;
    for (let j = 0; j < ny; j += 1) {
      const rowBase = kBase + j * nx;
      for (let i = 0; i < nx; i += 1) {
        const p = rowBase + i;
        if (grid[p] !== 1) continue;
        cells += 1;
        for (let d = 0; d < 6; d += 1) {
          const q = p + offs[d];
          if (grid[q] !== 0) continue;
          totalFaces += 1;
          if (reach[q] === 1) outerFaces += 1;
          else cavityFaces += 1;
          if (collect) codes.push(p * 6 + d);
        }
      }
    }
  }
  return { cells, totalFaces, outerFaces, cavityFaces, reach, codes };
}

function decodeFaceCode(code, g, cellSize) {
  const p = (code / 6) | 0;
  const d = code - p * 6;
  const { nx, nxy, ox, oy, oz } = g;
  const k = (p / nxy) | 0;
  const rem = p - k * nxy;
  const j = (rem / nx) | 0;
  const i = rem - j * nx;
  const x = ox + i;
  const y = oy + j;
  const z = oz + k;
  const q = p + offsetsFor(g)[d];
  const kind = g._reach[q] === 1 ? 'outer' : 'cavity';
  const dir = DIRS[d];
  return {
    id: faceIdOf(x, y, z, d),
    x, y, z,
    dir: d,
    direction: dir.name,
    axis: dir.axis,
    sign: dir.sign,
    kind,
    area: cellSize * cellSize,
  };
}

function toCounts(a, cellSize) {
  const area = cellSize * cellSize;
  return {
    cells: a.cells,
    totalFaces: a.totalFaces,
    outerFaces: a.outerFaces,
    cavityFaces: a.cavityFaces,
    totalArea: a.totalFaces * area,
    outerArea: a.outerFaces * area,
    cavityArea: a.cavityFaces * area,
  };
}

// 快速计量：只返回计数，不物化面记录（基准/800 万坐标清点走这里）。
export function countSkin(inputBlocks, opts = {}) {
  const cellSize = opts.cellSize ?? 1;
  if (!(Number(cellSize) > 0)) throw new RangeError('cellSize 必须为正数');
  const g = buildGrid(inputBlocks);
  const a = analyzeGrid(g, { collect: false });
  return {
    engine: 'native-typed-grid',
    cellSize,
    blockCount: g.blockCount,
    summedCells: g.summedCells,
    ...toCounts(a, Number(cellSize)),
  };
}

// 完整计量：返回计数与全部可点选面（outer 与 cavity 分开标注）。
export function measureSkin(inputBlocks, opts = {}) {
  const cellSize = Number(opts.cellSize ?? 1);
  if (!(cellSize > 0)) throw new RangeError('cellSize 必须为正数');
  const g = buildGrid(inputBlocks);
  const a = analyzeGrid(g, { collect: true });
  g._reach = a.reach;
  const faces = a.codes.map((code) => decodeFaceCode(code, g, cellSize));
  faces.sort((u, v) => (u.id < v.id ? -1 : u.id > v.id ? 1 : 0));
  return {
    ok: true,
    engine: 'native-typed-grid',
    cellSize,
    blockCount: g.blockCount,
    summedCells: g.summedCells,
    bounds: {
      min: [g.minX, g.minY, g.minZ],
      max: [g.maxX, g.maxY, g.maxZ],
    },
    counts: toCounts(a, cellSize),
    faces,
  };
}
