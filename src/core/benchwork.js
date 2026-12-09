// 性能基准用的固定拼装序列：同一组有序试块同时交给原生与参照版本。
//
// 8 块 200×200×26 的长试块沿 Z 向以步长 25 依次载入（顺序固定为 slab0..slab7），
// 相邻试块重叠 1 层：
//   - 展开坐标出现次数 = 8 × 200 × 200 × 26 = 8,320,000（> 800 万条坐标）；
//   - 并集为 200×200×201 的连续实体，唯一实格 = 200×200×201 = 8,040,000；
//   - 重叠层与相邻接缝在并集中消失，正好检验“重叠坐标只占一个实格、
//     封闭内部接缝不增加外表”。

export const BENCH_TARGET_COORDS = 8_000_000;

export function buildCount8mAssembly() {
  const blocks = [];
  for (let i = 0; i < 8; i += 1) {
    blocks.push({
      id: `bench-slab-${i}`,
      label: `Z 向试块 ${i + 1}/8`,
      x: 0,
      y: 0,
      z: i * 25,
      sx: 200,
      sy: 200,
      sz: 26,
    });
  }
  return blocks;
}

// 更轻量的顺序对照装配（用于快速冒烟）：六个小样按固定顺序拼接。
export function buildSampleSequenceAssembly(SAMPLES) {
  const blocks = [];
  for (const sample of SAMPLES) {
    for (const b of sample.blocks) blocks.push({ ...b, id: `${sample.id}#${b.id}` });
  }
  return blocks;
}

// ---------------- 缺陷证物领取的基准工作负载 ----------------
//
// 每个证物位是一个 64³ 窗口，内含：
//   - 西岸/东岸试块在 x=32 处相接，形成一条贯穿实体的内部拼缝（只作参照）；
//   - 下层实体与顶层实体之间在 y=32 留 1 格裂口间隙，中央 8×8 足迹产生 128 个真实裂面；
//   - 实体沿 y 向伸出窗口两端，裂面是窗口内唯一的“实格邻空”面：
//     窗口外表面不出现，任何领取签单都只会拿到这 128 个真实裂面；
//   - 拼缝面与裂面在 y 向剖面上投影重叠、空间上仅隔 1 体素，专门考验
//     “邻着内部接合线也不能误领”的判面边界。
// 800 个证物位在 x-z 平面平铺，彼此坐标不相交；每次提取只把该位的 4 块试块
// 裁进局部场景，来源位图编号在单个证物位内始终 < 30。

export const EVIDENCE_WINDOW_SIZE = 64;
export const EVIDENCE_SITE_COUNT = 800;
export const EVIDENCE_CRACK_FACE_COUNT = 128;
export const EVIDENCE_TILE = 64;

export function buildEvidenceSiteBlocks(siteIndex) {
  const ox = (siteIndex % 40) * EVIDENCE_TILE;
  const oz = Math.floor(siteIndex / 40) * EVIDENCE_TILE;
  const w = EVIDENCE_WINDOW_SIZE;
  const half = w / 2;
  const f0 = 28; // 裂口足迹起点（8×8：28..35）
  const f1 = 36;
  return [
    // 下层西岸/东岸：y 0..32，x=32 处的内部拼缝贯穿。
    { id: `s${siteIndex}-lower-w`, x: ox, y: 0, z: oz, sx: half, sy: 32, sz: w },
    { id: `s${siteIndex}-lower-e`, x: ox + half, y: 0, z: oz, sx: half, sy: 32, sz: w },
    // 上层西岸/东岸：y 33..64，拼缝继续。
    { id: `s${siteIndex}-upper-w`, x: ox, y: 33, z: oz, sx: half, sy: 31, sz: w },
    { id: `s${siteIndex}-upper-e`, x: ox + half, y: 33, z: oz, sx: half, sy: 31, sz: w },
    // 间隙层 y=32 的封口：除中央 8×8 裂口腔外全部填实，分东西两段保住拼缝。
    // 西封口覆盖 x 0..28；东封口覆盖 x 36..64；中央 28..36 留空形成封闭裂口腔。
    { id: `s${siteIndex}-seal-w`, x: ox, y: 32, z: oz, sx: f0, sy: 1, sz: w },
    { id: `s${siteIndex}-seal-e`, x: ox + f1, y: 32, z: oz, sx: w - f1, sy: 1, sz: w },
  ];
}

export function evidenceWindow(siteIndex) {
  const ox = (siteIndex % 40) * EVIDENCE_TILE;
  const oz = Math.floor(siteIndex / 40) * EVIDENCE_TILE;
  const w = EVIDENCE_WINDOW_SIZE;
  return { x0: ox, y0: 0, z0: oz, x1: ox + w, y1: w, z1: oz + w };
}

export function buildEvidenceWorkload(siteCount = EVIDENCE_SITE_COUNT) {
  const sites = [];
  for (let i = 0; i < siteCount; i += 1) {
    sites.push({ index: i, blocks: buildEvidenceSiteBlocks(i), window: evidenceWindow(i) });
  }
  return sites;
}

// 圈选入口使用的剖面框：轴 y、层 32（裂口空层），横向框住 8×8 裂面足迹。
// 坐标为世界坐标；圈选窗口沿 y 自动扩展为 31..34（两岸实层 + 空层）。
export function evidenceSectionPick(siteIndex) {
  const ox = (siteIndex % 40) * EVIDENCE_TILE;
  const oz = Math.floor(siteIndex / 40) * EVIDENCE_TILE;
  return { axis: 'y', layer: 32, u0: ox + 28, u1: ox + 35, v0: oz + 28, v1: oz + 35 };
}

// 与圈选框等价的三维局部窗口（8×8 裂面足迹，两岸各一实层）。
export function evidenceCrackWindow(siteIndex) {
  const ox = (siteIndex % 40) * EVIDENCE_TILE;
  const oz = Math.floor(siteIndex / 40) * EVIDENCE_TILE;
  return { x0: ox + 28, y0: 31, z0: oz + 28, x1: ox + 36, y1: 34, z1: oz + 36 };
}
