#!/usr/bin/env node
// 命令行计量入口：
//   node src/cli.js samples
//   node src/cli.js measure <sampleId> [--scale k] [--cell-size s] [--json]
//   node src/cli.js bench

import { SAMPLES, measureSkin, scaleBlocks } from './core/index.js';
import { spawn } from 'node:child_process';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2);
const command = args[0] ?? 'help';

function parseFlags(list) {
  const flags = {};
  const positional = [];
  for (let i = 0; i < list.length; i += 1) {
    if (list[i].startsWith('--')) {
      const key = list[i].slice(2);
      const next = list[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i += 1;
      } else {
        flags[key] = true;
      }
    } else {
      positional.push(list[i]);
    }
  }
  return { flags, positional };
}

if (command === 'samples') {
  for (const s of SAMPLES) {
    console.log(`${s.id.padEnd(16)} ${s.name.padEnd(16)} ${s.size.padEnd(10)} 手算 格${s.expected.cells} 总面${s.expected.totalFaces} 可触${s.expected.outerFaces} 腔壁${s.expected.cavityFaces}`);
  }
} else if (command === 'measure') {
  const { flags, positional } = parseFlags(args.slice(1));
  const id = positional[0] ?? 'shell-3';
  const sample = SAMPLES.find((s) => s.id === id);
  if (!sample) {
    console.error(`未知小样: ${id}，可用: ${SAMPLES.map((s) => s.id).join(', ')}`);
    process.exit(2);
  }
  const k = Number(flags.scale ?? 1);
  const cellSize = Number(flags['cell-size'] ?? 1);
  const blocks = k === 1 ? sample.blocks : scaleBlocks(sample.blocks, k);
  const result = measureSkin(blocks, { cellSize });
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const c = result.counts;
    console.log(`小样 ${sample.name}（${sample.id}）×${k}，格边长 ${cellSize}`);
    console.log(`  唯一实格 ${c.cells}（拼装坐标合计 ${result.summedCells}）`);
    console.log(`  外露面总数 ${c.totalFaces}，总面积 ${c.totalArea}`);
    console.log(`  可触外皮 ${c.outerFaces} 面，面积 ${c.outerArea}`);
    console.log(`  封闭孔壁 ${c.cavityFaces} 面，面积 ${c.cavityArea}`);
  }
} else if (command === 'bench') {
  const child = spawn(process.execPath, [join(here, '..', 'scripts', 'bench.mjs')], { stdio: 'inherit' });
  child.on('exit', (code) => process.exit(code ?? 0));
} else {
  console.log([
    '表皮测量器 CLI',
    '  node src/cli.js samples',
    '  node src/cli.js measure <sampleId> [--scale 1..4] [--cell-size 1] [--json]',
    '  node src/cli.js bench',
    '',
    `小样: ${SAMPLES.map((s) => s.id).join(', ')}`,
  ].join('\n'));
}
