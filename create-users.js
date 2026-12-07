#!/usr/bin/env node
'use strict';

// 第 1 步: 批量创建 IAM Identity Center 用户,并为每个用户设置好密码,写回 csv。
//
// 用法: node create-users.js users.csv [--headed] [--gap 秒]
//   对 csv 中 password 列为空的每个用户:
//     1. 调用 identitystore CreateUser 创建用户(已存在则复用)
//     2. 以管理员身份打开 Identity Center 控制台,对该用户"重置密码 -> 生成一次性密码"
//     3. 用一次性密码首次登录 AWS access portal,设置一个随机强密码
//     4. 把密码写回该行 password 列,并补上 startUrl、region 两列
//   下一步: node add-to-group.js users.csv --group 组名
//   --headed  显示浏览器窗口,便于观察排错
//   --gap     用户之间的间隔秒数,默认 3
//
// users.csv 首行为表头,必填 username;可选 email,givenName,familyName,displayName,password。
// email 不填时用 <username>@example.invalid 占位(不会真正发信)。
// 管理员凭证走 AWS CLI 默认凭证链(AWS_PROFILE 等),区域用 AWS_REGION,
// 需要 sso:ListInstances、identitystore:*User*、以及控制台重置密码所需权限。

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { chromium } = require('playwright');
const { loadCsv } = require('./lib/csv');
const { aws, REGION, identityCenter, lookupId } = require('./lib/aws-cli');
const { parseArgs, usage, sleep } = require('./lib/cli');

const OUT = path.join(__dirname, 'out');

// 控制台按钮文字随账号语言变化,这里覆盖英文/简繁中文/日文/韩文
const TXT = {
  resetPassword: /^(reset password|重置密码|重設密碼|パスワードをリセット|암호 재설정)$/i,
  showPassword: /^(show password|显示密码|顯示密碼|パスワードを表示|암호 표시)$/i,
  close: /^(close|关闭|關閉|閉じる|닫기)$/i,
  otpCopy: /one-time password|一次性密码|一次性密碼|ワンタイムパスワード|일회용 암호/i,
};



// 至少各含一个大写、小写、数字、符号,满足 Identity Center 默认密码策略;不含逗号便于写 csv
function randomPassword(len = 20) {
  const sets = ['ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz', '23456789', '!@#%^*-_=+'];
  const all = sets.join('');
  const chars = sets.map((s) => s[crypto.randomInt(s.length)]);
  while (chars.length < len) chars.push(all[crypto.randomInt(all.length)]);
  for (let i = chars.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [chars[i], chars[j]] = [chars[j], chars[i]]; }
  return chars.join('');
}

function ensureUser(storeId, row) {
  const existing = lookupId(storeId, 'user', 'userName', row.username);
  if (existing) return existing;
  const given = row.givenName || row.username;
  const family = row.familyName || row.username;
  return aws('identitystore', 'create-user', '--identity-store-id', storeId,
    '--user-name', row.username,
    '--display-name', row.displayName || `${given} ${family}`,
    '--name', JSON.stringify({ GivenName: given, FamilyName: family }),
    '--emails', JSON.stringify([{ Value: row.email || `${row.username}@example.invalid`, Type: 'work', Primary: true }])).UserId;
}

// 用当前 CLI 凭证换一个控制台登录链接(联合登录),免去手工登录和 MFA
async function consoleSigninUrl(dest) {
  let c = JSON.parse(execFileSync('aws', ['configure', 'export-credentials', '--format', 'process'], { encoding: 'utf8' }));
  if (!c.SessionToken) { // IAM 用户长期密钥: 先换成联合令牌
    const policy = JSON.stringify({ Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: ['sso:*', 'sso-directory:*', 'identitystore:*'], Resource: '*' }] });
    const t = aws('sts', 'get-federation-token', '--name', 'create-users', '--policy', policy, '--duration-seconds', '3600').Credentials;
    c = { AccessKeyId: t.AccessKeyId, SecretAccessKey: t.SecretAccessKey, SessionToken: t.SessionToken };
  }
  const session = JSON.stringify({ sessionId: c.AccessKeyId, sessionKey: c.SecretAccessKey, sessionToken: c.SessionToken });
  const r = await fetch('https://signin.aws.amazon.com/federation?Action=getSigninToken&Session=' + encodeURIComponent(session));
  if (!r.ok) throw new Error(`获取控制台登录令牌失败 HTTP ${r.status}`);
  const { SigninToken } = await r.json();
  return `https://signin.aws.amazon.com/federation?Action=login&Issuer=create-users&Destination=${encodeURIComponent(dest)}&SigninToken=${SigninToken}`;
}

// 控制台: 用户详情页 -> 重置密码 -> 生成一次性密码 -> 读出密码
async function generateOtp(page, consoleHome, instanceShortId, userId) {
  await page.goto(`${consoleHome}#/instances/${instanceShortId}/users/userDetails/userId=${userId}&directoryId=&realm=`);
  const resetBtn = page.getByRole('button', { name: TXT.resetPassword }).first();
  await resetBtn.waitFor({ timeout: 30000 });
  await resetBtn.click();
  const dlg = page.getByRole('dialog').filter({ has: page.locator('input[type=radio][value=OTP]') });
  await dlg.locator('input[type=radio][value=OTP]').check({ force: true });
  await dlg.getByRole('button', { name: TXT.resetPassword }).click();

  // 结果对话框里密码默认被遮住,打开"显示密码"后从复制按钮旁读取
  const result = page.getByRole('dialog').filter({ has: page.getByRole('button', { name: TXT.otpCopy }) });
  await result.getByText(TXT.showPassword).click({ timeout: 30000 });
  await page.waitForTimeout(500);
  const otp = await result.evaluate((el, src) => {
    const re = new RegExp(src, 'i');
    const btn = [...el.querySelectorAll('button[aria-label]')].find((b) => re.test(b.getAttribute('aria-label')));
    if (!btn) return '';
    const box = btn.closest('span')?.parentElement?.parentElement || btn.parentElement;
    return [...box.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join('').trim();
  }, TXT.otpCopy.source);
  if (!otp || /^\*+$/.test(otp)) throw new Error('没能从控制台读到一次性密码');
  await result.getByRole('button', { name: TXT.close }).click().catch(() => {});
  return otp;
}

// 门户: 用户名 -> 一次性密码 -> 设置新密码 -> 回到门户首页
async function firstLogin(browser, portalUrl, username, otp, newPassword) {
  const ctx = await browser.newContext({ locale: 'en-US' });
  const page = await ctx.newPage();
  try {
    await page.goto(portalUrl);
    const user = page.locator('input[name="username"], input#username, input[type="email"], input[type="text"]').first();
    await user.waitFor({ timeout: 30000 });
    await user.fill(username);
    await page.getByRole('button', { name: /^(next|continue)$/i }).first().click();
    const pwd = page.locator('input[type="password"]').first();
    await pwd.waitFor({ timeout: 30000 });
    await pwd.fill(otp);
    await page.getByRole('button', { name: /^(sign in|next|continue)$/i }).first().click();

    await page.getByRole('button', { name: /set new password/i }).waitFor({ timeout: 30000 });
    // 新密码页刚出现时会重新渲染,稍等并逐个确认填进去了
    await page.waitForTimeout(1500);
    for (const label of [/^new password$/i, /^confirm new password$/i]) {
      const box = page.getByLabel(label).first();
      await box.fill(newPassword);
      if ((await box.inputValue()) !== newPassword) throw new Error('新密码没有填入输入框');
    }
    await page.getByRole('button', { name: /set new password/i }).click();

    // 成功后回到 .../start/#/ ;若被要求注册 MFA 设备则无法自动完成
    const deadline = Date.now() + 60000;
    while (Date.now() < deadline) {
      if (/\/start\/#\/?$/.test(page.url())) return;
      const body = await page.locator('body').innerText().catch(() => '');
      if (/register.*mfa|mfa device|authenticator app/i.test(body)) throw new Error('登录要求注册 MFA 设备,请在 Identity Center 设置中把 MFA 改为"允许用户在没有注册 MFA 设备时登录"或关闭后重试');
      if (/invalid password|doesn't meet|does not meet/i.test(body)) throw new Error('新密码被拒绝(不符合密码策略)');
      await page.waitForTimeout(1000);
    }
    throw new Error(`设置新密码后未回到门户首页,停在: ${page.url()}`);
  } catch (e) {
    fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });
    await page.screenshot({ path: path.join(OUT, `error-portal-${username}-${Date.now()}.png`), fullPage: true }).catch(() => {});
    throw e;
  } finally {
    await ctx.close().catch(() => {});
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const file = opts._[0];
  if (!file) usage(__filename);
  const { rows, set } = loadCsv(file, ['username']);
  const todo = rows.filter((r) => r.username && !r.password);

  const { storeId, instanceShortId, portalUrl } = identityCenter();
  const consoleHome = `https://${REGION}.console.aws.amazon.com/singlesignon/home?region=${REGION}`;
  console.log(`Identity Center: ${storeId}(${REGION}),门户 ${portalUrl},待处理 ${todo.length} 个用户`);
  // 把门户地址和区域写进每一行,第 3 步 gen.js 直接读这两列,不用再设环境变量
  for (const r of rows) {
    if (!r.username) continue;
    if (!r.startUrl) set(r, 'startUrl', portalUrl);
    if (!r.region) set(r, 'region', REGION);
  }
  const next = () => console.log(`\n下一步: node add-to-group.js ${file} --group <组名>`);
  if (!todo.length) return next();

  const browser = await chromium.launch({ headless: !opts.headed, channel: process.env.KIRO_BROWSER_CHANNEL || 'chrome' });
  const admin = await (await browser.newContext({ locale: 'en-US', viewport: { width: 1400, height: 900 } })).newPage();
  await admin.goto(await consoleSigninUrl(consoleHome));
  await admin.waitForLoadState('networkidle').catch(() => {});

  const gapMs = Number(opts.gap ?? 3) * 1000;
  const summary = { ok: [], failed: [] };
  for (const row of todo) {
    try {
      const userId = ensureUser(storeId, row);
      const otp = await generateOtp(admin, consoleHome, instanceShortId, userId);
      const password = randomPassword();
      await firstLogin(browser, portalUrl, row.username, otp, password);
      set(row, 'password', password);
      console.log(`[${row.username}] 成功`);
      summary.ok.push(row.username);
    } catch (e) {
      fs.mkdirSync(OUT, { recursive: true, mode: 0o700 });
      await admin.screenshot({ path: path.join(OUT, `error-console-${row.username}-${Date.now()}.png`) }).catch(() => {});
      console.error(`[${row.username}] 失败: ${e.message}`);
      summary.failed.push({ username: row.username, error: e.message });
    }
    await sleep(gapMs);
  }
  await browser.close();
  console.log('\n汇总:', JSON.stringify(summary, null, 2));
  process.exitCode = summary.failed.length ? 1 : 0;
  if (summary.ok.length) next();
}

main().catch((e) => { console.error(e.message); process.exit(1); });
