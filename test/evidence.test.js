import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildEvidenceSiteBlocks,
  evidenceWindow,
  evidenceCrackWindow,
  evidenceSectionPick,
  EVIDENCE_CRACK_FACE_COUNT,
  createDefectStore,
  sectionWindow,
  extractCrackFacesNative,
  extractCrackFacesReference,
  crossCheckExtraction,
  enumerateSeamFaces,
  buildLocalScene,
  normalizeWindow,
  encodeFace,
  decodeFace,
} from '../src/core/index.js';

// 手工小拼体：两块 2×2×1 沿 x 相接（拼缝），z=1 层中央留一个封闭裂口腔。
function handCraftBlocks() {
  return [
    // 下层：西/东两块，x=2 处形成拼缝，y 0..2，z 0..1。
    { id: 'lo-w', x: 0, y: 0, z: 0, sx: 2, sy: 2, sz: 1 },
    { id: 'lo-e', x: 2, y: 0, z: 0, sx: 2, sy: 2, sz: 1 },
    // 封口层 z=1：除中央 (1..3, 0..2) 的裂口腔外填实，分东西两段。
    { id: 'seal-w', x: 0, y: 0, z: 1, sx: 1, sy: 2, sz: 1 },
    { id: 'seal-e', x: 3, y: 0, z: 1, sx: 1, sy: 2, sz: 1 },
    // 上层 z=2..3：西/东两块，拼缝继续。
    { id: 'up-w', x: 0, y: 0, z: 2, sx: 2, sy: 2, sz: 1 },
    { id: 'up-e', x: 2, y: 0, z: 2, sx: 2, sy: 2, sz: 1 },
  ];
}

const HAND_WINDOW = { x0: 0, y0: 0, z0: 0, x1: 4, y1: 2, z1: 3 };

test('局部场景：来源位图区分重叠实格与相邻试块，内部拼缝被独立枚举', () => {
  const blocks = handCraftBlocks();
  const scene = buildLocalScene(blocks, HAND_WINDOW);
  const seams = enumerateSeamFaces(scene);
  // 竖向拼缝位于 x=2 界面（西侧实格 x=1 的 +X 面），贯穿 z=0 与 z=2 两层、y 两格。
  const vertical = seams.filter((s) => s.direction === '+X');
  assert.equal(vertical.length, 4);
  for (const s of vertical) {
    assert.equal(s.x, 1);
    assert.notDeepEqual(s.blockIndices[0], s.blockIndices[1]);
  }
  // 层间拼缝（z=0/1 与 z=1/2 界面，来源试块不同）同样被抓到，方向为 +Z。
  const horizontal = seams.filter((s) => s.direction === '+Z');
  assert.ok(horizontal.length >= 6);
  // 每个拼缝面两侧都至少有一个来源试块编号，且两侧集合不同。
  for (const s of seams) {
    assert.ok(s.blockIndices[0].length >= 1 && s.blockIndices[1].length >= 1);
    assert.notDeepEqual(s.blockIndices[0], s.blockIndices[1]);
  }
});

test('裂面提取：原生与逐格判面参照在面元编号集合上逐面相等', () => {
  const cases = [
    { blocks: handCraftBlocks(), window: HAND_WINDOW },
    { blocks: buildEvidenceSiteBlocks(0), window: evidenceWindow(0) },
    { blocks: buildEvidenceSiteBlocks(0), window: evidenceCrackWindow(0) },
  ];
  for (const { blocks, window } of cases) {
    const native = extractCrackFacesNative(blocks, window);
    const reference = extractCrackFacesReference(blocks, window);
    assert.deepEqual(native.faceIds, reference.faceIds);
    assert.deepEqual(native.seamFaceIds, reference.seamFaceIds);
    const cc = crossCheckExtraction(blocks, window);
    assert.equal(cc.agree, true);
    assert.equal(cc.seamAgree, true);
    assert.equal(cc.leak.length, 0);
  }
});

test('硬边界：内部拼缝面绝不会出现在裂面集合里（相邻拼缝零误领）', () => {
  const blocks = buildEvidenceSiteBlocks(0);
  const local = crossCheckExtraction(blocks, evidenceCrackWindow(0));
  assert.equal(local.faceCount, EVIDENCE_CRACK_FACE_COUNT);
  assert.ok(local.seamCount > 0, '裂口区旁必须存在内部拼缝参照');
  assert.equal(local.leak.length, 0);
  const seamSet = new Set(local.native.seamFaceIds);
  for (const id of local.native.faceIds) assert.ok(!seamSet.has(id), `拼缝面 ${id} 被误领`);

  // 全窗口同样无泄漏。
  const full = crossCheckExtraction(blocks, evidenceWindow(0));
  assert.equal(full.leak.length, 0);
  const fullSeamSet = new Set(full.native.seamFaceIds);
  for (const id of full.native.faceIds) assert.ok(!fullSeamSet.has(id));
});

test('登记流程：检验员登记裂口，登记快照含裂面与拼缝参照两类清单', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(0) });
  const crack = store.registerCrack({
    versionId: 'v1',
    window: evidenceCrackWindow(0),
    axis: 'y',
    layer: 32,
    note: '中央裂口',
  });
  assert.equal(crack.registeredFaceIds.length, EVIDENCE_CRACK_FACE_COUNT);
  assert.ok(crack.seamReferenceIds.length > 0);
  // 两类清单互不相交。
  const seamSet = new Set(crack.seamReferenceIds);
  for (const id of crack.registeredFaceIds) assert.ok(!seamSet.has(id));
  assert.equal(store.listCracks().length, 1);
});

test('领取入口一：从登记表直接领取，签单冻结版次与真实面元来源', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(3) });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(3), axis: 'y', layer: 32 });
  const ticket = store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  assert.equal(ticket.entry, 'registry');
  assert.equal(ticket.versionId, 'v1');
  assert.equal(ticket.faceCount, EVIDENCE_CRACK_FACE_COUNT);
  assert.equal(ticket.seamLeakCount, 0);
  assert.ok(ticket.sourceIndices.length >= 1);
  assert.deepEqual([...ticket.faceIds].sort(), [...crack.registeredFaceIds].sort());
});

test('领取入口二：切面圈选同一裂口，映射窗口后领取到同一组面元编号', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(5) });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(5), axis: 'y', layer: 32 });
  const mapped = sectionWindow(crack, evidenceSectionPick(5));
  assert.deepEqual(mapped, evidenceCrackWindow(5));
  const ticket = store.claimFromSection({ crackId: crack.crackId, reviewer: '评阅乙', section: evidenceSectionPick(5) });
  assert.equal(ticket.entry, 'section');
  assert.equal(ticket.faceCount, EVIDENCE_CRACK_FACE_COUNT);
  assert.deepEqual([...ticket.faceIds].sort(), [...crack.registeredFaceIds].sort());
});

test('同号证物：两位评阅者分别从两个入口领取，窗口零误差且面元集合逐面相等', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(7) });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(7), axis: 'y', layer: 32 });
  const a = store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  const b = store.claimFromSection({ crackId: crack.crackId, reviewer: '评阅乙', section: evidenceSectionPick(7) });
  const cmp = store.compareTickets(a.ticketId, b.ticketId);
  assert.equal(cmp.sameCrack, true);
  assert.equal(cmp.withinVoxel, true);
  assert.equal(cmp.sameFaces, true);
  assert.equal(cmp.seamFree, true);
  for (const d of cmp.windowDeltas) {
    assert.ok(d.lo <= 1 && d.hi <= 1);
  }
});

test('边界误差一素：圈选框整体平移 1 体素仍可接受，平移 2 体素被判定超差', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(9) });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(9), axis: 'y', layer: 32 });
  const base = store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  const pick = evidenceSectionPick(9);
  const shiftedOne = { ...pick, u0: pick.u0 + 1, u1: pick.u1 + 1 };
  const t1 = store.claimFromSection({ crackId: crack.crackId, reviewer: '评阅乙', section: shiftedOne });
  const cmpOne = store.compareTickets(base.ticketId, t1.ticketId);
  assert.equal(cmpOne.withinVoxel, true);

  const shiftedTwo = { ...pick, u0: pick.u0 + 2, u1: pick.u1 + 2 };
  const t2 = store.claimFromSection({ crackId: crack.crackId, reviewer: '评阅丙', section: shiftedTwo });
  const cmpTwo = store.compareTickets(base.ticketId, t2.ticketId);
  assert.equal(cmpTwo.withinVoxel, false);
});

test('版次冻结：重新拼接坐标后，旧签单保留旧版次面元且不被新块索引复写', () => {
  const blocksV1 = buildEvidenceSiteBlocks(11);
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: blocksV1 });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(11), axis: 'y', layer: 32 });
  const oldTicket = store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  const oldIds = [...oldTicket.faceIds].sort();
  const oldVersion = oldTicket.versionId;

  // 新版次：所有试块整体平移 +100（重新拼接的坐标），块索引完全重排。
  const blocksV2 = blocksV1.map((b, i) => ({ ...b, id: `v2-${i}`, x: b.x + 100, z: b.z + 100 }));
  store.addVersion({ versionId: 'v2', blocks: blocksV2 });
  const winV2 = evidenceCrackWindow(11);
  const shiftedWin = {
    ...winV2,
    x0: winV2.x0 + 100, x1: winV2.x1 + 100,
    z0: winV2.z0 + 100, z1: winV2.z1 + 100,
  };
  const crackV2 = store.registerCrack({ versionId: 'v2', window: shiftedWin, axis: 'y', layer: 32, note: '重拼版' });
  const newTicket = store.claimFromRegistry({ crackId: crackV2.crackId, reviewer: '评阅乙' });

  assert.equal(oldTicket.versionId, 'v1');
  assert.equal(newTicket.versionId, 'v2');
  // 旧签的面元编号纹丝不动。
  assert.deepEqual([...store.getTicket(oldTicket.ticketId).faceIds].sort(), oldIds);
  assert.equal(store.getTicket(oldTicket.ticketId).versionId, oldVersion);
  // 新签面元整体偏移了 100。
  const offset = newTicket.faceIds[0].match(/^(-?\d+)/)[1] - oldIds[0].match(/^(-?\d+)/)[1];
  assert.equal(Math.abs(offset), 100);

  // 全分辨率复算旧签：按冻结的 v1 试块重建，面元集合保持，且无拼缝泄漏。
  const re = store.rehydrateTicket(oldTicket.ticketId);
  assert.equal(re.preserved, true);
  assert.equal(re.versionId, 'v1');
  assert.equal(re.seamLeakCount, 0);
  assert.deepEqual([...re.faces.map((f) => f.faceId)].sort(), oldIds);
});

test('并行领取：两个版次同时在库，各自签单互不干扰且都可回看', () => {
  const blocksV1 = buildEvidenceSiteBlocks(13);
  const blocksV2 = blocksV1.map((b, i) => ({ ...b, id: `r-${i}`, x: b.x + 50 }));
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: blocksV1 });
  store.addVersion({ versionId: 'v2', blocks: blocksV2 });
  const c1 = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(13), axis: 'y', layer: 32 });
  const w2 = { ...evidenceCrackWindow(13), x0: evidenceCrackWindow(13).x0 + 50, x1: evidenceCrackWindow(13).x1 + 50 };
  const c2 = store.registerCrack({ versionId: 'v2', window: w2, axis: 'y', layer: 32 });
  const t1 = store.claimFromRegistry({ crackId: c1.crackId, reviewer: '评阅甲' });
  const t2 = store.claimFromRegistry({ crackId: c2.crackId, reviewer: '评阅乙' });
  assert.equal(store.listVersions().length, 2);
  assert.equal(t1.versionId, 'v1');
  assert.equal(t2.versionId, 'v2');
  assert.equal(store.rehydrateTicket(t1.ticketId).preserved, true);
  assert.equal(store.rehydrateTicket(t2.ticketId).preserved, true);
});

test('重拼坐标：原登记引用在新版横跨块边，两版签单各自冻结且旧签不被复写', () => {
  // 两块在 x=4/5 之间留 1 格裂口缝，登记窗口横跨块边界。
  const v1 = [
    { id: 'a', x: 0, y: 0, z: 0, sx: 4, sy: 4, sz: 4 },
    { id: 'b', x: 5, y: 0, z: 0, sx: 4, sy: 4, sz: 4 },
  ];
  const win1 = { x0: 0, y0: 0, z0: 0, x1: 9, y1: 4, z1: 4 };
  const cc1 = crossCheckExtraction(v1, win1);
  assert.equal(cc1.agree, true);
  assert.equal(cc1.leak.length, 0);
  assert.ok(cc1.faceCount > 0);

  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: v1 });
  const c1 = store.registerCrack({ versionId: 'v1', window: win1, axis: 'x', layer: 4 });
  const t1 = store.claimFromRegistry({ crackId: c1.crackId, reviewer: '评阅甲' });
  const oldIds = [...t1.faceIds].sort();

  // 重新拼接：b 块拉开到 x=8，裂口在新版横跨新的块边（x=4..8）。
  const v2 = [
    { id: 'a2', x: 0, y: 0, z: 0, sx: 4, sy: 4, sz: 4 },
    { id: 'b2', x: 8, y: 0, z: 0, sx: 4, sy: 4, sz: 4 },
  ];
  const win2 = { ...win1, x1: 12 };
  store.addVersion({ versionId: 'v2', blocks: v2 });
  const c2 = store.registerCrack({ versionId: 'v2', window: win2, axis: 'x', layer: 4 });
  const t2 = store.claimFromRegistry({ crackId: c2.crackId, reviewer: '评阅乙' });

  assert.equal(t1.versionId, 'v1');
  assert.equal(t2.versionId, 'v2');
  // 旧签面元编号在新版入库后纹丝不动。
  assert.deepEqual([...store.getTicket(t1.ticketId).faceIds].sort(), oldIds);
  // 两版面元集合不同（裂口宽度变了），证明各自独立冻结。
  assert.notDeepEqual([...t2.faceIds].sort(), oldIds);

  // 清退后按各自冻结版次全分辨率复算，两张签单都原样可取。
  store.clearCaches();
  assert.equal(store.rehydrateTicket(t1.ticketId).preserved, true);
  assert.equal(store.rehydrateTicket(t2.ticketId).preserved, true);
  assert.equal(store.rehydrateTicket(t1.ticketId).versionId, 'v1');
  assert.equal(store.rehydrateTicket(t2.ticketId).versionId, 'v2');
});

test('复算保真：驻留（未清缓存）路径含 ±Z 面元时签单仍原样还原', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(7) });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(7), axis: 'y', layer: 32 });
  const ticket = store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  // 方向位溢出时，驻留数组解码出的 ±Z 面元会错位，复算判定为未保真。
  assert.ok(store.cachedExtractions() >= 1);
  const re = store.rehydrateTicket(ticket.ticketId);
  assert.equal(re.preserved, true);
  assert.equal(re.faceCount, ticket.faceCount);
  assert.equal(re.seamLeakCount, 0);
});

test('内存治理：缓存清退后签单仍可复算，紧凑编码往返不丢面元', () => {
  const win = normalizeWindow(evidenceCrackWindow(15));
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(15) });
  const crack = store.registerCrack({ versionId: 'v1', window: evidenceCrackWindow(15), axis: 'y', layer: 32 });
  const ticket = store.claimFromRegistry({ crackId: crack.crackId, reviewer: '评阅甲' });
  const before = new Set(ticket.faceIds);
  assert.ok(store.cachedExtractions() >= 1);
  store.clearCaches();
  assert.equal(store.cachedExtractions(), 0);
  const after = new Set(store.getTicket(ticket.ticketId).faceIds);
  assert.equal(after.size, before.size);
  for (const id of before) assert.ok(after.has(id));

  // 紧凑编码往返：6 个方向逐一核对，防止方向位挤进符号位后 ±Z 解码错位。
  const dirNames = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];
  for (let dir = 0; dir < 6; dir += 1) {
    const face = { x: win.min[0] + 3, y: win.min[1] + 1, z: win.min[2] + 5, dir };
    const code = encodeFace(face, win);
    const back = decodeFace(code, win);
    assert.equal(back.faceId, `${face.x},${face.y},${face.z}:${dirNames[dir]}`);
    assert.ok(Number.isInteger(code));
  }

  // 9 bit 局部坐标容量 512：边界值可编码，越界即拒绝。
  const edge = { x: win.min[0] + 511, y: win.min[1], z: win.min[2], dir: 5 };
  assert.equal(decodeFace(encodeFace(edge, win), win).faceId, `${edge.x},${edge.y},${edge.z}:-Z`);
  const overflow = { ...edge, x: win.min[0] + 512 };
  assert.throws(() => encodeFace(overflow, win), /紧凑编码容量/);
});

test('非法领取：空窗口、拼缝窗口、未知版次被拒绝', () => {
  const store = createDefectStore();
  store.addVersion({ versionId: 'v1', blocks: buildEvidenceSiteBlocks(17) });
  assert.throws(() => store.registerCrack({ versionId: 'missing', window: evidenceCrackWindow(17) }), /未知版次/);

  // 只覆盖拼缝两侧实格、不含任何空邻格的窗口：没有真实裂面，登记被拒绝。
  const seamOnly = { x0: 32, y0: 0, z0: 0, x1: 33, y1: 4, z1: 4 };
  const got = extractCrackFacesNative(buildEvidenceSiteBlocks(17), seamOnly);
  assert.equal(got.faceIds.length, 0);
  assert.throws(
    () => store.registerCrack({ versionId: 'v1', window: seamOnly }),
    /没有真实裂面|核对失败/,
  );
});

test('窗口裁剪：完全不相交的试块被剔除，负坐标与放大窗口均正确', () => {
  // 窗口 [-12,-4)³（8³），外扩一格后范围 [-13,-3)³（10³）。
  const scene = buildLocalScene(
    [{ x: -10, y: -10, z: -10, sx: 4, sy: 4, sz: 4 }, { x: 100, y: 100, z: 100, sx: 2, sy: 2, sz: 2 }],
    { x0: -12, y0: -12, z0: -12, x1: -4, y1: -4, z1: -4 },
  );
  let occupied = 0;
  for (const v of scene.grid) occupied += v;
  // 第一块占 [-10,-6)³ 共 64 格，全部落在外扩网格内；远处的第二块被完全裁掉。
  assert.equal(occupied, 64);
  assert.throws(() => normalizeWindow({ x0: 0, y0: 0, z0: 0, x1: 0, y1: 1, z1: 1 }), /范围必须为正/);
});
