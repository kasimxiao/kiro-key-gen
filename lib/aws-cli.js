'use strict';

// 通过本机 AWS CLI v2 调用 AWS API(凭证走 CLI 默认凭证链,区域用 AWS_REGION)。
const { execFileSync } = require('node:child_process');

const REGION = process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || 'us-east-1';

// 返回解析后的 JSON;出错时抛出带 code(如 ResourceNotFoundException)的异常
function aws(...args) {
  try {
    const out = execFileSync('aws', [...args, '--region', REGION, '--output', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return out.trim() ? JSON.parse(out) : {};
  } catch (e) {
    const stderr = (e.stderr || e.message || '').trim();
    const msg = stderr.split('\n').find((l) => /error occurred/i.test(l)) || stderr;
    const err = new Error(msg); err.code = (msg.match(/\((\w+)\)/) || [])[1]; throw err;
  }
}

// 当前区域的 Identity Center 实例
function identityCenter() {
  const inst = aws('sso-admin', 'list-instances').Instances?.[0];
  if (!inst) throw new Error(`区域 ${REGION} 没有 IAM Identity Center 实例,请设置 AWS_REGION`);
  return {
    storeId: inst.IdentityStoreId,
    instanceShortId: inst.InstanceArn.split('/').pop().replace(/^ssoins-/, ''),
    portalUrl: `https://${inst.IdentityStoreId}.awsapps.com/start`,
  };
}

// 按唯一属性查 ID,不存在返回 null
function lookupId(storeId, kind, attr, value) {
  try {
    const r = aws('identitystore', `get-${kind}-id`, '--identity-store-id', storeId,
      '--alternate-identifier', JSON.stringify({ UniqueAttribute: { AttributePath: attr, AttributeValue: value } }));
    return r.UserId || r.GroupId;
  } catch (e) { if (e.code === 'ResourceNotFoundException') return null; throw e; }
}

module.exports = { aws, REGION, identityCenter, lookupId };
