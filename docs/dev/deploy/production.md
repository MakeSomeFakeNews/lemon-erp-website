---
order: 2
---

# 生产环境配置

生产环境使用 `application-prod.yml`：数据库、Redis、JWT 密钥、上传目录全部取环境变量，没有默认值，避免把开发环境的配置带到生产。全部配置项见 [配置说明](../start/config)。

## application-prod.yml

```yaml
# 生产环境：所有敏感配置必须通过环境变量提供，缺失时启动失败
spring:
  datasource:
    driver-class-name: com.mysql.cj.jdbc.Driver
    url: ${DB_URL}
    username: ${DB_USERNAME}
    password: ${DB_PASSWORD}
  data:
    redis:
      host: ${REDIS_HOST}
      port: ${REDIS_PORT}
      password: ${REDIS_PASSWORD}
      database: ${REDIS_DATABASE:0}

lemon:
  jwt:
    secret: ${JWT_SECRET}
  upload:
    path: ${UPLOAD_PATH}

logging:
  level:
    root: info
```

## 环境变量

| 环境变量 | 必填 | 示例 | 说明 |
| --- | --- | --- | --- |
| `SPRING_PROFILES_ACTIVE` | 是 | `prod` | 也可以用启动参数 `--spring.profiles.active=prod` |
| `DB_URL` | 是 | `jdbc:mysql://127.0.0.1:3306/lemon_erp?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&nullCatalogMeansCurrent=true` | 必须带 `nullCatalogMeansCurrent=true` |
| `DB_USERNAME` / `DB_PASSWORD` | 是 | `lemon` / `***` | 账号需要 DDL 权限（Flowable 自动建表） |
| `REDIS_HOST` / `REDIS_PORT` | 是 | `127.0.0.1` / `6379` | |
| `REDIS_PASSWORD` | 是 | `***` | Redis 没有密码时也要设置为空字符串 |
| `REDIS_DATABASE` | 否 | `0` | 与其他系统共用 Redis 时指定单独的库 |
| `JWT_SECRET` | 是 | 64 位随机字符串 | 至少 32 字节，见下文 |
| `LEMON_SECRET_KEY` | 否 | 64 位随机字符串 | 加密保存「存储配置」中对象存储 SecretKey 的密钥，为空时使用 `JWT_SECRET`，见下文「文件存储」 |
| `UPLOAD_PATH` | 是 | `/data/lemon-erp/uploads` | 头像、商品图片等公开文件目录（使用本地磁盘时），需要持久化并备份 |
| `LEMON_UPLOAD_ATTACHMENTPATH` | 建议 | `/data/lemon-erp/attachments` | 业务附件目录（使用本地磁盘时），默认是工作目录下的 `./attachments` |
| `LEMON_TENANT_ENABLED` | 否 | `false` | 是否开启 SaaS 多租户 |
| `LEMON_TENANT_DB_POOL_SIZE` | 否 | `10` | 每个租户独立数据库的最大连接数，见 [租户独立数据库](#租户独立数据库) |
| `LEMON_DEMO_ENABLED` | 否 | `false` | 是否开启演示模式（只能查看），见 [搭建演示环境](./demo) |
| `LEMON_MINIAPP_APP_ID` / `LEMON_MINIAPP_APP_SECRET` | 否 | `wx0123456789abcdef` / `***` | 微信小程序的 AppID / AppSecret，不用小程序时不设置 |
| `LEMON_MINIAPP_SUBSCRIBE_TEMPLATE_ID` | 否 | 公众平台中的模板 ID | 审批提醒的订阅消息模板，不设置时不推送 |
| `LEMON_JOB_ENABLED` | 否 | `true` | 多实例部署时只在一个实例上为 true |
| `LEMON_AI_*` | 否 | `LEMON_AI_READTIMEOUT=180s` | 智能模块的超时、并发等参数（`lemon.ai.*`），一般不需要设置；模型和密钥在页面中配置，见下文「智能（AI）」 |
| `SERVER_PORT` | 否 | `8080` | 后端端口 |
| `TZ` | 建议 | `Asia/Shanghai` | 进程时区，影响 `LocalDate.now()`、定时任务的执行时间 |

### JWT_SECRET

JWT 使用 HMAC 签名，密钥按 UTF-8 编码后**至少 32 字节**（256 位），否则启动时报 `WeakKeyException`。生成随机密钥：

```bash
openssl rand -base64 48
```

- 密钥泄露后任何人都可以伪造令牌（虽然还需要服务端会话存在，但不要依赖这一点），请妥善保管，不要提交到代码仓库；
- 更换密钥后所有已登录用户需要重新登录；
- 多实例部署时所有实例使用同一个密钥。

## 启动脚本

```bash
#!/usr/bin/env bash
# /opt/lemon-erp/start.sh
export SPRING_PROFILES_ACTIVE=prod
export DB_URL='jdbc:mysql://127.0.0.1:3306/lemon_erp?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&nullCatalogMeansCurrent=true'
export DB_USERNAME=lemon
export DB_PASSWORD='数据库密码'
export REDIS_HOST=127.0.0.1
export REDIS_PORT=6379
export REDIS_PASSWORD='Redis密码'
export JWT_SECRET='替换为 openssl rand -base64 48 生成的密钥'
export UPLOAD_PATH=/data/lemon-erp/uploads
export LEMON_UPLOAD_ATTACHMENTPATH=/data/lemon-erp/attachments
export TZ=Asia/Shanghai

exec java -Xms512m -Xmx1g -XX:+UseG1GC \
  -jar /opt/lemon-erp/lemon-erp.jar \
  --logging.file.name=/var/log/lemon-erp/app.log
```

## systemd 服务

推荐用 systemd 管理进程，环境变量写在单独的文件中（权限 600）：

```ini
# /etc/lemon-erp/lemon-erp.env
SPRING_PROFILES_ACTIVE=prod
DB_URL=jdbc:mysql://127.0.0.1:3306/lemon_erp?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&nullCatalogMeansCurrent=true
DB_USERNAME=lemon
DB_PASSWORD=数据库密码
REDIS_HOST=127.0.0.1
REDIS_PORT=6379
REDIS_PASSWORD=Redis密码
JWT_SECRET=替换为随机密钥
UPLOAD_PATH=/data/lemon-erp/uploads
LEMON_UPLOAD_ATTACHMENTPATH=/data/lemon-erp/attachments
TZ=Asia/Shanghai
```

```ini
# /etc/systemd/system/lemon-erp.service
[Unit]
Description=Lemon ERP
After=network.target mysql.service redis.service

[Service]
Type=simple
User=lemon
WorkingDirectory=/opt/lemon-erp
EnvironmentFile=/etc/lemon-erp/lemon-erp.env
ExecStart=/usr/bin/java -Xms512m -Xmx1g -XX:+UseG1GC -jar /opt/lemon-erp/lemon-erp.jar --logging.file.name=/var/log/lemon-erp/app.log
SuccessExitStatus=143
Restart=on-failure
RestartSec=10

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now lemon-erp
sudo systemctl status lemon-erp
journalctl -u lemon-erp -f
```

运行用户需要对上传目录、附件目录、日志目录有读写权限。

## JVM 参数建议

| 参数 | 建议 |
| --- | --- |
| `-Xms` / `-Xmx` | 一般 1~2GB；MRP 运算、数据仓库同步、大批量导出、批量打印（一次最多 1000 张单据、2 万行明细）、智能录入（上传的图片和 PDF 在内存中处理，一次最多 5 张 5MB 的图片，以 base64 发给模型）时内存占用较高，按数据量和并发调整 |
| `-XX:+UseG1GC` | Java 17 默认即为 G1，可省略 |
| `-XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/var/log/lemon-erp/` | 便于排查内存溢出 |
| `-Duser.timezone=Asia/Shanghai` | 不方便设置 `TZ` 环境变量时使用 |

IP 归属地库（约 11MB）在启动时加载到内存。

## 中文字体

单据打印由后端用 JasperReports 生成 PDF。PDF 中的文字使用 PDF 阅读器内置的宋体（不嵌入字体文件），但后端排版时要用服务器上的字体测量文字宽度、决定在哪里换行，因此**服务器需要安装至少一种中文字体**。没有中文字体时应用启动日志中会出现警告「服务器没有能显示中文的字体，打印单据时中文换行可能不准确」，打印仍然可以进行，但中文按西文字体测量，表格中的长文字可能超出单元格或换行位置不对。

```bash
# Debian / Ubuntu
sudo apt-get install -y fontconfig fonts-noto-cjk

# RHEL / Rocky / AlmaLinux
sudo dnf install -y fontconfig google-noto-sans-cjk-ttc-fonts

# Alpine（容器）
apk add --no-cache fontconfig font-noto-cjk

# 确认已安装中文字体
fc-list :lang=zh
```

安装后重启后端生效（字体在启动时检测一次）。Windows、macOS 自带中文字体，不需要处理。

其他说明：

- 打印依赖 JasperReports、OpenPDF 和 Eclipse ECJ，都已打包在 `lemon-erp.jar` 中；报表表达式由 ECJ 编译，运行环境只需要 JRE 17，不需要 JDK；
- Java 的图形环境需要以无头模式运行，Spring Boot 默认已设置 `java.awt.headless=true`，不要在启动参数中改为 `false`；
- 编译后的报表缓存在进程内存中（最多 256 个），重启后首次打印每种单据会慢一些。

## 日志

默认日志输出到控制台。用 `--logging.file.name` 输出到文件，Spring Boot 默认按 10MB 滚动、保留 7 天，可以调整：

```bash
--logging.file.name=/var/log/lemon-erp/app.log \
--logging.logback.rollingpolicy.max-file-size=100MB \
--logging.logback.rollingpolicy.max-history=30
```

需要调整某个包的日志级别时：`--logging.level.com.lemon.erp=debug`（排查 SQL 可设置对应 Mapper 包为 debug）。

## 多实例部署

后端是无状态的（会话在 Redis 中），可以部署多个实例由 Nginx 负载均衡，注意：

| 项目 | 要求 |
| --- | --- |
| 缓存 | 必须使用 Redis（`lemon.cache.type=redis`），内存缓存不支持多实例 |
| JWT 密钥 | 所有实例相同 |
| 文件存储 | 使用本地磁盘时，`UPLOAD_PATH` 和附件目录挂载同一个共享存储（NFS 等）；或在「系统管理 → 存储配置」中改用对象存储，见下文「文件存储」 |
| 定时任务 | 只在一个实例上 `LEMON_JOB_ENABLED=true`，其他实例为 `false`，否则任务会在每个实例上各执行一次 |
| 流程引擎 | Flowable 共用同一个数据库，多实例之间由引擎的乐观锁保证一致 |
| 租户独立数据库 | 每个实例各有一份连接池；修改连接信息后，其他实例在 1 分钟内自动换用。所有实例的 `LEMON_SECRET_KEY` 必须相同，否则无法解密数据库密码 |
| 第三方集成 | 授权登录的 state（`im:state:`）和应用 access_token 在缓存中，发起授权与回调可能落在不同实例，必须使用 Redis |
| 微信小程序 | 登录会话（`mp:session:`）和 access_token（`mp:token`）在缓存中，登录与选择租户、绑定可能落在不同实例，必须使用 Redis |
| 智能（AI） | 问数的流式回答、数据整理任务、报告生成都在接收请求的实例的进程内线程池中执行，不需要会话保持；服务重启时进行中的任务中断（30 分钟后显示为已中断，可重新发起）。定时生成的周报、月报跟随定时任务，只在开启定时任务的实例上执行 |

## 租户独立数据库 {#租户独立数据库}

开启 SaaS 后，可以让部分租户使用独立的数据库（见用户手册 [独立数据库](../../manual/system/tenant#独立数据库)）。部署时注意：

- **数据库类型**与平台库相同，可以在另一台服务器上；连接参数（时区、字符集等）沿用平台库的 `DB_URL`，不能单独设置；
- **账号权限**：建议每个租户库使用单独的账号，只授予该库的权限。账号需要能建表、改表，流程引擎的表在开通和升级时由后端建立。需要自动建库时，MySQL 账号还要有 `CREATE` 权限；PostgreSQL 要先建好空库；

  ```sql
  CREATE DATABASE lemon_tenant_a DEFAULT CHARSET utf8mb4;
  CREATE USER 'lemon_a'@'%' IDENTIFIED BY '强密码';
  GRANT ALL PRIVILEGES ON lemon_tenant_a.* TO 'lemon_a'@'%';
  ```

- **连接数**：最多约为「租户库数 × `LEMON_TENANT_DB_POOL_SIZE` × 后端实例数」，再加上平台库的连接。同一台服务器上的租户库较多时，调小该值或调大数据库的 `max_connections`；
- **PostgreSQL 建表脚本**：发布包和 Docker Compose 已经包含。自己构建 jar 时，先运行 `python3 scripts/generate_postgresql.py > sql/init-postgresql.sql` 再打包，或用 `lemon.tenant.database.schema-location` 指定文件；
- **升级和备份**要包含每个租户库，见 [升级与数据备份](./upgrade#使用独立数据库的租户)。

## 文件存储 {#文件存储}

上传的头像、商品图片（公开图片）和单据附件默认保存在本地磁盘：`UPLOAD_PATH`（`lemon.upload.path`）和 `LEMON_UPLOAD_ATTACHMENTPATH`（`lemon.upload.attachment-path`）。也可以由平台超级管理员在「系统管理 → [存储配置](/manual/system/storage)」中改用 S3 兼容的对象存储（阿里云 OSS、腾讯云 COS、华为云 OBS、七牛 Kodo、MinIO、AWS S3 等），配置保存在数据库中，不需要修改配置文件或重启。实现见 [文件与附件 · 存储方式](../architecture/file#存储方式)。

| 项目 | 说明 |
| --- | --- |
| `lemon.upload.*` | 只在使用本地磁盘时用于保存新文件。改用对象存储后，切换前的旧文件仍从本地目录读取，在迁移完成之前这两个目录仍要保留、持久化并备份 |
| 桶与权限 | 先在服务商控制台创建桶和访问密钥（只授予该桶的读写权限即可）。附件保存在 `[前缀/]private/`，始终经后端按单据权限下载，保持私有；公开图片保存在 `[前缀/]public/`：填写了公开访问域名（CDN）时把 `前缀/public/` 设为公共读或配置 CDN 回源，不填写时图片经后端 `/api/storage/**` 转发，桶可以完全私有 |
| 服务器出口 | 后端要能访问对象存储的服务地址（如 `oss-cn-hangzhou.aliyuncs.com`）；后端与对象存储在同一地域时可以使用服务商的内网地址，节省流量费用。浏览器只在填写了公开访问域名时直接访问对象存储 |
| 加密密钥 | 对象存储的 SecretKey 在数据库中加密保存，密钥为 `LEMON_SECRET_KEY`，没有设置时使用 `JWT_SECRET`。更换其中正在使用的那个后，已保存的 SecretKey 无法解密，上传、下载文件时会提示，需要在存储配置中重新填写 SecretKey；需要单独轮换登录密钥时，先设置固定的 `LEMON_SECRET_KEY`。AI 设置的 API Key 使用单独的 `LEMON_AI_SECRET_KEY`（为空时同样使用 `JWT_SECRET`），设置或更换 `LEMON_SECRET_KEY` 不影响 AI Key |
| 多实例 | 使用对象存储时各实例不需要共享磁盘（切换前留在本地磁盘的旧文件除外） |
| 备份 | 对象存储中的文件按服务商的方式备份（版本控制、跨区域复制等）；数据库中的附件记录与对象需在同一时间点备份 |
| 微信小程序 | 填写了公开访问域名时，把该域名加入小程序的 downloadFile 合法域名，见下文「微信小程序」 |

### 迁移已有的本地文件

切换到对象存储后，本地磁盘中的旧文件可以不迁移（仍从本地读取），也可以迁移到对象存储，之后服务器不再需要保留上传目录：

- **页面迁移**（推荐）：在存储配置页面点「迁移本地文件」，每批 50 个文件、显示进度、可以中途停止，自动改写附件记录和所有引用图片的地址（头像、商品图片、物料主图），处理所有租户；本地文件不删除，确认无误后再手工清理。
- **手工迁移**（文件很多、希望用命令行工具同步时）：

1. 先在存储配置中新建并「设为当前使用」目标配置，记下配置 ID 和路径前缀（下文以 ID `1`、前缀 `erp` 为例，没有前缀时去掉 `erp/`）；
2. 用 `ossutil`、`coscmd`、`mc mirror`、`aws s3 sync` 等工具把附件目录同步到 `erp/private/{租户ID}/`，上传目录同步到 `erp/public/{租户ID}/`（目录内的相对路径保持不变）。未开启 SaaS 时租户 ID 为 1；开启 SaaS 时各租户的文件混在同一目录中，需要按数据库中各记录的租户分别放置，此时建议使用页面迁移；
3. 用 SQL 改写记录：

```sql
-- 附件：记录所在存储和对象键
UPDATE sys_attachment
SET storage_id = 1, storage_path = CONCAT('erp/private/', tenant_id, '/', storage_path)
WHERE storage_id IS NULL;

-- 头像、商品图片、物料主图：把 /api/files/ 换成转发地址 /api/storage/{配置ID}/前缀/public/{租户ID}/
-- （填写了公开访问域名时换成「公开访问域名/erp/public/{租户ID}/」）
UPDATE sys_user SET avatar = REPLACE(avatar, '/api/files/', CONCAT('/api/storage/1/erp/public/', tenant_id, '/'))
WHERE avatar LIKE '/api/files/%';
UPDATE wms_material_image SET url = REPLACE(url, '/api/files/', CONCAT('/api/storage/1/erp/public/', tenant_id, '/'))
WHERE url LIKE '/api/files/%';
UPDATE wms_material SET image_url = REPLACE(image_url, '/api/files/', CONCAT('/api/storage/1/erp/public/', tenant_id, '/'))
WHERE image_url LIKE '/api/files/%';
```

4. 在「系统监控 → 缓存监控」中清空「登录会话」以外的相关缓存，然后抽查附件下载和图片显示。

手工迁移同样不删除本地文件，确认无误后再清理。


## 第三方集成

接入钉钉、企业微信、飞书（「系统管理 → 第三方集成」）时，部署上需要满足：

| 项目 | 要求 |
| --- | --- |
| 系统访问地址 | 在页面上填写的 `home_url` 是**前端**地址（如 `https://erp.example.com`），授权回调 `{home_url}/im-callback` 和应用首页 `{home_url}/im-login` 都是前端路由。员工的手机和电脑必须能访问它；在公司外用手机打开时需要外网可访问。建议使用 HTTPS，飞书、钉钉的重定向 URL 和企业微信的可信域名都按这个地址登记 |
| 前端路由回退 | Nginx 需要 `try_files $uri $uri/ /index.html`，使 `/im-callback`、`/im-login` 直接访问时返回 `index.html`，见 [Nginx 配置](./nginx) |
| 服务器出口 | 后端要能访问平台的开放接口：`oapi.dingtalk.com`、`api.dingtalk.com`、`qyapi.weixin.qq.com`、`open.feishu.cn`（地址见 `lemon.im.*`）。处在代理或防火墙之后时放行这些域名的 443 端口 |
| 企业微信可信 IP | 企业微信要求在应用的「企业可信 IP」中登记调用接口的服务器出口 IP，出口 IP 变化后需要更新 |
| 回调不需要入站 | 平台只把浏览器重定向回系统访问地址，不会主动回调后端，后端不需要对平台开放入站访问 |
| 多实例 | 必须使用 Redis，见上文「多实例部署」 |
| 子路径部署 | 系统访问地址可以带路径，但前端本身需要按 [部署在子路径下](./nginx#部署在子路径下) 改造；免登入口直接请求 `/api/auth/info` 校验令牌，接口地址需与前端同源 |

应用凭证保存在数据库 `sys_im_config` 中（密钥只写不读、操作日志隐藏），备份数据库时注意保护。

## 微信小程序

使用微信小程序（`lemon-mp`）时，部署上需要满足：

| 项目 | 要求 |
| --- | --- |
| HTTPS 域名 | 小程序正式版只能访问 HTTPS 域名：已备案的域名（不能是 IP 地址或 `localhost`），证书有效且由受信任的机构签发，支持 TLS 1.2 及以上。小程序编译时的接口地址 `VITE_API_BASE` 为 `https://<域名>/api` |
| 服务器域名 | 在微信公众平台「开发管理 → 开发设置 → 服务器域名」中把该域名登记为 request、uploadFile、downloadFile 合法域名；使用非 443 端口时要连同端口登记 |
| 对象存储的公开域名 | 「存储配置」中填写了公开访问域名（CDN）时，头像、商品图片直接从该域名加载，要把该域名也加入 downloadFile 合法域名；没有填写时图片经后端 `/api/storage/**` 转发，与接口同域，不需要另外登记 |
| Nginx | 与 Web 端共用同一个 `/api` 转发即可，不需要额外配置；跟进照片上传受 `client_max_body_size` 和附件大小上限限制，见 [Nginx 配置](./nginx) |
| 后端配置 | `LEMON_MINIAPP_APP_ID`、`LEMON_MINIAPP_APP_SECRET`；审批提醒另需 `LEMON_MINIAPP_SUBSCRIBE_TEMPLATE_ID`，见 [配置说明](../start/config) |
| 服务器出口 | 后端要能访问 `api.weixin.qq.com` 的 443 端口（code2Session、access_token、订阅消息）；如果在公众平台「开发设置」中开启了 IP 白名单，要登记后端的出口 IP |
| access_token | 同一个小程序的 AppSecret 不要再给其他系统获取 access_token，否则会互相使对方的令牌失效 |
| 多实例 | 必须使用 Redis，见上文「多实例部署」 |

AppSecret 只通过环境变量提供，不要写入配置文件或提交到代码仓库；在公众平台重置 AppSecret 后要同步更新环境变量并重启后端。小程序的编译、上传、审核见 [微信小程序开发 → 发布](../guide/miniapp#发布)。

## 智能（AI） {#ai}

「智能」模块（AI 问数、智能录入、数据整理、智能报告）调用外部的大模型服务。大模型的服务商、接口地址、API Key、模型在「智能 → AI 设置」中按租户配置，部署上需要满足：

| 项目 | 要求 |
| --- | --- |
| 服务器出口 | 后端要能以 HTTPS 访问所选服务商的接口：DeepSeek `api.deepseek.com`、通义千问 `dashscope.aliyuncs.com`、智谱 `open.bigmodel.cn`、Kimi `api.moonshot.cn`、豆包 `ark.cn-beijing.volces.com`（默认地址见 `AiProvider`，页面中填写了接口地址时以填写的为准）。处在防火墙之后时放行这些域名的 443 端口。浏览器不直接访问模型服务 |
| 代理 | 模型客户端使用 JDK `HttpClient` 和 JVM 默认的代理设置，**不读取 `HTTPS_PROXY` 等环境变量**。需要经代理访问外网时在 JVM 参数中设置 `-Dhttps.proxyHost=代理地址 -Dhttps.proxyPort=端口`，不走代理的地址用 `-Dhttp.nonProxyHosts`（多个地址之间用竖线分隔，支持 `*` 通配，如 `localhost`、`127.*`）；也可以用 `-Djava.net.useSystemProxies=true` 使用操作系统的代理设置。需要账号密码的代理，JDK 默认禁止 HTTPS 隧道使用 Basic 认证（`jdk.http.auth.tunneling.disabledSchemes`），建议使用不需要认证的出口代理 |
| 私有化部署的模型 | 服务商选「其他」并填写接口地址（OpenAI 兼容，不含 `/chat/completions`）。SaaS 模式下普通租户的接口地址不能指向本机、内网地址，只有平台租户可以；确实需要让普通租户接入内网模型时设置 `lemon.ai.allow-private-network=true` |
| 超时 | 后端连接超时 10 秒、等待响应 120 秒、流式回答 60 秒无数据视为超时、一次流式回答最长 5 分钟（`lemon.ai.*`，见 [配置说明](../start/config#lemon-ai)）。前端等待智能录入 300 秒、测试连接和导入字段对应 150 秒，Nginx 的读超时要与之匹配，见下文 |
| Nginx | AI 问数是 SSE 流式输出，经 Nginx 转发时**必须关闭响应缓冲**，否则回答会攒到最后一次性显示；`/api/ai/` 的 `proxy_read_timeout` 建议 300 秒，见 [Nginx 配置](./nginx#ai-sse) |
| 时区 | 月度用量按服务器时区的自然月统计；周报、月报按定时任务的时间生成 |
| 多实例 | 见上文「多实例部署」 |

数据与费用：

- 开启 AI 功能后，提问相关的查询结果、上传的单据、主数据记录、报告的指标快照会发送给所配置的模型服务商，上线前确认符合企业的数据合规要求；只授权需要的角色，并在「AI 设置」中设置每月 token 上限；
- API Key 加密保存在数据库 `ai_config` 表中（接口只写不读、操作日志隐藏），加密密钥为 `LEMON_AI_SECRET_KEY`，没有设置时使用 `JWT_SECRET`。更换其中正在使用的那个后，已保存的 Key 无法解密，需要在「AI 设置」中重新填写；需要单独轮换登录密钥时，先设置固定的 `LEMON_AI_SECRET_KEY`；
- 问数的会话记录（含发送给模型的查询结果）保存在 `ai_message`，报告的快照保存在 `ai_report`，数据量随使用增长，纳入数据库备份与容量规划。

## 安全建议

- 生产环境只开放 Nginx 的 80 / 443 端口，后端 8080、MySQL、Redis 只监听内网或本机；
- 启用 HTTPS；
- 在「系统管理 → 参数设置」中开启登录验证码、设置密码复杂度和有效期、按需开启「同一账号只允许一处登录」和页面水印；
- 修改 admin 默认密码，停用 test 账号，关闭「登录页显示演示账号」；
- 附件目录不要放在 Nginx 可直接访问的目录下。
