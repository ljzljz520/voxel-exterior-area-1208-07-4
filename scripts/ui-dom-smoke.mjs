// 前端 DOM 交互冒烟（无需浏览器）：
// 用 jsdom 加载 web/index.html，在真实 DOM 中执行 web/app.js（仅把对 /core 的
// ESM 导入替换为同源核心模块），然后模拟点击/表单/轴切换/放大载入/倒序/复制/筛选，
// 断言渲染读数与 SVG 图元。jsdom 未安装时打印 SKIP 并以 0 退出。
//
// 可选环境变量 JSDOM_MODULE 指定 jsdom 入口；默认尝试裸模块与 /tmp/ui-dom 隔离安装。

import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

async function loadJSDOM() {
  const candidates = [
    process.env.JSDOM_MODULE,
    'jsdom',
    '/tmp/ui-dom/node_modules/jsdom/lib/api.js',
  ].filter(Boolean);
  let lastErr;
  for (const spec of candidates) {
    try {
      const mod = spec.startsWith('/') ? await import(pathToFileURL(spec).href) : await import(spec);
      return mod.JSDOM ?? mod.default?.JSDOM;
    } catch (e) {
      lastErr = e;
    }
  }
  console.log(`[ui-smoke] SKIP：未找到 jsdom（${lastErr?.message ?? 'unknown'}）`);
  process.exit(0);
}

const JSDOM = await loadJSDOM();
const core = await import(pathToFileURL(join(root, 'src/core/index.js')).href);
const html = readFileSync(join(root, 'web/index.html'), 'utf8');
const appSource = readFileSync(join(root, 'web/app.js'), 'utf8');

const virtualErrors = [];
const dom = new JSDOM(html, {
  url: 'http://127.0.0.1:8123/',
  runScripts: 'outside-only',
  pretendToBeVisual: true,
});
const { window } = dom;
window.__core = core;
window.addEventListener('error', (e) => virtualErrors.push(`window.error: ${e.message}`));
if (!window.CSS) window.CSS = { escape: (s) => String(s).replace(/(["\\])/g, '\\$1') };
window.Element.prototype.scrollIntoView = function scrollIntoView() {};
// jsdom 不提供 DOMPoint：补一个携带 x/y 并支持 matrixTransform 的最小实现，供圈选坐标变换使用。
if (!window.DOMPoint) {
  window.DOMPoint = class DOMPoint {
    constructor(x = 0, y = 0, z = 0, w = 1) { this.x = x; this.y = y; this.z = z; this.w = w; }
    matrixTransform(matrix) { return matrix.matrixTransform(this); }
  };
}
// jsdom 不实现 SVG 几何接口：补一个把屏幕像素按 viewBox 线性映射的测试桩，
// 使剖切面圈选（mousedown/mouseup -> DOMPoint 变换）能在无浏览器环境走到真实领取逻辑。
window.SVGElement.prototype.getScreenCTM = function getScreenCTM() {
  // jsdom 不做布局，getBoundingClientRect 全为 0：测试桩假定 300×300 的渲染盒，
  // 与真实浏览器等比映射，使圈选像素能换算回 viewBox 模型坐标。
  const box = { left: 0, top: 0, width: 300, height: 300 };
  const attr = this.getAttribute('viewBox') ?? '0 0 1 1';
  const [vx, vy, vw, vh] = attr.split(/\s+/).map(Number);
  const sx = vw / box.width;
  const sy = vh / box.height;
  return {
    inverse() {
      return {
        matrixTransform(pt) {
          return new window.DOMPoint(vx + pt.x * sx, vy + pt.y * sy);
        },
      };
    },
  };
};
try {
  Object.defineProperty(window.document, 'readyState', { value: 'complete', configurable: true });
} catch {
  // 某些 jsdom 版本不允许重定义，忽略
}

const transformed = appSource.replace(
  /import\s*\{[\s\S]*?\}\s*from\s*'\/core\/index\.js';/,
  'const { SAMPLES, measureSkin, sectionModel, sectionFaceRefs, pickSection, scaleBlocks, expectedAtScale, createDefectStore, sectionWindow } = window.__core;',
);
if (transformed === appSource) throw new Error('未能替换 app.js 的核心导入语句');

window.eval(transformed);
await new Promise((r) => setTimeout(r, 30));

const doc = window.document;
const $ = (id) => doc.getElementById(id);
const click = (el) => el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true }));
let failures = 0;
function check(name, fn) {
  try {
    fn();
    console.log(`  PASS  ${name}`);
  } catch (e) {
    failures += 1;
    console.error(`  FAIL  ${name}\n        ${e.message}`);
  }
}

console.log('[ui-smoke] 初始默认装配 shell-3（Z=1 中环层）');
check('六个小样卡片渲染', () => assert.equal(doc.querySelectorAll('#sampleList .sample-item').length, 6));
check('六个小样核对行全部通过', () => {
  const rows = doc.querySelectorAll('#sampleChecks .check-row');
  assert.equal(rows.length, 6);
  assert.equal(doc.querySelectorAll('#sampleChecks .check-row.pass').length, 6);
});
check('读数：总面 60 / 可触 54 / 腔壁 6', () => {
  assert.equal($('totalArea').textContent, '60');
  assert.equal($('outerArea').textContent, '54');
  assert.equal($('cavityArea').textContent, '6');
  assert.equal($('totalFaces').textContent, '60');
  assert.equal($('uniqueCells').textContent, '26');
});
check('SVG：12 条绿色外边 + 4 条琥珀腔边，无盖面圆点', () => {
  const svg = $('sectionSvg');
  assert.equal(svg.querySelectorAll('.seg-outer').length, 12);
  assert.equal(svg.querySelectorAll('.seg-cavity').length, 4);
  assert.equal(svg.querySelectorAll('.cap-dot').length, 0);
  assert.equal($('layerLabel').textContent, 'Z = 1');
});
check('面清单列出本层 16 个边面（12 外 + 4 腔）', () => {
  assert.equal(doc.querySelectorAll('#faceList button.face-row').length, 16);
  assert.equal($('layerFaceCount').textContent, '16/16');
});

console.log('[ui-smoke] 点选琥珀色腔边 → 面卡片读出面积与分类');
check('点击腔边 data-face-id=0,1,1:+X', () => {
  const hit = $('sectionSvg').querySelector('.seg-hit[data-face-id="0,1,1:+X"]');
  assert.ok(hit, '腔边命中元素存在');
  click(hit);
  const card = $('faceCard');
  assert.ok(!card.classList.contains('hidden'), '面卡片显示');
  assert.ok(card.classList.contains('kind-cavity'), '卡片标记为封闭孔壁');
  assert.match(card.textContent, /封闭孔壁/);
  assert.match(card.textContent, /1 单位²/);
  assert.ok($('faceList').querySelector('button.face-row.is-selected') !== null);
});
check('关闭面卡片', () => {
  click($('fcClose'));
  assert.ok($('faceCard').classList.contains('hidden'));
});

console.log('[ui-smoke] 切换剖切轴 X（验证索引 0 轴不再被误判）');
check('点击 X 轴后层标签与腔边正确', () => {
  click(doc.querySelector('.axis-picker button[data-axis="x"]'));
  assert.match($('layerLabel').textContent, /^X = /);
  assert.equal($('sectionSvg').querySelectorAll('.seg-cavity').length, 4);
  assert.equal($('sectionSvg').querySelectorAll('.seg-outer').length, 12);
});
check('切回 Z 轴并选择层 0（底板，含 9 个 -Z 盖面）', () => {
  click(doc.querySelector('.axis-picker button[data-axis="z"]'));
  const slider = $('layerSlider');
  slider.value = '0';
  slider.dispatchEvent(new window.Event('input', { bubbles: true }));
  assert.equal($('layerLabel').textContent, 'Z = 0');
  assert.equal($('sectionSvg').querySelectorAll('.cap-dot').length, 10);
  const centerCavityCap = $('sectionSvg').querySelector('.cap-dot[data-face-id="1,1,0:+Z"]');
  assert.ok(centerCavityCap?.classList.contains('kind-cavity'), '底板中心 +Z 盖面是封闭腔壁');
  const minusZ = $('sectionSvg').querySelector('.cap-dot[data-face-id="0,0,0:-Z"]');
  assert.ok(minusZ, '底板左下角 -Z 盖面存在');
  click(minusZ);
  assert.ok($('faceCard').classList.contains('kind-outer'));
  assert.match($('faceCard').textContent, /-Z/);
});

console.log('[ui-smoke] ×2 放大载入 shell-3，再倒序、复制、筛选');
check('选择 ×2 并载入 shell-3：读数 总240/外216/腔24', () => {
  click(doc.querySelector('.scale-picker button[data-scale="2"]'));
  click(doc.querySelector('#sampleList button[data-action="load"][data-id="shell-3"]'));
  assert.equal($('totalArea').textContent, '240');
  assert.equal($('outerArea').textContent, '216');
  assert.equal($('cavityArea').textContent, '24');
  assert.equal($('uniqueCells').textContent, '208');
});
check('倒序排列后读数不变', () => {
  click($('reverseBtn'));
  assert.equal($('outerArea').textContent, '216');
  assert.equal($('cavityArea').textContent, '24');
});
check('复制第一块试块后块数 +1 且读数不变', () => {
  const before = $('blockCount').textContent;
  const dupBtn = doc.querySelector('#blockList .block-row:first-child button[data-act="dup"]');
  click(dupBtn);
  assert.equal($('blockCount').textContent, String(Number(before) + 1));
  assert.equal($('outerArea').textContent, '216');
  assert.equal($('cavityArea').textContent, '24');
});
check('面筛选=封闭孔壁：当前中层放大环显示 8 条腔边', () => {
  const filter = $('faceFilter');
  filter.value = 'cavity';
  filter.dispatchEvent(new window.Event('change', { bubbles: true }));
  const rows = doc.querySelectorAll('#faceList button.face-row');
  assert.equal(rows.length, 8);
  assert.ok([...rows].every((r) => r.classList.contains('kind-cavity')));
  assert.match($('layerFaceCount').textContent, /^8\//);
});
check('增添自定义试块表单校验与添加', () => {
  const form = $('addBlockForm');
  form.querySelector('[name="x"]').value = '10';
  form.querySelector('[name="y"]').value = '10';
  form.querySelector('[name="z"]').value = '10';
  form.querySelector('[name="sx"]').value = '1';
  form.querySelector('[name="sy"]').value = '1';
  form.querySelector('[name="sz"]').value = '1';
  form.dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  assert.equal(doc.querySelectorAll('#blockList .block-row').length, 8); // shell3×2 六块 + 复制 1 + 新增 1
});

console.log('[ui-smoke] 追加另一个小样（tunnel-3）到现有序列，结果可计算且无异常');
check('追加 tunnel-3 后读数为并集结果且面清单可渲染', () => {
  click(doc.querySelector('#sampleList button[data-action="append"][data-id="tunnel-3"]'));
  assert.ok(Number($('totalFaces').textContent) > 0);
  assert.ok(doc.querySelectorAll('#sectionSvg .seg-vis, #sectionSvg .cap-dot').length > 0);
  assert.equal(virtualErrors.length, 0, `页面错误: ${virtualErrors.join('; ')}`);
});

console.log('[ui-smoke] 缺陷证据：冻结版次 → 登记裂口 → 两个入口领取 → 清退缓存');
check('缺陷卡片与空登记表渲染', () => {
  assert.ok($('crackRegistry') !== null);
  assert.match($('crackRegistry').textContent, /尚未登记裂口/);
  assert.equal($('defectCountTag').textContent, '0 登记 / 0 签单');
});
check('把当前拼装冻结为版次 v1', () => {
  $('defectVersionId').value = 'v1';
  click($('defectVersionBtn'));
  assert.equal(doc.querySelectorAll('#defectVersionList .version-chip').length, 1);
  assert.match($('defectStatus').textContent, /已冻结版次 v1/);
});
check('登记当前视图窗口为裂口（shell-3 剖面存在真实裂面）', () => {
  click($('defectRegisterBtn'));
  const items = doc.querySelectorAll('#crackRegistry .crack-item');
  assert.equal(items.length, 1);
  const faceCount = Number(items[0].querySelector('.face-tag').textContent.match(/\d+/)[0]);
  const seamCount = Number(items[0].querySelector('.seam-tag').textContent.match(/\d+/)[0]);
  assert.ok(faceCount > 0, '至少一个真实裂面');
  assert.ok(seamCount > 0, '内部拼缝作为参照单独列出');
  assert.match($('defectStatus').textContent, /已登记/);
});
check('从登记表直接领取，生成签单且零拼缝泄漏', () => {
  const crackId = doc.querySelector('#crackRegistry .crack-item').dataset.crackId;
  click(doc.querySelector(`button[data-claim-registry="${crackId}"]`));
  const tickets = doc.querySelectorAll('#ticketRegistry .ticket-item');
  assert.equal(tickets.length, 1);
  assert.match(tickets[0].textContent, /登记表入口/);
  assert.match(tickets[0].textContent, /零拼缝泄漏/);
  assert.match($('defectCountTag').textContent, /1 登记 \/ 1 签单/);
});
check('进入切面圈选模式并通过 mouseup 领取第二张签单', () => {
  const crackId = doc.querySelector('#crackRegistry .crack-item').dataset.crackId;
  click(doc.querySelector(`button[data-claim-section="${crackId}"]`));
  assert.match($('defectStatus').textContent, /圈选模式/);
  const svg = $('sectionSvg');
  // 渲染盒按 300×300 等比映射 viewBox（约 [-0.9,6.9]）；90..210px 落在模型中央实体区，
  // 保证圈选窗口框住真实裂面而不是空白边环。
  const mk = (x, y) => new window.MouseEvent('mouseup', { bubbles: true, cancelable: true, clientX: x, clientY: y });
  svg.dispatchEvent(new window.MouseEvent('mousedown', { bubbles: true, cancelable: true, clientX: 90, clientY: 90 }));
  svg.dispatchEvent(mk(210, 210));
  const tickets = doc.querySelectorAll('#ticketRegistry .ticket-item');
  assert.equal(tickets.length, 2);
  assert.match(tickets[1].textContent, /切面圈选入口/);
  assert.match(tickets[1].textContent, /零拼缝泄漏/);
});
check('清退缓存后状态提示紧凑驻留可复算', () => {
  click($('defectClearCacheBtn'));
  assert.match($('defectStatus').textContent, /已清退提取缓存/);
  assert.equal(doc.querySelectorAll('#ticketRegistry .ticket-item').length, 2, '签单不丢');
});
check('缺陷流程无页面错误', () => {
  assert.equal(virtualErrors.length, 0, `页面错误: ${virtualErrors.join('; ')}`);
});

if (failures > 0) {
  console.error(`\n[ui-smoke] ${failures} 项失败`);
  process.exit(1);
}
console.log('\n[ui-smoke] 全部 DOM 交互冒烟通过。');
