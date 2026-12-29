# 部署运维

本章介绍柠檬ERP 的打包、生产环境配置、Nginx 反向代理、Docker 部署，以及升级、备份和常见问题。

::: tip 最快的部署方式
服务器上安装了 Docker 时，进入仓库的 `docker/` 目录执行 `cp .env.example .env`（修改密码）和 `docker compose up -d --build` 即可一键启动 MySQL、Redis、后端和前端，见 [Docker 部署](./docker)。下面的内容适用于不使用 Docker、直接在服务器上运行 jar 的部署方式。
:::

## 部署架构

| 组件 | 说明 |
| --- | --- |
| Nginx | 托管前端静态文件 `lemon-web/dist`，把 `/api/` 反向代理到后端；负责 HTTPS |
| 后端 `lemon-erp.jar` | Spring Boot 可执行 jar，默认端口 8080，接口前缀 `/api`，使用 prod 配置 |
| MySQL 8 | 业务库，包含 `init.sql` 创建的业务表和 Flowable 自动创建的 `ACT_*` 表 |
| Redis | 登录会话、权限、字典、参数缓存 |
| 本地磁盘 / 对象存储 | 头像、商品图片（`UPLOAD_PATH`）和业务附件（附件目录）默认保存在本地磁盘，需要持久化和备份；也可以在「系统管理 → 存储配置」中改用阿里云 OSS、腾讯云 COS、MinIO 等 S3 兼容对象存储，见 [生产环境部署 · 文件存储](./production#文件存储) |

微信小程序（`lemon-mp`）发布在微信平台上，不部署到服务器，通过 HTTPS 域名访问同一个 Nginx 的 `/api/`。

请求路径：浏览器 → Nginx（`/` 静态文件，`/api/` 转发）→ 后端 `:8080/api/...` → MySQL / Redis。前端使用 HTML5 History 路由，部署在域名根路径下。

## 服务器要求

| 项目 | 要求 |
| --- | --- |
| 操作系统 | Linux（推荐）、Windows、macOS |
| Java | JRE 17 |
| 字体 | 至少一种中文字体（如 `fonts-noto-cjk`），单据打印排版时使用，见 [生产环境配置](./production#中文字体) |
| MySQL | 8.0 及以上，字符集 utf8mb4 |
| Redis | 6.2 及以上 |
| Nginx | 1.20 及以上 |
| 内存 | 后端建议分配 1GB 以上堆内存（`-Xmx1g`），数据量大、使用商务智能同步时适当增加 |

## 上线检查清单

| 检查项 | 说明 |
| --- | --- |
| 使用 prod 配置 | `--spring.profiles.active=prod` 或 `SPRING_PROFILES_ACTIVE=prod` |
| `JWT_SECRET` | 随机生成，至少 32 字节，妥善保管 |
| 数据库连接串 | 带 `nullCatalogMeansCurrent=true`、`serverTimezone=Asia/Shanghai`，账号有建表权限 |
| Redis | 设置密码；与其他系统共用时使用单独的库 |
| 文件目录 | `UPLOAD_PATH` 和附件目录使用绝对路径，持久化并纳入备份；使用对象存储时确认测试连通、设置好桶的权限，并设置固定的 `LEMON_SECRET_KEY`（可选） |
| Nginx | `/api/` 转发并设置 `X-Forwarded-For`；`client_max_body_size` 调大；启用 HTTPS |
| 时区 | 服务器、JVM、MySQL 时区一致（如 `Asia/Shanghai`），影响单据日期、定时任务执行时间 |
| 中文字体 | 服务器已安装中文字体（`fc-list :lang=zh` 有输出），启动日志中没有「服务器没有能显示中文的字体」的警告；打印一张单据确认 PDF 正常 |
| 默认账号 | 修改 admin 密码，停用 test 账号 |
| 参数设置 | 关闭「登录页显示演示账号」；按需开启登录验证码、密码策略、页面水印 |
| 多实例 | 共享数据库和 Redis，上传目录使用共享存储。定时任务按计划时刻认领，也可单独指定一个调度实例 |
| 微信小程序（使用时） | HTTPS 已备案域名并在公众平台登记为服务器域名；后端设置 `LEMON_MINIAPP_APP_ID` / `LEMON_MINIAPP_APP_SECRET`，审批提醒另设模板 ID，见 [生产环境配置](./production#微信小程序) |
| 智能（AI，使用时） | 后端能访问模型服务商的 HTTPS 接口（需要代理时用 JVM 参数）；Nginx 对 `/api/ai/` 关闭代理缓冲、读超时 300 秒；在「AI 设置」中设置每月 token 上限，只给需要的角色授权，见 [生产环境配置](./production#ai) |
| 备份 | 配置数据库和文件目录的定期备份 |

## 本章内容

| 页面 | 内容 |
| --- | --- |
| [打包](./build) | 后端 jar、前端 dist 的构建 |
| [生产环境配置](./production) | prod 配置、环境变量、启动脚本、systemd 服务、JVM 参数 |
| [Nginx 配置](./nginx) | 静态文件、反向代理、HTTPS、上传大小、真实 IP |
| [Docker 部署](./docker) | 仓库自带的 Dockerfile、docker-compose 一键部署与镜像构建脚本 |
| [PostgreSQL 17](./postgresql) | 空库初始化、Docker Compose、存量 PostgreSQL 库升级及双库验证 |
| [升级与数据备份](./upgrade) | 版本升级步骤、数据库与文件备份建议 |
| [常见问题](./faq) | Flowable 表、`nullCatalogMeansCurrent`、`JWT_SECRET` 长度、`X-Forwarded-For`、ip2region 更新等 |
