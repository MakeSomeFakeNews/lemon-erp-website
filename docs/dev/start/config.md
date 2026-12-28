---
order: 4
---

# 配置说明

后端配置文件在 `lemon-admin/src/main/resources`，业务相关的配置项都以 `lemon.` 开头，由框架层和各模块的 `*Properties` 类或 `@Value` 读取。本页逐项说明全部配置及对应的环境变量。

## 多环境配置

| 文件 | 作用 |
| --- | --- |
| `application.yml` | 公共配置：端口、context-path、上传大小、Flowable、MyBatis-Plus、全部 `lemon.*` 默认值；默认激活 `dev` |
| `application-dev.yml` | 开发环境：本机 MySQL、本机 Redis，全部带默认值，可用环境变量覆盖 |
| `application-prod.yml` | 生产环境：数据库、Redis、JWT 密钥、上传目录全部取环境变量，**没有默认值** |

切换环境：

```bash
java -jar lemon-erp.jar --spring.profiles.active=prod
# 或
SPRING_PROFILES_ACTIVE=prod java -jar lemon-erp.jar
```

所有配置项都可以用 Spring Boot 的标准方式覆盖，优先级从高到低：命令行参数（`--lemon.job.enabled=false`）→ 环境变量（`LEMON_JOB_ENABLED=false`）→ `application-{profile}.yml` → `application.yml`。环境变量名的规则是把配置名中的 `.` 换成 `_`、去掉 `-`、转为大写，如 `lemon.upload.attachment-path` 对应 `LEMON_UPLOAD_ATTACHMENTPATH`。

## 环境变量一览

配置文件中直接引用的环境变量：

| 环境变量 | 对应配置 | dev 默认值 | prod |
| --- | --- | --- | --- |
| `DB_URL` | `spring.datasource.url` | `jdbc:mysql://localhost:3306/lemon_erp?useUnicode=true&characterEncoding=utf8&serverTimezone=Asia/Shanghai&nullCatalogMeansCurrent=true` | 必填 |
| `DB_USERNAME` | `spring.datasource.username` | `root` | 必填 |
| `DB_PASSWORD` | `spring.datasource.password` | `root` | 必填 |
| `REDIS_HOST` | `spring.data.redis.host` | `localhost` | 必填 |
| `REDIS_PORT` | `spring.data.redis.port` | `6379` | 必填 |
| `REDIS_PASSWORD` | `spring.data.redis.password` | 空 | 必填（没有密码时设为空字符串） |
| `REDIS_DATABASE` | `spring.data.redis.database` | `0` | 默认 `0` |
| `JWT_SECRET` | `lemon.jwt.secret` | 内置开发密钥 | 必填，至少 32 字节 |
| `LEMON_SECRET_KEY` | `lemon.secret-key` | 空 | 可选，加密保存平台配置中的密钥（目前为「存储配置」中对象存储的 SecretKey），为空时使用 `JWT_SECRET`；不影响 AI 设置的 API Key |
| `LEMON_AI_SECRET_KEY` | `lemon.ai.secret-key` | 空 | 可选，加密保存 AI 设置中 API Key 的密钥，为空时使用 `JWT_SECRET` |
| `UPLOAD_PATH` | `lemon.upload.path` | `./uploads`（来自 application.yml） | 必填 |
| `LEMON_TENANT_ENABLED` | `lemon.tenant.enabled` | `false` | 默认 `false` |
| `LEMON_TENANT_DB_POOL_SIZE` | `lemon.tenant.database.max-pool-size` | `10` | 可选，每个[租户独立数据库](../architecture/tenant#租户独立数据库)的最大连接数 |
| `LEMON_DEMO_ENABLED` | `lemon.demo.enabled` | `false` | 默认 `false`，搭建对外演示环境时设为 `true` |
| `LEMON_MINIAPP_APP_ID` | `lemon.miniapp.app-id` | 空 | 默认空，使用微信小程序时设置 |
| `LEMON_MINIAPP_APP_SECRET` | `lemon.miniapp.app-secret` | 空 | 默认空，使用微信小程序时设置 |
| `LEMON_MINIAPP_SUBSCRIBE_TEMPLATE_ID` | `lemon.miniapp.subscribe.template-id` | 空 | 默认空，需要审批提醒（订阅消息）时设置 |

前端构建时可选的环境变量：

| 环境变量 | 说明 |
| --- | --- |
| `VITE_COMPANY_NAME` | 打印单据上的默认公司名称（「系统管理 → 企业信息」没有填写企业名称、又未开启 SaaS 时使用），默认「柠檬ERP」。在 `npm run build` 时生效，例如 `VITE_COMPANY_NAME=某某公司 npm run build` |

小程序（`lemon-mp`）编译时的环境变量：

| 环境变量 | 说明 |
| --- | --- |
| `VITE_API_BASE` | 后端接口地址，包含 `/api`，写在 `lemon-mp/.env` 中，默认 `http://localhost:8080/api`；正式版必须是在微信公众平台登记的 HTTPS 域名。H5 调试时设为 `/api` |
| `VITE_PROXY_TARGET` | H5 调试（`npm run dev:h5`）时 `/api` 代理的后端地址，默认 `http://localhost:8080`；可以写在 `.env` 中（`vite.config.js` 用 `loadEnv` 读取），命令行中的环境变量优先 |

## lemon.* 配置项

### lemon.demo：演示模式

对应 `framework/demo/DemoProperties`，详见 [搭建演示环境](../deploy/demo)。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.demo.enabled` | `false`（环境变量 `LEMON_DEMO_ENABLED`） | 开启后所有用户只能查看，不能新增、修改、删除数据 |
| `lemon.demo.allowed-paths` | `/auth/login`、`/auth/logout`、`/auth/im/callback`、`/auth/miniapp/login`、`/auth/miniapp/choose`、`/auth/miniapp/bind`、`/system/message/read`、`/bi/olap/pivot`、`/scm/promotion/preview`、`/wms/location/putaway`、`/system/print/pdf`、`/system/print/jrxml`、`/system/attachment/batch` | 演示模式下仍然放行的非 GET 请求（Ant 风格路径，不含 `/api`）：登录退出、第三方授权登录回调、微信小程序登录（含选择租户、绑定）、标记消息已读，以及用 POST 传参的只读查询（多维分析、促销预览、上架建议、单据打印、批量取附件） |

### lemon.tenant：SaaS 多租户

对应 `framework/tenant/TenantProperties`。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.tenant.enabled` | `false`（环境变量 `LEMON_TENANT_ENABLED`） | 是否开启 SaaS 模式。关闭时只有平台租户，登录不需要填写租户，租户管理菜单隐藏；开启后业务数据按 `tenant_id` 隔离，详见 [SaaS 多租户](../architecture/tenant) |
| `lemon.tenant.ignore-tables` | `sys_menu`、`sys_dict_type`、`sys_dict_data`、`sys_job`、`sys_job_log`、`sys_tenant`、`sys_tenant_database`、`sys_tenant_package`、`sys_tenant_package_menu`、`sys_user_role`、`sys_role_menu`、`sys_role_dept`、`sys_config`、`sys_storage_config`、`sys_miniapp_user` | 不由租户拦截器处理的表：平台共享、没有 `tenant_id` 列的表，以及由程序指定租户的 `sys_dict_data`、`sys_miniapp_user`，在代码中定义。新增平台共享表时在 `TenantProperties` 中登记，一般不在配置文件中修改 |
| `lemon.tenant.database.max-pool-size` | `10`（环境变量 `LEMON_TENANT_DB_POOL_SIZE`） | 每个租户独立数据库的最大连接数，空闲时全部释放。平台库的连接池仍由 `spring.datasource.hikari.*` 配置 |
| `lemon.tenant.database.idle-timeout` | `5m` | 空闲连接的保留时间 |
| `lemon.tenant.database.connection-timeout` | `5s` | 取连接的等待时间，租户库不可用时请求在这段时间后失败 |
| `lemon.tenant.database.refresh-interval` | `1m` | 后台重新读取连接信息的间隔。修改连接、迁移租户后，要等两倍时间才能启用租户，确保所有实例都已换用新的连接 |
| `lemon.tenant.database.sync-interval` | `10m` | 平台的菜单、字典、套餐与租户库的定时对账间隔 |
| `lemon.tenant.database.quiesce-time` | `10s` | 迁移租户时，停用后等待正在处理的请求结束的时间 |
| `lemon.tenant.database.schema-location` | 空 | 租户库的建表脚本，为空时用 jar 中的 `db/init.sql`（PostgreSQL 为 `db/init-postgresql.sql`），也可以写 `file:/路径` |

### lemon.jwt：登录令牌

对应 `framework/config/JwtProperties`（`secret`），`expire-hours` 由系统参数读取。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.jwt.secret` | dev 为内置开发密钥；prod 取 `JWT_SECRET` | JWT 的 HMAC 签名密钥，按 UTF-8 字节计算至少 32 字节（256 位），否则启动失败。修改后所有已签发的 token 失效 |
| `lemon.jwt.expire-hours` | `12` | 系统参数「登录有效期（小时）」的默认值（1~720）。在「参数设置」中修改过后以页面为准 |

`lemon.secret-key`（环境变量 `LEMON_SECRET_KEY`，默认空）：加密保存平台配置中的密钥（目前为「系统管理 → 存储配置」中对象存储的 SecretKey，`framework/crypto/SecretCipher`，AES-256-GCM），为空时使用 `lemon.jwt.secret`。更换后（或没有设置它而更换了 `JWT_SECRET` 后）已保存的 SecretKey 无法解密，需要在存储配置中重新填写。需要单独轮换登录密钥时，先设置固定的 `LEMON_SECRET_KEY`。AI 设置的 API Key 使用单独的 `lemon.ai.secret-key`，见下文 [lemon.ai](#lemon-ai)。

### lemon.security：登录与密码策略默认值

这些配置都是「系统管理 → 参数设置」中对应参数的**默认值**，页面中修改过的参数保存在 `sys_config` 表，以页面为准（见 `framework/setting/Setting`）。

| 配置项 | 默认值 | 对应参数 | 范围 |
| --- | --- | --- | --- |
| `lemon.security.password-min-length` | `8` | 密码最小长度 | 6~32 |
| `lemon.security.login-max-retry` | `5` | 密码错误锁定次数 | 1~20 |
| `lemon.security.login-lock-minutes` | `10` | 锁定时长（分钟） | 1~1440 |
| `lemon.security.password-expire-days` | `0` | 密码有效期（天），0 不限制 | 0~3650 |

### lemon.user

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.user.initial-password` | `Lemon@123` | 系统参数「初始密码」的默认值：人事录用、组织同步自动开通账号时使用，须符合密码策略，首次登录要求修改（自动开通的账号授予内置的普通员工角色 `staff`，见 `SysOrgSyncService`） |

### lemon.cache：缓存实现

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.cache.type` | `redis` | `redis`：`RedisCacheService`（默认，未配置时也是 Redis）；`memory`：`MemoryCacheService`，进程内缓存，只适合本地体验，不支持多实例，重启后会话全部失效 |

### lemon.upload：文件存储

对应 `framework/config/UploadProperties`。这两个目录是**本地磁盘**存储的位置，只在没有设置当前使用的对象存储（「系统管理 → 存储配置」）时用于保存新文件；改用对象存储后，切换前保存在本地磁盘的文件仍从这里读取，直到迁移完成。对象存储在页面中配置，配置文件中没有对应项，见 [文件与附件 · 存储方式](../architecture/file#存储方式)。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.upload.path` | `./uploads`（prod 取 `UPLOAD_PATH`） | 公开文件（头像等）的存储根目录，通过 `/api/files/**` 直接访问，不需要登录 |
| `lemon.upload.attachment-path` | `./attachments` | 业务附件（合同、简历、原始凭证等）的存储目录，不公开访问，只能通过附件接口按业务权限下载。prod 配置中没有覆盖，生产环境建议用 `LEMON_UPLOAD_ATTACHMENTPATH` 指定绝对路径 |

相对路径相对于进程的工作目录。附件单个文件的大小上限在「参数设置 → 文件上传 → 附件大小上限」中配置（默认 20MB，最大 100MB）。

### lemon.job：定时任务调度

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.job.enabled` | `true` | 是否自动调度定时任务（「系统监控 → 定时任务」）。设为 `false` 时不自动执行，仍可在页面上手动执行。多实例部署时只在一个实例上开启，见 [定时任务](../architecture/job) |

### lemon.bi：商务智能

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.bi.etl-cron` | `0 30 1 * * *` | 定时任务「数据仓库同步」的默认 Cron（每天 01:30），设为 `-` 时该任务首次登记为停用。只在任务首次登记到 `sys_job` 时生效，之后以「定时任务」页面的设置为准 |

### lemon.ai：智能（AI） {#lemon-ai}

对应 `modules/ai/AiProperties`，`application.yml` 中没有配置，全部使用代码中的默认值，按需添加或用环境变量覆盖（如 `LEMON_AI_READTIMEOUT=180s`、`LEMON_AI_ALLOWPRIVATENETWORK=true`）。这里只有平台级的超时、并发和批量参数；**大模型服务商、接口地址、API Key、模型、功能开关、每月 token 上限都在「智能 → AI 设置」中按租户配置**，配置文件和环境变量中没有对应项，见 [智能（AI）](../architecture/ai#config)。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.ai.secret-key` | 空（环境变量 `LEMON_AI_SECRET_KEY`） | 加密保存「AI 设置」中 API Key 的密钥（AES-256-GCM），为空时使用 `lemon.jwt.secret`。更换后已保存的 API Key 无法解密，需要在页面重新填写 |
| `lemon.ai.connect-timeout` | `10s` | 连接模型接口的超时 |
| `lemon.ai.read-timeout` | `120s` | 等待模型响应的超时：非流式为整个回答，流式为收到响应头之前 |
| `lemon.ai.max-retries` | `2` | 429（额度不足除外）、5xx、连接失败时的最多重试次数；流式请求只在收到数据前重试 |
| `lemon.ai.retry-backoff` | `1s` | 第一次重试前的等待时间，之后每次翻倍（服务商返回 `Retry-After` 时按它等待，最多 30 秒） |
| `lemon.ai.max-tool-rounds` | `6` | AI 问数一次提问中「模型 → 工具 → 模型」的最多轮数，最后一轮不再提供工具 |
| `lemon.ai.history-messages` | `20` | AI 问数发送给模型的最近历史消息条数 |
| `lemon.ai.stream-idle-timeout` | `60s` | 流式回答开始后超过这么久没有新数据视为超时 |
| `lemon.ai.stream-timeout` | `5m` | 一次流式回答（SSE）的最长时间 |
| `lemon.ai.stream-threads` | `16` | 同时进行的流式回答数，超出时排队（队列 100，满时提示稍后再试） |
| `lemon.ai.allow-private-network` | `false` | SaaS 模式下非平台租户的接口地址是否允许指向本机 / 内网地址（防止借「测试连接」探测内网）；平台租户和单租户部署不受限制 |
| `lemon.ai.cleanse-max-records` | `2000` | 数据整理：一个任务最多读取的记录数，超出时只分析前面的部分 |
| `lemon.ai.cleanse-batch-size` | `40` | 数据整理：规范化建议每次发给模型的记录数 |
| `lemon.ai.cleanse-max-groups` | `100` | 数据整理：一个任务最多交给模型判断的疑似重复组数 |
| `lemon.ai.cleanse-groups-per-call` | `10` | 数据整理：疑似重复每次发给模型的组数 |
| `lemon.ai.cleanse-threads` | `2` | 数据整理：同时执行的任务数，超出时排队 |
| `lemon.ai.cleanse-stale-after` | `30m` | 数据整理：进行中的任务超过这么久没有进展（如服务重启）视为中断，可以重新发起 |

时长的写法为 Spring Boot 的 `Duration` 格式（`90s`、`3m`）。智能报告的线程数（4）、定时生成的时间（周报每周一 7:00、月报每月 1 日 7:30）不是配置项：前者在代码中固定，后者在「系统监控 → 定时任务」中修改（任务 `ai.weeklyReport`、`ai.monthlyReport`）。访问外网模型接口需要的代理、Nginx 超时等部署要求见 [生产环境配置](../deploy/production#ai)。

### lemon.im：第三方集成

对应 `modules/system/im/ImProperties`，只有钉钉、企业微信、飞书开放接口的地址，默认为官方地址，`application.yml` 中只有注释掉的示例，一般不需要配置。应用凭证（AppKey、Secret、AgentId 等）在「系统管理 → 第三方集成」中按租户配置，不放在配置文件中，也没有对应的环境变量。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.im.dingtalk.oapi` | `https://oapi.dingtalk.com` | 钉钉旧版服务端接口（access_token、工作通知、通讯录、群机器人） |
| `lemon.im.dingtalk.api` | `https://api.dingtalk.com` | 钉钉新版接口（用户授权） |
| `lemon.im.dingtalk.login` | `https://login.dingtalk.com` | 钉钉登录授权页 |
| `lemon.im.wecom.api` | `https://qyapi.weixin.qq.com` | 企业微信服务端接口 |
| `lemon.im.wecom.open` | `https://open.weixin.qq.com` | 企业微信客户端内的网页授权 |
| `lemon.im.wecom.login` | `https://login.work.weixin.qq.com` | 企业微信浏览器扫码登录 |
| `lemon.im.feishu.api` | `https://open.feishu.cn` | 飞书服务端接口；Lark 国际版改为 `https://open.larksuite.com` |
| `lemon.im.feishu.accounts` | `https://accounts.feishu.cn` | 飞书授权页；Lark 国际版改为 `https://accounts.larksuite.com` |

需要时也可以用环境变量覆盖，如 `LEMON_IM_FEISHU_API`。详见 [第三方集成](../architecture/im#配置项)。

### lemon.miniapp：微信小程序

对应 `modules/system/miniapp/MiniappProperties`。所有租户共用一个小程序，AppID / AppSecret 是平台级配置，不在「第三方集成」中按租户配置。详见 [微信小程序开发](../guide/miniapp#配置)。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.miniapp.app-id` | 空（环境变量 `LEMON_MINIAPP_APP_ID`） | 小程序 AppID；与 `app-secret` 任一为空时不能用微信登录，也不推送订阅消息 |
| `lemon.miniapp.app-secret` | 空（环境变量 `LEMON_MINIAPP_APP_SECRET`） | 小程序 AppSecret，只通过环境变量提供 |
| `lemon.miniapp.api` | `https://api.weixin.qq.com` | 微信服务端接口地址，一般不修改 |
| `lemon.miniapp.subscribe.template-id` | 空（环境变量 `LEMON_MINIAPP_SUBSCRIBE_TEMPLATE_ID`） | 审批提醒的订阅消息模板 ID，为空时不推送 |
| `lemon.miniapp.subscribe.title-field` | `thing1` | 模板中标题对应的字段名 |
| `lemon.miniapp.subscribe.content-field` | `thing2` | 模板中内容对应的字段名 |
| `lemon.miniapp.subscribe.time-field` | `time3` | 模板中时间对应的字段名 |
| `lemon.miniapp.subscribe.categories` | `APPROVAL` | 推送的站内消息类别（`MessageCategory`），可配置多个 |
| `lemon.miniapp.subscribe.page` | `pages/approval/index` | 点击订阅消息打开的小程序页面 |
| `lemon.miniapp.subscribe.state` | `formal` | 打开的小程序版本：`formal` 正式版、`trial` 体验版、`developer` 开发版 |

### lemon.workflow：工作流

对应 `modules/workflow/config/WorkflowProperties`，`application.yml` 中没有配置，按需添加。

| 配置项 | 默认值 | 说明 |
| --- | --- | --- |
| `lemon.workflow.database-type` | 空（按 JDBC 连接自动识别） | 强制指定 Flowable 的数据库方言，如 `mysql`。只在自动识别不正确时设置（例如使用兼容 MySQL 协议的其他数据库） |

## 其他重要配置

`application.yml` 中的其他配置：

| 配置项 | 值 | 说明 |
| --- | --- | --- |
| `server.port` | `8080` | 后端端口，可用 `SERVER_PORT` 覆盖 |
| `server.servlet.context-path` | `/api` | 所有接口的前缀，前端和 Nginx 都按 `/api` 转发，不建议修改 |
| `server.forward-headers-strategy` | `native` | 从 `X-Forwarded-For` / `X-Forwarded-Proto` 还原客户端 IP 和协议，只信任内网代理，见 [Nginx 配置](../deploy/nginx) |
| `spring.servlet.multipart.max-file-size` | `100MB` | 单个上传文件的上限（附件的实际上限以参数设置为准） |
| `spring.servlet.multipart.max-request-size` | `105MB` | 单次请求的上限 |
| `flowable.database-schema-update` | `true` | 启动时自动创建 / 升级 `ACT_*` 表 |
| `flowable.check-process-definitions` | `false` | 不扫描 `classpath:/processes`，流程定义只由「流程模型」发布 |
| `flowable.history-level` | `audit` | 保留流程、任务、变量、审批意见的历史 |
| `flowable.idm.enabled` / `flowable.eventregistry.enabled` | `false` | 不使用 Flowable 的用户组织和事件注册引擎，用户与组织架构使用系统自己的表 |
| `mybatis-plus.mapper-locations` | `classpath*:mapper/**/*.xml` | 扫描全部模块的 mapper XML |
| `mybatis-plus.configuration.map-underscore-to-camel-case` | `true` | 列名下划线自动映射为驼峰属性 |
| `mybatis-plus.global-config.db-config.id-type` | `auto` | 主键自增 |

prod 中额外设置了 `logging.level.root: info`。

单据打印（JasperReports）没有配置项：纸张、字号、版式都在「系统管理 → 打印模板」中按租户设置，字体与表达式编译器在代码中（`PrintContext`）固定。部署的服务器需要安装中文字体用于排版时测量文字宽度，见 [生产环境配置](../deploy/production#中文字体)。

## 系统参数与配置文件的关系

「系统管理 → 参数设置」中的参数定义在 `framework/setting/Setting` 枚举中，读取顺序为：

1. 页面中修改过的值（`sys_config` 表，平台级，所有租户共用，缓存键 `settings:all`）；
2. 参数声明了配置属性（如 `lemon.security.login-max-retry`）时，取配置文件或环境变量中的值；
3. 都没有时取枚举中的默认值。

| 参数 | 键 | 默认值来源 |
| --- | --- | --- |
| 系统名称 | `sys.name` | 柠檬ERP |
| 登录页显示演示账号 | `sys.showDemoAccount` | true |
| 页面水印 | `sys.watermark` | false |
| 登录验证码 | `captcha.mode` | OFF（可选 每次登录 / 密码输错后） |
| 验证码类型 | `captcha.type` | MATH（算术题，可选 4 位字母数字） |
| 密码错误锁定次数 | `login.maxRetry` | `lemon.security.login-max-retry` |
| 锁定时长（分钟） | `login.lockMinutes` | `lemon.security.login-lock-minutes` |
| 登录有效期（小时） | `session.expireHours` | `lemon.jwt.expire-hours` |
| 同一账号只允许一处登录 | `session.single` | false |
| 密码最小长度 | `password.minLength` | `lemon.security.password-min-length` |
| 密码复杂度 | `password.complexity` | LETTER_DIGIT（字母和数字） |
| 密码有效期（天） | `password.expireDays` | `lemon.security.password-expire-days` |
| 初始密码 | `user.initialPassword` | `lemon.user.initial-password` |
| 附件大小上限（MB） | `upload.attachmentMaxMb` | 20 |

业务代码通过注入 `SettingService` 读取参数，例如 `settings.getInt(Setting.SESSION_EXPIRE_HOURS)`。新增参数时在 `Setting` 中声明即可自动出现在参数设置页面。

「系统管理 → 业务参数」是另一套按租户保存的业务控制规则（超收比例、信用额度控制方式等），不读取配置文件，默认值写在各模块的 `BizRuleProvider` 中，见 [新增业务参数](../guide/biz-rule)。
