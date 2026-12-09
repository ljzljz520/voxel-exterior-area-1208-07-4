import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequestHandler } from '../src/server/server.js';
import { SAMPLES } from '../src/core/samples.js';
import { buildEvidenceSiteBlocks, evidenceCrackWindow, evidenceSectionPick } from '../src/core/benchwork.js';

function startEphemeral() {
  const server = http.createServer(createRequestHandler());
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, port: server.address().port }));
  });
}

async function getJson(port, pathname) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`);
  return { status: res.status, body: await res.json() };
}

async function postJson(port, pathname, payload) {
  const res = await fetch(`http://127.0.0.1:${port}${pathname}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: res.status, body: await res.json() };
}

test('服务器：健康检查、样例列表、测量、剖视、静态核心模块', async () => {
  const { server, port } = await startEphemeral();
  after(() => new Promise((resolve) => server.close(resolve)));

  const health = await getJson(port, '/api/health');
  assert.equal(health.status, 200);
  assert.equal(health.body.ok, true);

  const samples = await getJson(port, '/api/samples');
  assert.equal(samples.body.samples.length, 6);
  assert.equal(samples.body.samples[3].id, 'shell-3');

  const shell3 = SAMPLES.find((s) => s.id === 'shell-3');
  const measured = await postJson(port, '/api/measure', { blocks: shell3.blocks });
  assert.equal(measured.status, 200);
  assert.equal(measured.body.counts.totalFaces, 60);
  assert.equal(measured.body.counts.outerFaces, 54);
  assert.equal(measured.body.counts.cavityFaces, 6);
  assert.equal(measured.body.faces.length, 60);

  const section = await postJson(port, '/api/section', { blocks: shell3.blocks, axis: 'z', layer: 1 });
  assert.equal(section.status, 200);
  assert.equal(section.body.model.cells.length, 8);
  assert.equal(section.body.model.segments.filter((s) => s.kind === 'cavity').length, 4);

  // 前端入口与共享核心模块可作为 ESM 静态资源加载。
  const indexRes = await fetch(`http://127.0.0.1:${port}/`);
  assert.equal(indexRes.status, 200);
  assert.match(indexRes.headers.get('content-type'), /text\/html/);
  const coreRes = await fetch(`http://127.0.0.1:${port}/core/native.js`);
  assert.equal(coreRes.status, 200);
  assert.match(coreRes.headers.get('content-type'), /javascript/);
  const coreText = await coreRes.text();
  assert.ok(coreText.includes('measureSkin'));
  const barrelRes = await fetch(`http://127.0.0.1:${port}/core/index.js`);
  assert.equal(barrelRes.status, 200);
  assert.ok((await barrelRes.text()).includes("from './native.js'"));

  // 路径穿越被拒绝。
  const traversal = await fetch(`http://127.0.0.1:${port}/core/../../package.json`);
  assert.ok([403, 404].includes(traversal.status));

  // 坏请求体返回 400。
  const bad = await postJson(port, '/api/measure', { blocks: [{ x: 0, y: 0, z: 0, sx: 0, sy: 1, sz: 1 }] });
  assert.equal(bad.status, 400);
});

test('服务器：/api/bench 返回 800 万坐标清点结果且通过门限', async () => {
  const { server, port } = await startEphemeral();
  after(() => new Promise((resolve) => server.close(resolve)));
  const bench = await getJson(port, '/api/bench');
  assert.equal(bench.status, 200);
  assert.ok(bench.body.counts.summedCells >= 8_000_000);
  assert.ok(bench.body.countMs < 1800, `API bench ${bench.body.countMs}ms`);
  assert.equal(bench.body.pass, true);
});

test('服务器：缺陷证据版次/登记/双入口领取/核对/清退全链路', async () => {
  const { server, port } = await startEphemeral();
  after(() => new Promise((resolve) => server.close(resolve)));
  const blocks = buildEvidenceSiteBlocks(21);
  const window = evidenceCrackWindow(21);

  const version = await postJson(port, '/api/defects/versions', { versionId: 'api-v1', blocks, note: '接口版次' });
  assert.equal(version.status, 200);
  assert.equal(version.body.version.blockCount, blocks.length);

  const versions = await getJson(port, '/api/defects/versions');
  assert.ok(versions.body.versions.some((v) => v.versionId === 'api-v1'));

  const reg = await postJson(port, '/api/defects/register', {
    versionId: 'api-v1', window, axis: 'y', layer: 32, note: '接口裂口', inspector: '检验员甲',
  });
  assert.equal(reg.status, 200);
  assert.equal(reg.body.crack.registeredFaceIds.length, 128);
  assert.ok(reg.body.crack.seamReferenceIds.length > 0);
  const crackId = reg.body.crack.crackId;

  const cracks = await getJson(port, '/api/defects/cracks');
  assert.ok(cracks.body.cracks.some((c) => c.crackId === crackId));

  const claimA = await postJson(port, '/api/defects/claim/registry', { crackId, reviewer: '评阅甲' });
  assert.equal(claimA.status, 200);
  assert.equal(claimA.body.ticket.entry, 'registry');
  assert.equal(claimA.body.ticket.faceCount, 128);
  assert.equal(claimA.body.ticket.seamLeakCount, 0);

  const claimB = await postJson(port, '/api/defects/claim/section', {
    crackId, reviewer: '评阅乙', section: evidenceSectionPick(21),
  });
  assert.equal(claimB.status, 200);
  assert.equal(claimB.body.ticket.entry, 'section');
  assert.deepEqual([...claimB.body.ticket.faceIds].sort(), [...claimA.body.ticket.faceIds].sort());

  const cmp = await postJson(port, '/api/defects/compare', {
    ticketIdA: claimA.body.ticket.ticketId,
    ticketIdB: claimB.body.ticket.ticketId,
  });
  assert.equal(cmp.body.comparison.sameFaces, true);
  assert.equal(cmp.body.comparison.withinVoxel, true);
  assert.equal(cmp.body.comparison.seamFree, true);

  const tickets = await getJson(port, '/api/defects/tickets');
  assert.equal(tickets.body.tickets.length, 2);

  const cleared = await postJson(port, '/api/defects/clear-caches', {});
  assert.equal(cleared.status, 200);
  assert.ok(cleared.body.residentBytes < 24 * 1024 * 1024);

  // 拼缝-only 窗口登记被拒（400）。
  const bad = await postJson(port, '/api/defects/register', {
    versionId: 'api-v1',
    window: { x0: 32, y0: 0, z0: 0, x1: 33, y1: 4, z1: 4 },
  });
  assert.equal(bad.status, 400);
});
