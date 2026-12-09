import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequestHandler } from '../src/server/server.js';
import { SAMPLES } from '../src/core/samples.js';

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
