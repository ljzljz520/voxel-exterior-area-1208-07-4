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
