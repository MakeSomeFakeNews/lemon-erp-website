---
order: 4
---

# Docker 部署

本文使用 MySQL。使用 ERP 的 `dev` 分支新建 PostgreSQL 17 环境时，请先按[PostgreSQL 部署说明](./postgresql#docker-compose)生成脚本，再启动容器。

柠檬ERP 仓库的 `docker/` 目录提供了完整的 Docker 部署文件：后端镜像、前端镜像（Nginx）、一键启动 MySQL + Redis + 后端 + 前端的 `docker-compose.yml`，以及构建、推送镜像的脚本。

```
lemon-erp
├── .dockerignore              构建时排除 build、node_modules、本地上传文件等
└── docker
    ├── backend.Dockerfile     后端镜像：Gradle 构建 + JRE 17 运行，内置中文字体
    ├── web.Dockerfile         前端镜像：Node 构建 + Nginx 托管，/api 转发到后端
    ├── nginx.conf             前端镜像使用的 Nginx 配置
    ├── docker-compose.yml     MySQL 8 + Redis 7 + 后端 + 前端
    ├── .env.example           配置模板（复制为 .env 后修改）
    └── build.sh               构建 / 推送镜像
```

## 环境要求

| 项目 | 要求 |
| --- | --- |
| Docker | 20.10 及以上，启用 BuildKit（Docker Desktop 和新版 Docker Engine 默认启用） |
| Docker Compose | v2（`docker compose` 命令） |
| 内存 | 建议 4 GB 及以上（MySQL + 后端默认最大堆 1 GB） |
| 网络 | 首次构建需要下载基础镜像、Gradle 依赖和 npm 依赖 |

## 一键部署

```bash
git clone https://github.com/MakeSomeFakeNews/lemon-erp.git
cd lemon-erp/docker
cp .env.example .env        # 修改其中的密码和 JWT_SECRET
docker compose up -d --build
```

第一次启动时：

1. 构建后端、前端镜像（几分钟，取决于网络）；
2. MySQL 在空数据卷上执行 `sql/init.sql` 创建全部表和初始数据；
3. 后端等待 MySQL、Redis 健康后启动，Flowable 自动创建流程引擎的 `ACT_*` 表；
4. 后端健康检查通过后启动前端（Nginx）。

用 `docker compose ps` 查看状态，四个容器都是 `healthy` / `running` 后，浏览器访问 `http://服务器地址`（端口见 `.env` 中的 `WEB_PORT`），使用 `admin` / `admin123` 登录，**登录后立即修改密码**。

```bash
docker compose ps                   # 查看容器状态
docker compose logs -f backend      # 查看后端日志
```

## 使用预构建镜像

每次发布版本（[Releases](https://github.com/MakeSomeFakeNews/lemon-erp/releases)）时，GitHub Actions 会自动构建镜像并推送到 GitHub Packages，同时支持 `linux/amd64` 和 `linux/arm64`，服务器上不需要源码，也不需要编译：

| 镜像 | 标签 |
| --- | --- |
| `ghcr.io/makesomefakenews/lemon-erp-backend` | 版本号（如 `1.3.1`）、`1.3`、`latest` |
| `ghcr.io/makesomefakenews/lemon-erp-web` | 同上 |

从 Release 下载 `lemon-erp-docker-<版本>.zip`，其中只有 `docker/docker-compose.yml`、`docker/.env.example`、`sql/init.sql` 和升级脚本 `sql/upgrade`，`.env.example` 已填好镜像地址和版本：

```bash
unzip lemon-erp-docker-1.3.1.zip && cd lemon-erp-docker-1.3.1/docker
cp .env.example .env        # 修改其中的密码和 JWT_SECRET
docker compose up -d
```

Release 中还有后端 jar（`lemon-erp-<版本>.jar`）、前端静态文件（`lemon-web-<版本>.zip`）和 `init.sql`，可用于不使用 Docker 的[传统部署](./production)。升级到新版本时把 `.env` 中的 `IMAGE_TAG` 改为新版本号，按下文[升级](#升级)中的说明执行。

::: tip 持续集成
仓库的 `.github/workflows/ci.yml` 在推送到 main 和提交 Pull Request 时检查后端编译、前端与小程序构建、多语言与枚举一致性（Pull Request 还会构建 Docker 镜像）；`release.yml` 在发布 Release 时构建并推送镜像、上传发布文件。Fork 后发布 Release，镜像会推送到你自己账号下的 GitHub Packages。
:::

## 群晖 NAS 首次启动

机械硬盘首次导入 MySQL 脚本和创建 Flowable 工作流表可能耗时较长。建议使用[预构建镜像](#使用预构建镜像)，在发布包的 `docker` 目录准备好 `.env` 后分步启动。以下步骤适用于 MySQL。

```bash
docker compose config --quiet
docker compose up -d mysql redis
docker compose ps
docker compose logs --tail=80 mysql
```

看到 MySQL 正式实例监听 3306 端口后，可用应用账号确认能读到业务表。下面命令直接使用容器内的配置，不需要把密码粘贴到终端。

```bash
docker compose exec -T mysql sh -c 'MYSQL_PWD="$MYSQL_PASSWORD" mysql --protocol=TCP -h 127.0.0.1 -u "$MYSQL_USER" -D "$MYSQL_DATABASE" -Nse "SELECT 1 FROM sys_user LIMIT 1"'
```

返回 `1` 后启动剩余服务并查看后端日志。

```bash
docker compose up -d
docker compose logs --tail=100 backend
docker compose ps
```

初次启动时，若控制台报依赖服务尚未健康，先查看数据库和后端日志，确认初始化是否仍在进行。待服务健康后再次执行 `docker compose up -d`。**请保留数据卷，避免执行 `docker compose down -v`。** 若出现乱码，请先区分终端日志、页面文字和库内数据，核对所用发布包版本及初始化日志。

::: info 开发版调整
ERP 的 `dev` 分支已调整 [#198](https://github.com/MakeSomeFakeNews/lemon-erp/issues/198) 涉及的健康检查。Compose 使用 TCP 和应用账号读取 `sys_user`，避免把仅提供本地 socket 的临时实例当成正式实例。MySQL 和后端首次启动分别预留 35 分钟、25 分钟，检查通过即可继续。实际耗时取决于设备和磁盘。v1.3.1 发布包仍使用原配置。
:::

## 配置（.env）

`docker/.env` 由 `.env.example` 复制而来，已加入 `.gitignore`，不会提交到代码仓库。

| 变量 | 默认值 | 说明 |
| --- | --- | --- |
| `WEB_PORT` | `80` | 对外访问端口（只暴露前端 Nginx，MySQL、Redis、后端只在 Docker 内部网络中访问） |
| `MYSQL_ROOT_PASSWORD` | 必填 | MySQL root 密码 |
| `DB_PASSWORD` | 必填 | 应用连接数据库的账号 `lemon` 的密码（该账号拥有 `lemon_erp` 库的全部权限） |
| `REDIS_PASSWORD` | 必填 | Redis 密码 |
| `JWT_SECRET` | 必填 | 登录令牌签名密钥，至少 32 字节，用 `openssl rand -base64 48` 生成 |
| `LEMON_AI_SECRET_KEY` | 空 | 加密保存「AI 设置」中 API Key 的密钥，为空时使用 `JWT_SECRET`；更换后需要在 AI 设置中重新填写 API Key |
| `LEMON_SECRET_KEY` | 空 | 加密保存「存储配置」中对象存储 SecretKey 的密钥，为空时使用 `JWT_SECRET`；更换后需要在存储配置中重新填写 SecretKey。与 `LEMON_AI_SECRET_KEY` 互不影响，见 [生产环境部署 · 文件存储](./production#文件存储) |
| `LEMON_TENANT_ENABLED` | `false` | 开启 SaaS 多租户，开启后登录需要填写租户「柠檬科技」，见 [SaaS 多租户](../architecture/tenant) |
| `LEMON_DEMO_ENABLED` | `false` | 开启演示模式（只能查看），见 [搭建演示环境](./demo) |
| `LEMON_MINIAPP_APP_ID` | 空 | 微信小程序（`lemon-mp`）的 AppID，不用小程序时留空 |
| `LEMON_MINIAPP_APP_SECRET` | 空 | 微信小程序的 AppSecret，不用小程序时留空 |
| `LEMON_MINIAPP_SUBSCRIBE_TEMPLATE_ID` | 空 | 审批提醒的订阅消息模板 ID；模板字段名默认 `thing1` 标题、`thing2` 内容、`time3` 时间，不同时要修改 `application.yml`（或在 `docker-compose.yml` 的后端 `environment` 中加 `LEMON_MINIAPP_SUBSCRIBE_TITLEFIELD` 等变量），见 [微信小程序开发](../guide/miniapp#订阅消息模板) |
| `JAVA_OPTS` | `-Xms512m -Xmx1g` | 后端 JVM 参数，数据量大时调大 `-Xmx` |
| `IMAGE_PREFIX` | `lemon-erp` | 镜像名前缀，推送到镜像仓库时改为仓库地址，如 `registry.example.com/lemon/lemon-erp` |
| `IMAGE_TAG` | `latest` | 镜像标签 |
| `NPM_REGISTRY` | 空 | 构建前端镜像时使用的 npm 镜像，国内网络可设为 `https://registry.npmmirror.com` |

必填项没有设置时 `docker compose` 会直接报错提示。

::: warning 生产环境必须修改密码
`.env.example` 中的密码和密钥只是占位符，正式使用前全部替换为随机的强密码。`MYSQL_ROOT_PASSWORD`、`DB_PASSWORD` 只在 MySQL 数据卷第一次初始化时生效，之后修改 `.env` 不会改变数据库中的密码。
:::

## 镜像说明

### 后端镜像

`docker/backend.Dockerfile`，构建上下文为项目根目录：

- 构建阶段使用 `eclipse-temurin:17-jdk` 和项目自带的 Gradle Wrapper 执行 `:lemon-admin:bootJar`，Gradle 依赖缓存在 BuildKit 缓存中，再次构建不会重新下载；
- 运行阶段使用 `eclipse-temurin:17-jre`，安装了 `fonts-noto-cjk` 中文字体——单据打印由 JasperReports 生成 PDF，排版时需要中文字体测量文字宽度，见 [生产环境配置](./production#中文字体)；
- 默认 `SPRING_PROFILES_ACTIVE=prod`、`TZ=Asia/Shanghai`，上传文件（头像、商品图片）和业务附件保存在 `/data/uploads`、`/data/attachments`（`docker-compose.yml` 中挂载为 `lemon-files` 卷）；在「系统管理 → [存储配置](/manual/system/storage)」中改用对象存储后，新文件保存到对象存储，切换前的旧文件仍在该卷中，迁移完成之前不要删除；
- 后端镜像的健康检查访问 `GET /api/auth/config`，默认启动宽限期为 2 分钟。开发版 Compose 会覆盖该设置，见[群晖 NAS 首次启动](#群晖-nas-首次启动)。

### 前端镜像

`docker/web.Dockerfile`：

- 构建阶段使用 `node:22-alpine` 执行 `npm ci`、`npm run build`（Vite 7 需要 Node 20.19 及以上）；
- 运行阶段使用 `nginx:1.27-alpine`，配置见 `docker/nginx.conf`：前端路由回退到 `index.html`，`/assets/` 静态资源长期缓存，`/api/` 转发到 `backend:8080`，上传上限 105 MB，代理读超时 120 秒（打印、导出等耗时请求），开启 gzip。

Docker 默认网络的地址在 172.16.0.0/12 范围内，属于后端默认信任的内网代理，Nginx 传入的 `X-Forwarded-For` 能被正确识别，登录日志、操作日志中记录的是用户的真实 IP。

## 智能（AI）

使用「智能」模块（AI 问数、智能录入、数据整理、智能报告）时，镜像和 `docker-compose.yml` 不需要额外的环境变量：模型的服务商、API Key 等在「智能 → AI 设置」页面中配置，保存在数据库中。部署上注意：

- **出网**：后端容器要能访问所选服务商的 HTTPS 接口（如 `api.deepseek.com`，见 [生产环境配置](./production#ai)）。Docker 默认网络可以访问外网，宿主机需要经代理上网时，在 `.env` 的 `JAVA_OPTS` 中加上 JVM 代理参数，如 `JAVA_OPTS=-Xms512m -Xmx1g -Dhttps.proxyHost=10.0.0.2 -Dhttps.proxyPort=3128`（客户端不读取 `HTTPS_PROXY` 环境变量）；
- **流式输出**：前端镜像的 `docker/nginx.conf` 中已为 `/api/ai/` 单独配置了一段（关闭代理缓冲、读超时 300 秒，与前端智能录入的等待时间一致），后端的流式接口也返回 `X-Accel-Buffering: no`，AI 问数的回答可以逐字显示。外层还有负责 HTTPS 的反向代理或 CDN 时，同样要关闭它们对 `/api/ai/` 的缓冲，见 [Nginx 配置](./nginx#ai-sse)；
- **接入同一台机器或内网中私有化部署的模型**：接口地址要写容器内能访问的地址（如宿主机的内网 IP），不能写 `localhost`（指向后端容器自身）。

## 构建与推送镜像

`docker/build.sh` 单独构建镜像，适合在构建机上打包、推送到镜像仓库，再在服务器上拉取运行：

```bash
./docker/build.sh                                         # 构建 lemon-erp-backend:latest、lemon-erp-web:latest
./docker/build.sh -t 1.3.1                                # 指定标签
./docker/build.sh -p registry.example.com/lemon/lemon-erp -t 1.3.1 --push    # 构建并推送
./docker/build.sh --npm-registry https://registry.npmmirror.com             # 国内 npm 镜像
./docker/build.sh --platform linux/amd64                  # 在 Apple 芯片的电脑上构建 x86 服务器使用的镜像
```

服务器上只需要 `docker/docker-compose.yml`、`docker/.env` 和 `sql/init.sql`（保持 `../sql/init.sql` 的相对位置），在 `.env` 中设置与推送时相同的 `IMAGE_PREFIX`、`IMAGE_TAG`，然后：

```bash
docker compose pull backend web
docker compose up -d --no-build
```

## 升级

升级前先备份数据库和文件卷（见下文），然后执行 `sql/upgrade` 中部署之后新增的升级脚本（可重复执行，见 [升级与数据备份](./upgrade#数据库变更)），再启动新版本：

```bash
cd lemon-erp
git pull
cd docker
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" lemon_erp' < ../sql/upgrade/20261106_v1.0.0.sql
docker compose up -d --build backend web
```

使用预构建镜像时，把 `.env` 中的 `IMAGE_TAG` 改为新版本号，执行升级脚本后 `docker compose pull && docker compose up -d`。最后在「系统监控 → 缓存监控」中清空「用户权限」「字典数据」「系统参数」缓存。

::: danger 不要删除数据卷
`init.sql` 只在 MySQL 数据卷为空时执行一次。`docker compose down -v` 或删除 `lemon-erp_mysql-data` 卷会**清空全部业务数据**，升级时只需要 `docker compose up -d --build`。
:::

## 备份与恢复

```bash
cd lemon-erp/docker

# 备份数据库
docker compose exec mysql sh -c 'mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines lemon_erp' > lemon_erp_$(date +%F).sql

# 备份上传文件与业务附件
docker run --rm -v lemon-erp_lemon-files:/data -v "$PWD":/backup alpine tar czf /backup/lemon-files_$(date +%F).tar.gz -C /data .

# 恢复数据库
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" lemon_erp' < lemon_erp_2026-10-17.sql
```

`docker-compose.yml` 中设置了项目名 `lemon-erp`，三个数据卷分别为 `lemon-erp_mysql-data`、`lemon-erp_redis-data`、`lemon-erp_lemon-files`，用 `docker volume ls` 查看。

## HTTPS

前端容器只监听 80 端口。需要 HTTPS 时有两种方式：

- 在宿主机或负载均衡器上再放一层负责 HTTPS 的反向代理，转发到 `WEB_PORT`（推荐，证书续期与应用升级互不影响）；
- 修改 `docker/nginx.conf` 增加 443 监听和证书配置，在 `docker-compose.yml` 中挂载证书目录并映射 443 端口，参考 [Nginx 配置](./nginx)。

使用微信小程序时必须启用 HTTPS：小程序正式版只能访问在微信公众平台登记的 HTTPS 域名，小程序的接口地址为 `https://<域名>/api`，经前端容器的 Nginx 转发到后端，见 [生产环境配置 → 微信小程序](./production#微信小程序)。

外层代理需要传递 `X-Forwarded-For`，并且其地址要在后端信任的内网范围内，否则日志中记录的是代理的 IP，见 [常见问题](./faq)。

## 常见问题

**构建很慢或下载失败**：首次构建需要从 Docker Hub、Gradle、Maven Central、npm 下载内容。国内网络可以为 Docker 配置镜像加速，前端使用 `NPM_REGISTRY=https://registry.npmmirror.com`；也可以在网络通畅的机器上用 `build.sh` 构建并推送到私有镜像仓库。

**很多页面提示「系统繁忙」、中文显示为乱码**：MySQL 容器只在第一次启动时执行 `init.sql`，先用 `docker compose logs mysql | grep ERROR` 检查初始化是否中断。出现 `ERROR 1406 (22001) ... Data too long for column` 说明使用的是 2026-12-01 之前的 `init.sql`：镜像里的 mysql 客户端按 latin1 读取脚本，中文被存成乱码，较长的中文字段超长导致脚本中断。更新代码后执行 `docker compose down -v && docker compose up -d --build` 重新初始化（会清空数据库）。

**后端一直不是 healthy**：用 `docker compose logs backend` 查看日志。常见原因是 `.env` 中的 `JWT_SECRET` 少于 32 字节，或修改过数据库密码导致与数据卷中的不一致。

**打印的 PDF 中文排版异常**：确认使用的是 `docker/backend.Dockerfile` 构建的镜像，容器内执行 `docker compose exec backend fc-list :lang=zh` 应有输出。

**页面上的时间前后错位、相差若干小时**：后端与数据库要使用相同的时区（建议都用 `Asia/Shanghai`），否则 SQL 中 `NOW()` 写入的时间（数据库时区）与程序写入的时间（JVM 时区）会错位，同一张表中的时间前后不一致。自带的 `docker-compose.yml` 已给 MySQL 和后端容器都设置了 `TZ=Asia/Shanghai`；使用外部数据库时，请确认数据库的时区与后端一致，并在 `DB_URL` 中带上 `serverTimezone=Asia/Shanghai`，见[常见问题 → 时间相差 8 小时](./faq#时间相差-8-小时)。

**修改了 .env 没有生效**：执行 `docker compose up -d` 重新创建容器；数据库密码只在第一次初始化时生效。
