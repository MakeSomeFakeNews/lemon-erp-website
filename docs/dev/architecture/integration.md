---
order: 7
---

# 业务联动

ERP 的价值在于单据之间的自动联动：出入库更新库存、生成应收应付，业务单据生成凭证，审批结果回写单据。柠檬ERP 在模块单向依赖的前提下，用三种方式实现联动；无论哪种方式，**一个模块只写自己的表**，修改其他模块的数据必须调用所属模块的 Service 方法或通过 framework 的契约接口 / 事件。

## 三种联动方式

| 方式 | 适用场景 | 示例 |
| --- | --- | --- |
| 下游直接调用上游的 Service | 下游模块需要上游的能力 | 供应链的采购入库调用仓库的 `WmsStockDocService` 生成并确认入库单；所有模块调用 wms 的 `DocNoService` 取单据号 |
| 上游发布事件、下游监听 | 上游的业务动作需要触发下游的处理，上游不感知下游 | 采购入库确认后 scm 发布 `TradeDocConfirmedEvent`，fin 监听生成应付单；fin 删除凭证时发布 `VoucherDeletedEvent`，hr 的工资表监听后解除关联 |
| 框架层定义接口、下游实现 | 上游需要同步拿到下游的数据或能力 | scm 校验客户信用额度时注入 `PartnerBalanceProvider`，由 fin 实现；仓库等模块注入 `BizPeriodGuard` 检查会计期间，由 fin 实现 |

## 同步事件与事务

柠檬ERP 的领域事件都用 Spring 的 `ApplicationEventPublisher` 在业务事务中**同步**发布，监听方用 `@EventListener`：

```java
// fin（FinBillService）：出入库确认后生成应收 / 应付单，与出入库在同一事务
@EventListener
public void onTradeDocConfirmed(TradeDocConfirmedEvent e) {
    TradeKind kind = e.kind();
    BillKind billKind = kind.getOrderKind() == OrderKind.SALES ? BillKind.AR : BillKind.AP;
    ...
    billMapper.insert(bill);
}
```

事件中的种类、状态等字段直接用枚举类型（如 `TradeDocConfirmedEvent.kind()` 是 `TradeKind`），监听方不需要再从字符串转换。

- 监听器与发布方在同一事务中执行，监听器抛出异常会让整张单据回滚，保证账实一致（例如期间已结账时生成应付单失败，采购入库也不会成功）；
- 下游可以通过抛出 `BizException` 阻止上游的操作（例如销售订单反审核时发布 `OrderStatusChangedEvent`，已生成生产计划时监听方抛异常阻止反审核）；
- 只需在提交后执行的副作用（发消息、调用外部系统）用 `@TransactionalEventListener`。

### 下游处理后回写上游

下游处理上游的事件后，常常需要把生成的单据 ID 记回上游的单据（如发运单记录运费应付单）。下游**不能直接改写上游的表**（不注入上游的 Mapper，也不在自己的 mapper XML 中 `UPDATE` 上游的表），而是调用上游 Service 提供的方法，在同一事务中完成：

```java
// fin（FinBillService）生成月结承运商应付后回写发运单，省略结算方式判断
@EventListener
public void onShipmentShipped(ShipmentShippedEvent e) {
    FinBill bill = ...;
    billMapper.insert(bill);
    shipmentService.bindFreightBill(e.shipmentId(), bill.getId());
}

// scm（ScmShipmentService）：数据所属的模块提供回写方法，注释写明由谁、在什么时机调用
/** 记录发运单运费生成的承运商应付单。由财务模块在处理 ShipmentShippedEvent 时调用，与发货在同一事务 */
public void bindFreightBill(Long shipmentId, Long billId) {
    shipmentMapper.update(Wrappers.<ScmShipment>lambdaUpdate().set(ScmShipment::getFreightBillId, billId)
            .eq(ScmShipment::getId, shipmentId));
}
```

| 回写方法 | 所属模块 | 调用时机 |
| --- | --- | --- |
| `ScmShipmentService.bindFreightBill` / `bindFreightArBill` / `bindFreightIo` | scm | fin 处理 `ShipmentShippedEvent` 后回写承运商应付、代垫运费应收或现付支出单 ID |
| `ScmTradeDocService.bindFreightBill` | scm | fin 处理 `PurchaseFreightEvent` 生成采购运费应付单后 |
| `ScmTradeDocService.bindFreight` | scm | fin 处理 `TradeFreightEvent` 生成承运商应付单、往来单位的运费单据、费用支出单后 |
| `WmsStockDocService.bindFee` | wms | fin 处理 `TransferFeeEvent` 生成调拨费用的费用支出单 / 承运商应付单后 |
| `ScmRebateService.bindBill` | scm | fin 处理 `RebateSettledEvent` 生成红字应收单（销售返利）/ 红字应付单（采购返利）后 |
| `QmsClaimService.bindBill` | mes | fin 处理 `SupplierClaimConfirmedEvent` 生成红字应付单后 |
| `MesEquipmentService.bindVoucher` / `unbindVouchers` | mes | fin 处理 `MaintenanceFinishedEvent` 生成费用凭证后 / 删除凭证时 |

mapper XML 中跨模块的**只读** JOIN（报表、商务智能、首页统计）允许保留。

## 事件清单

| 事件 | 定义位置 | 发布时机 | 监听方 |
| --- | --- | --- | --- |
| `TradeDocConfirmedEvent` | scm | 采购入库 / 退货、销售出库 / 退货确认（库存已更新） | fin 生成应付 / 应收单；mes 处理委外；scm 登记价格记忆（`ScmPriceMemoryService`） |
| `OrderStatusChangedEvent` | scm | 订单反审核、关闭等状态变化 | mes 检查或关闭生产计划；scm 释放库存预留 |
| `CustomerContactChangedEvent` | scm | 往来单位、CRM 客户表单、导入修改客户资料的联系人 / 联系电话（与保存同一事务） | crm 同步首要联系人（见[客户档案只有一份](#客户档案只有一份)） |
| `OrderDeletedEvent` | scm | 草稿订单删除 | crm 商机解除对订单的引用；scm 报价、询价、请购解除引用 |
| `ShipmentShippedEvent` | scm | 物流发运单首次发货且本次需结算运费 | fin 按[运费结算方式](#运费)生成承运商应付或现付支出单，客户承担时另生成代垫运费应收 |
| `PurchaseFreightEvent` | scm | 采购入库填写了运费 | fin 生成采购运费应付单（计入存货成本时借 存货，计入当期费用时借 采购运费科目 / 贷 应付账款），见[运费](#运费) |
| `TradeFreightEvent` | scm | 销售出库、销售退货、采购退货填写了运费 | fin（`FinFreightService`）生成费用支出单（现付）或承运商应付单（月结），以及往来单位的代垫运费应收 / 红字应收 / 红字应付，见[运费](#运费) |
| `TransferFeeEvent` | wms | 调拨单确认（调出）或冲销时有调拨费用 | fin（`FinTransferFeeService`）生成费用支出单（现付，类别「调拨费用」）或承运商应付单（月结），冲销时为红字单据，见[运费](#运费) |
| `RebateSettledEvent` / `RebateUnsettledEvent` | scm | 返利结算 / 撤销（红字单据方式；事件带 `kind`、`partnerId`） | fin 生成 / 删除红字应收单（销售返利）或红字应付单（采购返利） |
| `WorkOrderClosedEvent` | mes | 生产工单关闭 | mes 撤销未完成的补料申请 |
| `WorkOrderCompletedEvent` | mes | 生产工单完工（完工入库满数量，或已有完工入库且 完工 + 报废 达到工单数量而自动完工；与完工同一事务同步发布） | mes 撤销审批中、待发料的补料申请（审批中的同时撤销流程） |
| `MaintenanceFinishedEvent` | mes | 设备维修保养完成 | fin 生成费用凭证 |
| `SupplierClaimConfirmedEvent` / `SupplierClaimCancelledEvent` | mes | 供应商质量索赔确认 / 撤销 | fin 冲减应付 |
| `VoucherDeletedEvent` | fin | 删除凭证 | hr 工资表、培训，fin 资产、费用，pm 项目月结解除与凭证的关联 |
| `EmployeeLeftEvent` | framework/org | 人事异动（离职）生效 | system 停用账号；crm、pm 按交接人移交数据；workflow 移交待办；hr 处理劳动合同 |
| `EmployeeDeptChangedEvent` | framework/org | 员工调岗 | system 同步登录账号的部门 |
| `FlowFinishedEvent` | framework/workflow | 审批流程结束 | 各业务模块回写单据状态 |
| `FlowTaskAssignedEvent` | framework/workflow | 审批任务分配 | workflow 发送待办消息 |
| `OperLogEvent` / `LoginLogEvent` | framework/log | 操作 / 登录 | monitor 异步写入日志表 |

事件只在本模块内或下游使用时定义在本模块中（如 scm 的事件只有依赖 scm 的模块能监听）；需要被上游或平行模块监听的事件放在 framework 中（如 `EmployeeLeftEvent`：system、workflow 不依赖 hr）。

## 主要联动链路

下面按业务分几张图说明单据之间的自动联动：实线是保存 / 审核时自动生成，虚线是另一种录入方式，「确认事件」指出入库单确认后发布的 `TradeDocConfirmedEvent`（各模块监听后生成应收应付、登记价格记忆等）。

### 采购与销售

```mermaid
flowchart LR
  subgraph 采购
    direction LR
    PD(["直接开单<br/>生成并审核隐式订单"]) -.-> PI
    PO[采购订单] -- 审核 --> PI[采购入库 / 退货]
    PI --> WI["仓库入库 / 出库单<br/>保存即确认<br/>更新库存、批次、序列号"]
    PI -- 确认事件 --> PM1[价格记忆]
    PI -- 确认事件 --> AP[应付单] --> PAY[付款核销] --> V1[凭证]
    IN1["进项发票"] -- 勾稽 --> AP
  end
  subgraph 销售
    direction LR
    SDD([直接开单]) -.-> SD
    SO[销售订单] -- 审核 --> SD[销售出库 / 退货]
    SD --> WO[仓库出库 / 入库单] --> SH[物流发运]
    SD -- 确认事件 --> PM2[价格记忆]
    SD -- 确认事件 --> AR[应收单] --> REC[收款核销] --> V2[凭证]
    IN2["销项发票"] -- 勾稽 --> AR
  end
```

发票可以手工登记，也可以导入数电票 XML 或发票清单，勾稽后计入应收 / 应付单的已开票金额。

### 生产与库存

```mermaid
flowchart LR
  SO[销售订单] --> PP[生产计划] --> MRP[MRP 运算]
  MRP --> WO[生产工单] --> WOD["领料 / 退料 / 补料 / 完工入库"] --> WD[仓库单据]
  MRP --> PO["采购订单<br/>按默认供应商合并"]
  AS[组装拆卸单] -- 确认 --> ASD["仓库出库单（子件 / 成套件）<br/>+ 入库单（成套件 / 子件）"]
  OS[期初库存导入] --> OI[期初入库单] --> OQ[存货期初数量]
  OP[期初往来导入] --> OB[手工应收 / 应付单]
```

### 成本与薪酬

```mermaid
flowchart LR
  subgraph 成本核算
    direction LR
    FL[仓库流水] --> CC["成本核算<br/>按物料的计价方法"]
    PA[采购金额] --> CC
    WC[工单料工费] --> CC
    CC --> CV[成本结转凭证]
  end
  subgraph 销售提成与工资
    direction LR
    SD[销售出库 / 退货] --> CM["销售提成<br/>fin 模块"]
    CU[当期成本] --> CM
    RV[收款核销] --> CM
    CM -- 确认 --> PR[工资表]
    HR["考勤、请假<br/>绩效、报工计件"] --> PR
    PR --> PV["计提凭证<br/>发放凭证"]
  end
```

### 客户与项目

```mermaid
flowchart LR
  L[线索] --> C[客户]
  L --> OP[商机]
  OP -- 赢单 --> SO[销售订单]
  PT[项目工时] --> PC[项目成本]
  PM[项目领料] --> PC
  EX[费用] --> PC
  PB[项目开票] --> AR[应收单]
```

#### 客户档案只有一份

issue #158：客户的基本信息——编码、名称、等级、联系人、联系电话、地址、地区、纳税人识别号、网站——只保存在客户主数据 `scm_customer`（「供应链 → 往来单位 → 客户」）；`crm_customer` 只保存 CRM 的经营信息：负责人（为空即在公海）、负责人部门、行业、来源、客户阶段、最近 / 下次跟进时间、领取时间。CRM 的列表、详情、公海、查询条件（含地区）、导出、小程序都 JOIN 主数据读取。

- **写入**：CRM 的客户表单分「基本信息（客户资料）」和「经营信息」两部分。新增时经 `ScmCustomerService.create` 写入主数据（crm 依赖 scm，方向允许），修改时基本信息写回主数据（`ScmCustomerService.update`，变更记录在客户资料的修改历史中，留空即清空），权限沿用 CRM 的规则（负责人本人或 `crm:customer:edit`），不要求往来单位的编辑权限——销售是收集这些信息的人，而且数据只有一份、不会再分叉。信用额度、账期、价格等级、渠道、负责销售等交易条件只在往来单位中维护（`scm:customer:edit`），CRM 表单不提供。往来单位的负责销售（`scm_customer.owner_id`，经销商门户订单的制单人、销售订单默认业务员）与 CRM 负责人（公海、数据权限）用途不同，分别维护。
- **联系人**：`crm_contact` 是客户的联系人名录（职务、邮箱、微信、生日，商机和工单引用），其中的首要联系人即客户资料的联系人、联系电话。往来单位 / CRM 表单 / 导入修改客户资料的联系人时发布 `scm/event/CustomerContactChangedEvent`（与保存同一事务），`CrmCustomerService.onCustomerContactChanged` 把同名联系人设为首要并更新电话（没有同名的新建，原首要保留为普通联系人；清空时只取消首要标记）；在 CRM 中设为首要、修改首要联系人、删除首要联系人（最早的其他联系人接替，没有时清空）时调用 `ScmCustomerService.syncPrimaryContact` 写回主数据（不再发布事件，避免循环）；首要联系人不能直接取消，把其他联系人设为首要即可更换。
- **线索转化**：转化时新建客户，公司名称、联系人、电话、地区写入客户资料，联系人成为首要联系人并带上线索的职务、邮箱；地区字典值已停用的不带入，避免转化失败。
- **部分字段更新**：客户资料中按原值保存的字段（`level`、`contact`、`phone`、`address`、`taxNo`、`website`、`remark`、`region`、`ownerId`）为 `FieldStrategy.ALWAYS`，不能用只填了部分字段的实体 `updateById`（启用 / 停用改为只更新状态，不再清空区域和负责销售）。
- **多维分析**：销售数据集增加「客户地区」维度（客户主数据的区域，字典 `scm_region`）。
- 升级脚本 `20261215_customer_master.sql` 把 CRM 的地区、网站合并回主数据后删除这两列，并对齐首要联系人，见 [升级与数据备份](../deploy/upgrade#数据库变更)。

### 数据分析

```mermaid
flowchart LR
  ALL[全部业务表] -- ETL --> DW["数据仓库<br/>bi_fact_*"] --> OLAP["多维分析 / 报表 / 仪表盘"]
  JS["出入库单、库存<br/>成本、收付款"] -- 实时查询 --> JXC["进销存报表<br/>只读，不经数据仓库"]
  SS["报工、设备、出入库<br/>发货、订单、收款、检验"] -- 实时查询 --> SCR["数据大屏<br/>只读，不经数据仓库"]
```

联动的约定：

- 由业务单据生成的仓库单据**保存即确认**，`wms_stock_doc.source_no` 记录来源单号；库存不足、序列号不在库等错误会让整张业务单据回滚。
- 仓库的手工入库只能选「其他入库 / 寄售入库」，手工出库只能选「其他出库 / 报废出库」（`StockInType.MANUAL`、`StockOutType.MANUAL`，判断用 `StockDocType.isManual()`，校验在 `StockDocRules.checkManualType`）；采购、销售、生产、项目、委外等类型只由对应的业务单据生成，否则会绕过应收应付和成本归集。出入库单的类型下拉列出字典中的全部类型，业务单据生成的类型不可选并提示由哪种单据生成（前端 `components/wms/wms.js` 的 `AUTO_TYPE_SOURCES`，新增由业务单据生成的类型时同步登记）。出入库类型 `biz_type` 是系统字典，成本核算按它区分，不能由租户扩充。
- 收发类别（`wms_stock_doc.io_category`，可不填）：其他入库选「入库类别」（业务字典 `wms_in_category`），其他出库、报废出库选「出库类别」（`wms_out_category`），由 `StockDocType.ioCategoryDict()` 决定，保存时 `DictLookup.check` 按当前租户的字典校验；月末成本凭证按类别取对方科目（见下文「自动凭证的科目」）。
- 采购入库 / 退货、销售出库 / 退货、工单领料 / 退料 / 完工入库都是保存即确认，不能修改删除，错误通过退货、退料冲回（没有反审核）。采购入库 / 退货、销售出库 / 退货可以由业务参数「进销存单据先存草稿」改为先存草稿、审核后才出入库，见下文[草稿与审核](#草稿与审核)。
- 多规格物料的款式（`is_template = 1`）只用于生成 SKU 和按规格矩阵录入订单，`StockService.apply` 拒绝款式的库存变动，所有出入库都落在具体的 SKU 上。

- 组装拆卸单在仓库模块内完成：确认时在同一事务中生成并确认出入库单（出入库类型 `ASSEMBLY`，来源单号为组装拆卸单号），成本核算按子件成本结转成套件。
- 销售提成的代码在 fin（统计销售出库、成本、收款核销），工资表由 hr 直接调用 `FinCommissionService.confirmedAmounts(期间)` 取已确认的提成（hr 依赖 fin，属于「下游调用上游」）。

## 工资月份与考勤变动

`HrPayrollLock` 先占用 `hr_payroll_month` 中相应账套的月份记录，再锁工资表。跨月业务按月份先后取得锁。生成草稿后打卡、补卡、节假日调整、已生效的请假或加班变化会标记 `attendance_changed`。移动节假日时同时检查原日期和新日期的月份，并重算相关考勤。确认及流程审批通过时复核标记，已变化则驳回本次操作，要求重算。

- 重新计算按员工保留其他奖金、其他扣款与备注。单行调整在月份和工资表之后，用工资表 ID 与明细 ID 锁定原行。重算替换的旧行不能继续更新。
- 工资表审批中、已确认或已发放时不能批准假勤或撤销已生效的申请。拒绝和撤回未生效的申请仍须释放额度。流程回调和普通审批共用月份校验，撤回流程按流程锁、月份锁的顺序执行。
- 只允许已确认或已发放的工资表补生成计提凭证。按业务来源核对有效的计提凭证，已有发放凭证不代表已计提。旧草稿见[升级说明](../deploy/upgrade#业务一致性升级)。

## 服务工单与下游单据

`CrmTicketService` 在收费、领料、编辑和删除时锁定工单并复查状态。收费前检查来源应收，避免多次请求重复收费。已收费或领用备件的工单进入处理中，关联客户、产品和序列号不可替换，不能删除。联调时分别核对工单、来源应收和服务领用出库记录。

## 出入库单：直接开单、草稿、明细仓库与价格记忆

采购入库 / 退货、销售出库 / 退货（`scm_trade_doc`，`ScmTradeDocService.create`）有两种录入方式，最终都走同一条「按订单出入库」的链路（`ScmTradeDocService.post`，保存即审核和[草稿审核](#草稿与审核)共用）。单据按订单明细录入，可拆成多个库位、批次；回写订单明细的已完成 / 已退货数量用条件更新，不会超收超发；单价取订单。保存即审核：出入库、生成应收应付，并记录审核人 `post_by` / 审核时间 `post_time`；审核后不能修改、删除，错误的单据通过退货冲回（没有反审核）：

```mermaid
flowchart TD
  REQ["TradeDocRequest<br/>orderId 为空 = 直接开单"] --> CD[ScmTradeDocService.createDirect]
  CD --> OD["ScmOrderService.createDirect<br/>生成隐式订单并直接审核"]
  OD --> C["ScmTradeDocService.create<br/>(kind, req, order)"]
  REF([引用订单]) --> C
  C --> A1["回写订单明细的<br/>已完成 / 已退货数量"]
  C --> A2["WmsStockDocService.createConfirmed<br/>生成并确认仓库出入库单"]
  C --> A3[重新计算订单状态]
  C --> EV[发布 TradeDocConfirmedEvent]
  EV --> F1[fin 应收应付]
  EV --> F2[mes 委外]
  EV --> F3[scm 价格记忆]
  C --> FE["发布 TradeFreightEvent<br/>销售出库 / 退货、采购退货有运费时"] --> F4[fin 运费单据]
```

### 直接开单与隐式订单

业务参数 `scm.directDoc.enabled`（`ScmBizRules.DIRECT_DOC`，默认开启）打开时，`TradeDocRequest.orderId` 可以为空（`req.direct()`）。此时请求填写往来单位 `partnerId`、销售出库的业务员 `salesmanId`（可空），明细 `TradeDocItemRequest` 填写 `materialId`、`price`（含税单价）、`taxRate`，不填 `orderItemId`。

`ScmTradeDocService.createDirect` 的处理：

1. 参数关闭时抛 `scm.error.directDocDisabled`；没有往来单位、某行没有物料或单价时报错；直接开单的退货不支持补发 / 补收（`replenish`）。
2. 每行明细转为一行 `OrderItemRequest`，调用 `ScmOrderService.createDirect(kind, req, salesmanId, returns)`。该方法声明为 `@Transactional(propagation = Propagation.MANDATORY)`，只能在出入库单的事务中调用：
   - 与手工订单共用 `insertDraft`：套用采购合同价、校验限价（`checkPriceLimit`）；销售出库应用折扣、满减促销（`applied.withoutGifts()` 去掉买赠的赠品行，赠品不会随单出库），按业务参数校验信用额度（`creditChecker.checkOnApprove`）；业务员为空时取客户负责人，没有时为制单人；
   - `approveDirect` 直接审核，不走审批流程；
   - 退货（`returns = true`）时 `ScmOrderItemMapper.markAllDone` 把隐式订单的明细视为已全部出入库，只用于回写退货数量。
3. 按插入顺序把隐式订单明细与请求明细一一对应，填上 `orderItemId`（销售出库保留各行的 `warehouseId`），再调用引用订单时的 `create(kind, req, order)`。

因此信用额度、限价、促销、超发比例、序列号批次、应收应付、成本、提成、追溯、BI 都与引用订单完全相同，不需要为直接开单另写一套联动。隐式订单出现在订单列表中（标记「直接开单」），但随出入库单生成、已全部完成，**不能反审核、关闭、变更、预留、发货通知**：这些入口都先调用 `ScmOrderService.checkNotDirect(order)`（抛 `scm.error.directOrderReadOnly`），错误通过退货冲回。新增针对订单的操作时，同样要先调用 `checkNotDirect`。

客户寄售结算（`ScmConsignService`，来源 `CONSIGN`）也是「先生成已审核订单、再按订单出库」的做法，直接开单与它一致。

退货有两种方式：前端选择原出入库单时带出其订单（请求中 `orderId` 不为空，按原订单回写退货数量）；不选原单时为直接开单，生成的隐式订单只用于回写退货数量，库存按退货入库 / 出库，应收应付按退货金额冲减。

### 草稿与审核

业务参数「进销存单据先存草稿」（`scm.tradeDoc.draft`，`ScmBizRules.TRADE_DRAFT`，默认关闭，前端可读，issue #68）开启后，采购入库、采购退货、销售出库、销售退货（含直接开单）的表单底部为「保存草稿」「审核」。做法参照收付款草稿（`fin.settlement.draft`，见 [应收应付核销开发](../guide/settlement#草稿与确认)）。

```mermaid
flowchart LR
  F["表单「保存草稿」"] -- "POST /scm/{kind}/drafts" --> D[("scm_trade_draft<br/>scm_trade_draft_item")]
  D -- "POST /scm/{kind}/drafts/{id}/post" --> P["ScmTradeDraftService.post<br/>条件删除草稿 → 还原 TradeDocRequest"]
  P --> T["ScmTradeDocService.post<br/>（与保存即审核相同）"]
  S["表单「审核」<br/>POST /scm/{kind}"] --> T
  T --> DOC[("scm_trade_doc<br/>post_by / post_time")]
```

**草稿单独建表，不在 `scm_trade_doc` 上加状态**。`scm_trade_doc` 被约 40 处查询直接读取（库存成本、订单执行、应收应付、提成、商务智能、进销存报表、追溯、客户关系、项目成本等），这些查询都默认它是已生效的单据；如果把草稿放进去，每处跨模块查询都要加状态过滤，漏掉一处就会让草稿影响报表或成本，以后新写的查询也要记得加。草稿单独存放在 `scm_trade_draft` / `scm_trade_draft_item`（`ScmTradeDraftService`，接口 `/scm/{kind}/drafts`，`ScmTradeDraftController`）后，在结构上就不会出现在任何业务数据里，可修改、删除：

- 明细按列保存（不存 JSON），详情一次 JOIN 带出物料、库位信息，表单直接回显；`source_doc_id` 记录退货引用的原出入库单（只用于回显），订单优惠、运费、业务员、整单优惠、补发标识都保存在草稿表头；
- 登记到 `ScmRefMapper`，被草稿引用的物料、仓库、往来单位、承运商、用户、部门不能删除（提示「出入库草稿」）；
- 保存时就占用单据号（`DocNoService.next`，与订单、仓库单据的草稿一致），审核后出入库单沿用这个单号；
- 草稿保留运费结算方式和付款账户，审核时校验要求的必填项。直接开单按录入单价估算。引用订单的草稿调用统一[报价接口](../guide/order-discount#预览、保存与提交)，保存行报价和优惠，正式过账重新计算。
- 草稿按制单人部门 + 制单人做数据权限（`DataScopes.require`），种类不符视为不存在（`scm.error.tradeDraftNotFound`）。

**审核复用原有出入库流程**：`POST /scm/{kind}/drafts/{id}/post`（权限 `scm:{kind}:post`；带请求体时先按其修改草稿，需同时有新增权限）调用 `ScmTradeDraftService.post`，在一个事务中：

1. 先按数据权限查询，再用 `selectForUpdate` 锁定草稿并检查 `revision`。带请求体的审核先保存更改，然后读取明细并条件删除草稿。并发审核只有一次能成功。
2. 把草稿还原为 `TradeDocRequest`，调用与保存即审核相同的 `ScmTradeDocService.post(kind, req, origin)`。库存、信用额度、限价、促销、可入库数量、订单优惠都按审核当时的数据校验，任一项失败整体回滚，草稿保持不变。所以库存、应收应付、成本、凭证的规则只有一套；
3. `Origin(docNo, createBy, deptId)` 让出入库单沿用草稿的单据号、制单人、制单部门（数据权限不变），审核人 `post_by` 为当前用户、`post_time` 为审核时间（详情显示「审核」行；升级前的单据回填为制单人、创建时间）。直接开单的销售出库没有指定业务员时取客户负责人，没有负责人时取草稿制单人，不取审核人。

**客户端版本约定**

- `PUT /scm/{kind}/drafts/{id}` 在正文传详情中的 `revision`。带正文审核时可在正文或查询参数中传版本，若双方都传则必须一致。兼容旧客户端，覆盖式请求缺版本按初始版本 0 处理。
- 列表不带正文审核使用 `POST /scm/{kind}/drafts/{id}/post?revision=…`。不传版本时服务端仍对比加锁前后读取的版本。列表审核校验已保存报价，带正文审核按提交内容复核。旧客户端提交原草稿但缺少 `quotedAmount` 时，先锁订单并按原明细复核已存报价。
- `tradeDraftChanged` 提示重新加载草稿。`tradeDraftAmountChanged` 或 `tradeLineAmountChanged` 要求重新确认报价。不得用自动重试覆盖用户尚未核对的修改。

**权限**：`scm:{purchaseIn,purchaseReturn,salesOut,salesReturn}:post`（菜单 1411 / 1421 / 1441 / 1451），内置角色中采购员（采购两种）、仓库管理员、会计有。保存、修改、删除草稿用新增权限；开启草稿后直接「保存并审核」（`POST /scm/{kind}`，`ScmTradeDocController` 中判断）也需要审核权限，否则抛 `scm.error.noPermissionPostTrade`；只有审核权限的人可以审核草稿但不能改内容。关闭时保存即审核、只需新增权限（与原来一致），不能新建草稿（`scm.error.tradeDraftDisabled`），已有草稿仍可修改、审核、删除。

**审核后不能修改**：沿用现有做法，错误的单据通过退货冲回，不加反审核。反审核要回退库存、批次序列号、订单数量、应收应付、成本和凭证，风险大；而草稿已经解决了「先存、确认后再生效」的需求。

**其他入口**：

- 列表页（`TradeDocPage.vue`）在参数开启或有草稿时显示「已审核」「草稿（N）」页签（`?tab=draft` 直接打开），草稿列表 `TradeDraftTable.vue` 的操作为编辑、审核、删除；表单 `TradeDocForm.vue` 用 `FormDrawer` 的 `actions` 插槽放两个按钮，`useFormDrawer` 的 `successMessage` 传函数按保存方式提示；
- 首页待办（`ScmTodoProvider`）对有审核权限的用户显示各类待审核的草稿数量，链接到草稿页签；
- 移动作业的扫码收货在开启草稿且没有审核权限时调用草稿接口保存为草稿；小程序的扫码收货、快速开单、快速入库在开启草稿时可「存草稿」，有审核权限的还可「保存并审核」，草稿可在小程序「单据草稿」中审核记账（见[微信小程序开发 - 手机开单](../guide/miniapp#手机开单的保存、草稿与打印)）；
- 发货通知拣货出库、ASN 收货、寄售结算等由其他业务生成的出入库单各自已有确认步骤，仍直接审核（直接调用 `ScmTradeDocService.create`，不经过草稿，也不检查审核权限）。

### 销售出库的明细仓库

业务参数 `scm.salesOut.lineWarehouse`（`ScmBizRules.SALES_OUT_LINE_WAREHOUSE`，默认开启）打开时，销售出库的每行可以另选仓库。**一张出入库单仍然只生成一张仓库单据**，仓库落在明细上：

- `scm_trade_doc_item.warehouse_id`、`wms_stock_doc_item.warehouse_id` 只在与表头仓库不同时保存，为空表示取表头仓库（`ScmTradeDocService` 中设置，`WmsStockDocService.toItems` 再次规范化；调拨单忽略明细仓库）；
- 仓库模块按「明细仓库，为空取表头仓库」处理：库存变动 `StockDocRules.toChanges` 用 `item.warehouseOr(doc.getWarehouseId())`，`StockDocValidator` 对明细仓库同样校验启用状态和寄售仓类型，库位必须属于本行的仓库；冲销（`StockDocReverser`）复制明细仓库；
- 库存预留按本行仓库核销（`reservationService.consume(orderItemId, 本行仓库, qty)`）；
- SQL 中一律写 `COALESCE(i.warehouse_id, d.warehouse_id)`：仓库单据明细、按仓库筛选单据（明细仓库匹配也算）、BI 的事实表、进销存报表都是这样；
- 采购入库、采购退货、销售退货只有表头仓库（参数只对销售出库生效，其他种类传入的 `warehouseId` 被忽略）。

新增按仓库统计出入库的查询时，记得用 `COALESCE(明细仓库, 表头仓库)`，否则从其他仓库出库的行会被算到表头仓库。

### 价格记忆

`ScmPriceMemoryService` 监听 `TradeDocConfirmedEvent`（`@EventListener`，与出入库**同一事务**），只处理销售出库、采购入库：读取单据明细，按 往来单位 × 物料 登记最新价（同一物料多行取最后一行）、最低价、最高价及各自日期，写入 `scm_price_memory`（种类 `SALES` / `PURCHASE`）。

- 退货不登记，单价为 0 的行（赠品）不登记；
- 价格为出入库明细的优惠前单价 `COALESCE(gross_price, price)`（含税、本位币）：整单优惠只在合计处扣减，不改变价格体系，见[整单优惠 - 显示口径](../guide/order-discount#显示口径-不改变价格体系)；促销、返利抵扣直接改变单价，按改变后的记；
- 按物料 ID 顺序逐个执行 `ScmPriceMemoryMapper.upsert`（`INSERT ... ON DUPLICATE KEY UPDATE`，唯一键 `kind + partner_id + material_id + tenant_id`），并发确认不会丢失更新，固定的加锁顺序避免死锁；单据日期不早于原最新日期时才更新最新价。

价格记忆是开单默认价的来源之一（销售的「最近售价」、采购的「最近进价」），也是价格参考中「客户对比」「供商对比」的数据，见 [开单取价与价格参考](../guide/pricing)。

### 已审核单据的修改与删除

issue #160。

- **订单**：反审核改为独立的按钮权限 `scm:{purchase,sales}:unapprove`（原来与审核共用 `:approve`，升级脚本授权给有审核权限的角色），只能反审核已审核且还没有出入库的订单，回到草稿后可修改、删除；已有出入库的订单通过**订单变更**（`:change`，可走 `scm_order_change` 审批）修改数量、单价、交期、整单优惠；删除（`:remove`）只能删除草稿。
- **出入库单**：审核后不能修改、删除（库存、应收应付、成本都已生效），错误通过退货冲回；草稿删除改为独立的按钮权限 `scm:{purchaseIn,purchaseReturn,salesOut,salesReturn}:remove`（原来与新增共用 `:add`，升级脚本授权给有新增权限的角色），修改草稿仍随新增权限、审核随 `:post`。

权限清单相应调整：订单 `scm:{purchase,sales}:list`、`:add`、`:edit`、`:remove`、`:approve`（审核 / 撤回）、`:unapprove`（反审核）、`:close`；销售价格管控 `scm:sales:price`（修改销售单价）、`scm:sales:discount`（修改销售折扣）、`scm:sales:belowMinPrice`（允许低于最低售价）、`scm:sales:belowCost`（允许低于成本价）；入库出库 `scm:{purchaseIn,purchaseReturn,salesOut,salesReturn}:list`、`:add`、`:post`（草稿审核）、`:remove`（草稿删除）。

### 不支持负库存出库

issue #160 评估后**不支持**：库存扣减是条件更新（`qty - 冻结数 >= 扣减数`，并发下不会超卖），移动加权平均在数量不大于 0 时把金额清零（负库存后再入库会抬高均价），批次 / 序列号要求出库前在库，可用量、预留、盘点、库龄（先进先出）、收发存和月末成本核算都以库存不为负为前提，逐处改造的风险超过收益。需要先发货后补单的场景用：订单的可承诺量（ATP）和库存预留、发货通知、补货建议，或先做其他入库（暂估）再出库。

### 库存属性与销售制证

以下功能已包含在 v1.4.1。已有环境请先阅读[数据库升级说明](../deploy/upgrade#项目税率和库存属性升级)。

- [项目税率](../../manual/pm/project#项目税率从哪里来)由 `PmProjectService` 按手工值、关联订单的发票类型税率、租户默认税率的顺序确定。显式的 0% 有效。编辑时未传金额或税率会保留项目原值。
- [服务收费](../../manual/crm/ticket#服务收费)调用 `POST /crm/ticket/{id}/charge`。省略 `taxRate` 或传 `null` 时读取当前账套的 `scm.defaultTaxRate`。显式传入的值优先，包括 0。税率以百分数表示，1 表示 1%。
- [非库存型销售](../../manual/scm/sales-out#非库存型服务销售)沿用 `isVirtual` 标识，`1` 表示非库存型，`0` 表示库存型。`productType` 仅做业务分类。销售金额和应收包含全部明细，只有库存型明细参与预留与仓库单据。纯服务销售的 `wmsDocId` 为空。
- [应收应付制证](../../manual/fin/ar-ap#生成凭证)可先请求 `GET /fin/bill/{kind}/voucher/preview/{ids}`，其中 `kind` 为 `ar` 或 `ap`，多个单据 ID 用英文逗号隔开。预览与制证共用权限、科目选择和分录合并规则。每张单据返回 `billId`、`billNo` 和 `entries`。确认时服务端重新计算并写入凭证。

## 运费

运费可以在发运单和四种出入库单上登记，承担方用系统字典 `scm_freight_bearer`（`scm/model/FreightBearer`：`COMPANY` 本公司承担、`CUSTOMER` 客户承担（代垫）、`SUPPLIER` 供应商代垫；退货单中往来单位一方的取值按单据种类表示代垫方向，界面按单据种类显示名称，没有新增取值）。所有运费都不是销售收入、只记一次：

发运单补录正数运费时，`ScmShipmentService.prepareFreight` 校验结算方式。现付要有付款账户，月结要有运费结算供应商。发货首次产生费用时发布 `ShipmentShippedEvent`，由财务模块关联支出单或承运商应付单。客户承担时另生成代垫运费应收，计入代垫科目，不增加销售收入。

已生成任一单据后不能再修改运费、承担方和承运商（前端 `billed`，后端比较旧值）。

**运费只记一次**（issue #72）：销售出库单已登记运费时，发运单带出出库单的运费、承担方和承运商（`ScmShipment.freightOnDoc`，只读，新建、修改时忽略请求中的运费字段，`checkFreight` 不再校验），发货时不发布运费事件（出库单审核时已生成运费单据），前端表单和详情提示「运费已在销售出库单 … 登记」；出库单没有运费时在发运单上填写，首次发货生成运费单据（与原来一致）。

### 拣货出库与发运结算

以下字段和行为适用于 [#199](https://github.com/MakeSomeFakeNews/lemon-erp/issues/199) 对应的发运流程。升级前先查看[数据库变更](../deploy/upgrade#拣货出库运费升级)。

销售订单的 `freightSettle` 仅记录结算偏好。销售出库优先使用本次提交的方式，未传时读取订单设置。有运费但两处均未指定时，出库按 `CASH` 处理。销售出库草稿保留该选择。出库未登记金额时，已有结算偏好会保留到后续发运。

`POST /scm/delivery/{id}/ship` 沿用可选的 `bizDate` 查询参数，旧调用仍可省略请求体。服务端从发货通知及已确认的拣货记录取订单、仓库与出库明细。请求体只填本批次的运费字段。

| 字段 | 用法 |
| --- | --- |
| `freight` | 非负金额，最多两位小数。留空或零时不生成运费单据 |
| `freightBearer` | `COMPANY` 本公司承担（默认），`CUSTOMER` 本公司替客户垫付 |
| `freightSettle` | `CASH` 现付或 `MONTHLY` 月结 |
| `freightAccountId` | 现付时必填，取资金账户对应的入账科目 ID |
| `carrierSupplierId` | 月结时必填，现付时可选 |

出库已记费时，发运单只读带出，发货时不再结算。若在发运单上补录，首次发货时由 `ShipmentShippedEvent` 传递 `settle` 和 `accountId`。

- 现付由 `FinFreightService.onShipmentCashFreight` 生成待确认支出单，回写 `scm_shipment.freight_io_id`。即使传了承运商，也不生成应付。
- 月结由 `FinBillService.onShipmentShipped` 生成承运商应付。新建发运单未继承结算方式且有正数运费时，前端默认现付。选供应商不会切换结算方式，接口不能靠供应商字段推断月结。历史发运单已有承运商应付单而结算方式为空时按月结回显。
- 客户承担时另生成代垫运费应收。上述写入与发货处于同一事务，任一失败即回滚。重复提交和异常后继续运输都不会重复记费。

### 出入库单运费

**采购入库（采购运费）**：`TradeDocRequest.freight / freightBearer / carrierSupplierId`，`ScmTradeDocService.normalizeFreight` 规范承担方（只能是 `SUPPLIER`（默认）或 `COMPANY`，否则 `freightBearerInvalid`），审核时 `checkFreight` 校验 `COMPANY` 必须选承运商（`freightSelectCarrier`，前端下拉只列出物流公司，后端不限制承运商的类型，见下文[承运商](#承运商)）。两种承担方都只生成一张采购运费应付单，不另生成费用支出单，运费只计一次。

**入账方式**（`scm_trade_doc.freight_cost`，`scm/model/PurchaseFreightCost`，入库时确定并记在单据上，之后修改参数不影响已有单据）：供应商代垫的始终为 `INVENTORY`（随货款付给供应商，本质上是采购价格的一部分）；本公司承担的按业务参数「本公司承担的采购运费计入」（`scm.purchaseFreight.cost`，前端可读，见 [业务参数](../guide/biz-rule)）：

- `INVENTORY` 存货成本（默认，企业会计准则的一般做法）：运费由 `ScmFreights.allocate(freight, 各行不含税金额, 各行数量)` 按金额比例分摊到 `scm_trade_doc_item.freight_share`（尾差放在金额最大的一行，金额合计为 0 时按数量），计入实时库存成本和月末成本核算的采购金额；
- `EXPENSE` 当期费用（商品流通企业进货费用金额较小时的简化做法）：不分摊（`freight_share` 为 0，存货成本不含运费），应付单记录费用科目 `AccountRole.PURCHASE_FREIGHT`「采购运费（本公司承担、计入当期费用时）」（默认销售费用 6601，与销售运费分开设置）。

单据记录 `freight`、`freight_bearer`、`freight_cost`、`carrier_supplier_id`，并发布 `PurchaseFreightEvent`（同一事务）：

- `ScmStockCosts`：采购入库的实时成本单价 = (行不含税金额 + `freight_share`) / 数量（小规模纳税人审核的单据 `tax_in_cost` 按行价税合计 + `freight_share`，见 [企业信息与税务开发](../guide/company#纳税人类型)）；采购退货仍按退货单价冲减（运费不退）；
- 月末成本核算：`FinCostSourceMapper` 的出入库汇总 `net` 加上 `freight_share`（其他种类为 0），计入采购金额；
- `FinBillService.onPurchaseFreight` 生成运费应付单（来源 `BillSource.PURCHASE_FREIGHT`，字典 `fin_bill_source`「采购运费」），应付对象为供应商（代垫）或承运商（本公司承担），回写 `ScmTradeDocService.bindFreightBill`（`freight_bill_id`）；凭证：计入存货成本时 借 存货（`FinBillMapper.selectFreightByCategory` 按物料分类汇总 `freight_share`，最后一个分类取差额）/ 贷 应付账款，计入当期费用时 借 `PURCHASE_FREIGHT` 科目（带部门）/ 贷 应付账款-承运商。

前端 `TradeFreight.vue`（`TradeDocForm.vue` 中使用，四种出入库单共用）按「运费付给」和参数显示实际入账方式的提示（供应商代垫 / 本公司承担计入存货成本 / 本公司承担计入当期费用），`TradeDocDetail.vue` 显示「计入存货成本 / 计入当期费用」。

**销售出库、销售退货、采购退货的运费**（issue #72、#73）：`TradeDocRequest` 另有 `freightSettle`（付给承运商的方式，`scm/model/FreightSettle`，系统字典 `scm_freight_settle`：`CASH` 现付、`MONTHLY` 月结）和 `freightAccountId`（现付的付款账户）。`normalizeFreight` 按单据种类规范（草稿保存、审核共用，只校验取值组合，不合法时 `scm.error.freightBearerNotAllowed`）：

| 单据 | 承担方（第一个为默认） | 付给承运商 |
| --- | --- | --- |
| 销售出库 | `COMPANY` 本公司承担 / `CUSTOMER` 代垫运费（客户承担） | 现付（默认，记录付款账户）/ 月结 |
| 销售退货 | 只有 `CUSTOMER` 客户代垫（本公司承担，客户已付给承运商） | 没有 |
| 采购退货 | 只有 `SUPPLIER` 代垫运费（本公司替供应商垫付） | 现付（默认）/ 月结 |

审核时 `checkFreight` 校验：月结必须选承运商（`freightMonthlySelectCarrier`），现付必须选付款账户（`freightSelectAccount`，是否为现金 / 银行科目由财务生成费用支出单时 `requireCashAccount` 校验），现付时承运商可空。单据记录 `freight`、`freight_bearer`、`freight_settle`、`freight_account_id`、`carrier_supplier_id`，并发布 `TradeFreightEvent(docId, kind, docNo, partnerId, bizDate, freight, bearer, settle, carrierId, accountId, deptId)`，`FinFreightService.onTradeFreight` 在同一事务中生成单据（任一失败整单回滚，例如现付时业务日期所在期间已结账，`FinBizPeriodGuard.checkOpen` 抛异常，出入库单审核失败）：

| 单据 | 往来单位的单据 | 付给承运商：现付 / 月结 |
| --- | --- | --- |
| 销售出库 本公司承担 | 无 | 费用支出单「销售运费」借 销售运费 / 贷 付款账户；承运商应付（来源 `SALES_FREIGHT`）借 销售运费 / 贷 应付账款 |
| 销售出库 代垫运费 | 客户的代垫运费应收（来源 `SALES_FREIGHT`，不含税）借 应收账款 / 贷 代垫运费 | 费用支出单「代垫运费」借 代垫运费 / 贷 付款账户；承运商应付 借 代垫运费 / 贷 应付账款 |
| 销售退货 客户代垫 | 红字应收（来源 `SALES_RETURN_FREIGHT`）借 销售运费 / 贷 应收账款 | 无 |
| 采购退货 代垫运费 | 红字应付（来源 `PURCHASE_RETURN_FREIGHT`）借 应付账款 / 贷 代垫运费 | 同销售出库代垫运费（承运商应付的来源为 `PURCHASE_RETURN_FREIGHT`） |

- 科目取 `AccountRole.SALES_FREIGHT`（默认 6601）、`FREIGHT_ADVANCE`（默认 1221 其他应收款），沿用发运单的口径，没有新增科目用途；代垫运费科目由往来单位的单据与付承运商的单据冲平；
- **现付不直接生成凭证**，而是调用 `FinIoService.createGenerated` 生成待确认的费用支出单（记录来源出入库单，类别取内置类别 `IoCategoryCode.SALES_FREIGHT` / `FREIGHT_ADVANCE`），由出纳确认后生成凭证，与其他收支的流程一致：业务人员审核出入库单时不受凭证辅助核算、科目设置的影响，资金流水由出纳把关，见 [其他收支开发](../guide/cash-rebate#业务单据生成的费用支出单)；
- **往来单位的运费单据单独一张**，不并入货款单据：收付款时一起勾选，往来汇总中的欠款即货款 ± 运费；货款单据的凭证按物料分类拆收入 / 存货、计销项 / 进项税，提成、毛利、坏账折算也按货款单据统计，并进去会把不含税的运费混进这些口径。单独一张也与发运单的代垫运费应收一致；
- 生成的单据由 `ScmTradeDocService.bindFreight` 回写到出入库单（`freight_bill_id` 承运商应付、`freight_partner_bill_id` 往来单位单据、`freight_io_id` 费用支出单）。详情（`TradeDocDetail.vue`）显示运费承担（按单据种类取名称）、付给方式、承运商、付款账户，「费用支出单」链接跳转 `/fin/income-expense?id=`；代垫时显示「应收合计 / 应退合计 / 应付冲减合计（货款 + 代垫运费）」，打印增加「运费承担」「含代垫运费合计」字段（`printTemplates.js` 已登记）；
- 运费不分摊到明细（`freight_share` 只用于采购入库），不影响库存成本；本公司承担的销售运费、销售退货客户代垫的运费计入销售费用，毛利分析和进销存「销售报表」从销售金额中扣除本公司运费，见 [进销存报表开发](../guide/jxc-report#坏账与运费)。

**调拨单的调拨费用**（issue #104）：调拨单（wms）表头的调拨费用（配送费）由本公司承担，结算方式同 `scm_freight_settle`（`wms/model/TransferFeeSettle`）。确认时发布 `TransferFeeEvent`，`FinTransferFeeService` 在同一事务中生成：现付为待确认的费用支出单（内置类别 `IoCategoryCode.TRANSFER_FEE`「调拨费用」，来源类型 `TRANSFER_FEE`），月结为承运商应付单（来源 `BillSource.TRANSFER_FEE`，借 `AccountRole.TRANSFER_FEE`「调拨费用」，默认销售费用 6601 / 贷 应付账款），回写 `WmsStockDocService.bindFee`；冲销时生成红字单据。费用计入当期费用、不计入存货成本（内部调拨不增加存货价值，成本不分仓库），见 [实时库存成本 - 调拨费用](../guide/stock-cost#调拨费用)。

### 承运商

供应商资料的「物流公司（承运商）」标识（`scm_supplier.logistics`，可填写营运路线 `routes`）：采购入库本公司承担运费的承运商、销售出库和采购退货付给承运商的承运商、调拨单调拨费用的承运商、发运单的运费结算供应商只列出物流公司（`PartnerSelect` 的 `carrier` 属性 → `GET /scm/supplier/carrier-options`，返回 `{ marked, options }`；还没有标记任何物流公司时回退到全部供应商并在下拉中提示去标记），供应商列表可按类型筛选、名称旁显示「物流公司」标签。物流公司复用供应商档案（编号、名称、联系人、电话、地址、备注都已有），应付、付款、对账、往来汇总与其他供应商相同，后端不限制所选承运商的类型（issue #68）。用标识而不是「供应商 / 协作单位」二选一的类型，是因为有的供应商既供货又帮忙送货，两种用途都能选到它。

## 自动凭证的科目

业务单据生成凭证（应收应付、收付款、预收预付、票据、费用报销、借款、资产折旧、工资、成本结转、期末结转、项目月结等）时，科目不写死编码，一律由「凭证科目设置」决定：

```java
// pm 项目月结：合同履约成本、工资费用（按职位类别）
Long contractCost = accountRules.accountId(AccountRole.CONTRACT_COST);
Long expense = accountRules.accountId(AccountRole.SALARY_EXPENSE, positionCategory);
```

- `fin/model/AccountRole` 枚举列出全部用途（分组：往来、存货与成本、收入与费用、税费、资产、薪酬、期末），每个用途带默认科目编码（`init.sql` 预置的科目）；存货（`INVENTORY`）、主营业务收入（`REVENUE`）、主营业务成本（`COST_OF_SALES`）可按物料分类，工资费用（`SALARY_EXPENSE`）可按职位类别，其他入库 / 其他出库的对方科目（`OTHER_IN_OFFSET` / `OTHER_OUT_OFFSET`）可按收发类别（维度 `IN_CATEGORY` / `OUT_CATEGORY`）分别设置；用途可声明后备用途（`AccountRole.fallback()`），没有任何设置时沿用后备用途的科目（其他出入库对方科目 → 待处理财产损溢 `PENDING_LOSS`）；
- `FinAccountRuleService.accountId(用途[, 维度取值])` 的取值顺序：用途 + 维度取值的设置（物料分类没有单独设置时依次取各级上级分类的设置，`MaterialCategoryTree.lineage`）→ 用途的设置 → 默认科目编码（物料分类同样按最近的上级取预置值；带维度的用途还可以按维度给默认值，如半成品、成品的存货默认为库存商品 1405，包装物（`PACKAGE`）为周转材料 - 包装物 141101，低值易耗品（`LOW_VALUE`）为周转材料 - 低值易耗品 141102，包装材料（`PACKING`）和其他分类为原材料 1403；生产岗位的工资费用为制造费用 5101，销售岗位为销售费用 6601）；预置科目经 `FinAccountService.presetAccount(编码)` 取：先按会计制度换算编码，再由 `presetLeafCode` 在科目表中依次取存在的编码（每级去掉末 2 位），所以升级前已使用周转材料、升级脚本没有拆分明细的租户仍取 1411，与升级前一致；
- 「凭证科目设置」页面（`FinAccountRuleService.list`）按物料分类（字典 `wms_material_category`，即全部启用的分类，含租户新增的下级分类）逐个列出，每个分类都可以单独指定科目；返回的预置科目（`dimDefaults`）已按会计制度换算并经 `presetLeafCode` 取实际存在的编码，下级分类沿用最近一级上级分类的预置科目（`MaterialCategoryTree.lineage`），科目范围用途的预置值只换算不取上级；
- 设置保存在 `fin_account_rule`（按租户），设置的科目必须是启用的末级科目，被设置引用的科目不能删除、不能增加下级；修改只影响之后生成的凭证；
- 其他模块（hr 工资、pm 项目月结等）同样注入 `FinAccountRuleService` 取科目；新增自动凭证的用途时在 `AccountRole` 中登记，「凭证科目设置」页面自动列出；只适用一种纳税人类型的用途声明 `taxpayerType`（`AccountRole.taxpayerType()` / `appliesTo()`：进项税额、销项税额、未交增值税只适用一般纳税人，应交增值税（小规模纳税人）`SMALL_VAT` 只适用小规模纳税人，附加税费、个人所得税两种都适用），`GET /fin/account-rule` 每个用途返回 `taxpayerType`（两种都适用为空）和 `applicable`（是否适用企业信息中当前的纳税人类型），页面据此默认隐藏不适用的用途并标注「仅一般纳税人 / 仅小规模纳税人」，可打开开关查看和设置（issue #156）。这只影响显示：修改纳税人类型只影响之后的业务，单据记录了生成时的口径（`tax_in_cost` / `small_scale`），历史单据重新生成凭证、红冲时仍可能用到另一种类型的科目，所以不适用的用途仍可设置，取科目也不按纳税人类型限制；
- 科目范围用途（`AccountRole.scope()`，即「指定科目」：库存现金 `CASH` 1001、银行存款 `BANK` 1002、其他货币资金 `OTHER_FUNDS` 1012）设置的是一个科目及其全部下级，可以是上级科目，三者须是资产类且不能互相包含（`FinAccountRuleService.checkFundScope`），也可在「会计科目」页面的「指定科目」中设置（同一份设置）：资金账户的入账科目、结算账户校验、现金流量表、资金计划按 `FinAccountService.cashCodes()` / `roleCode(用途)` 识别，资金账户表单的 `AccountSelect` 用 `:roles` 限定可选科目；单据的结算账户选择资金账户（`CashAccountSelect`），出纳日记账、银行对账按资金账户取数，见 [其他收支、调拨与返利开发 - 资金账户](../guide/cash-rebate#资金账户)；Java 代码中不写科目编码，只有报表格式（资产负债表、利润表模板，现金流量表按一级科目归类）按企业会计准则的编码前缀定义；
- **会计制度**（企业信息，issue #146）：`AccountRole` 的默认科目编码、报表取数科目、页面的费用科目前缀一律按企业会计准则书写，小企业会计准则下由 `fin/model/AccountCodes` 换算（所有者权益、成本、损益类一级编码首位减 1，合同负债 2205 → 预收账款 2203），后端用 `FinAccountService.presetCode / presetCodes`，前端 `AccountSelect` 的 `prefix` 经 `GET /fin/account/preset-codes` 换算；小规模纳税人的应收单税额用 `AccountRole.SMALL_VAT`（222108），见 [企业信息与税务开发](../guide/company)。

凭证分录的辅助核算（部门、客户、供应商、项目、存货）在「会计科目」上设置（`fin_account.aux_items`，可多选，下级默认沿用上级），分录上各占一列（`dept_id`、`customer_id`、`supplier_id`、`project_id`、`material_id`），可同时填写。手工凭证使用设置了辅助核算的科目时对应项目必填；业务生成的凭证按单据自动带出客户、供应商等，不受科目设置约束。「账簿查询 → 辅助核算」（`GET /fin/report/aux`）按维度 + 科目统计本期发生额和期末余额，可传 `keyword` 按辅助核算项目的名称或编码模糊匹配（部门没有编码，只按名称；`FinVoucherEntryMapper.xml` 的 `selectAuxBalance`）。

科目余额表（`GET /fin/report/trial-balance`）后端仍返回平铺的科目行（上级汇总下级），前端 `views/fin/book/index.vue` 按科目编码组成树形表格（上级编码为去掉末两位，一级科目 4 位；未显示的中间科目跳过，挂到最近的上级），查询后折叠到一级科目，`expandedKeys` 控制展开，双击行切换，「全部展开」「全部折叠」；底部合计行由后端按一级科目计算，与展开状态无关。

## 存货计价

成本核算按物料上设置的计价方法（`wms/model/CostMethod`）计算出库成本。代码在 `fin/service/cost`：`FinCostService` 只做期间校验、编排和保存，取数 `CostSourceLoader`（查询结果转为强类型的 `CostSource`），计算 `CostCalculator`（纯计算，不依赖 Spring），凭证 `CostVoucherWriter`；填写了收发类别的其他出入库按核算金额拆出，逐笔计价的分类入库包含红字与重估。对方科目按收发类别确定。

| 计价方法 | 说明 |
| --- | --- |
| `WEIGHTED` 月末一次加权平均（默认） | 本期出库按（期初 + 本期入库）的平均单价计价 |
| `MOVING` 移动加权平均 | 按出入库发生顺序逐笔计价（`cost/MovingValuation`），每次入库后重算平均单价 |
| `FIFO` 先进先出 | 按发生顺序逐笔计价（`cost/FifoValuation`），出库先消耗最早的批次；期末结存批次保存在 `fin_cost_layer`，作为下一期的期初批次 |

移动加权与先进先出共用 `Valuation`。通常按数量分摊本期出库总成本，净退回或数量相抵但金额不等时按去向保留实际金额。清仓、退货价差、工单在产品与项目回写的口径见[月末成本、期间控制与项目月结](../guide/cost-closing)。

## 多实现的扩展接口

以下接口由每个业务模块各自实现、由框架或系统模块统一汇总，新模块按需实现即可接入对应的平台功能：

| 接口 | 汇总方 | 作用 | 示例 |
| --- | --- | --- | --- |
| `todo.TodoProvider` | dashboard（首页待办） | 按当前用户权限返回待处理事项，数量为 0 的不显示 | `WmsTodoProvider`（数量在 `WmsTodoMapper.xml` 中一次查询） |
| `job.JobHandler` | system（`SysJobService`） | 定时任务 | `WmsBatchExpiryJob` |
| `record.RecordTypeProvider` | system（附件、变更历史、自定义字段） | 登记可挂附件、记录变更历史、扩展自定义字段的业务类型 | `WmsRecordTypes` |
| `ref.ReferenceChecker` | `ReferenceGuard` | 删除物料、仓库、客户、供应商、用户、部门前检查本模块单据是否引用 | 每个模块一个 `XxxReferenceChecker` + `XxxRefMapper.xml` |
| `ref.PartnerMergeHandler` | scm（`ScmPartnerMergeService`） | 合并客户 / 供应商时预览本模块的影响范围、检查冲突、迁移本模块的表 | 每个模块一个 `XxxPartnerMergeHandler` + `XxxMergeMapper.xml` |
| `tenant.TenantInitializer` | system（新建租户） | 新租户基础数据 | `FinTenantInitializer` |
| `company.AccountingStandardHandler` | system（`SysCompanyService`，保存企业信息时） | 切换会计制度前校验（`checkStandardChange`），校验全部通过后在同一事务中处理（`applyStandardChange`） | `FinAccountTemplateService`（按模板重建科目表） |
| `rule.BizRuleProvider` | system（`SysBizRuleService`，「业务参数」页面） | 登记本模块按租户配置的业务控制规则 | `ScmBizRules`、`FinBizRules` |
| `DocNoteTargetProvider`（scm） | scm（`ScmDocNoteService`） | 登记可以追加单据备注、待处理事项的单据类型（查看权限、数据权限、单据信息），依赖供应链的模块需要时实现 | `ScmDocNoteTargets` |
| `DocNoCatalog`（Bean） | 编码规则页面 | 声明本模块的单据编号类型 | `ScmDocNos` |
| `FlowBusiness`（Bean） | workflow | 声明本模块接入审批的流程及流程变量 | `ScmFlowBusinesses` |

### 单据备注与待处理事项

issue #160。销售报价、销售订单、发货通知、销售出库、销售退货、采购订单、采购入库、采购退货和客户本身（`ScmDocNoteTargets`）在**任何状态**（含已审核、已完成、已关闭）都可以追加备注（`scm_doc_note`，`ScmDocNoteService`，接口 `/scm/doc-note`），可关联到具体明细（`line_id` + `material_id`，后端校验明细属于该单据）。用户手册见 [单据备注与待处理事项](/manual/scm/doc-issue)。

- **不影响单据**：备注只写本表，不改变单据的金额、数量、库存和审核状态，不记录单据的变更历史、不触发重新审批。
- **权限**：查看备注与查看单据相同（单据的查看权限 + 数据权限），追加需要 `scm:docNote:add`；本人登记的普通备注、还没有开始处理的事项可以由本人修改、删除（开始处理后只能通过处理记录、完成、取消改变，保留完整历史）。
- **待处理事项**：填写事项类型（业务字典 `scm_doc_issue_type`，租户可扩展：暂缓发货（内置）、待维修、待补发、质量问题、下次勿发、其他）的备注是待处理事项：待处理 → 处理中 → 已完成 / 已取消（`DocIssueStatus`），已完成、已取消的可以重新打开（回到处理中）；指派负责人、处理记录、完成、取消、重新打开需要 `scm:docIssue:handle`，每一步记录在 `scm_doc_note_log`（处理记录、取消、重新打开必须填写说明）。
- **查看范围**：备注记录单据号、客户 / 供应商、关联订单、单据的制单部门和制单人快照。「供应链 → 往来单位 → 待处理事项」（`scm:docIssue:list`，`/scm/doc-issue`）、客户资料（往来单位客户列表「更多 → 待处理事项」、CRM 客户详情的「待处理事项」页签）和往来对账单都按单据的数据权限（`ScmDocNoteService.NOTE_RULE`）查看，「我负责的 / 我登记的」只按负责人、登记人过滤。
- **往来对账单**：在出入库单行的来源旁显示相关的备注和事项数量（出入库单上的，及其来源订单、发货通知上的，`POST /scm/doc-issue/trade-docs`，一次最多查询的单据数有上限），点击查看，不影响对账金额。
- **首页待办**：「我负责的待处理事项」「我登记的未完成事项」（`ScmDocIssueTodoProvider`）。
- **暂缓发货**：客户本身或销售订单（含其报价、发货通知、出库单）上有未完成的「暂缓发货」事项时，按业务参数「暂缓发货控制」（`scm.holdShipment.control`，`HoldShipmentControl`，前端可读，默认「提示」）处理：提示时销售出库表单、发货通知详情显示提示（`HoldShipmentAlert`），保存出库前再次确认；禁止时 `ScmTradeDocService` 在销售出库（含发货通知出库、寄售结算、草稿审核、直接开单）前拒绝（`checkBeforeShipment`），事项完成或取消后才能出库；不控制时不提示。默认提示而不是禁止：暂缓发货多是需要人工判断的临时约定（如等客户确认），禁止会让仓库在负责人不在时无法处理，需要强制时由租户改为禁止。
- **为什么不复用 CRM 服务工单**：工单在 crm 模块（依赖供应链），销售出库所在的供应链模块不能反向读取，只开通进销存的租户也没有 CRM；事项关联的客户、单据、商品都在供应链，因此在供应链实现，依赖供应链的模块需要时实现 `DocNoteTargetProvider` 登记自己的单据。
- **生命周期**：草稿订单、报价删除时一并删除备注（`OrderDeletedEvent`），删除客户时删除客户本身的备注；往来单位合并时备注随资料迁移（`ScmMergeMapper.xml`）；账套初始化按业务数据清除。
- 权限：`scm:docIssue:list`（待处理事项页面、客户资料和往来对账单中的事项）、`scm:docNote:add`（追加备注）、`scm:docIssue:handle`（处理事项），能查看客户或供应商的内置角色都可查看，采购员、销售员、仓库管理员、销售经理可以追加和处理。

### 主数据删除保护

删除主数据前调用 `ReferenceGuard.checkDeletable`，任一模块报告有引用时拒绝删除（提示「已被 XX 使用，不能删除，可以停用」）：

```java
// 第三个参数是显示在提示中的名称，按请求语言取（wms.text.material=物料「{0} {1}」）
referenceGuard.checkDeletable(RefType.MATERIAL, id, Messages.get("wms.text.material", material.getCode(), material.getName()));
```

`ReferenceChecker.findReference` 返回的是引用它的单据名称的**消息键**（由实现的模块登记），`ReferenceGuard` 用 `Messages.get` 取消息后拼成提示。

上游模块（如仓库）看不到下游模块（如生产、客户关系）的表，因此由下游模块实现 `ReferenceChecker`。新增业务表引用主数据时，在本模块的 `XxxRefMapper.xml` 中加一条查询。

### 往来单位合并

同一客户（或供应商）建了多份资料时，用户在资料列表「更多 → 合并到…」把重复的资料合并到保留的资料（issue #95，用户手册见 [客户 - 资料合并](/manual/scm/customer#资料合并)、[供应商 - 资料合并](/manual/scm/supplier#资料合并)）。

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `POST /scm/{customer\|supplier}/merge/preview` | `scm:customer:merge` / `scm:supplier:merge` | 请求 `{ targetId, sourceIds }`（被合并的最多 20 份），返回各类数据的数量及其中按规则合并 / 舍弃的重复行（`MergeImpact`），以及合并后的关联单位 |
| `POST /scm/{customer\|supplier}/merge` | 同上 | 执行合并，`@OperLog`（客户管理-合并 / 供应商管理-合并） |

`ScmPartnerMergeService.merge` 在一个事务中依次调用全部 `framework/ref/PartnerMergeHandler`（另有 `PartnerType`、`MergeImpact`），任一模块报告冲突或出错时整次回滚。写法与 `ReferenceChecker` 相同：每个模块一个 `XxxPartnerMergeHandler` + `XxxMergeMapper.xml`，只注入本模块的 Mapper、只改本模块的表。

```java
public interface PartnerMergeHandler {
    /** 合并前预览：本模块引用被合并资料的各类数据的行数（labelKey / total / conflicts） */
    List<MergeImpact> impacts(PartnerType type, List<Long> sourceIds, Long targetId);
    /** 不能自动处理的冲突（如两份资料参与了同一张询价单）抛 BizException；默认没有 */
    default void check(PartnerType type, List<Long> sourceIds, Long targetId) { }
    /** 把引用改为指向保留的资料；有名称快照的一并更新为 targetName */
    void merge(PartnerType type, List<Long> sourceIds, Long targetId, String targetName);
}
```

- **覆盖范围**：供应链（订单、出入库单、草稿、报价、发货通知、发运含承运商、返利、渠道库存、价目表、请购、询价、评估、采购合同、招标投标、ASN、客户执行价、供货价格、价格记忆、供应商的关联客户）、仓库（寄售仓、出入库单和库存流水的往来单位及名称快照、调拨单调拨费用的承运商、来料暂存）、生产质量（MRP 建议、来料检验、不合格品、索赔）、财务（应收应付、收付款、预收预付、冲账单、发票、其他收支、票据及操作记录、对冲单、供应商对账单、凭证分录的客户 / 供应商辅助核算，含已记账凭证）、客户关系（经营信息、联系人、线索、跟进、商机、合同、工单）、项目、商务智能事实表、系统（门户账号，提交后清除其登录缓存；附件；自定义字段）；
- **按种类区分**：`partner_id` 同时存放客户和供应商的表（订单 / 出入库 / 应收应付 / 收付款 / 发票的 kind、出入库单的业务类型、其他收支的关联单位类型、票据种类与操作类型）必须带种类条件，客户和供应商的 ID 会重复；
- **冲突规则**：保留资料的属性（名称、信用额度、账期、价格等级、负责人等）不变；单据金额、币种（记在单据上，往来单位没有币种）、核销关系不变；客户执行价 / 供货价格同一物料以保留资料为准（保留资料没有时取被合并资料中最近修改的一条；被删除的供货价格是默认供应商时保留的设为默认，阶梯价一并删除），价格记忆合为一行（最新价取日期最近的，最低 / 最高价取各自的最低 / 最高）；CRM 经营信息以保留客户为准（没有时移过来一份，最近跟进取较晚的），保留客户已有首要联系人时移过来的不再是首要；自定义字段保留资料已填写的优先；
- **拒绝合并**：同一询价单、同一招标（邀请或投标）、同一期间的渠道库存、合并后会有多个关联单位；
- **被合并的资料**：停用并记录 `merged_to`（`scm_customer` / `scm_supplier`，列表显示「已合并」），不能再启用、再合并或被选为保留的资料；变更记录中被合并的有「合并到」、保留的有「合并的资料」；之后没有引用时可删除，所以是停用 + 标记而不是直接删除。

**新增业务表引用客户 / 供应商时**，除了在 `XxxRefMapper.xml` 中登记删除保护，还要在所属模块的 `XxxMergeMapper.xml` 中同时登记影响范围（`impacts`）和迁移语句（`merge`），有冲突可能的（唯一约束包含往来单位的）在 `check` 中拒绝或在迁移中按规则合并。测试 `PartnerMergeTests`。

### 客户与供应商关联

同一单位既是客户又是供应商时，在供应商资料中设置「关联客户」：`scm_supplier.customer_id`，一对一（唯一约束 `uk_supplier_customer`），只在供应商一侧存一列，不会出现两边不一致。保存时校验该客户未被其他供应商关联、未被合并；删除客户时解除关联；合并客户时关联改为保留的客户。客户列表显示关联的供应商，供应商列表显示关联客户。

关联后财务可以「挂接应付」查看净额、做「应收应付对冲」，见 [应收应付核销开发 - 挂接应付](../guide/settlement#挂接应付)、[应收应付对冲](../guide/settlement#应收应付对冲)。

### 站内消息

注入 `MessageSender` 发送站内消息，在业务事务中调用，事务回滚时消息一并回滚：

```java
messageSender.sendToPermission("wms:stock:list", Message.of(MessageCategory.REMIND,
        "批次即将到期：" + code, "有效期至 " + expiryDate, "/wms/trace") // i18n-ignore 站内消息存库
        .dedup("batch-expiry:" + materialId + ":" + batchNo));
```

站内消息存入数据库并推送到钉钉等平台，标题和内容保持中文，不按触发用户的语言生成（见 [国际化](../guide/i18n)）。

| 方法 | 说明 |
| --- | --- |
| `send(userIds, message)` | 发送给指定用户 |
| `sendToPermission(perm, message)` | 发送给拥有该权限的全部启用用户；没有人拥有时发给超级管理员 |
| `Message.of(category, title, content, link)` | `category` 为枚举 `framework/message/MessageCategory`（字典 `sys_message_category`）：`APPROVAL` 审批、`REMIND` 提醒、`ALERT` 预警、`SYSTEM` 系统；`link` 为点击后跳转的前端路由 |
| `message.dedup(key)` | 同一用户已有相同去重键的消息时不再发送（定时提醒每天只发一次） |

站内消息写入后，`SysMessageService` 发布 `MessageSentEvent`，事务提交后由 `SysImPushService` 异步推送给已绑定的钉钉 / 企业微信 / 飞书成员，并按类别发到群机器人；`link` 会转为平台客户端内的免登链接；审批类消息同时由 `SysMiniappPushService` 推送为微信小程序订阅消息（见 [微信小程序开发](../guide/miniapp#审批提醒-订阅消息)）。业务代码不需要额外处理，见 [第三方集成](./im#消息推送)。
