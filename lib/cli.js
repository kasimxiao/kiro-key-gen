'use strict';

// 命令行小工具: 参数解析、打印用法、等待。
const fs = require('node:fs');

// --key value 解析为 { key: value };单独的 --flag 为 true;其余放进 _
function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) { args._.push(a); continue; }
    const next = argv[i + 1];
    if (next !== undefined && !next.startsWith('--')) { args[a.slice(2)] = next; i++; } else args[a.slice(2)] = true;
  }
  return args;
}

// 打印脚本开头的注释块(第 4 行起连续的 // 行)作为用法说明,然后退出
function usage(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n').slice(3);
  const end = lines.findIndex((l) => !l.startsWith('//'));
  console.log(lines.slice(0, end < 0 ? lines.length : end).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
  process.exit(1);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = { parseArgs, usage, sleep };
