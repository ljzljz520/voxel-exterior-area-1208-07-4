import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  SAMPLES,
  measureSkin,
  sectionModel,
  pickSection,
  sectionFaceRefs,
} from '../src/core/index.js';

test('剖视模型覆盖三个轴与全部层，且每个可点选面都存在于计量结果', () => {
  for (const sample of SAMPLES) {
    const result = measureSkin(sample.blocks);
    const faceById = new Map(result.faces.map((f) => [f.id, f]));
    for (const axis of ['x', 'y', 'z']) {
      const probe = sectionModel(sample.blocks, axis, 0);
      for (let layer = probe.layerLo; layer <= probe.layerHi; layer += 1) {
        const model = sectionModel(sample.blocks, axis, layer);
        assert.ok(model.cells.length >= 0);
        for (const ref of sectionFaceRefs(model)) {
          const face = faceById.get(ref.faceId);
          assert.ok(face, `${sample.id} ${axis} L${layer} 的 ${ref.faceId} 应在计量面清单中`);
          assert.equal(face.kind, ref.kind, `${ref.faceId} 分类一致`);
        }
      }
    }
  }
});

test('shell-3 中间 Z 层同时画出绿色外边界与琥珀色封闭腔边界', () => {
  const shell3 = SAMPLES.find((s) => s.id === 'shell-3');
  const model = sectionModel(shell3.blocks, 'z', 1);
  // 3×3 环层：8 个实格。
  assert.equal(model.cells.length, 8);
  const outerEdges = model.segments.filter((s) => s.kind === 'outer');
  const cavityEdges = model.segments.filter((s) => s.kind === 'cavity');
  // 外轮廓 3×3 周长 = 12 条单位边。
  assert.equal(outerEdges.length, 12);
  // 中心腔 1×1 的四条边 = 4 条封闭孔壁边。
  assert.equal(cavityEdges.length, 4);
  const cavityFaceIds = cavityEdges.map((s) => s.faceId).sort();
  assert.deepEqual(cavityFaceIds, [
    '0,1,1:+X',
    '1,0,1:+Y',
    '1,2,1:-Y',
    '2,1,1:-X',
  ].sort());
  // 该层上下都是实板，没有轴向盖面。
  assert.equal(model.caps.length, 0);
});

test('shell-3 顶/底层的轴向盖面作为 cap 出现且为可达外壁', () => {
  const shell3 = SAMPLES.find((s) => s.id === 'shell-3');
  const bottom = sectionModel(shell3.blocks, 'z', 0);
  const top = sectionModel(shell3.blocks, 'z', 2);
  const bottomCaps = bottom.caps.filter((c) => c.direction === '-Z');
  const topCaps = top.caps.filter((c) => c.direction === '+Z');
  assert.equal(bottomCaps.length, 9); // 底板 3×3 的 -Z 面全部外露
  assert.equal(topCaps.length, 9);
  assert.ok(bottomCaps.every((c) => c.kind === 'outer'));
  assert.ok(topCaps.every((c) => c.kind === 'outer'));
});

test('tunnel-3 中间层的孔道边被标为可达（通孔）', () => {
  const tunnel = SAMPLES.find((s) => s.id === 'tunnel-3');
  const model = sectionModel(tunnel.blocks, 'z', 1);
  // 中心 1×1 通孔在该层的四条边，对应四个孔壁面，全部经孔道连通外部。
  const holeEdgeIds = [
    '0,1,1:+X',
    '2,1,1:-X',
    '1,0,1:+Y',
    '1,2,1:-Y',
  ];
  for (const id of holeEdgeIds) {
    const seg = model.segments.find((s) => s.faceId === id);
    assert.ok(seg, `缺少孔道边 ${id}`);
    assert.equal(seg.kind, 'outer', `${id} 应为可达外皮`);
  }
  assert.ok(model.segments.every((s) => s.kind === 'outer'));
});

test('pickSection 在边中点命中对应线段面，在盖面圆点位置命中盖面', () => {
  const shell3 = SAMPLES.find((s) => s.id === 'shell-3');
  const model = sectionModel(shell3.blocks, 'z', 1);
  const seg = model.segments.find((s) => s.kind === 'cavity');
  const hit = pickSection(model, (seg.u0 + seg.u1) / 2, (seg.v0 + seg.v1) / 2, 0.35);
  assert.equal(hit.type, 'segment');
  assert.equal(hit.segment.faceId, seg.faceId);

  // 偏离边较远但在环格内：z=1 环格没有盖面，返回 cell。
  const cell = model.cells.find((c) => c.u === 0 && c.v === 0);
  const inside = pickSection(model, cell.u + 0.5, cell.v + 0.5);
  assert.ok(inside && (inside.type === 'cell' || inside.type === 'cap'));

  // 单格块：唯一格同时有 +Z/-Z 两个盖面，点格心返回首选 +Z 并带备选。
  const one = sectionModel([{ x: 0, y: 0, z: 0, sx: 1, sy: 1, sz: 1 }], 'z', 0);
  assert.equal(one.caps.length, 2);
  const picked = pickSection(one, 0.5, 0.5);
  assert.equal(picked.type, 'cap');
  assert.equal(picked.cap.direction, '+Z');
  assert.equal(picked.alternatives.length, 2);

  // 空白处点选返回 null。
  assert.equal(pickSection(model, 99, 99), null);
});

test('层位自动夹取到合法范围，非法轴抛错', () => {
  const m = sectionModel(SAMPLES[1].blocks, 'z', 999);
  assert.equal(m.layer, 1); // 2³ 的层范围 0..1，夹到 1
  assert.throws(() => sectionModel(SAMPLES[1].blocks, 'w', 0));
});
