// 缺陷证物的局部场景：窗口裁剪、来源位图与内部拼缝识别。
//
// 全分辨率网格只在“裂口窗口 + 1 格判定边”的局部范围建立，避免为单个 64³ 证物
// 重建整套试块网格。网格同时记录每个实格的来源试块编号：
//   - 同一条单位面两侧实格的来源集合不同 -> 内部拼缝（seam），只作参照，永不交付；
//   - 邻格为空 -> 真实裂面（crack face），可以被领取。
// 所有坐标均为整数格索引，面标识沿用 geometry.faceIdOf（世界坐标，跨版次稳定）。

import { DIRS, faceIdOf, normalizeBlocks } from './geometry.js';

export function normalizeWindow(win) {
  if (win === null || typeof win !== 'object') throw new TypeError('证物窗口必须是对象');
  const min = [];
  const max = [];
  for (const axis of ['x', 'y', 'z']) {
    const lo = Number(win[`${axis}0`] ?? win.min?.[axis === 'x' ? 0 : axis === 'y' ? 1 : 2]);
    const hi = Number(win[`${axis}1`] ?? win.max?.[axis === 'x' ? 0 : axis === 'y' ? 1 : 2]);
    if (!Number.isInteger(lo) || !Number.isInteger(hi)) {
      throw new RangeError(`窗口 ${axis.toUpperCase()} 边界必须是整数`);
    }
    if (hi <= lo) throw new RangeError(`窗口 ${axis.toUpperCase()} 范围必须为正：[${lo}, ${hi})`);
    min.push(lo);
    max.push(hi);
  }
  const size = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
  return { min, max, size };
}

// 把试块裁剪到 [lo,hi) 内；完全不相交的返回 null。
export function clipBlockToRange(block, lo, hi) {
  const x0 = Math.max(block.x, lo[0]);
  const y0 = Math.max(block.y, lo[1]);
  const z0 = Math.max(block.z, lo[2]);
  const x1 = Math.min(block.x + block.sx, hi[0]);
  const y1 = Math.min(block.y + block.sy, hi[1]);
  const z1 = Math.min(block.z + block.sz, hi[2]);
  if (x1 <= x0 || y1 <= y0 || z1 <= z0) return null;
  return {
    id: block.id,
    blockIndex: block.blockIndex,
    x: x0, y: y0, z: z0,
    sx: x1 - x0, sy: y1 - y0, sz: z1 - z0,
  };
}

// 来源编号上限：一个实格最多被多少个试块同时覆盖（重叠坐标只占一个实格）。
const MAX_SOURCE_BITS = 30;

// 建立局部占用 + 来源位图网格。
// 网格范围为窗口外扩 1 格：保证窗口内任何实格的 6 个邻居都在数组里，
// 窗口外的实格只用于判定边界邻接，不会作为面元主体输出。
export function buildLocalScene(inputBlocks, inputWindow) {
  const blocks = normalizeBlocks(inputBlocks).map((b, blockIndex) => ({ ...b, blockIndex }));
  const win = normalizeWindow(inputWindow);
  const lo = win.min.map((v) => v - 1);
  const hi = win.max.map((v) => v + 1);
  const [nx, ny, nz] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const nxy = nx * ny;
  const length = nxy * nz;
  if (blocks.length > MAX_SOURCE_BITS) {
    throw new RangeError(`局部场景最多支持 ${MAX_SOURCE_BITS} 块试块的来源位图，收到 ${blocks.length} 块`);
  }
  const grid = new Uint8Array(length);
  const source = new Uint32Array(length);
  const inside = new Uint8Array(length);

  const idxOf = (x, y, z) => (z - lo[2]) * nxy + (y - lo[1]) * nx + (x - lo[0]);

  for (const b of blocks) {
    const clipped = clipBlockToRange(b, lo, hi);
    if (!clipped) continue;
    const bit = 1 << clipped.blockIndex;
    for (let k = 0; k < clipped.sz; k += 1) {
      for (let j = 0; j < clipped.sy; j += 1) {
        const base = idxOf(clipped.x, clipped.y + j, clipped.z + k);
        for (let i = 0; i < clipped.sx; i += 1) {
          const p = base + i;
          grid[p] = 1;
          source[p] |= bit;
        }
      }
    }
  }

  // 窗口本体（不含外扩边）标记：只有窗口内实格才能作为面元主体。
  for (let z = win.min[2]; z < win.max[2]; z += 1) {
    for (let y = win.min[1]; y < win.max[1]; y += 1) {
      const base = idxOf(win.min[0], y, z);
      for (let x = 0; x < win.size[0]; x += 1) inside[base + x] = 1;
    }
  }

  return {
    grid, source, inside,
    nx, ny, nz, nxy,
    lo,
    window: win,
    blockCount: blocks.length,
    idxOf,
    worldAt(p) {
      const k = (p / nxy) | 0;
      const rem = p - k * nxy;
      const j = (rem / nx) | 0;
      const i = rem - j * nx;
      return [lo[0] + i, lo[1] + j, lo[2] + k];
    },
  };
}

const OFFS_CACHE = new Map();
function offsetsFor(scene) {
  const key = scene.nxy * 1e9 + scene.nx;
  let offs = OFFS_CACHE.get(key);
  if (!offs) {
    offs = [1, -1, scene.nx, -scene.nx, scene.nxy, -scene.nxy];
    OFFS_CACHE.set(key, offs);
  }
  return offs;
}

// 来源集合相同的两块来源位图视为“同一拼合来源”（重叠覆盖也算同体）。
export function sameSource(a, b) {
  return a === b;
}

// 枚举窗口内的内部拼缝面：两侧皆实、来源集合不同。
// 返回的面只作参照（含两侧试块编号），不会进入任何领取签单。
export function enumerateSeamFaces(scene) {
  const offs = offsetsFor(scene);
  const { grid, source, inside, nxy, nx } = scene;
  const seams = [];
  for (let p = 0; p < grid.length; p += 1) {
    if (grid[p] !== 1 || inside[p] !== 1) continue;
    const [x, y, z] = scene.worldAt(p);
    // 只沿 +x/+y/+z 三个方向枚举，每个接触面只输出一次。
    for (const d of [0, 2, 4]) {
      const q = p + offs[d];
      if (grid[q] !== 1) continue;
      if (sameSource(source[p], source[q])) continue;
      const bitsA = source[p];
      const bitsB = source[q];
      seams.push({
        faceId: faceIdOf(x, y, z, d),
        x, y, z, dir: d, direction: DIRS[d].name,
        sourceBits: [bitsA, bitsB],
        blockIndices: [bitIndices(bitsA), bitIndices(bitsB)],
      });
    }
  }
  return seams;
}

function bitIndices(bits) {
  const out = [];
  let b = bits;
  let i = 0;
  while (b) {
    if (b & 1) out.push(i);
    b >>>= 1;
    i += 1;
  }
  return out;
}

export { offsetsFor, bitIndices };
