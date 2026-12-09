// 基础几何：方向定义、试块归一化、整数格坐标与面标识。
// 所有坐标均为整数格索引：格 (x,y,z) 占据 [x,x+1) × [y,y+1) × [z,z+1)。

export const AXES = ['x', 'y', 'z'];

// 面方向编号：0 +x, 1 -x, 2 +y, 3 -y, 4 +z, 5 -z。
export const DIRS = [
  { id: 0, axis: 'x', sign: 1, name: '+X', vec: [1, 0, 0] },
  { id: 1, axis: 'x', sign: -1, name: '-X', vec: [-1, 0, 0] },
  { id: 2, axis: 'y', sign: 1, name: '+Y', vec: [0, 1, 0] },
  { id: 3, axis: 'y', sign: -1, name: '-Y', vec: [0, -1, 0] },
  { id: 4, axis: 'z', sign: 1, name: '+Z', vec: [0, 0, 1] },
  { id: 5, axis: 'z', sign: -1, name: '-Z', vec: [0, 0, -1] },
];

export const DIR_BY_NAME = Object.fromEntries(DIRS.map((d) => [d.name, d]));

export function normalizeBlock(input, index = 0) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError(`试块 #${index} 必须是对象`);
  }
  let x;
  let y;
  let z;
  let sx;
  let sy;
  let sz;
  if (Array.isArray(input.min) && Array.isArray(input.size)) {
    [x, y, z] = input.min;
    [sx, sy, sz] = input.size;
  } else {
    x = input.x ?? input[0];
    y = input.y ?? input[1];
    z = input.z ?? input[2];
    sx = input.sx ?? input.w ?? input.dx ?? input[3];
    sy = input.sy ?? input.h ?? input.dy ?? input[4];
    sz = input.sz ?? input.d ?? input.dz ?? input[5];
  }
  const nums = [x, y, z, sx, sy, sz].map((v, i) => {
    const n = Number(v);
    if (!Number.isInteger(n)) {
      throw new RangeError(`试块 #${index} 的第 ${i + 1} 个坐标/尺寸不是整数: ${String(v)}`);
    }
    return n;
  });
  [x, y, z, sx, sy, sz] = nums;
  if (sx <= 0 || sy <= 0 || sz <= 0) {
    throw new RangeError(`试块 #${index} 的尺寸必须为正整数，得到 ${sx}×${sy}×${sz}`);
  }
  return {
    id: input.id ?? `block-${index}`,
    label: typeof input.label === 'string' ? input.label : '',
    x, y, z, sx, sy, sz,
  };
}

export function normalizeBlocks(blocks) {
  if (!Array.isArray(blocks)) throw new TypeError('blocks 必须是数组');
  return blocks.map((b, i) => normalizeBlock(b, i));
}

// 计算所有试块覆盖的格坐标范围（含端点：max 为排他上界）。
export function computeBounds(blocks) {
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  let summedCells = 0;
  for (const b of blocks) {
    minX = Math.min(minX, b.x);
    minY = Math.min(minY, b.y);
    minZ = Math.min(minZ, b.z);
    maxX = Math.max(maxX, b.x + b.sx);
    maxY = Math.max(maxY, b.y + b.sy);
    maxZ = Math.max(maxZ, b.z + b.sz);
    summedCells += b.sx * b.sy * b.sz;
  }
  if (minX === Infinity) {
    return { minX: 0, minY: 0, minZ: 0, maxX: 0, maxY: 0, maxZ: 0, summedCells: 0 };
  }
  return { minX, minY, minZ, maxX, maxY, maxZ, summedCells };
}

// 面的稳定标识：所属格坐标 + 方向名。重复装载/重排不会改变。
export function faceIdOf(x, y, z, dirId) {
  return `${x},${y},${z}:${DIRS[dirId].name}`;
}

export function parseFaceId(id) {
  const m = /^(-?\d+),(-?\d+),(-?\d+):([+-][XYZ])$/.exec(id);
  if (!m) return null;
  const dir = DIR_BY_NAME[m[4]];
  if (!dir) return null;
  return { x: Number(m[1]), y: Number(m[2]), z: Number(m[3]), dir: dir.id };
}

// 将小样按整数倍数放大：每个单位格变为 k×k×k 个实格。
export function scaleBlocks(blocks, k) {
  const factor = Number(k);
  if (!Number.isInteger(factor) || factor < 1) {
    throw new RangeError(`放大倍数必须是 >=1 的整数，得到 ${String(k)}`);
  }
  return blocks.map((b) => ({
    ...b,
    id: b.id,
    x: b.x * factor,
    y: b.y * factor,
    z: b.z * factor,
    sx: b.sx * factor,
    sy: b.sy * factor,
    sz: b.sz * factor,
  }));
}

// 枚举一个试块内的全部格坐标（回调形式，避免大数组）。
export function forEachCellOfBlock(b, fn) {
  for (let dz = 0; dz < b.sz; dz += 1) {
    for (let dy = 0; dy < b.sy; dy += 1) {
      for (let dx = 0; dx < b.sx; dx += 1) {
        fn(b.x + dx, b.y + dy, b.z + dz);
      }
    }
  }
}
