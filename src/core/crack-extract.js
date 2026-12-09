// 原生裂面提取与逐格判面参照预言机。
//
// 两个入口消费同一个局部场景（evidence-scene.buildLocalScene）与同一套窗口裁剪、
// 同一套面标识规则，因此导出的面元编号集合必须逐面相等；测试用参照版作为独立预言机。
// 关键边界：
//   - 两侧皆实但来源试块不同的面是“内部拼缝”，只作参照，绝不出现在裂面集合里；
//   - 只有“实格邻空”的面才是真实裂面，且主体实格必须落在登记窗口内；
//   - 每条裂面冻结其主体实格的真实来源试块编号（来源位图最低位）。

import { DIRS, faceIdOf, normalizeBlocks } from './geometry.js';
import {
  bitIndices,
  buildLocalScene,
  clipBlockToRange,
  enumerateSeamFaces,
  normalizeWindow,
  offsetsFor,
} from './evidence-scene.js';

// 原生路径：类型化数组网格上逐实格、逐 6 邻接格判面。
// 扫描按 z/y/x 线性推进，世界坐标增量维护，避免逐面三次除法还原坐标。
export function extractCrackFacesNative(inputBlocks, inputWindow) {
  const scene = buildLocalScene(inputBlocks, inputWindow);
  const offs = offsetsFor(scene);
  const { grid, inside, nx, ny, nz, nxy, lo } = scene;
  const dirNames = DIRS.map((d) => d.name);
  const faces = [];
  let wz = lo[2];
  for (let p = 0, k = 0; k < nz; k += 1, wz += 1) {
    let wy = lo[1];
    for (let j = 0; j < ny; j += 1, wy += 1) {
      let wx = lo[0];
      const rowEnd = p + nx;
      for (; p < rowEnd; p += 1, wx += 1) {
        if (grid[p] !== 1 || inside[p] !== 1) continue;
        const sourceBits = scene.source[p];
        for (let d = 0; d < 6; d += 1) {
          if (grid[p + offs[d]] !== 0) continue; // 邻实：内部面（含拼缝），跳过
          faces.push({
            faceId: `${wx},${wy},${wz}:${dirNames[d]}`,
            x: wx, y: wy, z: wz,
            dir: d, direction: dirNames[d],
            sourceIndex: trailingZeroIndex(sourceBits),
            sourceBits,
          });
        }
      }
      p = rowEnd;
    }
  }
  const seams = enumerateSeamFaces(scene);
  return finalize(faces, seams, scene.window, 'native-typed-grid');
}

// 逐格判面参照：用 Set<局部线性下标> 表示占用，逐实格核查六个世界邻格，
// 不共享原生网格的任何布局，作为独立预言机（朴素、允许更慢）。
export function extractCrackFacesReference(inputBlocks, inputWindow) {
  const blocks = normalizeBlocks(inputBlocks).map((b, blockIndex) => ({ ...b, blockIndex }));
  const win = normalizeWindow(inputWindow);
  const lo = win.min.map((v) => v - 1);
  const hi = win.max.map((v) => v + 1);
  const [nx, ny, nz] = [hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]];
  const nxy = nx * ny;
  const indexOf = (x, y, z) => (z - lo[2]) * nxy + (y - lo[1]) * nx + (x - lo[0]);
  const worldAt = (p) => {
    const k = Math.floor(p / nxy);
    const rem = p - k * nxy;
    const j = Math.floor(rem / nx);
    const i = rem - j * nx;
    return [lo[0] + i, lo[1] + j, lo[2] + k];
  };
  const offs = [1, -1, nx, -nx, nxy, -nxy];

  const occupied = new Set();
  // 来源位用与局部范围同尺寸的类型化数组承载（Set 仍是独立的占用/判面结构，
  // 不与原生网格共享扫描布局）；Map 逐格装箱是参照版的主要性能负担。
  const sourceAt = new Uint32Array(nx * ny * nz);
  for (const b of blocks) {
    const clipped = clipBlockToRange(b, lo, hi);
    if (!clipped) continue;
    const bit = 1 << clipped.blockIndex;
    for (let z = clipped.z; z < clipped.z + clipped.sz; z += 1) {
      for (let y = clipped.y; y < clipped.y + clipped.sy; y += 1) {
        for (let x = clipped.x; x < clipped.x + clipped.sx; x += 1) {
          const p = indexOf(x, y, z);
          occupied.add(p);
          sourceAt[p] |= bit;
        }
      }
    }
  }
  const inWindow = (x, y, z) =>
    x >= win.min[0] && x < win.max[0] &&
    y >= win.min[1] && y < win.max[1] &&
    z >= win.min[2] && z < win.max[2];

  const faces = [];
  for (const p of occupied) {
    const [x, y, z] = worldAt(p);
    if (!inWindow(x, y, z)) continue;
    for (let d = 0; d < 6; d += 1) {
      if (occupied.has(p + offs[d])) continue; // 邻实：内部面（含拼缝），跳过
      const bits = sourceAt[p];
      faces.push({
        faceId: faceIdOf(x, y, z, d),
        x, y, z, dir: d, direction: DIRS[d].name,
        sourceIndex: bitIndices(bits)[0] ?? -1,
        sourceBits: bits,
      });
    }
  }

  // 拼缝参照同样独立枚举：两侧皆实但来源集合不同。
  const seams = [];
  for (const p of occupied) {
    const [x, y, z] = worldAt(p);
    if (!inWindow(x, y, z)) continue;
    for (const d of [0, 2, 4]) {
      const q = p + offs[d];
      if (!occupied.has(q)) continue;
      const a = sourceAt[p];
      const b = sourceAt[q];
      if (a === b) continue;
      seams.push({
        faceId: faceIdOf(x, y, z, d),
        x, y, z, dir: d, direction: DIRS[d].name,
        sourceBits: [a, b],
        blockIndices: [bitIndices(a), bitIndices(b)],
      });
    }
  }
  return finalize(faces, seams, win, 'reference-cell-set');
}

// 来源位图最低位编号（Math.clz32 转尾零，避免逐位循环与数组分配）。
function trailingZeroIndex(bits) {
  if (bits === 0) return -1;
  return 31 - Math.clz32(bits & -bits);
}

function finalize(faces, seams, window, engine) {
  faces.sort((a, b) => (a.faceId < b.faceId ? -1 : a.faceId > b.faceId ? 1 : 0));
  seams.sort((a, b) => (a.faceId < b.faceId ? -1 : a.faceId > b.faceId ? 1 : 0));
  return {
    engine,
    window,
    faces,
    faceIds: faces.map((f) => f.faceId),
    seams,
    seamFaceIds: seams.map((s) => s.faceId),
  };
}

// 两个入口的面元编号集合必须完全一致；拼缝参照面同样要求一致，
// 且任何拼缝面都不得混入裂面集合（硬边界）。
export function crossCheckExtraction(inputBlocks, inputWindow) {
  const native = extractCrackFacesNative(inputBlocks, inputWindow);
  const reference = extractCrackFacesReference(inputBlocks, inputWindow);
  const nativeSet = new Set(native.faceIds);
  const refSet = new Set(reference.faceIds);
  const agree =
    nativeSet.size === refSet.size && [...nativeSet].every((id) => refSet.has(id));
  const seamSet = new Set([...native.seamFaceIds, ...reference.seamFaceIds]);
  const leak = [...nativeSet].filter((id) => seamSet.has(id));
  const seamAgree =
    native.seamFaceIds.length === reference.seamFaceIds.length &&
    native.seamFaceIds.every((id, i) => id === reference.seamFaceIds[i]);
  return {
    agree,
    seamAgree,
    leak,
    native,
    reference,
    faceCount: nativeSet.size,
    seamCount: seamSet.size,
  };
}
