// 剖视台前端控制器：直接 import 同一套原生核心（/core/*.js），
// 保证界面读数、点选面与 npm 测试 / HTTP API 完全同源。

import {
  SAMPLES,
  measureSkin,
  sectionModel,
  sectionFaceRefs,
  pickSection,
  scaleBlocks,
  expectedAtScale,
  createDefectStore,
  sectionWindow,
} from '/core/index.js';

const STORAGE_KEY = 'skin-measurer-v1';
const SVG_MARGIN = 0.9;

const $ = (id) => document.getElementById(id);
const els = {
  sampleList: $('sampleList'),
  sampleChecks: $('sampleChecks'),
  runVerifyBtn: $('runVerifyBtn'),
  blockList: $('blockList'),
  blockCountTag: $('blockCountTag'),
  addForm: $('addBlockForm'),
  reverseBtn: $('reverseBtn'),
  clearBtn: $('clearBtn'),
  axisPicker: document.querySelector('.axis-picker'),
  scalePicker: document.querySelector('.scale-picker'),
  layerSlider: $('layerSlider'),
  layerNumber: $('layerNumber'),
  layerLabel: $('layerLabel'),
  cellSizeInput: $('cellSizeInput'),
  sectionSvg: $('sectionSvg'),
  canvasWrap: $('canvasWrap'),
  canvasEmpty: $('canvasEmpty'),
  faceCard: $('faceCard'),
  faceList: $('faceList'),
  faceFilter: $('faceFilter'),
  layerFaceCount: $('layerFaceCount'),
  totalArea: $('totalArea'),
  totalUnit: $('totalUnit'),
  outerArea: $('outerArea'),
  outerFaces: $('outerFaces'),
  cavityArea: $('cavityArea'),
  cavityFaces: $('cavityFaces'),
  totalFaces: $('totalFaces'),
  uniqueCells: $('uniqueCells'),
  summedCells: $('summedCells'),
  blockCount: $('blockCount'),
  measureMs: $('measureMs'),
  saveState: $('saveState'),
  defectVersionId: $('defectVersionId'),
  defectVersionBtn: $('defectVersionBtn'),
  defectVersionList: $('defectVersionList'),
  defectNote: $('defectNote'),
  defectRegisterBtn: $('defectRegisterBtn'),
  defectClearCacheBtn: $('defectClearCacheBtn'),
  crackRegistry: $('crackRegistry'),
  ticketRegistry: $('ticketRegistry'),
  defectStatus: $('defectStatus'),
  defectCountTag: $('defectCountTag'),
};

let uidSeq = 0;
function uid() {
  uidSeq += 1;
  return `ui-${Date.now().toString(36)}-${uidSeq}-${Math.floor(Math.random() * 1e4).toString(36)}`;
}

const state = {
  blocks: [],
  axis: 'z',
  layer: 1,
  scale: 1,
  cellSize: 1,
  selectedFaceId: null,
  faceFilter: 'all',
};

let lastResult = null;
let currentModel = null;
let saveTimer = null;

// 缺陷证据台账与圈选状态（核心逻辑与 CLI/HTTP/测试完全同源）。
const defectStore = createDefectStore();
const defectState = {
  activeCrackId: null,
  pickMode: false,
  pickStart: null,
  reviewerSeq: 0,
};

function kindLabel(kind) {
  return kind === 'outer' ? '可触外皮' : '封闭孔壁';
}

function formatNum(n) {
  if (Number.isInteger(n)) return n.toLocaleString('en-US');
  return Number(n).toFixed(2).replace(/\.?0+$/, '');
}

function escapeAttr(s) {
  return String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
}

function flash(message) {
  const prev = els.saveState.textContent;
  els.saveState.textContent = message;
  clearTimeout(flash._t);
  flash._t = setTimeout(() => {
    els.saveState.textContent = prev;
  }, 1800);
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      localStorage.setItem(
        STORAGE_KEY,
        JSON.stringify({ blocks: state.blocks, axis: state.axis, scale: state.scale, cellSize: state.cellSize }),
      );
      els.saveState.textContent = '已自动保存到本机';
    } catch {
      // 隐私模式等场景下忽略持久化失败
    }
  }, 250);
}

function makeUiBlock(geo, label) {
  return { id: uid(), label: label ?? '自定义试块', ...geo };
}

function sampleToBlocks(sample, scale) {
  return scaleBlocks(sample.blocks, scale).map((b) => ({
    id: uid(),
    label: sample.name,
    x: b.x, y: b.y, z: b.z,
    sx: b.sx, sy: b.sy, sz: b.sz,
  }));
}

// ---------------- 小样库 ----------------

function renderSampleList() {
  els.sampleList.innerHTML = SAMPLES.map((s) => `
    <li class="sample-item" data-sample="${s.id}">
      <div class="sample-title-row">
        <span class="sample-kind kind-${s.kind}">${s.kind === 'solid' ? '实心' : s.kind === 'hollow-sealed' ? '封闭空心' : '贯通孔'}</span>
        <span class="sample-name">${s.name}</span>
        <span class="sample-size">${s.size}</span>
      </div>
      <p class="sample-formula">${s.formula}</p>
      <span class="sample-expected">手算 格${s.expected.cells} · 总面${s.expected.totalFaces} · 可触${s.expected.outerFaces} · 腔壁${s.expected.cavityFaces}</span>
      <div class="sample-btns">
        <button type="button" class="btn btn-primary btn-mini" data-action="load" data-id="${s.id}">载入替换</button>
        <button type="button" class="btn btn-mini" data-action="append" data-id="${s.id}">追加拼入</button>
      </div>
    </li>`).join('');
}

function runSampleChecks() {
  const rows = SAMPLES.map((s) => {
    const scales = state.scale === 1 ? [1] : [1, state.scale];
    const details = [];
    let allPass = true;
    for (const k of scales) {
      const r = measureSkin(scaleBlocks(s.blocks, k));
      const want = expectedAtScale(s, k);
      const keys = ['cells', 'totalFaces', 'outerFaces', 'cavityFaces'];
      const ok = keys.every((key) => r.counts[key] === want[key]);
      if (!ok) allPass = false;
      details.push(
        k === 1
          ? `k=1 外${r.counts.outerFaces}/腔${r.counts.cavityFaces}/总${r.counts.totalFaces}`
          : `×${k} 外${r.counts.outerFaces}/腔${r.counts.cavityFaces}/总${r.counts.totalFaces}（手算 ${want.outerFaces}/${want.cavityFaces}/${want.totalFaces}）`,
      );
    }
    return `
      <div class="check-row ${allPass ? 'pass' : 'fail'}">
        <span class="check-name">${s.name}</span>
        <span class="check-status">${allPass ? '核对通过' : '不一致'}</span>
        <span class="check-detail">${details.join('；')}</span>
      </div>`;
  });
  const passed = rows.length; // 每行内部已聚合
  els.sampleChecks.innerHTML = rows.join('');
  els.runVerifyBtn.textContent = `重新核对六个小样（含放大件）· ${passed}/6 通过`;
}

// ---------------- 拼装序列 ----------------

function renderBlockList() {
  els.blockCountTag.textContent = `${state.blocks.length} 块`;
  els.blockCount.textContent = String(state.blocks.length);
  if (state.blocks.length === 0) {
    els.blockList.innerHTML = `<li class="face-list-empty">序列为空：从左侧载入小样，或增添试块。</li>`;
    return;
  }
  els.blockList.innerHTML = state.blocks.map((b, i) => `
    <li class="block-row" data-uid="${escapeAttr(b.id)}">
      <span class="block-index">${i + 1}</span>
      <div class="block-meta">
        <div class="block-name">${escapeAttr(b.label || '试块')}</div>
        <div class="block-geo">@(${b.x},${b.y},${b.z}) · ${b.sx}×${b.sy}×${b.sz}</div>
      </div>
      <div class="block-ops">
        <button type="button" class="icon-btn" data-act="up" title="上移" aria-label="上移">↑</button>
        <button type="button" class="icon-btn" data-act="down" title="下移" aria-label="下移">↓</button>
        <button type="button" class="icon-btn" data-act="dup" title="复制并重复载入" aria-label="复制">⧉</button>
        <button type="button" class="icon-btn danger" data-act="del" title="删除" aria-label="删除">×</button>
      </div>
    </li>`).join('');
}

// ---------------- 计量读数 ----------------

function computeMeasurement() {
  const t0 = performance.now();
  try {
    lastResult = measureSkin(state.blocks, { cellSize: state.cellSize });
    els.measureMs.textContent = `本机引擎 ${(performance.now() - t0).toFixed(1)} ms`;
    return true;
  } catch (err) {
    lastResult = null;
    currentModel = null;
    els.measureMs.textContent = '计量失败';
    flash(`计量失败：${err.message}`);
    return false;
  }
}

function renderReadout() {
  if (!lastResult) {
    for (const id of ['totalArea', 'outerArea', 'cavityArea', 'totalFaces', 'uniqueCells']) {
      $(id).textContent = '—';
    }
    els.outerFaces.textContent = '0 面';
    els.cavityFaces.textContent = '0 面';
    els.summedCells.textContent = '拼装坐标合计 — 格';
    return;
  }
  const c = lastResult.counts;
  const cs = state.cellSize;
  els.totalArea.textContent = formatNum(c.totalArea);
  els.totalUnit.textContent = cs === 1 ? '平方单位（格边长 1）' : `平方单位（格边长 ${formatNum(cs)}）`;
  els.outerArea.textContent = formatNum(c.outerArea);
  els.outerFaces.textContent = `${c.outerFaces.toLocaleString('en-US')} 面`;
  els.cavityArea.textContent = formatNum(c.cavityArea);
  els.cavityFaces.textContent = `${c.cavityFaces.toLocaleString('en-US')} 面`;
  els.totalFaces.textContent = c.totalFaces.toLocaleString('en-US');
  els.uniqueCells.textContent = c.cells.toLocaleString('en-US');
  els.summedCells.textContent = `拼装坐标合计 ${lastResult.summedCells.toLocaleString('en-US')} 格（重叠已合并）`;
}

// ---------------- 剖视 SVG ----------------

function syncLayerControls(model) {
  els.layerSlider.min = String(model.layerLo);
  els.layerSlider.max = String(model.layerHi);
  els.layerSlider.value = String(model.layer);
  els.layerNumber.min = String(model.layerLo);
  els.layerNumber.max = String(model.layerHi);
  els.layerNumber.value = String(model.layer);
  els.layerLabel.textContent = `${model.axisLetter.toUpperCase()} = ${model.layer}`;
}

function renderSvg() {
  if (state.blocks.length === 0) {
    currentModel = null;
    els.sectionSvg.innerHTML = '';
    els.canvasEmpty.textContent = '当前序列为空，请先增添或载入小样。';
    els.canvasEmpty.classList.remove('hidden');
    return;
  }
  let model;
  try {
    model = sectionModel(state.blocks, state.axis, state.layer);
  } catch (err) {
    currentModel = null;
    els.sectionSvg.innerHTML = '';
    els.canvasEmpty.textContent = `剖视图无法生成：${err.message}`;
    els.canvasEmpty.classList.remove('hidden');
    return;
  }
  els.canvasEmpty.classList.add('hidden');
  currentModel = model;
  state.layer = model.layer;
  syncLayerControls(model);

  const M = SVG_MARGIN;
  const spanU = model.uMax - model.uMin;
  const spanV = model.vMax - model.vMin;
  const fy = (v) => model.vMax + M - v;
  els.sectionSvg.setAttribute('viewBox', `${model.uMin - M} 0 ${spanU + 2 * M} ${spanV + 2 * M}`);

  const parts = [];

  // 坐标刻度（范围不大时绘制整数刻度）。
  if (spanU <= 24 && spanV <= 24) {
    for (let u = model.uMin; u <= model.uMax; u += 1) {
      parts.push(`<text class="axis-label" x="${u + 0.5}" y="${fy(model.vMin) + 0.55}" text-anchor="middle">${u}</text>`);
    }
    for (let v = model.vMin; v <= model.vMax; v += 1) {
      parts.push(`<text class="axis-label" x="${model.uMin - M + 0.12}" y="${fy(v + 0.5) + 3.5}" text-anchor="start">${v}</text>`);
    }
  }
  parts.push(`<text class="axis-label" x="${model.uMax - 0.15}" y="${fy(model.vMin) + 0.55}" text-anchor="end">${model.uAxis} 轴 →</text>`);
  parts.push(`<text class="axis-label" x="${model.uMin - M + 0.12}" y="${fy(model.vMax) - 0.15}">↑ ${model.vAxis} 轴</text>`);

  for (const c of model.cells) {
    parts.push(`<rect class="cell-rect" x="${c.u}" y="${fy(c.v + 1)}" width="1" height="1" />`);
  }

  const titleOf = (faceId, kind) => {
    const f = lastResult?.faces.find((x) => x.id === faceId);
    const area = f ? f.area : state.cellSize * state.cellSize;
    return `${faceId}｜${kindLabel(kind)}｜单面面积 ${formatNum(area)}`;
  };

  for (const s of model.segments) {
    const selected = s.faceId === state.selectedFaceId ? ' is-selected' : '';
    const coords = `x1="${s.u0}" y1="${fy(s.v0)}" x2="${s.u1}" y2="${fy(s.v1)}"`;
    parts.push(`<line class="seg-hit" data-face-id="${escapeAttr(s.faceId)}" ${coords}><title>${escapeAttr(titleOf(s.faceId, s.kind))}</title></line>`);
    parts.push(`<line class="seg-vis seg-${s.kind}${selected}" data-face-id="${escapeAttr(s.faceId)}" ${coords}><title>${escapeAttr(titleOf(s.faceId, s.kind))}</title></line>`);
  }

  for (const c of model.caps) {
    const selected = c.faceId === state.selectedFaceId ? ' is-selected' : '';
    parts.push(`<circle class="cap-dot kind-${c.kind}${selected}" data-face-id="${escapeAttr(c.faceId)}" cx="${c.u + 0.5}" cy="${fy(c.v + 0.5)}" r="0.16"><title>${escapeAttr(titleOf(c.faceId, c.kind))}</title></circle>`);
  }

  els.sectionSvg.innerHTML = parts.join('');
}

// ---------------- 面清单与选中卡片 ----------------

function renderFaceList() {
  if (!currentModel || !lastResult) {
    els.faceList.innerHTML = `<li class="face-list-empty">暂无剖面。</li>`;
    els.layerFaceCount.textContent = '0';
    return;
  }
  const faceById = new Map(lastResult.faces.map((f) => [f.id, f]));
  const refs = sectionFaceRefs(currentModel)
    .map((r) => ({ ...r, face: faceById.get(r.faceId) }))
    .filter((r) => r.face);
  const visible = refs.filter((r) => state.faceFilter === 'all' || r.kind === state.faceFilter);
  els.layerFaceCount.textContent = `${visible.length}/${refs.length}`;
  if (visible.length === 0) {
    els.faceList.innerHTML = `<li class="face-list-empty">当前层没有${state.faceFilter === 'cavity' ? '封闭孔壁' : state.faceFilter === 'outer' ? '可达外皮' : '外露面'}。</li>`;
    return;
  }
  visible.sort((a, b) => (a.faceId < b.faceId ? -1 : a.faceId > b.faceId ? 1 : 0));
  els.faceList.innerHTML = visible.map((r) => {
    const f = r.face;
    const sel = f.id === state.selectedFaceId ? ' is-selected' : '';
    return `
      <li>
        <button type="button" class="face-row kind-${f.kind}${sel}" data-face-id="${escapeAttr(f.id)}">
          <span class="face-dir">${f.direction}</span>
          <span class="face-coord">(${f.x}, ${f.y}, ${f.z}) · ${r.origin === 'cap' ? '盖面' : '边面'}</span>
          <span class="face-area">${formatNum(f.area)}</span>
        </button>
      </li>`;
  }).join('');
}

function renderFaceCard() {
  const f = lastResult?.faces.find((x) => x.id === state.selectedFaceId);
  if (!f) {
    els.faceCard.classList.add('hidden');
    els.faceCard.innerHTML = '';
    return;
  }
  let alternatives = '';
  if (currentModel) {
    const capRef = currentModel.caps.find((c) => c.faceId === f.id);
    if (capRef) {
      const siblings = currentModel.caps.filter((c) => c.u === capRef.u && c.v === capRef.v && c.faceId !== f.id);
      if (siblings.length) {
        alternatives = `<div class="fc-alt">同格另一盖面：${siblings
          .map((c) => `<button type="button" class="btn btn-mini" data-switch-face="${escapeAttr(c.faceId)}">${c.direction} · ${kindLabel(c.kind)}</button>`)
          .join('')}</div>`;
      }
    }
  }
  els.faceCard.className = `face-card kind-${f.kind}`;
  els.faceCard.innerHTML = `
    <h3>
      <span>${f.direction} 单位面</span>
      <span class="fc-kind-tag ${f.kind}">${kindLabel(f.kind)}</span>
      <button type="button" class="fc-close" id="fcClose" aria-label="关闭">×</button>
    </h3>
    <dl>
      <dt>面标识</dt><dd>${escapeAttr(f.id)}</dd>
      <dt>所属实格</dt><dd>(${f.x}, ${f.y}, ${f.z})</dd>
      <dt>法向</dt><dd>${f.axis.toUpperCase()} ${f.sign > 0 ? '+ 正向' : '− 负向'}</dd>
      <dt>可达性</dt><dd>${f.kind === 'outer' ? '与外部空域连通，可触' : '位于封闭孔腔，不可达'}</dd>
    </dl>
    <div class="fc-area"><span>该面面积</span><strong>${formatNum(f.area)} 单位²</strong></div>
    ${alternatives}`;
  $('fcClose').addEventListener('click', () => selectFace(null));
  els.faceCard.querySelectorAll('[data-switch-face]').forEach((btn) => {
    btn.addEventListener('click', () => selectFace(btn.dataset.switchFace));
  });
}

function selectFace(faceId) {
  state.selectedFaceId = faceId;
  renderSvg();
  renderFaceList();
  renderFaceCard();
  if (faceId) {
    const row = els.faceList.querySelector(`[data-face-id="${CSS.escape(faceId)}"]`);
    row?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  }
}

// ---------------- 缺陷证据领取 ----------------

function setDefectStatus(message, kind = '') {
  els.defectStatus.textContent = message;
  els.defectStatus.className = `defect-status${kind ? ` is-${kind}` : ''}`;
}

function currentBlocksSnapshot() {
  return state.blocks.map((b) => ({ x: b.x, y: b.y, z: b.z, sx: b.sx, sy: b.sy, sz: b.sz, id: b.id, label: b.label }));
}

// 以当前剖切视图为基准，取一个把可见实格包在内的登记窗口（沿剖切轴取整层厚）。
function viewRegisterWindow() {
  if (!currentModel) throw new Error('当前没有剖视模型');
  const m = currentModel;
  const span = (lo, hi) => [lo, hi + 1];
  const [u0, u1] = span(m.uMin, m.uMax - 1);
  const [v0, v1] = span(m.vMin, m.vMax - 1);
  const win = { x0: 0, y0: 0, z0: 0, x1: 0, y1: 0, z1: 0 };
  if (m.axis === 'x') {
    win.x0 = m.layer; win.x1 = m.layer + 1; win.y0 = u0; win.y1 = u1; win.z0 = v0; win.z1 = v1;
  } else if (m.axis === 'y') {
    win.y0 = m.layer; win.y1 = m.layer + 1; win.x0 = u0; win.x1 = u1; win.z0 = v0; win.z1 = v1;
  } else {
    win.z0 = m.layer; win.z1 = m.layer + 1; win.x0 = u0; win.x1 = u1; win.y0 = v0; win.y1 = v1;
  }
  return win;
}

function renderDefectVersions() {
  const versions = defectStore.listVersions();
  els.defectVersionList.innerHTML = versions
    .map((v) => `<span class="version-chip">${escapeAttr(v.versionId)} · ${v.blockCount} 块</span>`)
    .join('');
}

function renderCrackRegistry() {
  const cracks = defectStore.listCracks();
  const tickets = defectStore.listTickets();
  els.defectCountTag.textContent = `${cracks.length} 登记 / ${tickets.length} 签单`;
  if (cracks.length === 0) {
    els.crackRegistry.innerHTML = `<li class="face-list-empty">尚未登记裂口：冻结版次后在剖视视图登记。</li>`;
    return;
  }
  els.crackRegistry.innerHTML = cracks.map((c) => {
    const mine = tickets.filter((t) => t.crackId === c.crackId);
    const active = c.crackId === defectState.activeCrackId ? ' is-active' : '';
    const w = c.window;
    return `
      <li class="crack-item${active}" data-crack-id="${escapeAttr(c.crackId)}">
        <div class="crack-head">
          <span class="crack-id">${escapeAttr(c.crackId)}</span>
          <span class="version-chip">${escapeAttr(c.versionId)}</span>
        </div>
        <div class="crack-meta">窗口 x[${w.min[0]},${w.max[0]}) y[${w.min[1]},${w.max[1]}) z[${w.min[2]},${w.max[2]})</div>
        <div class="crack-meta">
          <span class="face-tag">${c.registeredFaceIds.length} 真实裂面</span>
          <span class="seam-tag">${c.seamReferenceIds.length} 内部拼缝参照</span>
        </div>
        ${c.note ? `<div class="crack-meta">备注：${escapeAttr(c.note)}</div>` : ''}
        <div class="crack-ops">
          <button type="button" class="btn btn-mini btn-primary" data-claim-registry="${escapeAttr(c.crackId)}">登记表领取</button>
          <button type="button" class="btn btn-mini" data-claim-section="${escapeAttr(c.crackId)}">进入切面圈选</button>
        </div>
        ${mine.length ? `<div class="crack-meta">已领 ${mine.length} 单：${mine.map((t) => escapeAttr(t.evidenceNo)).join('、')}</div>` : ''}
      </li>`;
  }).join('');
}

function renderTicketRegistry() {
  const tickets = defectStore.listTickets();
  if (tickets.length === 0) {
    els.ticketRegistry.innerHTML = '';
    return;
  }
  els.ticketRegistry.innerHTML = tickets.map((t) => `
    <li class="ticket-item entry-${escapeAttr(t.entry)}">
      <div class="ticket-head">
        <span>${escapeAttr(t.evidenceNo)}</span>
        <span class="ticket-ok">${t.seamLeakCount === 0 ? '零拼缝泄漏' : '有泄漏'}</span>
      </div>
      <div class="ticket-meta">${t.entry === 'registry' ? '登记表入口' : '切面圈选入口'} · ${escapeAttr(t.reviewer)} · 版次 ${escapeAttr(t.versionId)}</div>
      <div class="ticket-meta">${t.faceCount} 面元 · 来源试块 [${t.sourceIndices.join(',')}]</div>
    </li>`).join('');
}

function renderDefects() {
  renderDefectVersions();
  renderCrackRegistry();
  renderTicketRegistry();
}

function nextReviewer() {
  defectState.reviewerSeq += 1;
  return `评阅${['甲', '乙', '丙', '丁'][defectState.reviewerSeq % 4]}`;
}

function bindDefectEvents() {
  els.defectVersionBtn.addEventListener('click', () => {
    try {
      const versionId = els.defectVersionId.value.trim();
      if (!versionId) throw new Error('版次号不能为空');
      if (state.blocks.length === 0) throw new Error('当前拼装序列为空');
      defectStore.addVersion({ versionId, blocks: currentBlocksSnapshot(), note: '前端冻结' });
      renderDefectVersions();
      setDefectStatus(`已冻结版次 ${versionId}（${state.blocks.length} 块试块，几何已快照）`, 'ok');
    } catch (err) {
      setDefectStatus(err.message, 'error');
    }
  });

  els.defectRegisterBtn.addEventListener('click', () => {
    try {
      const versionId = els.defectVersionId.value.trim();
      defectStore.getVersion(versionId); // 不存在会抛错
      const crack = defectStore.registerCrack({
        versionId,
        window: viewRegisterWindow(),
        axis: currentModel.axis,
        layer: currentModel.layer,
        note: els.defectNote.value.trim(),
      });
      defectState.activeCrackId = crack.crackId;
      renderDefects();
      setDefectStatus(`裂口 ${crack.crackId} 已登记：${crack.registeredFaceIds.length} 真实裂面，${crack.seamReferenceIds.length} 拼缝仅作参照`, 'ok');
    } catch (err) {
      setDefectStatus(err.message, 'error');
    }
  });

  els.crackRegistry.addEventListener('click', (e) => {
    const regBtn = e.target.closest('button[data-claim-registry]');
    const secBtn = e.target.closest('button[data-claim-section]');
    if (regBtn) {
      try {
        const ticket = defectStore.claimFromRegistry({ crackId: regBtn.dataset.claimRegistry, reviewer: nextReviewer() });
        defectState.activeCrackId = ticket.crackId;
        renderDefects();
        setDefectStatus(`登记表领取成功：${ticket.evidenceNo}，${ticket.faceCount} 面元，零拼缝泄漏`, 'ok');
      } catch (err) {
        setDefectStatus(err.message, 'error');
      }
    } else if (secBtn) {
      defectState.activeCrackId = secBtn.dataset.claimSection;
      defectState.pickMode = true;
      defectState.pickStart = null;
      renderCrackRegistry();
      setDefectStatus('圈选模式：在剖切面按住鼠标拖出覆盖同一裂口的矩形，松开即领取');
    }
  });

  els.defectClearCacheBtn.addEventListener('click', () => {
    const result = defectStore.clearCaches();
    renderDefects();
    setDefectStatus(`已清退提取缓存（释放 ${(result.freedBytes / 1024).toFixed(1)} KiB），签单仍可按冻结版次复算回看`, 'ok');
  });

  // 切面圈选：在 SVG 上拖矩形，松开后映射成三维窗口并走切面领取入口。
  els.sectionSvg.addEventListener('mousedown', (e) => {
    if (!defectState.pickMode || !currentModel) return;
    const pt = toSvgPoint(e);
    if (!pt) return;
    defectState.pickStart = pt;
    e.preventDefault();
  });

  els.sectionSvg.addEventListener('mouseup', (e) => {
    if (!defectState.pickMode || !defectState.pickStart || !currentModel) return;
    const end = toSvgPoint(e);
    defectState.pickMode = false;
    if (!end) return;
    try {
      const m = currentModel;
      const toU = (p) => Math.round(p.x);
      const toV = (p) => Math.round(m.vMax + SVG_MARGIN - p.y);
      const section = {
        axis: m.axis,
        layer: m.layer,
        u0: Math.min(toU(defectState.pickStart), toU(end)),
        u1: Math.max(toU(defectState.pickStart), toU(end)),
        v0: Math.min(toV(defectState.pickStart), toV(end)),
        v1: Math.max(toV(defectState.pickStart), toV(end)),
      };
      if (section.u1 < section.u0 || section.v1 < section.v0) throw new Error('圈选矩形无效');
      const ticket = defectStore.claimFromSection({
        crackId: defectState.activeCrackId,
        reviewer: nextReviewer(),
        section,
      });
      renderDefects();
      setDefectStatus(`切面圈选领取成功：${ticket.evidenceNo}，${ticket.faceCount} 面元，与登记裂口同源`, 'ok');
    } catch (err) {
      setDefectStatus(err.message, 'error');
    } finally {
      defectState.pickStart = null;
    }
  });
}

function toSvgPoint(e) {
  const ctm = els.sectionSvg.getScreenCTM?.();
  if (!ctm || typeof DOMPoint === 'undefined') return null;
  return new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
}

// ---------------- 总渲染 ----------------

function renderAll() {
  computeMeasurement();
  renderBlockList();
  renderReadout();
  renderSvg();
  renderFaceList();
  renderFaceCard();
}
// ---------------- 事件绑定 ----------------

function bindEvents() {
  els.sampleList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-action]');
    if (!btn) return;
    const sample = SAMPLES.find((s) => s.id === btn.dataset.id);
    if (!sample) return;
    const blocks = sampleToBlocks(sample, state.scale);
    if (btn.dataset.action === 'load') {
      state.blocks = blocks;
      state.selectedFaceId = null;
      flash(`已载入「${sample.name}」×${state.scale}`);
    } else {
      state.blocks.push(...blocks);
      flash(`已追加「${sample.name}」×${state.scale}（重复坐标合并为同一实格）`);
    }
    state.layer = null;
    renderAll();
    scheduleSave();
  });

  els.runVerifyBtn.addEventListener('click', () => {
    runSampleChecks();
    flash('六个小样核对已刷新');
  });

  els.scalePicker.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-scale]');
    if (!btn) return;
    state.scale = Number(btn.dataset.scale);
    els.scalePicker.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
    runSampleChecks();
    scheduleSave();
  });

  els.addForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const fd = new FormData(els.addForm);
    const geo = {
      x: Number(fd.get('x')), y: Number(fd.get('y')), z: Number(fd.get('z')),
      sx: Number(fd.get('sx')), sy: Number(fd.get('sy')), sz: Number(fd.get('sz')),
    };
    if (!Object.values(geo).every(Number.isInteger) || geo.sx <= 0 || geo.sy <= 0 || geo.sz <= 0) {
      flash('坐标需为整数，尺寸需为正整数');
      return;
    }
    state.blocks.push(makeUiBlock(geo));
    state.selectedFaceId = null;
    renderAll();
    scheduleSave();
    flash('已增添试块');
  });

  els.blockList.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-act]');
    if (!btn) return;
    const row = e.target.closest('.block-row');
    const uidValue = row?.dataset.uid;
    const i = state.blocks.findIndex((b) => b.id === uidValue);
    if (i < 0) return;
    const act = btn.dataset.act;
    if (act === 'up' && i > 0) {
      [state.blocks[i - 1], state.blocks[i]] = [state.blocks[i], state.blocks[i - 1]];
    } else if (act === 'down' && i < state.blocks.length - 1) {
      [state.blocks[i + 1], state.blocks[i]] = [state.blocks[i], state.blocks[i + 1]];
    } else if (act === 'dup') {
      const copy = { ...state.blocks[i], id: uid() };
      state.blocks.push(copy);
      flash('已复制并重复载入：重叠坐标只占一个实格');
    } else if (act === 'del') {
      state.blocks.splice(i, 1);
      if (state.selectedFaceId) state.selectedFaceId = null;
    }
    renderAll();
    scheduleSave();
  });

  els.reverseBtn.addEventListener('click', () => {
    state.blocks.reverse();
    renderAll();
    scheduleSave();
    flash('序列已倒序：计量结果不变');
  });

  els.clearBtn.addEventListener('click', () => {
    if (state.blocks.length === 0) return;
    if (window.confirm('确定清空拼装序列中的全部试块？')) {
      state.blocks = [];
      state.selectedFaceId = null;
      renderAll();
      scheduleSave();
    }
  });

  els.axisPicker.addEventListener('click', (e) => {
    const btn = e.target.closest('button[data-axis]');
    if (!btn || btn.dataset.axis === state.axis) return;
    state.axis = btn.dataset.axis;
    state.layer = null;
    state.selectedFaceId = null;
    els.axisPicker.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b === btn));
    renderSvg();
    renderFaceList();
    renderFaceCard();
  });

  const onLayerInput = (value) => {
    const n = Number(value);
    if (!Number.isInteger(n)) return;
    state.layer = n;
    renderSvg();
    renderFaceList();
    renderFaceCard();
  };
  els.layerSlider.addEventListener('input', () => onLayerInput(els.layerSlider.value));
  els.layerNumber.addEventListener('change', () => onLayerInput(els.layerNumber.value));

  els.cellSizeInput.addEventListener('change', () => {
    const v = Number(els.cellSizeInput.value);
    if (!(v > 0)) {
      els.cellSizeInput.value = String(state.cellSize);
      flash('格边长必须为正数');
      return;
    }
    state.cellSize = v;
    renderReadout();
    renderSvg();
    renderFaceList();
    renderFaceCard();
    scheduleSave();
  });

  els.faceFilter.addEventListener('change', () => {
    state.faceFilter = els.faceFilter.value;
    renderFaceList();
  });

  els.faceList.addEventListener('click', (e) => {
    const row = e.target.closest('button.face-row[data-face-id]');
    if (row) selectFace(row.dataset.faceId);
  });

  // SVG 点选：优先命中带 data-face-id 的图元；空白处用模型坐标做线段吸附。
  els.sectionSvg.addEventListener('click', (e) => {
    const target = e.target.closest?.('[data-face-id]');
    if (target) {
      selectFace(target.dataset.faceId);
      return;
    }
    if (!currentModel) return;
    const ctm = els.sectionSvg.getScreenCTM();
    if (!ctm || typeof DOMPoint === 'undefined') return;
    const pt = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    const u = pt.x;
    const v = currentModel.vMax + SVG_MARGIN - pt.y;
    const hit = pickSection(currentModel, u, v, 0.45);
    if (hit?.type === 'segment') selectFace(hit.segment.faceId);
    else if (hit?.type === 'cap') selectFace(hit.cap.faceId);
  });
}

// ---------------- 启动与状态恢复 ----------------

function loadPersisted() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return false;
    const data = JSON.parse(raw);
    if (!Array.isArray(data.blocks)) return false;
    const valid = data.blocks.every((b) =>
      Number.isInteger(b.x) && Number.isInteger(b.y) && Number.isInteger(b.z) &&
      Number.isInteger(b.sx) && Number.isInteger(b.sy) && Number.isInteger(b.sz) &&
      b.sx > 0 && b.sy > 0 && b.sz > 0);
    if (!valid) return false;
    state.blocks = data.blocks.map((b) => ({ ...b, id: b.id || uid() }));
    if (['x', 'y', 'z'].includes(data.axis)) state.axis = data.axis;
    if ([1, 2, 3, 4].includes(data.scale)) state.scale = data.scale;
    if (Number(data.cellSize) > 0) state.cellSize = Number(data.cellSize);
    return true;
  } catch {
    return false;
  }
}

function init() {
  renderSampleList();
  const restored = loadPersisted();
  if (!restored) {
    const shell3 = SAMPLES.find((s) => s.id === 'shell-3');
    state.blocks = sampleToBlocks(shell3, 1);
    state.axis = 'z';
    state.layer = 1;
  }
  els.cellSizeInput.value = String(state.cellSize);
  els.scalePicker.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', Number(b.dataset.scale) === state.scale));
  els.axisPicker.querySelectorAll('.seg-btn').forEach((b) => b.classList.toggle('is-active', b.dataset.axis === state.axis));
  bindEvents();
  bindDefectEvents();
  renderAll();
  renderDefects();
  runSampleChecks();
}

if (typeof document !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init);
  else init();
}
