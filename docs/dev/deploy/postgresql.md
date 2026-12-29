---
order: 4.5
---

# PostgreSQL 17

::: warning 适用版本
适用于支持 PostgreSQL 的版本，包括 v1.4.1 和当前 `dev`。默认数据库为 [MySQL](../start/env#mysql-8)。后端根据 `DB_URL` 选择驱动、分页语法和工作流方言。
:::

**已有 MySQL 账套请勿直接切换连接。** 以下初始化步骤只适用于新建 PostgreSQL 空库，不会搬迁任何订单、凭证、工作流记录或附件。已经使用 PostgreSQL 的环境请跳到[增量升级](#已有-postgresql-库升级)。

## 生成初始化脚本

从目标版本的 ERP 源码根目录执行以下命令，需要 Python 3.9 或更高版本。直接部署和 Docker Compose 部署都需要先完成这一步。

```bash
python3 scripts/generate_postgresql.py > sql/init-postgresql.sql
```

`sql/init.sql` 是 MySQL 初始化脚本，也是生成器的输入。不要对 PostgreSQL 执行原始 MySQL 脚本。下方两种部署方式任选一种。

## 直接部署

准备 PostgreSQL 17、客户端工具和 Redis。以下示例在本机创建普通应用账号 `lemon` 和 UTF-8 空库 `lemon_erp`。已有合适的账号和空库可跳过前两条命令。

```bash
createuser -h localhost -U postgres --pwprompt lemon
createdb -h localhost -U postgres -O lemon -E UTF8 -T template0 lemon_erp
psql -X -h localhost -U lemon -d lemon_erp -v ON_ERROR_STOP=1 -1 -f sql/init-postgresql.sql
```

请用应用账号导入脚本，让它拥有业务表和在 `public` 下建表的权限。导入遇错会整批回滚。首次启动时，Flowable 会在同一数据库内创建工作流表。

设置以下连接参数后按[生产环境配置](./production)启动应用。

| 环境变量 | 示例或用途 |
| --- | --- |
| `DB_URL` | `jdbc:postgresql://localhost:5432/lemon_erp` |
| `DB_USERNAME` | `lemon` |
| `DB_PASSWORD` | 创建应用账号时设置的密码，通过部署环境注入 |

## Docker Compose

使用支持 `!override` 的 Docker Compose。先在项目根目录[生成初始化脚本](#生成初始化脚本)，再进入 `docker` 目录。首次部署时可复制配置模板，已有 `.env` 请保留。

```bash
cd docker
test -f .env || cp .env.example .env
```

编辑 `.env`，分别设置管理员密码 `POSTGRES_PASSWORD`、应用账号密码 `DB_PASSWORD`、`REDIS_PASSWORD` 和 `JWT_SECRET`。检查配置后启动。

```bash
docker compose -f docker-compose.yml -f docker-compose.postgresql.yml config --quiet
docker compose -f docker-compose.yml -f docker-compose.postgresql.yml up -d --build
```

查看日志、停止和更新时也要同时指定这两个文件。初始化只在独立的 `postgres-data` 空卷上执行。已有数据时修改 `.env` 不会更新库内密码。

## 已有 PostgreSQL 库升级

先备份数据库与附件，并暂停业务写入。使用拥有业务表的账号，按日期执行 [PostgreSQL 增量脚本目录](https://github.com/MakeSomeFakeNews/lemon-erp/tree/dev/sql/upgrade/postgresql) 中尚未应用的变更。不要执行 `sql/upgrade/` 根目录中的 MySQL 脚本。

升级到含业务一致性修复的 `dev` 时，按[升级顺序与核对清单](./upgrade#业务一致性升级)执行。生产与质量脚本在前，同日的业务一致性脚本在后。两个文件均取自 `sql/upgrade/postgresql/`，在项目根目录按需执行未应用的步骤。保留核对结果集。

```bash
psql -X -h localhost -U lemon -d lemon_erp -v ON_ERROR_STOP=1 -f sql/upgrade/postgresql/20261228_production_quality.sql
psql -X -h localhost -U lemon -d lemon_erp -v ON_ERROR_STOP=1 -f sql/upgrade/postgresql/20261228_business_consistency.sql
```

例如，已有 PostgreSQL 测试库升级到支持[拣货出库运费](./upgrade#拣货出库运费升级)的版本时，在 ERP 项目根目录执行以下命令。

```bash
psql -X -h localhost -U lemon -d lemon_erp -v ON_ERROR_STOP=1 -1 \
  -f sql/upgrade/postgresql/20261223_delivery_freight.sql
```

## 验证 MySQL 与 PostgreSQL

以下命令仅用于**本机一次性测试库**。使用对应的初始化脚本分别建库，设置 `DB_URL`、`DB_USERNAME`、`DB_PASSWORD`，连接地址使用 `localhost` 或 `127.0.0.1` 并明确指定端口。

```bash
./gradlew :lemon-admin:bootJar
python3 scripts/check_database.py --delivery --sales
```

脚本会启动打包后的应用，检查登录、租户菜单和业务分页。`--delivery` 会实际创建物料、库存、客户、承运商和订单，分两批拣货出库，核对现付支出和月结应付。`--sales` 还会实测非库存型销售、从订单立项和服务工单收费，并比对制证预览与实际凭证。去掉两个参数可跳过业务单据测试，但仍会写入登录记录及工作流表。
