// 缺陷证据登记与领取台账。
//
// 角色与流程：
//   检验员 registerCrack：在某版次坐标上登记裂口（窗口 + 切面参照 + 登记时面元快照）；
//   评阅者 claimFromRegistry：直接从登记表点进去领取同号局部证物；
//   评阅者 claimFromSection：在剖切面圈选同一裂口后领取（先把圈选框映射回登记裂口）。
//
// 硬边界：
//   1. 内部拼缝（seam）只作参照，签单里绝不出现拼缝面元；
//   2. 同一裂口的同号证物，两次领取的窗口边界误差 <= 1 体素，且面元编号集合逐面相等；
//   3. 每个版次独立冻结：旧签单保留登记版次与真实面元来源，不被新版块索引复写；
//   4. 两版次可同时在库，受同一内存上限约束（紧凑类型化数组驻留，缓存可整体清退）。

import { DIRS } from './geometry.js';
import { normalizeWindow } from './evidence-scene.js';
import {
  crossCheckExtraction,
  extractCrackFacesNative,
  extractCrackFacesReference,
} from './crack-extract.js';

let seq = 0;
function nextId(prefix) {
  seq += 1;
  return `${prefix}-${Date.now().toString(36)}-${seq}`;
}

// 单签单面元的紧凑编码：方向 3 bit + 局部坐标（各 9 bit，支持 512 宽窗口，覆盖 64³）。
// 总计 30 bit，最高只到 bit29，避免 Int32 的符号位溢出（dir 放高位时曾使 ±Z 方向错位）。
// 驻留期间不保留 JS 字符串，复核/回看时再按版次世界坐标还原 faceId。
const COORD_BITS = 9;
const COORD_MASK = (1 << COORD_BITS) - 1;

function encodeFace(face, win) {
  const lx = face.x - win.min[0];
  const ly = face.y - win.min[1];
  const lz = face.z - win.min[2];
  for (const [v, axis] of [[lx, 'X'], [ly, 'Y'], [lz, 'Z']]) {
    if (v < 0 || v > COORD_MASK) throw new RangeError(`窗口 ${axis} 向宽度超过紧凑编码容量 ${COORD_MASK + 1}`);
  }
  return (face.dir << (COORD_BITS * 3)) | (lz << (COORD_BITS * 2)) | (ly << COORD_BITS) | lx;
}

function decodeFace(code, win) {
  const lx = code & COORD_MASK;
  const ly = (code >>> COORD_BITS) & COORD_MASK;
  const lz = (code >>> (COORD_BITS * 2)) & COORD_MASK;
  const dir = code >>> (COORD_BITS * 3);
  const x = win.min[0] + lx;
  const y = win.min[1] + ly;
  const z = win.min[2] + lz;
  const d = DIRS[dir];
  return { x, y, z, dir, direction: d.name, faceId: `${x},${y},${z}:${d.name}` };
}

// 同版次同面元集合只保留一份紧凑数组（两位评阅者同号证物共享驻留）。
class FaceInterner {
  constructor() {
    this.entries = new Map(); // key -> Int32Array
  }

  static key(versionId, codes) {
    let h = 2166136261 ^ versionId.length;
    for (let i = 0; i < versionId.length; i += 1) {
      h ^= versionId.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    for (const c of codes) {
      h ^= c & 0xff;
      h = Math.imul(h, 16777619);
      h ^= c >>> 8;
      h = Math.imul(h, 16777619);
    }
    return `${versionId}#${(h >>> 0).toString(36)}#${codes.length}`;
  }

  intern(versionId, codes) {
    const key = FaceInterner.key(versionId, codes);
    const existing = this.entries.get(key);
    if (existing) return { key, codes: existing, shared: true };
    const arr = Int32Array.from(codes);
    this.entries.set(key, arr);
    return { key, codes: arr, shared: false };
  }

  release(key) {
    this.entries.delete(key);
  }

  byteLength() {
    let total = 0;
    for (const arr of this.entries.values()) total += arr.byteLength;
    return total;
  }

  clear() {
    this.entries.clear();
  }
}

export function createDefectStore(opts = {}) {
  // 驻留内存上限：默认 24 MiB（与性能门限同量级），超出时拒绝新领取而非静默淘汰签单。
  const residentLimitBytes = opts.residentLimitBytes ?? 24 * 1024 * 1024;
  const versions = new Map();
  const cracks = new Map();
  const tickets = new Map();
  const interner = new FaceInterner();
  // 提取缓存：key 为 版次#窗口，清退后可按冻结的版次试块全分辨率重算。
  const extractionCache = new Map();

  const store = {
    residentLimitBytes,

    // ---------------- 版次 ----------------

    addVersion({ versionId, blocks, note = '' }) {
      if (!versionId || typeof versionId !== 'string') throw new TypeError('versionId 必须是非空字符串');
      if (versions.has(versionId)) throw new Error(`版次已存在: ${versionId}`);
      if (!Array.isArray(blocks) || blocks.length === 0) throw new TypeError('版次必须携带试块数组');
      const frozen = blocks.map((b) => ({ ...b })); // 浅冻结几何，后续外部修改不影响签单
      const version = {
        versionId,
        blocks: frozen,
        note,
        createdAt: Date.now(),
      };
      versions.set(versionId, version);
      return version;
    },

    getVersion(versionId) {
      const v = versions.get(versionId);
      if (!v) throw new Error(`未知版次: ${versionId}`);
      return v;
    },

    listVersions() {
      return [...versions.values()].map((v) => ({
        versionId: v.versionId,
        note: v.note,
        blockCount: v.blocks.length,
        createdAt: v.createdAt,
      }));
    },

    // ---------------- 登记 ----------------

    registerCrack(input) {
      const { versionId, window, axis = 'z', layer = null, note = '', inspector = '检验员' } = input;
      const version = store.getVersion(versionId);
      const win = normalizeWindow(window);
      const check = crossCheckExtraction(version.blocks, win);
      if (!check.agree || !check.seamAgree || check.leak.length > 0) {
        throw new Error(`登记前双入口核对失败：面集合一致=${check.agree} 拼缝一致=${check.seamAgree} 泄漏=${check.leak.length}`);
      }
      if (check.native.faceIds.length === 0) {
        throw new Error('登记失败：窗口内没有真实裂面（内部拼缝不能作为裂口登记）');
      }
      const crack = {
        crackId: nextId('crack'),
        versionId,
        window: win,
        axis,
        layer,
        note,
        inspector,
        registeredAt: Date.now(),
        evidenceSeq: 0,
        // 登记瞬间的面元编号快照（字符串形式，仅用于登记表回看，不进入签单驻留）。
        registeredFaceIds: check.native.faceIds.slice(),
        registeredSeamIds: check.native.seamFaceIds.slice(),
      };
      cracks.set(crack.crackId, crack);
      extractionCache.set(cacheKey(versionId, win), check.native);
      return publicCrack(crack);
    },

    getCrack(crackId) {
      const c = cracks.get(crackId);
      if (!c) throw new Error(`未知裂口登记: ${crackId}`);
      return c;
    },

    listCracks() {
      return [...cracks.values()].map(publicCrack);
    },

    // ---------------- 领取 ----------------

    // 入口一：登记表直接领取。
    claimFromRegistry({ crackId, reviewer }) {
      const crack = store.getCrack(crackId);
      return makeTicket({ crack, reviewer, claimWindow: crack.window, entry: 'registry', section: null });
    },

    // 入口二：剖切面圈选后领取。圈选框（轴/层/u-v 矩形）先映射回登记裂口，
    // 再按圈选框在该版次上做原生提取。
    claimFromSection({ crackId, reviewer, section }) {
      const crack = store.getCrack(crackId);
      const claimWindow = sectionWindow(crack, section);
      return makeTicket({ crack, reviewer, claimWindow, entry: 'section', section });
    },

    getTicket(ticketId) {
      const t = tickets.get(ticketId);
      if (!t) throw new Error(`未知签单: ${ticketId}`);
      return publicTicket(t);
    },

    listTickets() {
      return [...tickets.values()].map(publicTicket);
    },

    // 同号证物双评一致性核对：窗口逐轴 <=1 体素、面元集合逐面相等、无拼缝泄漏。
    compareTickets(ticketIdA, ticketIdB) {
      const a = tickets.get(ticketIdA);
      const b = tickets.get(ticketIdB);
      if (!a || !b) throw new Error('签单不存在，无法核对');
      const windowDeltas = [0, 1, 2].map((i) => ({
        axis: ['x', 'y', 'z'][i],
        lo: Math.abs(a.window.min[i] - b.window.min[i]),
        hi: Math.abs(a.window.max[i] - b.window.max[i]),
      }));
      const withinVoxel = windowDeltas.every((d) => d.lo <= 1 && d.hi <= 1);
      const sameFaces = a.internKey === b.internKey || faceIdSetOf(a) === faceIdSetOf(b);
      return {
        sameCrack: a.crackId === b.crackId,
        withinVoxel,
        windowDeltas,
        sameFaces,
        seamFree: a.seamLeakCount === 0 && b.seamLeakCount === 0,
        faceCount: a.faceCount,
      };
    },

    // ---------------- 内存治理 ----------------

    residentBytes() {
      let bytes = interner.byteLength();
      for (const t of tickets.values()) {
        bytes += t.window.min.length * 4 * 2 + 64; // 窗口与票据对象的粗略驻留
      }
      return bytes;
    },

    cachedExtractions() {
      return extractionCache.size;
    },

    // 清退提取缓存与内联快照；签单紧凑面元保留，仍可按冻结版次全分辨率复算回看。
    clearCaches() {
      extractionCache.clear();
      const freed = interner.byteLength();
      interner.clear();
      for (const t of tickets.values()) {
        t.internKey = null;
        t.internShared = false;
      }
      return { freedBytes: freed, cacheEntries: 0 };
    },

    // 清退后把某张签单的面元按其冻结版次重新还原（全分辨率逐面基准复算）。
    rehydrateTicket(ticketId) {
      const t = tickets.get(ticketId);
      if (!t) throw new Error(`未知签单: ${ticketId}`);
      const version = versions.get(t.versionId);
      const check = crossCheckExtraction(version.blocks, t.window);
      const current = new Set(check.native.faceIds);
      const stored = new Set(faceIdListOf(t));
      const preserved = stored.size === current.size && [...stored].every((id) => current.has(id));
      return {
        ticketId: t.ticketId,
        versionId: t.versionId,
        preserved,
        faceCount: stored.size,
        seamLeakCount: check.leak.length,
        faces: check.native.faces,
      };
    },
  };

  function cacheKey(versionId, win) {
    return `${versionId}@${win.min.join(',')}:${win.max.join(',')}`;
  }

  function makeTicket({ crack, reviewer, claimWindow, entry, section }) {
    const win = normalizeWindow(claimWindow);
    const version = versions.get(crack.versionId);
    // 领取时强制双入口核对：原生与逐格判面必须导出同一组面元编号。
    const check = crossCheckExtraction(version.blocks, win);
    if (!check.agree) throw new Error('领取失败：原生与逐格判面入口的面元集合不一致');
    if (check.leak.length > 0) throw new Error(`领取失败：${check.leak.length} 个内部拼缝面被误领`);
    if (check.native.faceIds.length === 0) throw new Error('领取失败：圈选窗口内没有真实裂面');

    const codes = check.native.faces.map((f) => encodeFace(f, win));
    const projected = interner.intern(crack.versionId, codes);
    const projectedBytes = projected.codes.byteLength;
    if (store.residentBytes() + projectedBytes > residentLimitBytes) {
      if (!projected.shared) interner.release(projected.key);
      throw new RangeError(`领取将使驻留内存超过上限 ${residentLimitBytes} 字节，请先清退缓存`);
    }

    crack.evidenceSeq += 1;
    const ticket = {
      ticketId: nextId('ticket'),
      evidenceNo: `${crack.crackId}#E${String(crack.evidenceSeq).padStart(2, '0')}`,
      crackId: crack.crackId,
      versionId: crack.versionId,
      reviewer,
      entry,
      section: section ? { ...section } : null,
      window: win,
      internKey: projected.key,
      internShared: projected.shared,
      faceCount: codes.length,
      seamLeakCount: check.leak.length,
      seamReferenceIds: check.native.seamFaceIds.slice(),
      sourceIndices: [...new Set(check.native.faces.map((f) => f.sourceIndex))].sort((a, b) => a - b),
      claimedAt: Date.now(),
    };
    tickets.set(ticket.ticketId, ticket);
    return publicTicket(ticket);
  }

  function faceIdListOf(ticket) {
    const win = ticket.window;
    const arr = ticket.internKey ? interner.entries.get(ticket.internKey) : null;
    if (!arr) {
      // 缓存清退路径：按冻结版次重新提取，确保旧签不被新版块索引复写。
      const version = versions.get(ticket.versionId);
      return extractCrackFacesNative(version.blocks, win).faceIds;
    }
    return [...arr].map((code) => decodeFace(code, win).faceId);
  }

  function faceIdSetOf(ticket) {
    return faceIdListOf(ticket).slice().sort().join('|');
  }

  function publicCrack(c) {
    return {
      crackId: c.crackId,
      versionId: c.versionId,
      window: c.window,
      axis: c.axis,
      layer: c.layer,
      note: c.note,
      inspector: c.inspector,
      registeredAt: c.registeredAt,
      evidenceCount: c.evidenceSeq,
      registeredFaceIds: c.registeredFaceIds,
      seamReferenceIds: c.registeredSeamIds,
    };
  }

  function publicTicket(t) {
    return {
      ticketId: t.ticketId,
      evidenceNo: t.evidenceNo,
      crackId: t.crackId,
      versionId: t.versionId,
      reviewer: t.reviewer,
      entry: t.entry,
      section: t.section,
      window: t.window,
      faceCount: t.faceCount,
      seamLeakCount: t.seamLeakCount,
      seamReferenceIds: t.seamReferenceIds,
      sourceIndices: t.sourceIndices,
      internShared: t.internShared,
      claimedAt: t.claimedAt,
      faceIds: faceIdListOf(t),
    };
  }

  return store;
}

// 剖切面圈选框 -> 三维窗口：
// 圈选面所在空隙层本身没有实格，真实裂面长在两岸实层上，因此沿剖切轴
// 取 [layer-1, layer+2) 三格（两岸各一实层 + 中间空层），横向取 [u0,u1)×[v0,v1)。
export function sectionWindow(crack, section) {
  const s = section ?? {};
  const axis = s.axis ?? crack.axis;
  const layer = Number(s.layer ?? crack.layer);
  if (!Number.isInteger(layer)) throw new RangeError('圈选层位必须是整数');
  const u0 = Math.min(Number(s.u0), Number(s.u1));
  const u1 = Math.max(Number(s.u0), Number(s.u1)) + 1;
  const v0 = Math.min(Number(s.v0), Number(s.v1));
  const v1 = Math.max(Number(s.v0), Number(s.v1)) + 1;
  for (const [n, v] of [['u0', u0], ['u1', u1], ['v0', v0], ['v1', v1]]) {
    if (!Number.isInteger(v)) throw new RangeError(`圈选坐标 ${n} 必须是整数`);
  }
  const win = { x0: 0, y0: 0, z0: 0, x1: 0, y1: 0, z1: 0 };
  const a0 = layer - 1;
  const a1 = layer + 2;
  if (axis === 'x') {
    win.x0 = a0; win.x1 = a1;
    win.y0 = u0; win.y1 = u1;
    win.z0 = v0; win.z1 = v1;
  } else if (axis === 'y') {
    win.y0 = a0; win.y1 = a1;
    win.x0 = u0; win.x1 = u1;
    win.z0 = v0; win.z1 = v1;
  } else {
    win.z0 = a0; win.z1 = a1;
    win.x0 = u0; win.x1 = u1;
    win.y0 = v0; win.y1 = v1;
  }
  return win;
}

export { extractCrackFacesNative, extractCrackFacesReference, crossCheckExtraction, decodeFace, encodeFace };
