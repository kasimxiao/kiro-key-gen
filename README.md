# kiro-key-gen

批量创建 IAM Identity Center 用户、加入组,并为每个用户生成 Kiro API key。

分三步,由人工依次执行,三步共用同一个 csv,每步跑完会打印下一步的命令:

| 步骤 | 命令 | 读取的列 | 写入的列 |
|---|---|---|---|
| 1. 创建用户 | `node create-users.js users.csv` | `username` | `password`、`startUrl`、`region` |
| 2. 加入组 | `node add-to-group.js users.csv --group 组名` | `username` | `group` |
| 3. 生成 Kiro API key | `node gen.js users.csv` | `username`、`password`、`startUrl`、`region` | `apiKey` |

三步都可以重复执行:已完成的行会跳过,失败的行重跑即可。

## 前提

- Node.js 18 及以上,本机已安装 Google Chrome
- AWS CLI v2,当前凭证(`AWS_PROFILE`)有 Identity Center 管理权限,`AWS_REGION` 设为 Identity Center 所在区域。最简单是挂托管策略 `AWSSSOMasterAccountAdministrator`
- Identity Center 身份源是 Identity Center 目录(不是 AD 或外部 IdP)
- Identity Center 的 MFA 设置不能要求"首次登录必须注册 MFA 设备"
- 第 2 步用的组已在 Identity Center 创建,并已在 Kiro 控制台给该组分配订阅
- Kiro 控制台已开启 "Enable users to generate API keys"

```bash
npm install
export AWS_PROFILE=<管理员 profile> AWS_REGION=us-east-1
cp users.example.csv users.csv
```

## 第 1 步: 创建用户

`users.csv` 每一行是一个用户,必填 `username`;可选 `email`、`givenName`、`familyName`、`displayName`。`email` 不填时用 `<username>@example.invalid` 占位,不需要真实邮箱。

```bash
node create-users.js users.csv [--headed] [--gap 秒]
```

Identity Center 没有设置密码的公开 API,脚本的做法是:

1. 调用 `identitystore create-user` 创建用户,已存在则复用
2. 用当前 CLI 凭证换取控制台联合登录链接,在独立的浏览器里打开 Identity Center 控制台,对该用户执行"重置密码 -> 生成一次性密码",从弹窗读出一次性密码
3. 用一次性密码首次登录 AWS access portal,设置一个 20 位随机强密码
4. 把密码写入该行 `password` 列,并写入 `startUrl`(门户地址)和 `region`

`password` 有值的行会跳过。第 2 步依赖控制台页面结构,AWS 改版后可能需要调整 `create-users.js` 里的 `TXT` 和选择器。

## 第 2 步: 加入组

```bash
node add-to-group.js users.csv --group <已分配 Kiro 订阅的组名>
```

组不存在时报错退出;查不到的用户记为失败,其它用户照常处理;已在组内的用户跳过。

## 第 3 步: 生成 Kiro API key

```bash
node gen.js users.csv                      # 为 apiKey 为空的用户生成 key
node gen.js users.csv --headed             # 显示浏览器,方便观察
node gen.js users.csv --only u1,u2         # 只处理指定用户
node gen.js users.csv --only u1 --force    # 已有 key 也重新生成(覆盖 csv 中的值)
```

其它参数: `--gap 秒`(用户间隔,默认 15,实际 1~2 倍随机)、`--name 前缀`(key 名称前缀,默认 apikey)。
用户开了 TOTP MFA 时,把 base32 密钥填到 `totpSecret` 列。

只想给已有用户生成 key 时,可以跳过前两步:手工准备含 `username,password` 两列的 csv,并设置环境变量 `IDC_START_URL`(访问门户 URL,如 `https://d-xxxxxxxxxx.awsapps.com/start`)和 `IDC_REGION`。

## 产出

- 输入的 csv: 第 1 步写入 `password`、`startUrl`、`region`,第 2 步写入 `group`,第 3 步写入 `apiKey`
- `out/keys.csv`: 生成 key 的历史记录(username,label,apiKey,createdAt),`--force` 覆盖后旧 key 仍可在这里找到
- `out/error-*.png`: 失败时的页面截图
- `profiles/<用户>/`: 第 3 步的浏览器登录态,重跑时免登录

## 常见错误

| 报错 | 原因 |
|---|---|
| 区域 xxx 没有 IAM Identity Center 实例 | `AWS_REGION` 不是 Identity Center 所在区域 |
| 登录要求注册 MFA 设备 | Identity Center 的 MFA 设置要求首次登录注册设备 |
| 该用户没有 Kiro 订阅(No profiles available) | 用户不在已分配订阅的组里,或订阅还没生效 |
| 创建 key 被拒: API key limit exceeded | 该用户的 API key 数量已达上限,先在 Kiro 控制台删除旧 key |

## 文件

- `create-users.js` / `add-to-group.js` / `gen.js`: 三个步骤
- `lib/csv.js`: csv 读写,保留注释行,只改目标单元格,原子写入,权限 600
- `lib/aws-cli.js`: 调用 AWS CLI、查询 Identity Center 实例和用户/组 ID
- `lib/cli.js`: 参数解析和用法打印

## 安全

csv、`out/`、`profiles/` 都含密码、API key 或登录态,已在 `.gitignore` 中排除。请妥善保管,用完删除。
