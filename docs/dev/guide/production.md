---
order: 19.6
---

# 车间执行与质量任务

本页说明 mes 模块中工序委外、派工、倒冲、班次、设备点检、MRP 分时段，以及质量管理的检验任务、出货检验、拆分处置、批次追溯的实现：数据放在哪里、数量怎么互相约束、扩展时改哪里。代码在 `lemon-modules/lemon-mes`（包 `com.lemon.erp.modules.mes`）。用户手册见[生产制造](/manual/mes/)和[质量管理](/manual/qms/)。工单完工、领料校验和生产统计见[工单完工与生产统计](./mes-stat)。

## 一览

| 功能 | Service | 表 | 接口 | 权限 |
| --- | --- | --- | --- | --- |
| 工序委外 | `MesOpOutsourceService` | `mes_op_outsource`、`_item`、`_log` | `/mes/op-outsource` | `mes:opOutsource:list/add/move` |
| 派工、我的任务 | `MesDispatchService` | `mes_dispatch` | `/mes/dispatch`、`/mes/dispatch/mine` | `mes:dispatch:list/edit`、`mes:dispatch:mine` |
| 倒冲 | `WoBackflushService` | `mes_material_plan.backflush`、`mes_wo_doc.backflush_doc_id` | `GET /mes/wo/{id}/backflush?qty=` | 随完工入库 |
| 撤销报工 | `WoReportService.revoke` | — | `DELETE /mes/wo/{id}/report/{reportId}` | `mes:wo:reportRevoke` |
| 班次 | `MesShiftService` | `mes_shift`、`mes_work_center.shift_ids` | `/mes/shift`、`/mes/shift/current` | 维护 `mes:wc:edit` |
| 设备点检 | `MesEquipmentCheckService` | `mes_check_item`、`mes_equipment_check`、`_item` | `/mes/equipment-check` | `mes:eqCheck:list/add/setup` |
| MRP 分时段 | `MesMrpService`、`MrpCalculator` | `mes_mrp_run.bucket`、`mes_mrp_result.late_*` | `POST /mes/mrp/run` | `mes:mrp:run` |
| 检验任务 | `MesInspectionTaskService` | `mes_inspection`（状态 `PENDING`） | `/mes/inspection` | `mes:qc:*` |
| 出货检验 | `MesShipmentInspection` | `mes_material_plan.oqc_required` | 由发货通知调用 | `mes:qc:*` |
| 拆分处置 | `QmsNcrService` | `qms_ncr_line` | `/qms/ncr/{id}/review`、`/sort-result` | `qms:ncr:edit` |
| 批次追溯 | `QmsTraceService` | 只读 | `GET /qms/trace` | `qms:trace:list` |

## 工序数量由哪些业务共用

一道工序能做多少，由上道工序的累计合格数决定。报工、工序委外、派工都要占用这个数量，所以统一在 `WoOpQty` 中计算，不要在各自的 Service 里另写一份：

| 量 | 含义 |
| --- | --- |
| `WoOpQty.cap` | 本工序的上限：第一道工序为工单数量，其他为上道工序的累计合格数 |
| `mes_wo_op.outsource_open_qty` | 正在委外的数量 = 在加工商处 + 收回待检 |
| 还可报工 | 上限 − 本工序合格 − 本工序报废 − 正在委外 |
| 可派数量 | 工单数量 − 前序工序报废 − 本工序已报工 − 正在委外 − 其他未完成的派工 |

新增会占用工序数量的业务时，同步检查这几处：报工校验、改量、拆分、撤销上道报工、关闭工单。写操作先用 `MesWorkOrderService.lock` 锁定工单再读取数量，涉及多张工单时一次传入全部 ID（按顺序加锁，避免死锁）。锁定前读取过数据的事务用 `READ_COMMITTED`，否则 MySQL 锁定后读到的仍是旧数据。

出货检验在工单之后、检验单之前锁定发货通知（`ScmQueryService.lockDelivery`），拣货、出库、取消发货通知也先锁定它。

检验单、不合格品处理单、委外单还要在锁定工单之后，用各自 Mapper 的 `selectForUpdate` 锁定单据行，再重新读取校验。编辑、确认、删除、关闭都按「工单 → 单据」的顺序加锁，修改时换了工单的，新旧工单都要锁。

## 工序委外

状态 `OpOutsourceStatus`：`DRAFT` → （`APPROVING`）→ `EXECUTING` → `DONE` / `CLOSED`。流程标识 `mes_op_outsource`，变量在 `MesFlowBusinesses` 中声明。

- **收回即报工**：收回的合格、报废写一条 `mes_report`，用 `outsource_log_id` 关联收发记录，没有工时、操作员和计件工资。人员计件统计要排除这类记录。
- **撤销**只能从委外单发起，复用撤销报工的校验；`WoReportService.revoke` 遇到 `outsource_log_id` 不为空的记录直接拒绝。
- **收回检验**：工序设置了收回检验时，收回只增加待检数量并生成过程检验任务，检验确认、不合格处置再调用 `acceptChecked` / `scrapChecked` / `redoChecked`。

### 加工费

mes 不依赖 fin，通过同一事务中的事件传递：

```mermaid
sequenceDiagram
    participant W as WoReportService（mes）
    participant F as FinBillService（fin）
    W->>W: 合格数计入工序，加工费写入 mes_report
    W-->>F: OpOutsourceAcceptedEvent
    F->>F: 生成应付单（来源 OP_OUTSOURCE）
    W-->>F: OpOutsourceRevokedEvent（撤销时）
    F->>F: 删除应付单；已核销或已制证时抛出异常，整个撤销回滚
```

金额在计入进度时一次算好，存在报工上：`outsource_amount`（含税）、`outsource_tax`、`outsource_cost`（计入成本的金额，小规模纳税人等于含税金额）。应付单、实时成本、月末成本核算都取这几个字段，因此三处一致。

应付单生成的凭证直接借记生产成本，月末的成本结转凭证**不再**为加工费做分录，否则会重复。

## 派工

- 一条 `mes_dispatch` 派给人员、班组（部门）或设备。填写了人员的只有本人能看到，只有班组的成员都能看到。
- 工人从任务报工走 `/mes/dispatch/mine/{id}/report`，按任务的归属校验，**不要求**工单的权限和数据权限；数量、首件、期间等规则与按工单报工共用同一段代码。
- 按工单报工时，也会自动匹配操作员的派工（本人的优先，其次所在班组的），写入 `mes_report.dispatch_id`。
- 工单完工、关闭后未完成的派工显示为已取消，不需要另外处理。

流转卡由浏览器打印（`views/mes/wo/flowCard.js`），二维码内容只有工单号，不使用 JasperReports 打印模板。

批量派工先检查权限，再按主键升序锁定全部关联工单，重读状态、报工、委外和已派数量。同批多个接收人按工序合计校验。改量与拆分也要为前序报废和未完成派工留足数量。工单累计完工与报废合计不得超过计划量。

## 倒冲

`MesWoDocService` 保存完工入库时，在同一事务中先调用 `WoBackflushService` 生成并确认领料单，**再**计算完工成本，因此实时成本和月末核算都不需要区分倒冲和手工领料。

本次扣料 = 需求 × (累计完工 + 报工报废) ÷ 工单数量 + 已补料 − 已领，不小于 0，合计不超过需求。库存按先到期先出选取，不足时抛出 `mes.error.backflushStockShort` 并列出全部不足的物料。完工入库表单用 `GET /mes/wo/{id}/backflush?qty=` 预览，和实际扣料是同一个计算。

完工入库以外，补报报废、改量和工序委外结清也可能触发完工。先由 `WoBackflushService` 按累计消耗补差，再结转成本。手工关闭有报废量的工单也执行检查，包括全数报废。未生产部分不倒冲。预览与实际出库按相同的批次及成本顺序计算，预览不写库存，实际结转使用已入账领料。库存不足时，触发本次补扣的业务与扣料一起回滚。

## 班次

`mes_work_center.shift_ids` 为逗号分隔的班次 ID。勾选班次后，每日工时 `daily_hours` **直接保存**为各班次工时之和（修改班次工时时一并更新），所以排程、负荷、OEE、看板都不需要改动。

当前班次为最近一个已开始超过 30 分钟的班次；报工日期取班次开始的日期。不要在新代码中用 `LocalDate.now()` 作为夜班的报工日期，取 `GET /mes/shift/current` 返回的 `date`。

与人事考勤的班次 `hr_shift` 是两套数据，互不影响。

## 设备点检

- 点检项目 `mes_check_item` 整体替换保存；点检记录把项目名称、标准、上下限**快照**到 `mes_equipment_check_item`，之后修改项目不影响历史。
- 某台设备某天是否需要点检，由 `WorkCalendar`（工作日 + 工厂日历）计算，不在 SQL 中判断。首页待办、定时提醒、月度点检表共用这个判断。
- 有异常并选择报修时，设备已有未完成的维修单就关联它，否则生成一张，不校验点检人的维护单新增权限。
- 设备标签的模板标识为 `label.equipment`，在前端 `utils/labels.js` 中登记。

## MRP 分时段

`MrpBucket`：`NONE` 合并计算、`DAY`、`WEEK`。页面默认 `WEEK`；接口不传 `bucket` 时为 `NONE`，已有的调用方结果不变。

`MrpCalculator` 是纯计算类，不访问数据库。它对每个物料按时段顺序滚动：

1. 期初：第一段为库存，之后为上一段的结余（含按批量多出的部分）；
2. 加上到货时段不晚于本段的在途，减去已分配、毛需求和安全库存；
3. 不够时，先用**之后**才到的在途抵扣，记为需催交（`late_qty`、`late_date`、`late_docs`），不重复建议；
4. 仍不够的为净需求，再按批量规则取整。

没有批量规则时，各段净需求之和等于合并计算的净需求。修改算法时用这一点核对。

## 撤销报工的联动

- **成品检验**：末道工序的报工与检验单按数量多对多对应（`mes_report_inspection`），由 `FqcCoverageService` 统一维护，不要在其他地方直接修改。检验单新建、改量、改为其他工单、删除草稿时，数量在检验单和待检任务之间转移；撤销报工只影响实际对应的数量，检验单保留，数量累加到 `mes_inspection.revoked_qty`。可完工入库的数量取 `FqcCoverageService.releasable`，不要直接汇总送检数量。没有对应产品的重复送检记为 `report_id` 为空，不放行。
- **不合格品处理单**：撤销报工、重新检验时由 `FqcNcrSync` 在同一事务中减少待处置数量，审批中的撤销审批。
- **已入库的产品**：撤销后剩余的有效合格数少于已完工入库数量时拒绝撤销（`mes.error.reportRevokeInspectedReceived`）。
- **退料冲减**：按各完工入库单剩余的材料成本（`material_cost − returned_cost`）分摊，并冲减各自的入库流水。
- **委外加工费**：撤销收回后，已转入产品的加工费超过剩余加工费时，`MesStockCosts.afterOutsourceRevoked` 从最近的完工入库单起扣减 `outsource_cost`，并按各单扣减的金额冲减该单入库流水的成本（只冲减仍在库的部分）；按标准成本完工的不处理。
- **分摊尾差**：多行、多条流水之间分摊金额用 `Decimals.allocate`，合计精确且不出现负数，不要逐行四舍五入后把差额放到最后一行。

## 质量管理

### 检验任务

`MesInspectionTaskService` 在业务发生时生成状态为 `PENDING` 的检验单，结论 `result` 为空。统计合格率的查询只取 `CONFIRMED`，读取 `result` 前要考虑空值。

手工新建同一来源的检验单时会替代对应的待检任务。新增一种自动生成的检验时，在该 Service 中加方法，由业务 Service 在同一事务中调用，并处理好取消、撤销时删除或扣减任务。

### 检验草稿与方案版本

| 对象 | 读取和提交 | 冲突后的处理 |
| --- | --- | --- |
| 检验单 | `GET /mes/inspection/{id}` 的 `revision` 随 `PUT /mes/inspection/{id}` 正文提交。新增返回单据 ID，修改返回新版本。确认使用 `POST /mes/inspection/{id}/confirm?revision=…` | 重新读任务和实物。修改后确认用返回的新版本，未修改直接传读取的版本 |
| 检验方案 | 编辑带 `editRevision`。每次保存递增。方案规则版本为 `revision`，检验请求用 `planRevision` | 只改名称或项目顺序时保留未变项目 ID 及规则版本。规则变化、停用或匹配范围变化时重新匹配 |
| 按新规则重录 | 明确提交 `reenterPlan=true`、当前检验版本、新规则版本及完整项目集 | 无法用旧项目 ID 代表新结果。不能把未填的定性结果补成 0 |
| 改为手工判定 | 清除原 `planId` 时传原方案 `manualFromPlanId` 和检验单 `revision`，重填抽检数、不良数及结论 | 网络失败保留已录入内容并提示重试，不能当成没有方案 |

前后端分别用 `utils/inspectionPlan.js` 和 `QmsPlanService.sampleCount` 处理样本件数。固定抽样量为正，最多 4 位小数。带小数的批量向上取整查 AQL 表，实际抽样量不超过送检量。按件计数向下取整且至少为 1，序列号物料按整件。Ac 是满足 `0 ≤ Ac < 样本件数` 的整数，Re 为 Ac 加 1，必须在整数范围内。含定量项目时 Ac 上限 199。每项最多 200 个实测值，目标、上下限、实测值均最多 12 位整数和 6 位小数。保存与确认分别复核适用方案、项目集合、样本量与结果完整性。

### 来料检验与冻结

1. `StockHoldService.incomingLot` 按入库单、物料、批次锁定待检记录。入库时未要求冻结的可以登记检验但不改变库存。有冻结记录且涉及多个批次时必须指定批号，送检量必须等于该批剩余待检量。保存和确认都校验，已录入来料不能更换来源。采购退货、手工放行后经 `IncomingHoldChanged` 更新任务。
2. `wms_stock_hold.serial_nos` 记录实物，旧记录从入库流水推断。退货按实物解除，普通物料还要匹配仓库、库位和批次。同一件同时受来料和出货冻结约束时由 `covered` 避免重复占用，一方解除后仍须保留另一方的限制。
3. `REJECTED` 和 `SCRAPPING` 都参与冻结。部分退货拆出 `RETURNED`。再次评审时按原行顺序优先保留未退的判退份额，挑选合格量受 `qms_ncr_line.held_qty` 和当前实际可放行量共同限制。手工放行余量看 `release_qty`，存量数据缺失时结合处置单号、实际执行过的处置和备注核对，不能只按备注文本判断。
4. 来料报废出库草稿用 `wms_stock_doc.hold_source_no` 关联处理单。确认时只解除本单对应的待报废数量，记录 `scrap_doc_id`。冲销报废出库恢复对应冻结。调拨损耗引起的报废不使用来料冻结。

### 出货检验的实物台账

`mes_oqc_lot` 按发货通知、仓库、库位、物料、批次记录检验过的产品，序列号管理的物料每件一行（`serial_no`），由 `OqcLedger` 统一维护，`OqcCoverageService` 处理送检、确认和处置。放行、冻结数量只从台账计算，不要按检验单、处理单的数量推算。每件产品只在一行中：

| `inspection_id` | `ncr_inspection_id` | 含义 |
| --- | --- | --- |
| 有 | 空 | 由这张检验单放行（合格，或处理单让步接收、挑选合格） |
| 空 | 有 | 在这张检验单的处理单中待处置，库存冻结 |
| 有 | 有 | 待处置的产品复检合格，可以出库，库存仍由原处理单冻结。序列号管理的处置完之前不能出库 |
| 没有记录 | | 还没有检验 |

- 合格先对应还没有检验的拣货，再对应待处置的。不合格先对应还没有检验的，再撤回已经放行的；仍待处置的由原处理单负责，不重复冻结。
- 处置只影响处理单冻结的库位：让步接收、挑选合格的改为放行，报废、返工的移出台账。
- 出库时逐个库位比较，移出拣货的库位不能抵用。减少拣货后判为不合格时，先去掉多于现在拣货的合格数量。
- 检验单录入时记录该批次各库位的拣货数量（`mes_inspection.pick_snapshot`），与现在的拣货完全相同才有效（`OqcCoverageService.matchesPick`），不按数量折算。失效的合格检验单不能确认；不合格的只登记，原库位的合格数量失效，不冻结现在拣出的产品；失效的草稿不抵扣待检数量。
- 序列号管理的物料，快照同时记录序列号及所在库位，检验单另存实际送检的序列号（`inspect_serials`），数量不能唯一确定实物时拒绝录入。
- 挑选时可提交合格的序列号（`goodSerialNos`）。部分处置又没有指明实物的，剩余冻结保留候选序列号（`candidate_serials`），候选件重新待检。
- 冻结跨发货通知有效：`StockService.apply` 扣库存前通过 `StockHoldGuard` 核对序列号；报废、返工时撤回同物料其他未完成通知中相关序列号的放行。
- 加锁顺序：发货通知（多张按主键）→ 物料 → 台账。评审和同意审批的事务入口使用 `READ COMMITTED`。
- 检验任务由 `MesShipmentInspection.refreshTasks` 统一重新核算：拣货数量 − 已有检验结论的 − 有效的草稿。拣货，新建、修改、删除、确认检验单，处置、取消处理单后，在同一事务中调用，不要按单次修改的数量增减。
- 处理单按 `StockHoldService.holdRejected` 返回的各库位实际冻结数量生成，没有冻结的记入 `mes_inspection.unfrozen_qty`；处置时放行的数量不足则抛出异常，手工放行由 `StockHoldGuard` 拦截。

数量制按物料、实际批次和送检时的拣货库位判断覆盖范围。重新拣货会替换未录入任务。按序列号送检的草稿不能重存换绑，哪怕剩余待检数量不变也须读取新版本。`legacy_entry` 区分旧客户端无版本录入，旧数量制重送不能修改既有手工判退。跨通知发生报废或返工时，撤回同一实物的历史放行，不能区分的同仓、同物料、同批次、同库位数量须复检。出库还要校验实际库存批号。

### 出货检验契约

发货通知在 scm 模块，scm 不能依赖 mes，因此由 framework 定义契约 `framework/quality/ShipmentInspection`，mes 实现：

| 方法 | 调用时机 |
| --- | --- |
| `onPicked` | 确认拣货后，按物料 + 批次生成任务；重新拣货时调整还没有检验的 |
| `onCancelled` | 取消发货通知，删除还没有检验的 |
| `checkShip` | 出库前，合格数量不足时抛出异常 |
| `checkDirect` | 不经过发货通知直接出库，含需要检验的物料时抛出异常 |
| `results` | 发货通知详情列出检验情况 |

新增一种直接销售出库的入口时，**必须**调用 `checkDirect`，否则可以绕过检验。

### 拆分处置

处置明细在 `qms_ncr_line`，每种处置一行，合计等于待处置数量；`qms_ncr.disposition` 只保存数量最多的一种，用于列表显示和流程条件。流程变量另有 `scrapQty`、`concessionQty`，需要按报废数量走不同审批时使用它们，不要只判断 `disposition`。

有挑选时状态为 `SORTING`，录入结果后合格的放行，不合格的回到 `OPEN` 继续评审。执行过部分处置的处理单不能取消、删除。

`ReworkAllocation` 从处置关联的根工单向下核对拆分树。只计同产品、返工类型且计划自领该产品的工单。结束后按净领用复核，提前关闭只计完工与报废数量。表头及各处置行都可能引用返工单。删除、减量、拆分、换 BOM、退料以及关闭前都要保护处置要求，不能拿独立工单充抵。旧版异常拆分见[升级清单](../deploy/upgrade#业务一致性升级)。

### 批次追溯

`QmsTraceService` 按工单关联批次：工单净领用的批次 ↔ 工单完工入库的批次，逐层展开，最多 1000 个节点。只读，跨模块的表通过所属模块的 Service 或 mapper XML 中的只读 JOIN 获取。结果不含价格，因此不需要成本权限。

## 小程序

| 页面 | 位置 | 接口 |
| --- | --- | --- |
| 我的任务、任务报工 | `pkg-mes/task` | `/mes/dispatch/mine` |
| 设备点检 | `pkg-mes/check` | `/mes/equipment-check/today`、`/form` |
| 现场照片 | `pkg-mes/components/PhotoPanel.vue` | `/system/attachment`；单据未保存时先暂存，保存后上传 |
