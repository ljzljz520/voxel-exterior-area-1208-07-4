// 剖视台投影：把三维并集沿选定轴切到某一整数层，
// 生成 2D 层格、边界线段（对应法向在切面内的外露面）与
// 轴向盖面标记（对应法向沿剖切轴的外露面），并提供点选命中。

import { DIRS, faceIdOf } from './geometry.js';
import { analyzeGrid, buildGrid } from './native.js';

const AXIS_INDEX = { x: 0, y: 1, z: 2 };
const AXIS_LETTER = ['x', 'y', 'z'];

// 某剖切轴下，两个横向轴的顺序（u 为水平、v 为竖直）。
function transverseAxes(axis) {
  if (axis === 'x') return [1, 2]; // u=y, v=z
  if (axis === 'y') return [0, 2]; // u=x, v=z
  return [0, 1]; // u=x, v=y
}

const DIR_ALONG = [
  [0, 1], // u=x 的 ± 方向对应 dir 0(+x),1(-x)
  [2, 3], // u=y
  [4, 5], // u=z
];

export function sectionRange(blocks, axis) {
  const g = buildGrid(blocks);
  const a = AXIS_INDEX[axis];
  const lo = [g.minX, g.minY, g.minZ][a];
  const hi = [g.maxX, g.maxY, g.maxZ][a];
  return { lo, hi, count: Math.max(0, hi - lo), grid: g };
}

// layer 是剖切轴上的格坐标（显示该坐标那一层实格）。
export function sectionModel(inputBlocks, axis = 'z', layer = null) {
  if (AXIS_INDEX[axis] === undefined) throw new RangeError(`未知剖切轴: ${axis}`);
  const g = buildGrid(inputBlocks);
  const analysis = analyzeGrid(g, { collect: false });
  const reach = analysis.reach;
  const ax = AXIS_INDEX[axis];
  const [ua, va] = transverseAxes(axis);
  const origins = [g.ox, g.oy, g.oz];
  const mins = [g.minX, g.minY, g.minZ];
  const maxs = [g.maxX, g.maxY, g.maxZ];

  const lo = mins[ax];
  const hi = maxs[ax];
  let layerValue = layer === null || layer === undefined ? lo + Math.floor((hi - lo) / 2) : Number(layer);
  if (!Number.isInteger(layerValue)) throw new RangeError('层位必须是整数');
  layerValue = Math.max(lo, Math.min(hi - 1, layerValue));

  const uMin = mins[ua];
  const uMax = maxs[ua];
  const vMin = mins[va];
  const vMax = maxs[va];

  const pOfWorld = (wx, wy, wz) => (wz - g.oz) * g.nxy + (wy - g.oy) * g.nx + (wx - g.ox);
  const kindAt = (p, d) => (reach[p + [1, -1, g.nx, -g.nx, g.nxy, -g.nxy][d]] === 1 ? 'outer' : 'cavity');

  const cells = [];
  const segments = [];
  const caps = [];

  for (let wv = vMin; wv < vMax; wv += 1) {
    for (let wu = uMin; wu < uMax; wu += 1) {
      const coord = [0, 0, 0];
      coord[ax] = layerValue;
      coord[ua] = wu;
      coord[va] = wv;
      const p = pOfWorld(coord[0], coord[1], coord[2]);
      if (g.grid[p] !== 1) continue;
      cells.push({ u: wu, v: wv });

      // 四个切面内边界边：每条单位边对应一个横向外露面。
      const edgeDefs = [
        { d: DIR_ALONG[ua][0], e: [[wu + 1, wv], [wu + 1, wv + 1]], neighbor: [wu + 1, wv] }, // +u 右边
        { d: DIR_ALONG[ua][1], e: [[wu, wv], [wu, wv + 1]], neighbor: [wu - 1, wv] }, // -u 左边
        { d: DIR_ALONG[va][0], e: [[wu, wv + 1], [wu + 1, wv + 1]], neighbor: [wu, wv + 1] }, // +v 上边
        { d: DIR_ALONG[va][1], e: [[wu, wv], [wu + 1, wv]], neighbor: [wu, wv - 1] }, // -v 下边
      ];
      for (const ed of edgeDefs) {
        const nc = [0, 0, 0];
        nc[ax] = layerValue;
        nc[ua] = ed.neighbor[0];
        nc[va] = ed.neighbor[1];
        const q = pOfWorld(nc[0], nc[1], nc[2]);
        if (g.grid[q] === 0) {
          const dir = DIRS[ed.d];
          segments.push({
            faceId: faceIdOf(coord[0], coord[1], coord[2], ed.d),
            dir: ed.d,
            direction: dir.name,
            axis: dir.axis,
            kind: kindAt(p, ed.d),
            area: 1,
            u0: ed.e[0][0], v0: ed.e[0][1],
            u1: ed.e[1][0], v1: ed.e[1][1],
          });
        }
      }

      // 沿剖切轴的两个盖面：本层格在该轴方向上的邻格为空即外露。
      for (const d of DIR_ALONG[ax]) {
        const sign = DIRS[d].sign;
        const nc = [coord[0], coord[1], coord[2]];
        nc[ax] += sign;
        const q = pOfWorld(nc[0], nc[1], nc[2]);
        if (g.grid[q] === 0) {
          const dir = DIRS[d];
          caps.push({
            faceId: faceIdOf(coord[0], coord[1], coord[2], d),
            dir: d,
            direction: dir.name,
            axis: dir.axis,
            kind: kindAt(p, d),
            area: 1,
            u: wu,
            v: wv,
            side: dir.sign > 0 ? '+' : '-',
          });
        }
      }
    }
  }

  return {
    axis,
    axisLetter: AXIS_LETTER[ax],
    layer: layerValue,
    layerLo: lo,
    layerHi: hi - 1,
    uAxis: AXIS_LETTER[ua],
    vAxis: AXIS_LETTER[va],
    uMin, uMax,
    vMin, vMax,
    cells,
    segments,
    caps,
  };
}

function distPointToSegment(px, py, s) {
  const dx = s.u1 - s.u0;
  const dy = s.v1 - s.v0;
  const len2 = dx * dx + dy * dy;
  let t = len2 === 0 ? 0 : ((px - s.u0) * dx + (py - s.v0) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  const cx = s.u0 + t * dx;
  const cy = s.v0 + t * dy;
  return Math.hypot(px - cx, py - cy);
}

// 在模型坐标 (u,v) 处点选：优先命中边界线段，否则落在实格内时返回其轴向盖面。
// tol 为模型单位下的线段吸附半径。
export function pickSection(model, u, v, tol = 0.35) {
  let best = null;
  let bestDist = tol;
  for (const s of model.segments) {
    const dist = distPointToSegment(u, v, s);
    if (dist <= bestDist) {
      bestDist = dist;
      best = { type: 'segment', segment: s };
    }
  }
  if (best) return best;
  for (const c of model.cells) {
    if (u >= c.u && u < c.u + 1 && v >= c.v && v < c.v + 1) {
      const capsHere = model.caps.filter((cp) => cp.u === c.u && cp.v === c.v);
      if (capsHere.length === 1) return { type: 'cap', cap: capsHere[0] };
      if (capsHere.length > 1) {
        // 优先朝向观察者一侧（轴正向盖面），并把另一面交给界面切换。
        const preferred = capsHere.find((cp) => cp.side === '+') ?? capsHere[0];
        return { type: 'cap', cap: preferred, alternatives: capsHere };
      }
      return { type: 'cell', cell: c, faces: [] };
    }
  }
  return null;
}

// 当前层全部可点选面（线段面 + 盖面），便于面清单与测试使用。
export function sectionFaceRefs(model) {
  return [
    ...model.segments.map((s) => ({ faceId: s.faceId, kind: s.kind, direction: s.direction, origin: 'edge' })),
    ...model.caps.map((c) => ({ faceId: c.faceId, kind: c.kind, direction: c.direction, origin: 'cap' })),
  ];
}
