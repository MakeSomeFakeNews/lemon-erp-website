---
order: 6
---

# 升级与数据备份

## 需要备份的数据

| 数据 | 位置 | 说明 |
| --- | --- | --- |
| 数据库 | MySQL `lemon_erp` 库 | 全部业务数据，以及 Flowable 的 `ACT_*` 表（流程定义、运行中的流程、审批历史），两者必须一起备份和恢复 |
| 上传文件 | `UPLOAD_PATH`（默认 `./uploads`） | 用户头像、商品图片（`material/` 子目录）等 |
| 业务附件 | `lemon.upload.attachment-path`（默认 `./attachments`） | 合同、简历、原始凭证等，数据库中只保存存储路径 |
| 对象存储 | 「存储配置」中使用的桶 | 改用对象存储后的新文件（以及迁移过去的旧文件），按服务商的方式备份（版本控制、跨区域复制等） |
| 配置 | 环境变量文件、`application-prod.yml`（如有外置）、Nginx 配置 | 特别是 `JWT_SECRET`、`LEMON_SECRET_KEY`、`LEMON_AI_SECRET_KEY`（加密数据库中的密钥，丢失后需要重新填写） |

Redis 中只有登录会话和各类缓存，丢失后用户重新登录、缓存自动重新加载，一般不需要备份。

## 数据库备份

使用 `mysqldump` 做逻辑备份，`--single-transaction` 在 InnoDB 下不锁表：

```bash
mysqldump -h127.0.0.1 -ulemon -p --single-transaction --routines --triggers \
  --default-character-set=utf8mb4 lemon_erp | gzip > /backup/lemon_erp_$(date +%F_%H%M).sql.gz
```

定时备份（crontab，每天 02:30，保留 30 天）：

```bash
30 2 * * * /opt/lemon-erp/backup.sh
```

```bash
#!/usr/bin/env bash
# /opt/lemon-erp/backup.sh
set -e
DIR=/backup/lemon-erp
mkdir -p "$DIR"
mysqldump -h127.0.0.1 -ulemon -p"$DB_PASSWORD" --single-transaction --routines --triggers \
  --default-character-set=utf8mb4 lemon_erp | gzip > "$DIR/db_$(date +%F).sql.gz"
tar czf "$DIR/files_$(date +%F).tar.gz" -C /data/lemon-erp uploads attachments
find "$DIR" -type f -mtime +30 -delete
```

建议：

- 备份文件保存到另一台服务器或对象存储，不要只放在同一台机器上；
- 数据量大时可以使用 Percona XtraBackup 等物理备份工具，或开启 binlog 做时间点恢复；
- 定期在测试环境做恢复演练，确认备份可用；
- 数据库和附件目录在同一时间点备份，避免附件记录与文件不一致。

商务智能的数据仓库表（`bi_fact_*`）由同步任务全量重建，丢失后在「数据仓库」中重新同步即可。

## 恢复

```bash
# 停止后端，避免恢复过程中写入
systemctl stop lemon-erp

mysql -uroot -p -e "DROP DATABASE lemon_erp; CREATE DATABASE lemon_erp DEFAULT CHARSET utf8mb4"
gunzip < /backup/lemon-erp/db_2026-10-16.sql.gz | mysql -uroot -p lemon_erp
tar xzf /backup/lemon-erp/files_2026-10-16.tar.gz -C /data/lemon-erp

systemctl start lemon-erp
```

恢复后清理 Redis 中的缓存（只按前缀删除，不要 `FLUSHDB` 影响其他系统）：

```bash
redis-cli -a 密码 --scan --pattern 'login:perms:*' | xargs -r redis-cli -a 密码 del
redis-cli -a 密码 --scan --pattern 'dict:*' | xargs -r redis-cli -a 密码 del
redis-cli -a 密码 del settings:all
```

## 版本升级

### 升级前

1. 阅读新版本的更新说明，确认是否有数据库结构变更、配置项变更；
2. 在测试环境用生产数据的副本完整演练一次升级；
3. 备份数据库和文件目录；
4. 选择业务低峰期，提前通知用户（升级期间服务短暂不可用，用户需要重新登录的情况见下文）。

### 拣货出库运费升级

::: warning 仅适用于开发版
[问题 #199](https://github.com/MakeSomeFakeNews/lemon-erp/issues/199) 的修复在 ERP 的 `dev` 分支，**v1.3.1 无需执行这次升级**。新安装直接使用对应数据库的最新初始化脚本。
:::

已有测试库更新到此版本时，先备份并暂停业务写入。选用与数据库匹配的脚本，执行成功后同步更新后端和前端。

| 数据库 | 增量脚本 |
| --- | --- |
| MySQL | [`sql/upgrade/20261223_delivery_freight.sql`](https://github.com/MakeSomeFakeNews/lemon-erp/blob/b94c45793f2d744135655b522c0c57b42a665d8f/sql/upgrade/20261223_delivery_freight.sql) |
| PostgreSQL | [`sql/upgrade/postgresql/20261223_delivery_freight.sql`](https://github.com/MakeSomeFakeNews/lemon-erp/blob/b94c45793f2d744135655b522c0c57b42a665d8f/sql/upgrade/postgresql/20261223_delivery_freight.sql)，见[执行命令](./postgresql#已有-postgresql-库升级) |

脚本新增销售订单默认运费结算方式，以及发运单的结算方式、付款账户和费用支出单关联。可重复执行，**不会自动冲销历史应付单**。请按原出库单、发运单和付款记录核对受影响的单据，避免重复付款。

### 项目税率和库存属性升级

::: info 仅限开发版
适用于 ERP 的 `dev` 分支。v1.3.1 用户继续使用正式版时无需执行。新建空库使用对应数据库的最新初始化脚本即可。
:::

旧版数据库升级时，先备份并暂停写入。按当前数据库类型选择下表中的一列，执行尚未应用的脚本后，更新后端、Web 和小程序。若还没有应用[拣货出库运费升级](#拣货出库运费升级)，请先完成该步骤。

| 变更 | MySQL | PostgreSQL |
| --- | --- | --- |
| [项目税率](../../manual/pm/project#项目税率从哪里来) | [20261224_project_tax.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261224_project_tax.sql) | [20261224_project_tax.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261224_project_tax.sql) |
| [库存属性](../../manual/wms/material#库存属性) | [20261224_material_stock.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261224_material_stock.sql) | [20261224_material_stock.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261224_material_stock.sql) |

两组脚本均可重复执行。项目税率脚本只移除固定的 6% 数据库默认值。库存属性脚本将现有物料保留为库存型，产品类型为「服务」的也不会自动转换。升级后建议在测试环境核对原项目税率、物料库存属性、混合销售出库和制证预览。制证预览与群晖健康检查不涉及表结构变更。

### 生产与质量功能升级

新建空库直接使用对应数据库的最新初始化脚本，不需要执行本节。

先备份并暂停写入，完成上面几项升级后，按下表**从上到下**的顺序执行当前数据库类型的脚本，再更新后端、Web 和小程序，最后清空「用户权限」「字典数据」缓存。

| 变更 | MySQL | PostgreSQL |
| --- | --- | --- |
| 不合格品按数量拆分处置、录入挑选结果，「撤销报工」按钮。升级时**正在审批**的返工处置没有保存入库仓库，需要拒绝或撤回后重新评审 | [20261227_mes_qms_fix.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_qms_fix.sql) | [20261227_mes_qms_fix.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_qms_fix.sql) |
| 检验单不良明细，不合格品、8D 关联服务工单。必须在 `mes_qms_fix` 之后执行 | [20261227_qms_defect_ticket.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_qms_defect_ticket.sql) | [20261227_qms_defect_ticket.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_qms_defect_ticket.sql) |
| 自动检验任务（待检状态）、批次追溯菜单 | [20261227_qms_task_trace.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_qms_task_trace.sql) | [20261227_qms_task_trace.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_qms_task_trace.sql) |
| 工序委外、加工费应付与成本 | [20261227_wo_op_outsource.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_wo_op_outsource.sql) | [20261227_wo_op_outsource.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_wo_op_outsource.sql) |
| MRP 分时段计算、需催交 | [20261227_mrp_bucket.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mrp_bucket.sql) | [20261227_mrp_bucket.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mrp_bucket.sql) |
| 倒冲领料 | [20261227_wo_backflush.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_wo_backflush.sql) | [20261227_wo_backflush.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_wo_backflush.sql) |
| 派工、我的任务 | [20261227_mes_dispatch.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_dispatch.sql) | [20261227_mes_dispatch.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_dispatch.sql) |
| 出货检验 | [20261227_qms_oqc.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_qms_oqc.sql) | [20261227_qms_oqc.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_qms_oqc.sql) |
| 设备点检 | [20261227_mes_equipment_check.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_equipment_check.sql) | [20261227_mes_equipment_check.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_equipment_check.sql) |
| 生产分班次 | [20261227_mes_shift.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_shift.sql) | [20261227_mes_shift.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_shift.sql) |
| 检验单记录报工已撤销的数量，不再用于完工入库 | [20261227_mes_report_fqc.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_report_fqc.sql) | [20261227_mes_report_fqc.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_report_fqc.sql) |
| 报工与成品检验单按数量对应 | [20261227_mes_report_inspection.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_report_inspection.sql) | [20261227_mes_report_inspection.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_report_inspection.sql) |
| 重复送检的数量不放行，完工入库单记录退料已冲减的成本 | [20261227_mes_fqc_return.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261227_mes_fqc_return.sql) | [20261227_mes_fqc_return.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261227_mes_fqc_return.sql) |
| 出货检验不合格、但没有冻结的数量（检验单新字段 `unfrozen_qty`） | [20261228_mes_oqc_unfrozen.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261228_mes_oqc_unfrozen.sql) | [20261228_mes_oqc_unfrozen.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261228_mes_oqc_unfrozen.sql) |
| 出货检验按库位记录的实物台账（新表 `mes_oqc_lot`）。执行过开发版 `mes_oqc_recheck` 脚本的库，已拣货还没有出库的发货通知须重新检验 | [20261228_mes_oqc_lot.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261228_mes_oqc_lot.sql) | [20261228_mes_oqc_lot.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261228_mes_oqc_lot.sql) |
| 检验单记录录入时各库位的拣货数量（检验单新字段 `pick_snapshot`）。升级前保存的出货检验草稿须重新保存后再确认 | [20261228_mes_oqc_snapshot.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261228_mes_oqc_snapshot.sql) | [20261228_mes_oqc_snapshot.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261228_mes_oqc_snapshot.sql) |
| 出货检验的实物台账按序列号逐件记录（`mes_oqc_lot` 新字段 `serial_no`）。执行过开发版脚本的库，序列号管理的物料已拣货还没有出库的发货通知须重新检验 | [20261228_mes_oqc_serial.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/20261228_mes_oqc_serial.sql) | [20261228_mes_oqc_serial.sql](https://github.com/MakeSomeFakeNews/lemon-erp/blob/dev/sql/upgrade/postgresql/20261228_mes_oqc_serial.sql) |

脚本都可以重复执行，新功能默认不启用，已有的工单、检验单、物料设置不变：

- 新菜单、按钮已按职责授权给内置角色，租户套餐中有对应原有页面（生产工单、设备维护、SPC 控制图等）的自动加入。**自定义角色**需要手工勾选，例如工人使用的角色要勾选「我的任务」「点检录入」；
- 升级后，勾选了「来料检验」「完工需成品检验」的物料和需要首件检验的工序，会自动生成检验任务，质检员不用再手工新增；
- 升级前的报工与检验单没有数量对应关系，第一次操作该工单时按先后顺序推定；送检数量多于报工时，优先按不合格的计算，撤销这些报工时请人工核对是哪一批；
- 物料启用倒冲后，最后一次完工入库之后才报工报废的，报废耗用的倒冲物料不会自动扣减，需要盘点调整；
- MRP 运算弹窗默认改为**按周**计算，同一物料可能出现多行。需要和以前一样时选择「合并计算」。

### 取消反记账

升级后已记账的凭证只能[红字冲销](../../manual/fin/voucher#红字冲销)。习惯用反记账改错的会计，升级前请先了解新的更正方法。需要用反记账处理的凭证，在升级前处理完。

### 数据库变更

以下脚本列表和 MySQL 命令仅适用于 MySQL。PostgreSQL 使用[独立的升级目录](./postgresql#已有-postgresql-库升级)。

`sql/init.sql` 是全量的建表与初始数据脚本，**不能在已有数据的库上执行**（会删除全部表）。已有数据库的升级使用仓库 [`sql/upgrade`](https://github.com/MakeSomeFakeNews/lemon-erp/tree/main/sql/upgrade) 目录中的增量脚本（每个 [Release](https://github.com/MakeSomeFakeNews/lemon-erp/releases) 的附件和 Docker 部署包中也有）：

| 脚本 | 说明 |
| --- | --- |
| `20261106_v1.0.0.sql` | 开源首版（2026-10-16）升级到 v1.0.0，这段时间内任一版本的代码部署的数据库都可以直接执行 |
| `20261108_order_discount.sql` | 整单优惠 / 抹零：订单、报价单的整单优惠金额，订单明细的已出入库金额、已退款金额和优惠分摊额（按历史出入库单回填），订单变更前后的整单优惠，订单关闭时的尾差调整（应收应付来源增加「订单尾差调整」） |
| `20261108_price_region.sql` | 客户区域改为业务字典 `scm_region`：已有区域文本与字典名称相同的换成键值，其余取值按租户写入字典后换成键值 |
| `20261108_settlement.sql` | 应收应付：收付款折让 / 抹零、多收转预收预付、外币预收预付（历史冲抵记录回填单据一方的本位币金额）、冲账单（菜单「冲账单」、业务字典「冲账项目」）、应付坏账按钮 |
| `20261108_stock_cost.sql` | 实时库存成本：物料移动加权平均成本、库存流水和出入库明细的成本价（按历史单据和成本核算单价回填并标记为近似成本）、盘盈成本价、库存查询「查看成本金额」按钮；完工入库的料工费口径、完工后退料、工单关闭转出成本 |
| `20261109_gm_order_close.sql` | 总经理角色增加「采购订单关闭」「销售订单关闭」按钮权限（各租户按角色编码） |
| `20261109_role_perms.sql` | 内置角色权限补齐：质量工程师补齐员工自助、费用报销、借款申请；销售员增加服务工单处理、市场活动维护；新增菜单「项目 → 我的工时」并授权普通员工；新增内置角色「销售经理」（各租户按角色编码，非平台租户以套餐为上限） |
| `20261109_system_bugs.sql` | 缺陷修复：在途调拨的收货日期（历史单据取收货时间的日期）；工作中心所属车间（工单的数据权限部门取第一道工序工作中心的车间）；金额为 0 的应收应付单改为已核销 |
| `20261109_notice.sql` | 通知公告：公告、发布范围、接收人与阅读记录三张新表，公告状态、发布范围（系统字典）和公告类型（业务字典，平台和已有租户各一份），站内消息类别「公告」，菜单「系统管理 → 通知公告」及内置角色授权 |
| `20261109_ecn_approver.sql` | 工程变更记录批准人（`mes_ecn.approve_by`），详情的「批准」显示批准人和时间；已批准的历史变更单没有批准人，只显示批准时间 |
| `20261110_arap_issue50.sql` | 应收应付（issue #50）：收付款中冲抵预收预付（收付款单和核销明细增加冲抵金额，新表登记收付款选用的预收预付，预收预付的冲抵记录关联收付款单）；收付款草稿（收付款状态增加「草稿」，字典「审批状态」增加「草稿」，是否启用由业务参数「收付款先存草稿」控制，默认关闭）；按钮「收款单确认」「付款单确认」，随套餐加入，已有收款单 / 付款单新增权限的角色同时授权。往来汇总、来源单据穿透不需要改库 |
| `20261110_ecn_flow.sql` | 工程变更审批的内置示例流程（`mes_ecn`，未发布）增加条件分支：变更原因为客户要求、质量问题或用料变更 ≥ 5 项时总经理审批（流程变量新增 `itemChanges` 用料变更项数、`opChanges` 工序变更项数）；只更新从未发布、从未修改过的模型，各租户按角色编码对应本租户的岗位角色，已调整或已发布的模型保持不变。项目月结迟审批工时入账、合同已回款口径、分批预留合并不需要改库 |
| `20261110_mes_issue49.sql` | 生产制造（issue #49）：工单报工报废数量（按已有报工的各工序报废数回填），已有完工入库且完工 + 报废已达到数量的在制工单改为已完工（完工时间取最后一次完工入库或报工的时间）；工单计划完工日期索引；菜单「生产制造 → 生产统计」（人员计件统计、工序产量统计、工单完成情况、产品产量汇总、用料差异分析），包含生产工单的套餐及其租户管理员随套餐加入，内置角色按编码授权（平台以外的租户以套餐为上限）。业务参数「完工入库领料校验」（默认提示）不需要改库 |
| `20261110_other_income_rebate.sql` | 现金银行与返利：其他收支（收支类别、其他收入单 / 费用支出单三张新表；管理费用下增加业务招待费、水电费、租赁费、快递费明细科目；平台和已有租户各复制一份内置收支类别）；账户调拨的手续费承担方（已有数据为转出账户）；返利协议的种类、计算方式和供应商（已有数据为销售返利、阶梯比例）及返利项目新表，应收应付来源「销售返利」改名为「返利」；相关字典，凭证来源增加「其他收支」；菜单「财务 → 资金与费用 → 其他收支」和「供应链 → 采购 → 采购返利」，随套餐加入、内置角色按编码授权 |
| `20261110_trade_discount_freight.sql` | 整单优惠不改变价格体系：出入库单记录本单分摊的整单优惠，明细记录优惠前单价和分摊额（按订单明细的分摊额回填已有单据，并按优惠前单价重算受影响的价格记忆）；询价单的供应商整单优惠承诺（新表）；采购入库运费（运费、承担方、承运供应商，应收应付来源「采购运费」）；发运单运费承担方（默认本公司承担，与原来一致）及代垫运费应收单；系统字典「运费承担」。销售毛利扣坏账、运费的口径只是查询，不需要改库 |
| `20261111_fund_transfer_fields.sql` | 账户调拨（issue #66）：经办人、票据号码（可空）；手续费承担方改称「手续费支付账户」（系统字典 `fin_fee_bearer` 改名，取值名称改为「转出账户支付」「转入账户支付」，只改仍为原名称的）。手续费单独生成凭证分录（出纳日记账中作为支付账户的一笔支出）、收支汇总单列调拨手续费只是程序变化，已有调拨的凭证保持原样 |
| `20261111_print_formats.sql` | 打印模板多格式（issue #96）：同一单据可以有多份打印格式，`sys_print_template` 增加格式名称、是否默认、排序、状态（`name` / `is_default` / `sort` / `status`），唯一键改为 (`template_key`, `name`, `tenant_id`)，已有的模板成为各单据的默认格式「标准格式」；平台和已有租户的销售出库单预置示例格式「发货单（不含价格）」（标题「发货单」，隐藏单价、税率、金额，不作为默认，已存在同名格式时跳过），还没有修改过销售出库单模板的租户同时保存一份默认的标准格式（配置为空，与原默认版式一致），修改过的保留原配置作为默认格式。只修改这一张表，与其他 20261111 脚本没有依赖，见 [多份打印格式](../guide/doc-no-print#多份打印格式) |
| `20261111_purchase_discount_freight.sql` | 采购入库的订单优惠、运费、承运商（issue #68）：引用订单的采购入库可修改本单订单优惠，记录与按订单分摊之差（`scm_trade_doc.discount_adjust`，已有单据为 0）；采购运费的入账方式（`scm_trade_doc.freight_cost`，已有带运费的入库单为计入存货成本 `INVENTORY`）；供应商的物流公司标识和营运路线（`scm_supplier.logistics` / `routes`），已被用作承运商（采购入库承运商、发运单运费结算供应商）的供应商标记为物流公司。业务参数「本公司承担的采购运费计入」（`scm.purchaseFreight.cost`，默认存货成本）、凭证科目「采购运费（计入当期费用时）」使用默认值，不需要改库 |
| `20261111_quick_lookup.sql` | 商品速查（issue #97）：菜单「供应链 → 销售 → 商品速查」（`scm:quickLookup:list`，Web 与小程序共用），包含「商品价格」页面的套餐随之加入，各租户的普通用户、总经理、采购员、销售员、仓库管理员、销售经理按角色编码授权（非平台租户以套餐为上限），已有商品价格页面的租户管理员同时授权。价格按已有权限过滤（进货类看采购订单 / 采购入库查看权限，库存均价看「查看成本金额」，售价类看报价 / 销售订单 / 销售出库查看权限），不新增按钮；用户选择显示的价格保存在个人设置 `quickLookup`（`sys_user_setting`）。只插入菜单和授权，与其他 20261111 脚本没有依赖，见 [商品速查](../guide/pricing#商品速查) |
| `20261111_scm_partner_merge.sql` | 往来单位合并与关联（issue #95）：供应商的关联客户（`scm_supplier.customer_id`，一对一，唯一约束 `uk_supplier_customer`）、已合并标记（`scm_supplier.merged_to` / `scm_customer.merged_to`），已有数据为空；应收应付对冲（新表 `fin_netting` / `fin_netting_item`）；按钮「客户合并」「供应商合并」（`scm:customer:merge` / `scm:supplier:merge`）、「应收应付对冲」「删除对冲单」（`fin:netting:add` / `fin:netting:remove`），包含对应页面的套餐加入，有客户 / 供应商删除权限的角色（销售员除外）授权合并，有应收单删除权限的角色和能查看应收管理的会计授权对冲；系统字典「凭证来源」增加「应收应付对冲」`NETTING`。`customer_id` 加在 `routes`（由 `20261111_purchase_discount_freight.sql` 新增）之后，文件名排在它之后。可重复执行。升级后清空「用户权限」「字典数据」缓存，见 [往来单位合并](../architecture/integration#往来单位合并) |
| `20261111_search_key.sql` | 下拉列表远程搜索与模糊检索（issue #86）：物料、客户、供应商增加检索列 `search_key`（`wms_material` / `scm_customer` / `scm_supplier`，由编码、名称、规格、条码 / 联系人、电话计算的去掉分隔符的小写串、数字串、拼音首字母），已有列时跳过。拼音无法在 SQL 中计算，脚本只加列，已有数据的检索列为空：**新版后端首次启动后在后台自动补算**（只处理为空的行、按主键分批、可重复执行，不影响启动和使用），补算完成前只能按编码、名称等原字段搜索，拼音首字母和去掉分隔符的缩写暂时搜不到。只给早已存在的三张表加列，与其他 20261111 脚本没有依赖 |
| `20261111_supplier_routes.sql` | 供应商营运路线加长（issue #81）：`scm_supplier.routes` 从 VARCHAR(255) 加长到 VARCHAR(1000)，已加长的跳过；列不存在时直接按 1000 新增 |
| `20261111_trade_draft.sql` | 进销存单据草稿与审核（issue #68）：新表 `scm_trade_draft` / `scm_trade_draft_item`（采购入库 / 退货、销售出库 / 退货的草稿，审核后生成出入库单并删除）；出入库单的审核人、审核时间（`scm_trade_doc.post_by`、`post_time`，已有单据取制单人、创建时间）；菜单「采购入库审核」等 4 个审核按钮（`scm:{purchaseIn,purchaseReturn,salesOut,salesReturn}:post`），包含对应页面的套餐加入，有新增按钮的角色和能查看页面的会计角色同时授权。是否启用由业务参数「进销存单据先存草稿」（`scm.tradeDoc.draft`，默认关闭）控制 |
| `20261111_trade_freight.sql` | 销售出库、销售退货、采购退货的运费（issue #72、#73）：出入库单和草稿的付给承运商方式、现付付款账户（`scm_trade_doc` / `scm_trade_draft` 的 `freight_settle`、`freight_account_id`），出入库单生成的往来单位代垫运费单据、费用支出单（`scm_trade_doc.freight_partner_bill_id`、`freight_io_id`），已有单据为空；其他收支单的来源单据（`fin_io_doc.source_type` / `source_id` / `source_no`，索引 `idx_io_doc_source`）；收支类别的内置标识（`fin_io_category.code`，唯一键 `uk_io_category_code`），平台和已有租户各增加内置类别「销售运费」「代垫运费」（科目取该租户凭证科目设置中的销售运费 / 代垫运费，没有设置按编码 6601 / 1221；已有同名支出类别时直接标记为内置）；应收应付单、供应商对账单明细的来源字段加长到 32（`fin_bill.source_type`、`fin_supplier_statement_line.source_type`）；系统字典「运费结算方式」`scm_freight_settle`，应收应付来源增加「销售运费」`SALES_FREIGHT`、「销售退货运费」`SALES_RETURN_FREIGHT`、「采购退货运费」`PURCHASE_RETURN_FREIGHT`。要给草稿表加列，按文件名顺序排在 `20261111_trade_draft.sql` 之后执行 |
| `20261111_trade_tax_rate.sql` | 税率（issue #82）：字典数据的扩展值（`sys_dict_data.ext_value`，业务模块为个别字典声明扩展值时使用）；业务字典「发票类型」`scm_invoice_kind`（开票类型，扩展值为税率：专票 13% / 9% / 6%、普票 13% / 3% / 1%、不开票 0%，平台和已有租户各一份，已有的取值不覆盖，租户可自行增加）；采购 / 销售订单、销售报价单、出入库草稿的发票类型（`scm_order` / `scm_quotation` / `scm_trade_draft` 的 `invoice_kind`，已有单据为空）。修改了草稿表，文件名排在 `20261111_trade_draft.sql` 之后。业务参数「默认税率」（`scm.defaultTaxRate`，默认 13%，与原来一致）不需要改库。**升级后清空「字典数据」缓存**（删除 Redis 中的 `dict:*`），字典数据才会带上扩展值 |
| `20261111_user_setting.sql` | 界面个性化：用户个人设置（新表 `sys_user_setting`，每个用户每项一行，内容为 JSON 对象，只能本人读写），保存界面设置（主题模式、主题色、布局、多标签页、紧凑模式等），换浏览器 / 设备登录后恢复；只新建一张表，与其他 20261111 脚本没有依赖，见 [界面设置](../guide/ui-settings#保存) |
| `20261111_wms_material_category.sql` | 物料（商品）多级分类：新表 `wms_material_category`（每个租户一份，物料等仍按分类编码关联），物料表增加分类索引；各租户的业务字典 `wms_material_category` 迁为一级分类（编码 = 原键值、名称 = 原标签，排序、状态、内置标记沿用，已有物料和检验方案、促销、提成规则、凭证科目设置中的分类不变；物料上有、字典中已删除的编码补为一级分类，缺少的内置分类从平台补上），然后删除该业务字典（分类改在「物料管理」左侧的分类树中维护）；按钮「物料分类维护」（`wms:material:category`），包含物料管理的套餐加入，有物料修改权限的角色同时授权。**升级后清空「字典数据」缓存**（缓存监控中清空，或删除 Redis 中的 `dict:*`），清除原物料分类字典的旧缓存 |
| `20261111_wms_material_image.sql` | 物料资料（issue #94）：商品图片（新表 `wms_material_image`，排序最小的为主图；物料表增加主图 URL `wms_material.image_url`，已有物料为空）。图片文件存在公开文件目录 `lemon.upload.path/material/`（与头像相同，通过 `/api/files/**` 访问），**部署时保证该目录持久化**（Docker 部署已挂载在 `lemon-files` 卷中），并纳入文件备份。复制物料、批次管理的启用 / 停用不需要改库。只给物料表加列并新建一张表，与其他 20261111 脚本没有依赖（按文件名排在 `20261111_wms_material_category.sql` 之后），见 [物料资料与批次管理](../guide/material) |
| `20261112_stock_limit.sql` | 库存上下限与积压分析（issue #111）：物料增加库存上限（`wms_material.max_stock`）和库存预警方式（`alert_mode`，`TOTAL` 按总库存，默认，与原来的安全库存预警一致；`WAREHOUSE` 分仓库），新表 `wms_material_warehouse_limit`（物料 × 仓库的下限、上限）；原有的安全库存即库存下限，数据不变；系统字典「库存预警方式」`wms_stock_alert_mode`；菜单「积压分析」（供应链 → 进销存报表，`bi:jxc:overstock`，包含商品分析的套餐加入，内置角色普通用户、总经理、会计、采购员、仓库管理员授权，其他租户有商品分析的管理员也加入）。与其他脚本没有依赖。**升级后清空「用户权限」「字典数据」缓存**（缓存监控中清空，或删除 Redis 中的 `login:perms:*`、`dict:*`），见 [物料资料 · 库存上下限](../guide/material#库存上下限)、[进销存报表开发 · 积压分析](../guide/jxc-report#积压分析) |
| `20261112_transfer_price.sql` | 调拨的同价 / 差价调拨与调拨费用（issue #104）：调拨单表头增加调拨价格（`wms_stock_doc.transfer_pricing` / `price_level` / `price_factor`）、调出成本金额与调拨金额（`cost_amount`、`transfer_amount`）、调拨费用（`fee`、`fee_settle`、`fee_account_id`、`fee_carrier_id`、`fee_io_id`、`fee_bill_id`），明细增加调拨价、调拨金额（`wms_stock_doc_item.transfer_price`、`transfer_amount`）；已有调拨单按同价调拨回填（明细的调出成本价、调拨价 = 调出仓库流水的成本单价，表头金额为明细合计，调拨流水没有业务单价的记为成本单价）；平台和已有租户增加内置收支类别「调拨费用」`TRANSFER_FEE`（科目取凭证科目设置中的调拨费用，没有时按编码 6601；已有同名支出类别时直接标记为内置）；应收应付来源（系统字典 `fin_bill_source`）增加「调拨费用」`TRANSFER_FEE`。存货成本不变；与其他脚本没有依赖（按文件名排在全部 `20261111_` 脚本之后）。**升级后清空「字典数据」缓存**（缓存监控中清空，或删除 Redis 中的 `dict:*`），见 [实时库存成本 - 调拨价格与调拨费用](../guide/stock-cost#调拨价格与调拨费用) |
| `20261115_check_dynamic.sql` | 动态盘点（issue #115）：盘点单「选择商品」按物料 + 仓库 + 发生时间查询库存流水（某段时间内有过变动的物料、最近变动时间），库存流水增加索引 `wms_stock_flow.idx_flow_material_wh`（`material_id, warehouse_id, create_time, biz_type`），**流水多时加索引需要一些时间**，建议在业务低峰执行。只加索引、没有数据变更，可重复执行，与其他脚本没有依赖，见 [物料资料与批次管理 · 选择商品与动态盘点](../guide/material#选择商品与动态盘点) |
| `20261115_stock_analysis.sql` | 库存分析（issue #116）：菜单「周转分析」「滞销畅销」「库存预警」（供应链 → 进销存报表，菜单 385–387，`bi:jxc:turnover` / `bi:jxc:salesRate` / `bi:jxc:stockAlert`），包含积压分析的套餐加入，内置角色普通用户、总经理、会计、采购员、仓库管理员按角色编码授权（与积压分析相同），其他租户有积压分析的管理员也加入。只增加菜单和授权、没有表结构变更，可重复执行；需要先执行 `20261112_stock_limit.sql`，与同日的 `20261115_check_dynamic.sql` 没有依赖。**升级后清空「用户权限」缓存**（缓存监控中清空，或删除 Redis 中的 `login:perms:*`），见 [进销存报表开发 · 库存分析](../guide/jxc-report#库存分析) |
| `20261117_transfer_transit.sql` | 在途调拨的分批验收与差异处理（issue #124）：调拨单增加预计到达日期、原调拨单（`wms_stock_doc.expected_date`、`origin_id`，索引 `idx_stock_doc_origin`），状态增加「部分到货」`PARTIAL`、「验收异常」`EXCEPTION`；明细增加在途进度（`wms_stock_doc_item.received_qty` / `diff_qty` / `returned_qty` / `lost_qty`）；库存流水增加业务日期 `wms_stock_flow.biz_date`（报表的调入流水日期改为按它统计）；新表调拨验收单 `wms_transfer_receipt` / `wms_transfer_receipt_item`、差异 `wms_transfer_diff`。已有数据：**已收货的在途调拨视为全部验收完成**（明细已验收 = 数量，补一张验收单，单号为 DR + 调拨单号，调入流水的业务日期回填为原收货日期），在途未收货的按新流程继续（剩余全部为未到量）。字典：单据状态增加「部分到货」「验收异常」，新增系统字典「调拨差异类型」`wms_transfer_diff_type`、「调拨差异处理」`wms_transfer_resolution`；按钮「调拨收货」改名「调拨验收入库」，新增「调拨差异处理」（1326，`wms:transfer:resolve`），包含调拨单页面的套餐加入，有调拨验收入库权限的角色同时授权。可重复执行，与其他脚本没有依赖。**执行后清空「用户权限」「字典数据」缓存**（`login:perms:*`、`dict:*`），见 [实时库存成本 · 在途调拨](../guide/stock-cost#在途调拨) |
| `20261118_customer_statement.sql` | 客户对账单（issue #134）：新表 `fin_customer_statement` / `fin_customer_statement_line`（按客户 + 期间生成的往来对账快照：期初、本期应收、收款、折让、对冲、期末和逐笔明细，发送后客户在经销商门户确认或提出异议，单号规则 `KDZ`）；菜单「客户对账」（财务 → 应收应付，排在供应商对账之后，`fin:customerStatement:list`，按钮 `add` / `edit` / `remove`）、经销商门户「对账单」（`dealer:statement:list`，按钮 `dealer:statement:confirm`）；包含供应商对账的套餐加入客户对账，包含「我要订货」的套餐加入门户对账单；内置角色普通用户、总经理、出纳查看，会计全部，经销商角色查看和确认，其他租户的管理员按套餐加入；字典 `fin_statement_status` 的说明改为「供应商 / 客户对账单的状态」。与其他脚本没有依赖。**执行后清空「用户权限」缓存**（`login:perms:*`） |
| `20261118_cash_account.sql` | 资金账户（issue #136）：新表 `fin_cash_account`（名称、类型、入账科目、开户行、账号、启用日期、日记账期初、对账单期初、状态，一个入账科目对应一个账户）、`fin_bank_opening_item`（银行类账户的期初未达账，记录勾对的凭证分录或银行流水）；各租户没有 1012 时补充会计科目「其他货币资金」，1012 还没有下级和分录时补充下级「微信」101201、「支付宝」101202；**回填资金账户**：各租户「指定科目」（凭证科目设置的库存现金、银行存款、其他货币资金，未设置时为 1001、1002、1012）下的每个已有末级科目自动建一个账户（名称取科目名称，重名的加编码；状态同科目；启用日期为空，日记账期初仍取科目期初余额），原有单据、凭证不变；系统字典「资金账户类型」`fin_cash_account_type`、「期初未达账类型」`fin_bank_opening_side`；菜单「资金账户」（财务 → 资金与费用，`fin:cashAccount:list/add/edit/remove`，包含出纳管理的套餐加入，内置角色出纳、会计可维护，总经理、普通用户只读，其他租户有出纳管理的管理员也加入）。与 `20261118_customer_statement.sql` 没有依赖，按文件名顺序执行即可。**执行后清空「用户权限」「字典数据」缓存**（`login:perms:*`、`dict:*`） |
| `20261206_company_info.sql` | 企业信息与纳税人类型、会计制度（issue #146）：新表 `sys_company`（每个租户一行：企业名称、纳税人识别号、法定代表人、注册地址、电话、开户行、银行账号、纳税人类型、会计制度），平台和已有租户各建一行，**默认一般纳税人、企业会计准则**，与原来的处理完全一致；企业名称取原打印模板「通用设置」中填写的公司名称（没有填写的为空，打印仍按原规则取租户名称 / 默认名称），迁移后删除打印模板的通用设置（`_common`）；出入库单「进项税额计入成本」（`scm_trade_doc.tax_in_cost`）、应收应付单「生成时为小规模纳税人」（`fin_bill.small_scale`），已有单据都为 0（一般纳税人口径）；各租户在 2221 应交税费下增加科目 222108「应交增值税（小规模纳税人）」（已有该编码时跳过，2221 是末级且已使用时跳过）；菜单「系统管理 → 企业信息」（`sys:company:list`，按钮「企业信息修改」`sys:company:edit`），包含业务参数的套餐加入，普通用户只读，其他租户有业务参数的管理员加入。可重复执行，与其他脚本没有依赖（与 `20261206_data_reset.sql` 互不依赖，按文件名排在它之前）。**执行后清空「用户权限」缓存**（`login:perms:*`）。需要小规模纳税人或小企业会计准则的，升级后在「企业信息」中修改，见 [企业信息与税务开发](../guide/company)、用户手册 [企业信息](/manual/system/company) |
| `20261206_data_reset.sql` | 账套初始化（issue #144）：菜单「账套初始化」（系统管理，429，`sys:dataReset:list`，按钮 4290「执行初始化」`sys:dataReset:execute`），包含用户管理（100）的套餐加入，其他租户有用户管理的管理员也加入；超级管理员拥有全部菜单，不授给其他内置角色。只增加菜单和授权，没有表结构变化，可重复执行，与其他脚本没有依赖。**执行后清空「用户权限」缓存**（`login:perms:*`），见 [SaaS 多租户 · 账套初始化](../architecture/tenant#账套初始化)、用户手册 [账套初始化](/manual/system/data-reset) |
| `20261209_package_category.sql` | 物料分类「包装物」与周转材料明细科目（issue #153）：各租户（含平台）在周转材料 1411 下增加明细科目 141101「包装物」、141102「低值易耗品」，**只在 1411 还没有下级且没有被使用**（凭证分录、科目期初、凭证科目设置、预算、资金账户、收支类别及各业务单据）时拆分；已使用的 1411 不能再增加下级，保持原样，预置明细科目在科目表中不存在时程序沿用 1411，与原来一致，需要分开核算时在「会计科目」中手工处理后到「凭证科目设置 → 存货」为「包装物」「低值易耗品」指定科目；各租户增加内置一级物料分类「包装物」（`PACKAGE`，存货科目预置为周转材料 - 包装物），已有该编码或同名一级分类的跳过（同名分类可在凭证科目设置中单独指定科目）。「包装材料」（`PACKING`）仍按原材料 1403 核算。可重复执行，与其他脚本没有依赖。**执行后清空「字典数据」缓存**（`dict:*`），见用户手册 [凭证科目设置](/manual/fin/account-rule#按物料分类、职位类别、收发类别分别设置)、[物料管理 · 物料分类](/manual/wms/material#物料分类) |
| `20261215_customer_master.sql` | 统一客户基础档案（issue #158）：客户资料增加网站（`scm_customer.website`）；CRM 客户的地区、网站合并回客户资料（客户资料为空时取 CRM 的值，**两边都有且不同时以客户资料为准**）后删除 `crm_customer.region` / `website`；客户资料的联系人与 CRM 首要联系人对齐（客户资料没有联系人的取首要联系人；有联系人的，同名联系人设为首要，没有同名的新建首要联系人，原首要联系人保留为普通联系人；客户资料有电话的以它为准，没有的取同名联系人的电话）。可重复执行，与其他脚本没有依赖，不需要清空缓存。脚本会删除列，CRM 中与客户资料不同的地区、网站以客户资料为准，执行前请先备份，见 [业务联动 · 客户档案只有一份](../architecture/integration#客户档案只有一份)、用户手册 [客户管理 · 新增 / 编辑客户](/manual/crm/customer#新增-编辑客户) |
| `20261215_doc_note.sql` | 单据备注、待处理事项与员工附件权限（issue #160）：附件备注列 `sys_attachment.remark`；新表 `scm_doc_note`（单据备注与待处理事项）、`scm_doc_note_log`（事项处理记录）；员工档案下按钮「员工附件查看」（2004，`hr:employee:attachment`）、「员工附件管理」（2005，`hr:employee:attachmentEdit`），包含员工档案的套餐加入，人事专员和其他租户有员工档案的管理员加入（**其他角色不再能查看员工附件**，需要时在角色管理中勾选）；菜单「供应链 → 往来单位 → 待处理事项」（438，`scm:docIssue:list`，按钮 4380「追加备注」`scm:docNote:add`、4381「处理事项」`scm:docIssue:handle`），包含客户或供应商页面的套餐加入，有其中之一的角色加入菜单，采购员、销售员、仓库管理员、销售经理和其他租户的管理员加入按钮；字典「事项类型」`scm_doc_issue_type`（业务字典，平台和各租户各一份，暂缓发货为内置）、「事项状态」`scm_doc_issue_status`、「事项处理动作」`scm_doc_issue_action`。业务参数「暂缓发货控制」不需要脚本（默认提示）。可重复执行，与其他脚本没有依赖。**执行后清空「用户权限」「字典数据」缓存**（`login:perms:*`、`dict:*`），见用户手册 [单据备注与待处理事项](/manual/scm/doc-issue)、[员工档案 · 员工附件的权限](/manual/hr/employee#员工附件的权限) |
| `20261215_hr_scheduled_change.sql` | 人事异动预约生效（issue #159）：转正、调岗、离职的生效日期在今天之后时记为待生效（`hr_employee_change.status` 增加 `PENDING`，新增索引 `idx_change_status (status, change_date)`），系统字典「审批状态」`sys_approve_status` 增加「待生效」；到期生效的定时任务「人事异动到期生效」（`hr.changeApply`，每小时）由后端启动时自动登记，不需要脚本。已有异动都已生效，不需要换算；「调薪生效」改为补同步所有已到期的调薪只是程序变化。可重复执行，与其他脚本没有依赖。**执行后清空「字典数据」缓存**（`dict:*`），见用户手册 [员工档案 · 预约生效](/manual/hr/employee#预约生效) |
| `20261215_price_discount_permission.sql` | 价格折扣、重量、产品类型、客户执行价有效期与业务权限（issue #160）：订单 / 出入库单明细的行折扣（`discount_rate`、`discount_amount`，出入库明细另有 `orig_price`）和表头行折扣合计 `line_discount`，出入库草稿明细的折扣；物料单位重量 `wms_material.weight`、产品类型 `product_type`（业务字典 `wms_product_type`，平台和已有租户各一份），订单 / 出入库明细重量和表头合计重量（**已有单据为 0，不回填**）；客户执行价开始 / 结束日期（已有的为空，即长期有效），去掉 客户 × 物料 唯一约束改为普通索引；系统字典「执行价有效状态」`scm_price_validity`，价格控制方式增加「需审批」；按钮权限：修改销售单价、修改销售折扣、允许低于最低售价、允许低于成本价、采购 / 销售订单反审核、四种进销存草稿删除，按已有权限（按权限标识关联）授权给角色和套餐以保持原有行为（有销售订单新增或销售出库新增的获得改价、改折扣，有订单审核的获得反审核，有出入库新增的获得草稿删除），角色编码 gm、admin 且有销售订单审核的加两个豁免权限。业务参数「低于成本价销售」不需要脚本（默认不控制）。可重复执行，与其他脚本没有依赖。**执行后清空「用户权限」「字典数据」缓存**（`login:perms:*`、`dict:*`），见 [开单取价 · 销售价格管控](../guide/pricing#销售价格管控)、用户手册 [折扣与销售价格管控](/manual/scm/price-control) |
| `20261215_table_settings.sql` | 列表自定义（issue #160）：个人的列表设置（隐藏列、列宽、列顺序、自定义视图）保存到服务端 `sys_user_setting`（设置项标识 `table:页面标识`），设置项标识 `setting_key` 加长到 64 个字符。只修改列定义，可重复执行，与其他脚本没有依赖，不需要清空缓存。原来保存在各浏览器中的隐藏列在用户第一次打开页面时自动迁移，见 [界面设置 · 列表设置](../guide/ui-settings#列表设置)、用户手册 [列表自定义与视图](/manual/guide/table-views) |
| `20261216_file_storage.sql` | 多种文件存储方式（对象存储）：新表 `sys_storage_config`（存储配置，平台级、所有租户共用，没有 `tenant_id`）；附件所在的存储 `sys_attachment.storage_id`（为空表示本地磁盘，已有附件都是本地磁盘），`storage_path` 的说明改为「本地为相对路径，对象存储为对象键」；菜单「系统管理 → 存储配置」（356，`sys:storage:list`，按钮 3560 ~ 3563：`add` / `edit` / `remove` / `migrate`），平台专属，只有超级管理员（拥有全部菜单）使用，不授给其他角色、不加入租户套餐。没有存储配置时仍使用本地磁盘，**不改变现有行为**。可重复执行，与其他脚本没有依赖。**执行后清空「用户权限」缓存**（`login:perms:*`）。可选的新环境变量 `LEMON_SECRET_KEY`（加密存储配置中的 SecretKey，为空时使用 `JWT_SECRET`），见 [生产环境部署 · 文件存储](./production#文件存储)、用户手册 [存储配置](/manual/system/storage) |

::: tip 2026-12-15 的升级脚本
同一天的 5 个脚本互不依赖，按文件名顺序执行即可：`20261215_customer_master.sql` → `20261215_doc_note.sql` → `20261215_hr_scheduled_change.sql` → `20261215_price_discount_permission.sql` → `20261215_table_settings.sql`。执行后在「系统监控 → 缓存监控」中清空「用户权限」「字典数据」缓存（Redis 中的 `login:perms:*`、`dict:*`）。`20261215_customer_master.sql` 会删除 CRM 客户中重复的地区、网站列，执行前请先备份。
:::

之后的变更按 `YYYYMMDD_名称.sql`（变更当天的日期）新增。升级时按文件名顺序执行**部署之后**新增的脚本：

```bash
mysqldump -uroot -p lemon_erp > lemon_erp_backup.sql          # 先备份
mysql -uroot -p lemon_erp < sql/upgrade/20261106_v1.0.0.sql

# Docker 部署（在 docker 目录中执行）
docker compose exec -T mysql sh -c 'mysql -uroot -p"$MYSQL_ROOT_PASSWORD" lemon_erp' < ../sql/upgrade/20261106_v1.0.0.sql
```

官方升级脚本都可以重复执行，已经执行过的部分会自动跳过，不确定是否执行过时直接再执行一次即可。每个脚本发布前都会验证：用旧版本的 `init.sql` 建库后执行升级脚本，得到的表结构、索引和菜单、字典、参数等初始数据与新版本 `init.sql` 完全一致。

#### 二次开发时编写增量脚本

自己修改了表结构时，同样在 `sql/upgrade` 中按日期新增脚本，并同步修改 `init.sql`。可以对比两个版本之间 `init.sql` 的变化：

```bash
git diff v旧版本 v新版本 -- sql/init.sql
```

编写要求：

- **可以重复执行**：建表用 `CREATE TABLE IF NOT EXISTS`；加列、加索引前先判断是否已存在（MySQL 8 的 `ALTER TABLE ... ADD COLUMN` 不支持 `IF NOT EXISTS`，可以查询 `information_schema.COLUMNS` 后再执行，或在脚本说明中注明只执行一次）；插入菜单、字典等数据用 `INSERT ... SELECT ... WHERE NOT EXISTS`；
- **不依赖自增 ID**：菜单的上级、角色授权按路由地址、权限标识、角色编码查询关联，而不是写死 ID；
- **多租户**：开启 SaaS 时，新增的租户基础数据需要为每个已有租户插入（显式写 `tenant_id`）；新表的唯一约束带 `tenant_id`；
- 先在测试库执行验证，再在生产库执行。

例如增量添加一个系统字典（取值全部内置，只有平台一份）：

```sql
INSERT INTO sys_dict_type (name, type, kind, status, remark, create_time, update_time)
SELECT '用车申请状态', 'oa_car_status', 'SYSTEM', 1, NULL, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM sys_dict_type WHERE type = 'oa_car_status');

INSERT INTO sys_dict_data (tenant_id, dict_type, dict_label, dict_value, tag_color, sort, status, builtin, create_time, update_time)
SELECT 1, 'oa_car_status', '草稿', 'DRAFT', 'default', 1, 1, 1, NOW(), NOW()
WHERE NOT EXISTS (SELECT 1 FROM sys_dict_data WHERE dict_type = 'oa_car_status' AND dict_value = 'DRAFT' AND tenant_id = 1);
```

业务字典（`kind = 'BUSINESS'`）每个租户各有一份：新开通的租户从平台（`tenant_id = 1`）复制，已开通的租户不会自动得到新增的业务字典，增量脚本要按 `sys_tenant` 中的每个租户插入一份（同样用 `NOT EXISTS` 判断 `dict_type`、`dict_value`、`tenant_id`）。

Flowable 的 `ACT_*` 表不需要手工处理：新版本的引擎在启动时按 `database-schema-update: true` 自动升级表结构。

### 升级步骤

1. 停止后端：`systemctl stop lemon-erp`；
2. 按顺序执行 `sql/upgrade` 中部署之后新增的升级脚本；
3. 替换 `lemon-erp.jar`，按需更新环境变量；
4. 启动后端，查看日志确认启动成功（`journalctl -u lemon-erp -f`）；
5. 替换 Nginx 静态目录中的前端文件（先上传到新目录，再切换目录或替换，避免替换过程中出现部分新文件、部分旧文件）；
6. 在「系统监控 → 缓存监控」中清空「用户权限」「字典数据」「系统参数」缓存（Redis 中的 `login:perms:*`、`dict:*`、`settings:all`），使新的菜单、权限、字典立即生效；
7. 用管理员和普通账号登录验证主要功能。

`index.html` 设置为不缓存（见 [Nginx 配置](./nginx)），用户刷新页面即可加载新版本的前端；`assets` 中的文件名带内容哈希，不会读到旧缓存。

登录会话保存在 Redis 中，只升级 jar 不会让用户掉线；更换了 `JWT_SECRET` 或清空了 `login:token:*` 时所有用户需要重新登录。

### 回滚

- 保留上一版本的 jar 和前端文件；
- 增量 SQL 尽量只做兼容的变更（加表、加列、加数据），使旧版本代码在新结构上仍能运行，回滚时只需替换程序；
- 不兼容的变更（删列、改列类型、改数据含义）需要准备回滚脚本，或直接用升级前的备份恢复。

## 二次开发项目的升级建议

基于柠檬ERP 二次开发时，为了便于合并上游的新版本：

- 新功能尽量放在新的业务模块或新类中，通过框架提供的扩展点（事件、`TodoProvider`、`JobHandler`、`FlowBusiness`、`RecordTypeProvider` 等）接入，少改动原有类；
- 对原有代码的修改保持小而集中，提交信息写清楚原因；
- 自己的表、菜单、字典使用独立的前缀和 ID 号段，避免与上游新增的数据冲突；
- 用 Git 管理，定期合并上游版本，合并后按本页步骤整理增量 SQL。
