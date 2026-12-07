'use strict';

// 极简 csv 读写(不支持带逗号/引号的字段)。保留注释行(#)和空行原样,
// 只改动目标单元格;每次写入先写临时文件再替换,权限 600。
const fs = require('node:fs');

function loadCsv(file, requiredCols = []) {
  const raw = fs.readFileSync(file, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const lines = raw.split(/\r?\n/);
  const isData = (l) => l.trim() && !l.trim().startsWith('#');
  const hi = lines.findIndex(isData);
  if (hi < 0) throw new Error(`${file} 为空`);
  const header = lines[hi].split(',').map((s) => s.trim());
  for (const c of requiredCols) if (!header.includes(c)) throw new Error(`${file} 表头缺少 ${c} 列`);

  const rows = [];
  for (let i = hi + 1; i < lines.length; i++) {
    if (!isData(lines[i])) continue;
    const cols = lines[i].split(',').map((s) => s.trim());
    const o = { line: i };
    header.forEach((h, j) => { o[h] = cols[j] || ''; });
    rows.push(o);
  }

  // 写一个单元格;列不存在时追加到表头末尾
  const set = (row, col, value) => {
    if (/[,\r\n]/.test(value)) throw new Error(`${col} 的值不能包含逗号或换行`);
    if (!header.includes(col)) { header.push(col); lines[hi] = header.join(','); }
    const cols = lines[row.line].split(',');
    while (cols.length < header.length) cols.push('');
    cols[header.indexOf(col)] = value;
    lines[row.line] = cols.join(',');
    row[col] = value;
    fs.writeFileSync(file + '.tmp', lines.join(eol), { mode: 0o600 });
    fs.renameSync(file + '.tmp', file);
  };
  return { rows, set };
}

module.exports = { loadCsv };
