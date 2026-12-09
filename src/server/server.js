// 剖视台服务：零依赖 node:http。
//   静态：/                -> web/index.html 等前端
//         /core/*.js       -> src/core/*.js（前端直接复用同一原生引擎）
//   API： GET  /api/health
//         GET  /api/samples
//         POST /api/measure   { blocks, cellSize? }
//         POST /api/section   { blocks, axis, layer }
//         GET  /api/bench     （800 万坐标快速门限，返回计时与 RSS）

import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { existsSync, statSync } from 'node:fs';
import { dirname, join, normalize, resolve, extname, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { readFileSync } from 'node:fs';
import { SAMPLES, measureSkin, sectionModel, countSkin, buildCount8mAssembly, createDefectStore } from '../core/index.js';

// 单个服务进程内的缺陷台账（零依赖内存态；重启即清空，签单逻辑本身在核心层可测）。
const defectStore = createDefectStore();

const here = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(here, '../..');
const WEB_DIR = join(ROOT, 'web');
const CORE_DIR = join(ROOT, 'src', 'core');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limitBytes = 8 * 1024 * 1024) {
  return new Promise((resolvePromise, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limitBytes) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw) return resolvePromise({});
      try {
        resolvePromise(JSON.parse(raw));
      } catch (e) {
        reject(new Error(`JSON 解析失败: ${e.message}`));
      }
    });
    req.on('error', reject);
  });
}

// 防路径穿越：解析后的真实路径必须仍在根目录内。
async function serveFile(res, baseDir, urlPath) {
  const rel = decodeURIComponent(urlPath.replace(/^\/+/, ''));
  const filePath = normalize(join(baseDir, rel));
  if (filePath !== baseDir && !filePath.startsWith(baseDir + sep)) {
    sendJson(res, 403, { ok: false, error: 'forbidden' });
    return true;
  }
  let target = filePath;
  if (existsSync(target) && statSync(target).isDirectory()) target = join(target, 'index.html');
  if (!existsSync(target) || !statSync(target).isFile()) {
    sendJson(res, 404, { ok: false, error: `not found: ${urlPath}` });
    return true;
  }
  const data = await readFile(target);
  res.writeHead(200, {
    'content-type': MIME[extname(target).toLowerCase()] ?? 'application/octet-stream',
    'content-length': data.length,
    'cache-control': 'no-cache',
  });
  res.end(data);
  return true;
}

function peakRssBytes() {
  try {
    const m = /VmHWM:\s+(\d+)\s+kB/.exec(readFileSync('/proc/self/status', 'utf8'));
    if (m) return Number(m[1]) * 1024;
  } catch {
    // 非 Linux
  }
  return process.memoryUsage().rss;
}

export function createRequestHandler() {
  return async function handler(req, res) {
    try {
      const url = new URL(req.url, 'http://localhost');
      const pathname = url.pathname;

      if (req.method === 'GET' && pathname === '/api/health') {
        sendJson(res, 200, { ok: true, name: 'skin-measurer', engine: 'native-typed-grid' });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/samples') {
        sendJson(res, 200, { ok: true, samples: SAMPLES });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/measure') {
        const body = await readBody(req);
        const blocks = body.blocks;
        if (!Array.isArray(blocks)) throw new Error('请求体需要 blocks 数组');
        const t0 = performance.now();
        const result = measureSkin(blocks, { cellSize: body.cellSize ?? 1 });
        sendJson(res, 200, { ok: true, timingMs: Number((performance.now() - t0).toFixed(2)), ...result });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/section') {
        const body = await readBody(req);
        if (!Array.isArray(body.blocks)) throw new Error('请求体需要 blocks 数组');
        const model = sectionModel(body.blocks, body.axis ?? 'z', body.layer ?? null);
        sendJson(res, 200, { ok: true, model });
        return;
      }

      // ---------------- 缺陷证据登记与领取 ----------------

      if (req.method === 'POST' && pathname === '/api/defects/versions') {
        const body = await readBody(req);
        if (!Array.isArray(body.blocks)) throw new Error('请求体需要 blocks 数组');
        const version = defectStore.addVersion({
          versionId: body.versionId,
          blocks: body.blocks,
          note: body.note ?? '',
        });
        sendJson(res, 200, { ok: true, version: { versionId: version.versionId, note: version.note, blockCount: version.blocks.length } });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/defects/versions') {
        sendJson(res, 200, { ok: true, versions: defectStore.listVersions() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/defects/register') {
        const body = await readBody(req);
        const crack = defectStore.registerCrack({
          versionId: body.versionId,
          window: body.window,
          axis: body.axis,
          layer: body.layer,
          note: body.note ?? '',
          inspector: body.inspector ?? '检验员',
        });
        sendJson(res, 200, { ok: true, crack });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/defects/cracks') {
        sendJson(res, 200, { ok: true, cracks: defectStore.listCracks() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/defects/claim/registry') {
        const body = await readBody(req);
        const ticket = defectStore.claimFromRegistry({ crackId: body.crackId, reviewer: body.reviewer ?? '评阅者' });
        sendJson(res, 200, { ok: true, ticket });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/defects/claim/section') {
        const body = await readBody(req);
        const ticket = defectStore.claimFromSection({
          crackId: body.crackId,
          reviewer: body.reviewer ?? '评阅者',
          section: body.section,
        });
        sendJson(res, 200, { ok: true, ticket });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/defects/tickets') {
        sendJson(res, 200, { ok: true, tickets: defectStore.listTickets() });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/defects/compare') {
        const body = await readBody(req);
        const comparison = defectStore.compareTickets(body.ticketIdA, body.ticketIdB);
        sendJson(res, 200, { ok: true, comparison });
        return;
      }

      if (req.method === 'POST' && pathname === '/api/defects/clear-caches') {
        const result = defectStore.clearCaches();
        sendJson(res, 200, { ok: true, ...result, residentBytes: defectStore.residentBytes() });
        return;
      }

      if (req.method === 'GET' && pathname === '/api/bench') {
        const blocks = buildCount8mAssembly();
        countSkin(blocks);
        const t0 = performance.now();
        const r = countSkin(blocks);
        const ms = performance.now() - t0;
        sendJson(res, 200, {
          ok: true,
          countMs: Number(ms.toFixed(2)),
          limitMs: 1800,
          pass: ms < 1800,
          peakRssBytes: peakRssBytes(),
          counts: {
            cells: r.cells,
            summedCells: r.summedCells,
            totalFaces: r.totalFaces,
            outerFaces: r.outerFaces,
            cavityFaces: r.cavityFaces,
          },
        });
        return;
      }

      if (pathname.startsWith('/core/')) {
        await serveFile(res, CORE_DIR, pathname.slice('/core/'.length));
        return;
      }

      if (req.method === 'GET' || req.method === 'HEAD') {
        const rel = pathname === '/' ? 'index.html' : pathname;
        await serveFile(res, WEB_DIR, rel);
        return;
      }

      sendJson(res, 405, { ok: false, error: 'method not allowed' });
    } catch (err) {
      sendJson(res, 400, { ok: false, error: err.message });
    }
  };
}

export function startServer(port = Number(process.env.PORT ?? 8080), host = process.env.HOST ?? '127.0.0.1') {
  const server = http.createServer(createRequestHandler());
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(port, host, () => resolve(server));
  });
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) {
  const port = Number(process.env.PORT ?? 8080);
  const host = process.env.HOST ?? '127.0.0.1';
  startServer(port, host)
    .then((server) => {
      const addr = server.address();
      console.log(`表皮测量器已启动: http://${host}:${addr.port}/`);
      console.log('API: GET /api/samples · POST /api/measure · POST /api/section · GET /api/bench');
      console.log('缺陷证据: /api/defects/versions · /register · /cracks · /claim/registry · /claim/section · /tickets · /compare · /clear-caches');
    })
    .catch((err) => {
      console.error('启动失败:', err);
      process.exit(1);
    });
}
