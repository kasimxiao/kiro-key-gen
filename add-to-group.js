#!/usr/bin/env node
'use strict';

// 第 2 步: 把 csv 中的用户加入一个 IAM Identity Center 组(例如已在 Kiro 控制台分配了订阅的组)。
//
// 用法: node add-to-group.js users.csv --group 组名
//   对 csv 中每个用户: 查到用户 -> 加入该组(已在组内则跳过) -> 在该行 group 列记下组名。
//   组必须已存在。可重复执行。
//   下一步: node gen.js users.csv
//
// 管理员凭证走 AWS CLI 默认凭证链(AWS_PROFILE 等),区域用 AWS_REGION,
// 需要 sso:ListInstances、identitystore:GetUserId/GetGroupId/CreateGroupMembership。

const { loadCsv } = require('./lib/csv');
const { aws, REGION, identityCenter, lookupId } = require('./lib/aws-cli');
const { parseArgs, usage } = require('./lib/cli');

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const file = opts._[0];
  const group = typeof opts.group === 'string' ? opts.group : '';
  if (!file || !group) usage(__filename);

  const { rows, set } = loadCsv(file, ['username']);
  const { storeId } = identityCenter();
  const groupId = lookupId(storeId, 'group', 'displayName', group);
  if (!groupId) throw new Error(`Identity Center(${storeId},${REGION})里没有组 "${group}",请先在控制台创建并给它分配 Kiro 订阅`);
  console.log(`Identity Center: ${storeId}(${REGION}),组 ${group},共 ${rows.length} 个用户`);

  const summary = { added: [], already: [], failed: [] };
  for (const row of rows) {
    if (!row.username) continue;
    try {
      const userId = lookupId(storeId, 'user', 'userName', row.username);
      if (!userId) throw new Error('用户不存在');
      try {
        aws('identitystore', 'create-group-membership', '--identity-store-id', storeId,
          '--group-id', groupId, '--member-id', JSON.stringify({ UserId: userId }));
        summary.added.push(row.username);
      } catch (e) {
        if (e.code !== 'ConflictException') throw e;
        summary.already.push(row.username);
      }
      if (row.group !== group) set(row, 'group', group);
    } catch (e) {
      console.error(`[${row.username}] 失败: ${e.message}`);
      summary.failed.push({ username: row.username, error: e.message });
    }
  }
  console.log('\n汇总:', JSON.stringify(summary, null, 2));
  if (summary.added.length + summary.already.length) {
    console.log(`\n下一步(确认组 "${group}" 已在 Kiro 控制台分配订阅): node gen.js ${file}`);
  }
  process.exitCode = summary.failed.length ? 1 : 0;
}

try { main(); } catch (e) { console.error(e.message); process.exit(1); }
