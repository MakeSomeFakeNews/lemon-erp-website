---
order: 18.5
---

# 实时库存成本

仓库模块按物料维护**移动加权平均成本**，随每一次库存变动在同一事务中即时计价：库存查询的均价与库存金额、经营历史、库存流水的成本价、进销存报表的销售成本和毛利都来自这里。它是**业务参考成本**，不生成凭证；财务记账仍以月末成本核算（fin 模块 `FinCostService`）为准。本页说明计价模型、写入时机、各类业务的成本来源、生产成本口径，以及新增一种出入库业务时如何传入成本。用户视角的说明见用户手册 [库存查询 · 实时库存成本](../../manual/wms/stock#实时库存成本)。

## 数据结构

| 表 / 字段 | 说明 |
| --- | --- |
| `wms_material_cost` | 每个物料一行（唯一键 物料 + 租户）：`qty` 计价数量、`amount` 库存金额、`unit_cost` 移动加权单价（6 位小数）。全公司不分仓库，不含供应商寄售仓。只能经 `StockService` 修改 |
| `wms_stock_flow.biz_price` | 业务单价：来源单据的不含税单价（本位币），如采购价、销售价；手工单据为空 |
| `wms_stock_flow.cost_price` / `cost_amount` | 本次变动的成本单价、成本金额（2 位小数，**与数量同号**，出库为负）；供应商寄售仓为空 |
| `wms_stock_flow.partner_id` / `partner_name` | 往来单位与名称快照。wms 不关联 scm 的表，名称由调用方传入 |
| `wms_stock_flow.cost_estimated` | 1 表示升级前的历史流水，成本是升级脚本回填的近似值 |
| `wms_stock_doc.partner_id` / `partner_name` | 业务单据生成的出入库单的往来单位 |
| `wms_stock_doc.transfer_pricing` / `price_level` / `price_factor` / `cost_amount` / `transfer_amount` | 调拨单的调拨价格（同价 / 差价调拨的依据与系数）、调出成本金额、调拨金额，见下文[调拨价格与调拨费用](#调拨价格与调拨费用) |
| `wms_stock_doc.fee` / `fee_settle` / `fee_account_id` / `fee_carrier_id` / `fee_io_id` / `fee_bill_id` | 调拨费用（配送费）、结算方式、结算账户、承运商，以及生成的费用支出单 / 承运商应付单 |
| `wms_stock_doc_item.transfer_price` / `transfer_amount` | 调拨明细的调拨价（内部结算价，6 位小数）、调拨金额；调出成本价记在 `cost_price` |
| `wms_stock_doc_item.cost_price` / `biz_price` | 明细的成本单价（手工其他入库填写的、业务单据传入的）与业务单价 |
| `wms_check_item.cost_price` | 盘盈成本价，为空按确认时的均价 |
| `mes_wo_doc.cost_basis` / `material_cost` / `labor_cost` / `overhead_cost` | 完工入库的成本口径（`FinishCostBasis`：`STANDARD` / `ACTUAL` / `AVERAGE`）和转入产品的料工费；退料单的 `material_cost` 为冲减额（负数），`stock_cost_adjust` 为其中计入库存的部分 |
| `mes_work_order.close_cost` / `close_stock_cost` | 工单关闭时尚未转入产品的成本，以及其中追加到产品库存的部分 |

## 计价模型：`MovingAverage`

`wms/model/MovingAverage` 是纯函数，便于单元测试：

```java
MovingAverage.Result r = MovingAverage.apply(state, qty, specifiedUnitCost, refCost);
// r.next()：变动后的 qty / amount / unitCost；r.unitCost()、r.amount()：本次流水的成本单价与金额（与数量同号）
```

- **入库**：按指定单价计价，为空时按当前均价；`amount += round2(qty × 单价)`，单价 = 金额 / 数量（`PRICE_SCALE = 6`，四舍五入）。
- **出库**：按当前均价，指定单价时（如采购退货）按指定单价，但不超过剩余金额；**出完**（结余 ≤ 0）时剩余金额全部转出，不留尾差；成本数量少于出库数量（账实不符）时超出部分按单价计价。
- **结余为 0** 时保留最后的单价，下次未指定单价的入库按它计价；从未有过单价时取物料的参考成本价（`average(state, refCost)`）。
- `allocate(total, qtys, weights)` 把一个金额按权重分摊到多行并返回各行单价，最后一行取尾差（拆卸、委外追加成本使用）。

## 写入时机：`StockService.apply` → `StockCostService.price`

所有库存变动都经 `StockService.apply(bizType, changes)`。它在更新库存**之前**调用 `StockCostService.price`（`Propagation.MANDATORY`，必须在调用方事务内）：

1. 过滤供应商寄售仓（`unvaluedWarehouses`，`WarehouseType.CONSIGN_IN`）的变动，返回 `Priced.NONE`；
2. 按物料 ID 升序（`TreeSet`）对 `wms_material_cost` 加行锁（`WmsMaterialCostMapper.selectForUpdate`，`SELECT ... FOR UPDATE` 写在 XML 中）。还没有成本记录的物料先初始化：数量 = 当前计价库存合计（`selectValuedQty`，所以必须在库存变动之前），单价 = 参考成本价；并发初始化遇到 `DuplicateKeyException` 后重新加锁读取；
3. `TRANSFER` 流水不改变全公司的计价数量。调出先按同一物料的本次总量定金额，再按累计数量分给明细。验收、退回和让步接收按调出金额及剩余在途成本分摊。
4. 写回有变化的物料（`updateCost`），并把成本单价、金额连同业务单价、往来单位写入流水。

固定的加锁顺序避免了两张单据交叉锁物料造成死锁；成本记录与库存在同一事务中更新，单据失败时一起回滚。

调用方通过 `StockChange` 传入成本信息：

```java
StockChange.of(warehouseId, locationId, materialId, batchNo, qty, serials)
        .withCost(unitCost, bizPrice, partnerId, partnerName);   // unitCost 为空 = 按当前均价
```

出入库单走 `WmsStockDocService`：业务模块构造 `StockDocRequest` 时用 `StockDocItemRequest.withCost(costPrice, bizPrice)` 给每行带上成本，用 `StockDocRequest.withPartner(partnerId, partnerName)` 带上往来单位；`StockDocRules.changes` 把它们转成 `StockChange`。手工单据只有入库（寄售入库除外）保留 `costPrice`，业务单价只接受业务单据传入（`generated(sourceNo, req)`，期初入库导入也算业务生成）。

## 各类业务的成本来源

| 业务 | 成本单价 | 代码 |
| --- | --- | --- |
| 采购入库 / 退货 | 行不含税金额（本位币，含促销、返利、整单优惠分摊）/ 数量，同时作为业务单价；采购入库填写了运费且计入存货成本时加上本行分摊的运费（`freight_share`，计入当期费用时为 0，见[业务联动 - 运费](../architecture/integration#运费)）；退货按退货单价冲减（运费不退）。审核时为小规模纳税人的（`scm_trade_doc.tax_in_cost`）按含税金额：入库 =（行价税合计 + 分摊运费）/ 数量，退货按含税单价，见 [企业信息与税务开发](./company#纳税人类型) | scm `ScmStockCosts.enrich` |
| 销售出库 | 当前均价（`unitCost` 为空），业务单价为不含税售价 | `ScmStockCosts.enrich` |
| 销售退货 | 按订单、物料归集原销售出库数量和实际金额，扣除历次已退。多行顺序扣减，退清取余额 | `ScmStockCosts.returnCosts`、`takeCost` |
| 其他入库 | 表单填写的成本价（4 位小数）；有 `wms:stock:cost` 时前端默认 `GET /wms/stock/unit-cost` 返回的均价，没有时不带出、为空按确认时的均价；保存成本为 0 的行前二次确认 | `StockDocForm.vue` |
| 期初入库 | 导入行的 `costPrice`，为空取参考成本价 | `WmsOpeningStockService` |
| 盘点 | 盘盈 `wms_check_item.cost_price`（空则确认时的均价；前端输入 4 位小数，有 `wms:stock:cost` 时以均价作为输入提示），盘亏均价 | `WmsCheckService` |
| 组装 / 拆卸 | 组装：成套件 = 子件出库成本合计（`docAmount`）/ 数量；拆卸：成套件出库成本按 子件数量 × 均价 的权重 `allocate` 到子件 | `WmsAssemblyService` |
| 在途调拨验收 / 退回 / 让步接收 | 按调出流水金额分摊，按物料和批次结清在途余额，不按验收当天的新均价重算 | `WmsTransferTransitService` |
| 冲销 | 按原单逐条流水的实际金额反向，调拨也按原金额冲回，已解除的来料待报废冻结同步恢复 | `StockDocReverser`、`StockCostService.withOriginalAmounts` |
| 生产领料 / 补料、其他出库、各类领用 | 当前均价 | — |
| 生产退料 | 该工单该物料的领料（含补料）平均成本 | `MesStockCosts.returnUnitCosts` |
| 完工入库 | 见下节 | `MesStockCosts.finishCost` |
| 报废入库 | 表单填写的成本价（`WoDocItemRequest.costPrice`，需要 `wms:stock:cost`），否则均价；不分摊工单成本 | `MesWoDocService` |
| 委外收回（加工商退回子件） | 该委外订单该子件的发料平均成本（`outsourceIssueUnitCosts`，按来源单号汇总委外发料流水） | `MesOutsourceService` |
| 委外件收货 / 退货 | 采购入库先按加工费（不含税单价）计价；mes 监听 `TradeDocConfirmedEvent`，在同一事务中按 核销数量 × 发料平均成本 调用 `StockCostService.addCost` 追加（退货为负）。委外用料只为物料属性为委外的明细自动生成；自制件偶尔委外时由用户在订单详情「委外加工明细」中选择明细（`GET /mes/outsource/{orderId}/candidates` 列出有默认 BOM、未生成用料、未收货的明细，`POST /mes/outsource/{orderId}/lines` 即 `MesOutsourceService.addLines` 按默认 BOM 生成），之后发料、核销、成本相同 | `MesOutsourceService.onTradeDocConfirmed` |

`StockCostService.addCost(kind, docId, extra)` 给已确认单据追加成本：更新物料的金额和单价（数量不变）、按数量把追加额分摊到该单据该物料的流水（最后一条取尾差）、回写明细的成本单价；物料已没有计价数量时不追加，库存金额不会被减成负数，返回实际追加额。

采购关单发生负调整时，每笔入库最多冲减至零，剩余调整向更早的入库分摊。销售退货以已过账的原币种交易和仓库实际成本分别核算，不能拿退款金额作为入库成本。普通出库和拆卸分摊同样要限制每项金额不超过余额，避免最后一项因前面逐笔舍入变成负数。

## 生产成本口径

`MesStockCosts.finishCost(wo, bizDate, qty)` 在完工数量回写之前调用：

1. **标准成本**：framework 契约 `framework/finance/StandardCostProvider` 由 fin 的 `FinStandardCostProvider` 实现，取生效期间不晚于业务日期所在期间的最近一个已发布标准成本版本，单价大于 0 时按它计价，料工费按版本中的构成拆分（为空时整个单价计为材料）。mes 只依赖 framework，用 `ObjectProvider` 获取（没有 fin 时跳过）。
2. **实际成本** = 材料 + 人工 + 制造费用 + [工序委外加工费](./production#加工费)（取报工上的 `outsource_cost`）：
   - 材料 `WoFinishCost.amount`：净领料成本 = 领料 + 补料出库成本 − 退料入库成本。非最后一次完工按 BOM 用量取 min(本次应耗, 尚未被之前完工耗用的已领数量) × 净领料单价；最后一次（累计完工达到**应完工数量** = 工单数量 − 报工报废 `scrap_qty`，`MesStockCosts.targetQty`）取「净领料成本 − 之前已转入的材料成本」，超领和报废品耗用的材料由它承担；领用的物料都不在 BOM 中时按剩余数量平均。
   - 工费 `WoConversionCost.amount`：与月末核算同口径，工时 × 工作中心人工费率 / 制造费用率。有报工工时的工序按累计报工工时，非最后一次取 min(本次数量, 该工序尚未转出的合格数) × 工序工费 / 累计合格数；没有报工工时的工序按 标准工时 × 完工数量（月末核算此时没有工费）；最后一次取剩余。
3. 既没有已计价的领料也没有工费时为 `AVERAGE`，按当前均价入库，入库后把实际计价金额记为材料成本（`docAmount`）。

每张完工入库单记录口径和料工费，之后的完工按这些记录扣除已转入部分。

- **完工后退料**（`afterReturn`）：按退料后的净领料把累计完工当作一次重新计算应承担的材料成本，已转入的超出部分冲减产品成本（不低于 0）。月末核算（`CostCalculator`）口径一致：本期之前已完工满数量的工单，之后的退料等剩余成本（含上期结转的在产品余额）在当期计入产品成本，不留在在产品中。
- **提前关闭**（`closeCost` 预览、`applyClose` 执行）：未转入 = 净领料成本 − 已转入材料（不为负）+ 已发生工费 − 已转入工费。有完工时追加到产品，没有完工时为在制品损失、不进入库存。报工报废、改量后不经完工入库而完工时（`MesWorkOrderService.completeIfDone`）同样调用 `applyClose`，金额记在 `close_cost` / `close_stock_cost`，详情显示为「完工补转成本」，见 [工单完工与生产统计](./mes-stat#完工判断)。月末成本核算同样按 工单数量 − 报废 判断完工（`FinCostSourceMapper.selectWorkOrders`）。关闭确认框先调 `GET /mes/wo/{id}/close-cost`（`WoCloseCostView`，金额需要 `wms:stock:cost`）。
- 冲减和追加都只计入仍在库的部分：比例 = min(产品当前计价数量 `valuedQty`, 工单完工数量) / 完工数量，写到最后一张完工入库单的流水上（`addCost`）。已出库的部分不再调整，因为实时成本没有销售成本账。
- 已按标准成本完工的工单，这两项都不处理，差异在财务「成本差异」中分析。

## 寄售仓与调拨

供应商寄售仓的库存不计价。为保证计价数量始终等于自有库存，`StockDocRules.checkConsignTransfer` 禁止寄售仓与自有仓互相调拨（`wms.error.supplierConsignmentTransferNotAllowed`），只允许同一供应商的寄售仓之间调拨。寄售货物转为自有走寄售结算（采购入库到自有仓 + 寄售消耗出库），退回供应商用其他出库。

## 在途调拨：分批验收与差异处理 {#在途调拨}

issue #124。代码在 `WmsTransferTransitService`（wms），接口在 `WmsTransferController`，前端 `components/wms/TransferReceiveModal.vue`（调拨入库）、`TransferResolveModal.vue`（差异处理、处理未到量）、`TransferTransitPanel.vue`（详情下方的验收记录、差异、补发单），小程序 `lemon-mp/src/pkg-wms/transfer/index.vue`。

### 在途跟踪字段与新表

| 位置 | 字段 / 表 | 说明 |
| --- | --- | --- |
| `wms_stock_doc` | `expected_date` | 预计到达日期（只用于在途调拨，可空，不能早于 `biz_date`，`wms.error.expectedDateBeforeBizDate`），超过仍未完结时提醒 |
| `wms_stock_doc` | `origin_id`（索引 `idx_stock_doc_origin`） | 原调拨单：补发、多发补调的调拨单关联在途调拨原单，须是已确认的在途调拨（`wms.error.originNotTransitTransfer`） |
| `wms_stock_doc` | `receive_date` / `receive_by` / `receive_time` | 改为**最近一次**验收；流水的业务日期见 `wms_stock_flow.biz_date` |
| `wms_stock_doc_item` | `received_qty` / `diff_qty` / `returned_qty` / `lost_qty` | 已验收（含让步接收）、差异待处理（不含多发）、退回、损耗；未到 `remainingQty` = 实发 − 四者 |
| `wms_stock_flow` | `biz_date` | 流水的业务日期：在途调拨的验收入库、退回、让步接收按操作日期，为空取单据的业务日期（`StockService.apply(..., bizDate)`） |
| 新表 | `wms_transfer_receipt` / `wms_transfer_receipt_item` | 调拨验收单（单号规则 `DR`，在 `WmsDocNos` 中声明）及明细：验收日期、验收数量、差异数量、物流单号、车牌号、备注；明细为本次验收入库的数量和序列号 |
| 新表 | `wms_transfer_diff` | 差异：类型（系统字典 `wms_transfer_diff_type`：`SHORT` 少到 / `DAMAGED` 破损 / `WRONG` 错发 / `OVER` 多发 / `LOST` 在途丢失）、数量、序列号、说明；处理方式（系统字典 `wms_transfer_resolution`：`RETURN` / `LOSS` / `ACCEPT`，为空表示待处理）、处理日期、处理人、生成的单据 `ref_doc_id` |

状态（`DocStatus`）增加 `PARTIAL` 部分到货、`EXCEPTION` 验收异常，`DocStatus.RECEIVING`（在途、部分到货、验收异常）为未完结。列表查询参数 `transitState`（`TransitState`：`PENDING` 未完结、`OVERDUE` 超过预计到达日期仍未完结），列表行返回 `receivedQty`、`remainingQty`。

### 接口

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /wms/transfer/{id}/transit` | `wms:transfer:list` | 验收单（含明细）、差异、补发单，以及各明细还在途的序列号 `availableSerials`（`TransferTransitView`） |
| `POST /wms/transfer/{id}/receive` | `wms:transfer:receive` | 调拨入库（验收），请求体 `TransferReceiveRequest`：`receiveDate`、`logisticsNo`（≤ 64）、`plateNo`（≤ 32）、`remark`、`lines`（`itemId`、`qty`、`serialNos`、`diffType`、`diffQty`、`diffSerialNos`、`diffRemark`）；返回验收单 ID。**不传明细时全部未到量验收入库**（兼容原来的「收货」） |
| `POST /wms/transfer/diff/{diffId}/resolve` | `wms:transfer:resolve` | 处理一条差异，请求体 `TransferResolveRequest`：`action`、`qty`（为空取全部）、`serialNos`、`bizDate`、`remark`；返回生成的单据（报废出库单 / 调拨单草稿）ID |
| `POST /wms/transfer/{id}/close` | `wms:transfer:resolve` | 处理未到量：全部明细剩余的未到数量 `RETURN` 退回调出仓或 `LOSS` 确认损耗（不能 `ACCEPT`，`wms.error.remainingCannotAccept`），每行生成一条已处理的差异（退回记为少到、损耗记为在途丢失） |

三个写接口都加 `@OperLog`，按调拨单的数据权限（`STOCK_DOC_RULE`，制单人部门 + 制单人）取单据，再锁单据行（`WmsStockDocMapper.selectForUpdate`），同一单据的各次操作串行执行；不是未完结的在途调拨时报 `wms.error.transferOrderNotTransit`。

### 验收规则

- 验收 + 差异（多发除外）不能超过未到量（`wms.error.receiveExceedsRemaining`）；多发在实发之外，不占用未到量；验收时不能选「在途丢失」（`wms.error.lostOnlyForRemaining`）；
- 普通验收从明细的剩余序列号池取号。显式选号时数量和实物一致，不填时按调出顺序取号。序列号物料的数量必须为整数。
- `OVER` 在实发之外。`diffQty` 必须为正，`diffSerialNos` 可只列已知号码。按同一调拨单、物料核对实发及已登记的多发号，比较遵循库存序列号列的规则。MySQL 每行规范化后含分隔符最多 65,535 个 UTF-8 字节。
- 操作日期为空取当天，不能早于调拨单的 `biz_date`（`wms.error.receiveDateBeforeTransferDate`）；验收、退回、让步接收按调拨做结账校验（`periodGuard.checkOpen`，只影响总账），确认损耗影响存货成本，按出库做存货结账校验（`checkStockOpen`）。

#### 继续登记多发

`TransferTransitPanel.vue` 仅选出未到量为零且有待处理多发差异的序列号明细。仍调用原验收接口，传非空 `lines`，每行 `qty=0`、`diffType=OVER`，只传本次新增数量和已知号码。省略 `lines` 会走兼容的全部验收逻辑。登记不增加库存。部分处理后保留剩余已知号，确认补调草稿时才要求序列号齐全。

收货和差异处理按单据及明细主键顺序加锁，再检查最新可处理量。冲突时整个事务回滚。保存事件保留调拨单 ID，详情只刷新当前单据，经营历史和库存查询分别刷新可见数据。库存合计使用该次列表请求的筛选条件，旧响应不能覆盖新列表的合计。

### 差异处理

| 处理方式 | 普通差异 | 多发 |
| --- | --- | --- |
| `RETURN` | 数量回到调出库位（按调出成本），`returned_qty` 增加 | 实物退回，不变动库存 |
| `LOSS` | 先退回调出仓，再生成报废出库单（`SCRAP`，来源单号为调拨单号）按调出成本出库，成本凭证按报废出库处理，`lost_qty` 增加 | 不允许（`wms.error.overShipmentCannotLoss`） |
| `ACCEPT` | 按原批次、序列号入调入仓库，`received_qty` 增加 | 生成一张调出仓 → 调入仓的直接调拨单草稿（`origin_id` 关联原单），由调出方确认 |

处理数量少于差异数量时，差异拆分为已处理、待处理两条。

### 关单与冲销

每次操作后 `refreshStatus` 重新计算状态：有待处理的差异为 `EXCEPTION`；没有未到量（实发 = 已验收 + 退回 + 损耗）为 `DONE`；已有验收 / 退回 / 损耗为 `PARTIAL`；否则 `TRANSIT`，不能手工完成。冲销：未完结的不能冲销（`wms.error.receiveTransitTransferBeforeReversing`）；完成后只有全部验收入库（每行 `received_qty` = 数量）的才能冲销（`StockDocRules.checkTransitReversible`，`wms.error.transitTransferPartlyReturnedCannotReverse`），因为退回、损耗已经把在途数量回到了调出仓库，按原单反向会不一致。

### 成本、日期与报表

- 在途期间计价数量不变。`wms_stock_flow.cost_rounding` 记录调拨的舍入差，`StockCostService.carryRounding` 处理同仓后续调出，数量归零后重新累计。验收、退回、损耗按累计处理数量分摊，最后一批结清同物料、批次的余额。
- 按仓库统计的收发存（`WmsInOutMapper`）、经营历史（`WmsStockFlowMapper.historyDate`）、库龄（`FinStockAgeMapper`）、经营分析（`FinAnalysisMapper`）、BI 库存金额与进销存报表（`BiJxcMapper`、`BiInsightMapper`）的流水日期取 `COALESCE(f.biz_date, 单据业务日期)`：分批验收按各张验收单的验收日期分别统计；
- `TransferSummaryRow` 将退回、损耗从调出数量及金额扣除，另列 `transitQty` 和 `backQty`。跨仓按退回调出仓的实际流水。同仓跨库位按 `wms_transfer_diff.back_cost`，正常验收及让步接收不冲减。差价调拨按成本结算的行取实际退回成本，其他行按调拨金额比例冲回。
- 旧差异缺 `back_cost` 时按原成本单价逐笔舍入。缺少差异明细时同价按明细金额比例估算，差价按原调出成本单价估算。历史已超额冲回的流水不重写，不能把某批多冲的金额转给其他批次。
- 首页待办（`WmsTodoProvider`）：在途调拨待验收（`TRANSIT`、`PARTIAL`，`wms:transfer:receive`，链接 `/wms/transfer?transitState=PENDING`）、超过预计到达日期（`wms:transfer:list`，`?transitState=OVERDUE`）、调拨差异待处理（`EXCEPTION`，`wms:transfer:resolve`，`?status=EXCEPTION`）；小程序按 `config/entries` 把 `/wms/transfer` 转到调拨验收页面；
- 数据大屏「在途调拨」统计未完结的在途调拨（`BiScreenMapper`）。

### 权限

| 功能 | 权限 |
| --- | --- |
| 调拨验收入库（菜单 1325，原「调拨收货」） | `wms:transfer:receive` |
| 调拨差异处理（菜单 1326，差异处理、处理未到量；内置角色仓库管理员） | `wms:transfer:resolve` |
| 生成补发调拨单 | `wms:transfer:add`（前端带出原单的仓库、库位、批次和退回 + 损耗 + 差异待处理的数量，`origin_id` 关联原单） |
| 查看验收记录、差异 | `wms:transfer:list` |

## 调拨价格与调拨费用

issue #104。代码在 `TransferTermsService`（wms），财务部分在 `FinTransferFeeService`（fin），前端 `components/wms/TransferTerms.vue`（表头）、`TransferPriceCell.vue`（明细价格列）、`TransferSummaryModal.vue`（调拨汇总）。

### 同价 / 差价调拨

**会计处理**：存货成本按物料全公司移动加权平均（不分仓库），同一公司内部的调拨只是存放地点变化，不改变存货价值，所以调拨价（调入成本价）是单据上的**内部结算价**，用于仓库 / 分店之间的考核，不改变均价、库存金额、收发存、库龄、成本核算和凭证（调出、调入流水仍按调出成本计价、金额相抵）。

调拨单表头「调拨价格」（`wms_stock_doc.transfer_pricing`，`TransferPricing`）：

| 取值 | 调拨价 |
| --- | --- |
| `SAME` 同价调拨（默认） | 调拨价 = 调出成本价，不能修改 |
| `REF_COST` 参考成本价 | 依据价 × 系数（`price_factor`，默认 1，可大于 1） |
| `AVG_COST` 库存均价 | 同上 |
| `MIN_SALE` 最低售价 | 供应链「价格控制」的最低销售价，经 wms 的 `MinSalePriceProvider` 由 scm 实现（`ScmPriceControlService`），× 系数 |
| `PRICE_LEVEL` 零售价 / 批发价 1–8 | `price_level` 指定价格列，只列启用的价格列（未启用时 `wms.error.transferPriceLevelInvalid`）；售价为含税价，按原值计算，× 系数 |

- 修改依据或系数时批量更新明细的调拨价（`GET /wms/transfer/prices`，`TransferTermsService.quickPrices`，需要新增 / 修改权限和 `wms:stock:cost`），明细可逐行修改，不填的行按调出成本价；没有依据价的物料不在结果中，前端提示「N 行没有依据价，按调出成本价」；
- 确认时（`TransferTermsService.settle`，`Propagation.MANDATORY`，在库存变动之后）按调出流水（`StockCostService.transferOutCosts`）生成明细的调出成本价（`cost_price`）、调拨价、调拨金额（`transfer_price`、`transfer_amount`）和表头的调出成本金额、调拨金额（`cost_amount`、`transfer_amount`），调拨流水的业务单价记为调拨价（`WmsStockFlowMapper.fillTransferBizPrice`）；调拨差价 = 调拨金额 − 调出成本金额；
- **调出成本价、调拨价、金额只对有「查看成本金额」`wms:stock:cost` 的人返回**（同价调拨的调拨价就是成本），没有该权限的人保存差价调拨草稿时由后端按依据 × 系数计算调拨价（`applyLinePrices`）；
- 调拨单列表显示调拨金额（下方为调出成本），工具栏「调拨汇总」（`GET /wms/transfer/summary`，需要 `wms:transfer:list` 和 `wms:stock:cost`，按数据权限）按 调出仓库 → 调入仓库 汇总已调出的调拨单（含在途、红字）的单数、调出数量、在途数量、退回 / 损耗、调出成本金额、调拨金额、调拨差价、调拨费用（在途调拨退回、损耗的数量和金额不算调出）。

### 调拨费用

调拨单表头「调拨费用」（配送费，`fee`）、「结算方式」（`fee_settle`，`TransferFeeSettle`，取值同字典 `scm_freight_settle`）、「结算账户」（`fee_account_id`）、承运商（`fee_carrier_id`，只列物流公司），管理方式与销售出库本公司承担的运费一致（见 [业务联动 - 运费](../architecture/integration#运费)）：

| 结算方式 | 校验 | 生成的单据 |
| --- | --- | --- |
| 现付（默认） | 必须选结算账户（`wms.error.transferFeeAccountRequired`），承运商可选 | 待确认的费用支出单（内置收支类别「调拨费用」`TRANSFER_FEE`，来源类型 `TRANSFER_FEE`、来源为该调拨单，可互相联查），出纳确认后 借 调拨费用 / 贷 结算账户 |
| 月结 | 必须选承运商（`wms.error.transferFeeCarrierRequired`） | 承运商应付单（来源「调拨费用」`TRANSFER_FEE`），借 凭证科目设置的「调拨费用」`AccountRole.TRANSFER_FEE`（默认销售费用 6601）/ 贷 应付账款-承运商 |

- 确认时 `TransferTermsService.publishFee` 发布 wms 的 `TransferFeeEvent`，财务 `FinTransferFeeService` 处理，与确认同一事务（任一失败整单回滚），生成的单据回写到调拨单（`fee_io_id`、`fee_bill_id`）；
- **费用计入当期费用、不计入存货成本**，不复用采购运费的「计入存货成本 / 当期费用」参数：内部调拨不增加存货价值，且成本不分仓库，计入成本只会抬高全公司均价；
- 冲销调拨单时红字单据带负数费用，按原结算方式生成红字费用支出单 / 红字承运商应付单（业务日期为冲销当天），原单据不变；
- 权限：调拨价格快速计算需要 `wms:transfer:add` / `edit` 且 `wms:stock:cost`；调拨汇总需要 `wms:transfer:list` 且 `wms:stock:cost`（不单独设按钮）。

## 查询与权限

| 功能 | 接口 / 代码 |
| --- | --- |
| 库存查询的均价、库存金额 | `WmsStockMapper.xml` 的 `avgCost` 片段（没有成本记录或数量为 0 且无单价时取参考成本价），寄售仓为空；合计 `GET /wms/stock/total` |
| 当前均价（表单默认值） | `GET /wms/stock/unit-cost?materialIds=`，只要求 `wms:stock:cost`（均价是系统计算的成本，只能新增 / 修改入库单、盘点单的人拿不到）；前端没有该权限时不调用 |
| 经营历史 | `GET /wms/stock/history`（`WmsStockQueryService.history`，前端 `components/wms/StockHistory.vue`）：期初 + 日期范围内的流水（最多 5000 条），不选仓库时排除调拨和寄售仓；日期取 `COALESCE(wms_stock_flow.biz_date, 单据业务日期)`，在途调拨的验收、退回、让步接收取各次操作的日期 |
| 库存流水 | 流水分页返回 `bizPrice`、`costPrice`、`costAmount`、`partnerName`、`costEstimated` |

单价和金额由按钮权限 `wms:stock:cost`（「查看成本金额」）控制，**后端不返回**（置空），不是只在前端隐藏；前端用 `hasPerm('wms:stock:cost')` 决定是否显示列。系统计算的成本（当前均价、出库成本、确认后的实际入库成本、盘点差异金额）只给有该权限的人；没有该权限、但要录入成本价的人只能看到自己填写的值：

- **盘点单详情**（`WmsCheckService.detail`）：`costVisible` = 有 `wms:stock:cost`，或盘点单**未完成**且有 `wms:check:add` / `wms:check:edit`；为假时置空 `costPrice`。当前均价 `avgCost`（`fillAvgCost`）和已完成单据的差异金额 `diffAmount`（按流水 `selectSlotCosts` 汇总）只在有 `wms:stock:cost` 时填充；选择商品转为明细（`materials/items`，以及保留的 `snapshot`）时同样只对有该权限的人带出均价。前端差异金额列按 `hasPerm('wms:stock:cost')` 显示；已完成单据没填成本价的盘盈行，成本价列显示 `diffAmount ÷ 盘盈数量`（实际计价单价），不再显示「默认当前均价」。
- **出入库单详情**（`WmsStockDocService.detail`）：没有 `wms:stock:cost` 时总是置空 `bizPrice`；`costPrice` 只在入库单为**草稿**且有 `wms:in:add` / `wms:in:edit` 时保留（填写其他入库的成本价），确认后的入库单、出库单都置空。

进销存报表（bi 模块 `BiJxcMapper.xml`）：`flowCost` 片段按 `wms_doc_id` 关联库存流水，汇总单据各物料的成本金额与数量；`saleUnitCost` = `COALESCE(实时出库成本单价, 当月核算单价, 参考成本价)`。资产状况、商品分析的库存金额用 `latestCost`（实时均价 → 最近一期核算单价 → 参考成本价）。详见 [进销存报表开发](./jxc-report)。

库存明细金额由实际结存按累计数量分摊。检验新查询时，对同一仓库、物料和筛选条件比对明细合计、按物料汇总、全部页合计和经营历史余额。全部仓库的经营历史排除调拨，指定仓库才有调拨流水，跨日在途须按操作日期核对。

## 近似成本与升级

升级前的流水没有实时计价。升级脚本按以下方式回填并标记 `cost_estimated = 1`：采购入库 / 退货取单据不含税单价，其他流水取所在月份及之前最近一期的成本核算单价，没有时取参考成本价。物料的实时成本按当前库存 × 最近一期核算单价初始化，历史完工入库的流水成本回填为材料成本（工费为 0，`cost_basis` 为空）。前端在这些行的成本价前显示「近似」标签；经营历史的期初含这类流水时返回 `openingEstimated`。工单详情的「领料 / 完工记录」（`WoDocsTab.vue`）中，`cost_basis` 为空但 `material_cost` 不为空的完工入库显示料工费合计和橙色「近似」标签（`mes.wo.cost.estimated` / `estimatedTip`），不再显示「-」。

采购入库按各自的业务单价回填、出库和物料成本按核算单价，两者累计会有差额，导致经营历史的结余金额与库存查询的库存金额不一致。因此升级脚本最后把物料库存金额与流水成本累计对齐：对流水全部是回填近似成本（没有升级后业务、没有成本为空的流水）、且流水累计数量（不含供应商寄售仓）等于 `wms_material_cost.qty` 的物料，`amount` 取流水 `cost_amount` 累计，`unit_cost` 重算为 `amount / qty`（6 位小数）。已对齐的不再变化，可重复执行；累计数量为 0、金额为负的物料不处理。

## 与月末成本核算的关系

| | 实时库存成本 | 月末成本核算 |
| --- | --- | --- |
| 模块 | wms（`StockCostService`），生产部分在 mes（`MesStockCosts`） | fin（`FinCostService`、`CostCalculator`） |
| 计价方法 | 移动加权平均 | 物料的计价方法：月末一次加权、移动加权、先进先出 |
| 结果 | `wms_material_cost`、流水的 `cost_price` / `cost_amount` | `fin_material_cost`、成本结转凭证 |
| 用途 | 库存金额、经营历史、进销存报表毛利 | 财务报表、毛利分析、存货科目 |

项目领料按项目辅助核算，借记合同履约成本。按量分摊时用累计金额差，逐笔计价时取各项目的实际金额。凭证分摊结果同时用于回写项目费用，详见[月末成本、期间控制与项目月结](./cost-closing)。

两者互不读取对方的结果：月末核算按流水数量和单据金额重新计价，不使用流水上的成本价。口径差异（月末一次加权的出库单价要到月末才确定、没有报工工时的工序、关闭工单的处理等）会导致金额不一致，账面以月末核算为准。

## 新增一种出入库业务时

1. 确定成本来源：有准确来源成本的（如退回按原出库成本）传 `unitCost`；没有更准确来源的出库不传，按均价。
2. 生成出入库单时用 `StockDocItemRequest.withCost(costPrice, bizPrice)`、`StockDocRequest.withPartner(...)`；直接调用 `StockService.apply` 的用 `StockChange.withCost(...)`。
3. 需要在入库后再调整成本的（类似委外追加子件成本），在同一事务中调用 `StockCostService.addCost`，不要直接改 `wms_material_cost`。
4. 新的仓库类型如果不属于本公司存货，加入 `unvaluedWarehouses` 的判断，并检查调拨规则。
5. 涉及金额返回前端的接口按 `wms:stock:cost` 置空单价金额。
