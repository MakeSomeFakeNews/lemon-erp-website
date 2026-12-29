---
order: 18.6
---

# 物料资料与批次管理

仓库模块（`lemon-wms`）中物料资料的扩展：复制物料、商品图片、发生库存业务后切换批次 / 序列号管理、出库侧显示批次的生产日期（issue #94），库存上下限（按总库存或分仓库预警，issue #111），以及盘点单从物料资料中按条件选择商品、动态盘点和手机端随扫随加（issue #115、#123）。用户视角的说明见用户手册 [物料管理](../../manual/wms/material)。

## 相关概念

| 概念 | 说明 |
| --- | --- |
| 库存位置 | 仓库 + 库位 + 物料 + 批次，对应 `wms_stock` 一行。库位可不指定（`location_id = 0`），未启用批次管理的物料批次号为空串 |
| 批次管理 | 物料启用后，出入库必须填写批次号；首次入库时登记批次及生产日期、有效期（`wms_batch`） |
| 序列号管理 | 物料启用后，数量必须为整数，出入库逐个登记序列号；`wms_serial` 记录每个序列号当前位置和是否在库，`wms_serial_log` 记录完整轨迹 |

因为库存按「库存位置」记账，批次管理不是一个单纯的开关：不启用批次的物料批次号是空串，直接改开关会让已有库存与新规则对不上（启用后出库要求批次，但已有库存没有批次；停用后库存还挂在各批次上，出库却不再按批次扣减）。所以物料发生过库存业务后，`WmsMaterialService.update` 仍拒绝修改批次 / 序列号管理（`wms.error.materialHasStockTransactionsBatchSerial`，提示改用「批次管理」），切换由专门的服务完成并同时调整库存。

## 复制物料

物料列表「更多 → 复制」（需要 `wms:material:add`）：前端用 `asPrefilled(() => drawer.openCreate(...))` 打开新增表单，带出原物料的资料（名称、规格、单位、分类、品牌、价格列、库存预警（`alertMode`、安全库存、库存上限，分仓库时连同 `warehouseLimits`）、再订货点 / 再订货量、默认仓库库位、参考成本、计价方法、批次 / 序列号 / 来料检验、备注）、生产计划属性、替代料和自定义字段；去掉 `id`、`code`、`barcode`、状态、款式标记、主图等字段，编码留空（保存时按编码规则生成）、条码不带（条码不能重复）。

保存时调用 `POST /wms/material?copyFrom=原物料ID`，后端在新增的同一事务中再复制：

- **辅助单位**（`wms_material_unit`），不含包装条码，原因同上；
- **商品图片**：`FileStorageService.copyImage` 复制为新文件，两个物料的图片互不影响，新物料的主图随之同步。

**从款式生成 SKU** 时继承品牌、产品类型、单位重量和体积，销售价格按 SKU 单独维护。升级现有 SKU 时 `20261226_sku_inherit.sql` 只填空值。

**复制物料**时，库存、批次、序列号、库存流水等业务数据不复制。多规格款式 / SKU 复制出来都是**普通物料**（只复制资料，不复制 SKU 和规格属性，前端提示 `wms.material.copyVariantTip`）：SKU 的编码、属性值组合由款式生成，连同 SKU 一起复制等于再造一个款式，容易与原款式混淆，需要时在新物料上重新「多规格」生成。

## 商品图片

| 项目 | 说明 |
| --- | --- |
| 表 | `wms_material_image`（`material_id`、`url`、`file_name`、`file_size`、`sort`，索引 `(material_id, sort)`），`sort` 最小的为主图 |
| 主图 | 主图 URL 同步到 `wms_material.image_url`（`WmsMaterialImageService.syncMain`），物料列表、物料下拉（`/wms/material/options`）、库存查询（`StockView` / `StockSummaryView`）返回 `imageUrl` |
| 限制 | png / jpg / gif / webp，单张不超过 5 MB（`MAX_SIZE`），每个物料最多 10 张（`MAX_IMAGES`，`wms.error.imageTooMany`） |
| 前端 | `components/wms/MaterialImages.vue`（上传、左右移动、设为主图、删除、查看大图），物料详情顶部和「更多 → 图片」弹窗（`views/wms/material/MaterialImagesModal.vue`）共用；列表名称前显示缩略图 |
| 小程序 | 库存查询、快速开单的商品搜索显示主图缩略图（`utils/request.js` 的 `fileUrl` 转为完整地址，库存查询点击查看大图） |

### 接口

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /wms/material/{id}/images` | `wms:material:list` | 物料的图片列表，第一张为主图 |
| `POST /wms/material/{id}/images` | `wms:material:edit` | 上传一张（`file`），排在最后；原来没有图片时成为主图 |
| `PUT /wms/material/{id}/images/order` | `wms:material:edit` | 调整顺序，body 为全部图片 ID，第一张为主图；与库中的图片不一致时报 `wms.error.imageListChanged` |
| `PUT /wms/material/{id}/images/{imageId}/main` | `wms:material:edit` | 设为主图（移到第一张） |
| `DELETE /wms/material/{id}/images/{imageId}` | `wms:material:edit` | 删除，主图顺延 |
| `POST /wms/material/images/urls` | 登录即可 | 批量取图：body 为物料 ID 列表（最多 500 个，`wms.error.imageBatchTooMany`），返回 物料 ID → 图片 URL 列表（第一张为主图），供电商小程序等前端取图 |

### 存储与公开访问

图片保存在**公开文件目录**：`FileStorageService.storeImage`，路径 `lemon.upload.path/material/yyyy/MM/随机名`，与头像相同（见 [文件与附件](../architecture/file#公开文件)）。文件通过 `/api/files/**` 不登录即可访问，文件名是随机 UUID，不能枚举。这样选择是因为商品图本来就要对外展示，后续电商小程序可以直接使用 URL；图片列表和维护接口仍按物料权限校验。

没有复用业务附件 `sys_attachment`：附件存在不公开的目录中，只能登录后按记录的数据权限下载，不适合给电商前端直接展示；附件表也没有排序和主图。

文件清理与事务：

- 删除图片、删除物料时，在事务**提交后**删除文件（`afterCommit`），回滚时文件仍在；
- 上传后事务回滚时，删除已保存的文件（`afterCompletion` 中状态不是已提交）。

部署时公开文件目录需要持久化并纳入备份，见 [升级与数据备份](../deploy/upgrade)。

## 库存上下限

物料的「库存预警」（`wms_material.alert_mode`，枚举 `StockAlertMode`，系统字典 `wms_stock_alert_mode`）决定上下限针对什么判断：

| 预警方式 | 存储 | 判断 |
| --- | --- | --- |
| **按总库存** `TOTAL`（默认，即原来的安全库存预警） | 安全库存（库存下限）`safety_stock`、库存上限 `max_stock` | 与**所有仓库的库存合计**比较，适合单店多仓 |
| **分仓库** `WAREHOUSE` | `wms_material_warehouse_limit`（物料 × 仓库 × `min_qty` × `max_qty`，`WmsStockLimitService`） | 按仓库判断，没有设置的仓库不预警；物料上的 `safety_stock` / `max_stock` 保存为各仓库设置之和 |

分仓库时把合计写回物料，是为了让补货建议、MRP、商品分析的缺货等**按全公司计算**的功能直接使用 `safety_stock`，不必各自理解分仓库的设置，也避免「同一个值 × 仓库数」这样的口径。

### 维护

- 物料编辑抽屉的「库存预警」（`views/wms/material/MaterialStockLimits.vue`）：分仓库时出现仓库明细表，仓库不能重复（`wms.error.stockLimitWarehouseDuplicate`）、下限不能大于上限（`wms.error.warehouseStockLimitMinGreaterMax`；按总库存时为 `wms.error.stockLimitMinGreaterMax`）。新增、修改的请求体带 `warehouseLimits`；修改时不传 `warehouseLimits` 保持原设置，改回按总库存时删除分仓库的设置。物料详情 `GET /wms/material/{id}` 返回 `warehouseLimits`，复制物料一并复制。
- 物料列表勾选后「库存预警」批量设置（`StockLimitBatchModal.vue`，`PUT /wms/material/stock-limits`，`StockLimitBatchRequest`，最多 500 个）：按总库存——设置下限、上限并清除分仓库设置；分仓库——设置所选仓库的下限、上限（两者都为空时删除该仓库的设置），物料改为分仓库预警，其他仓库不变，然后重算合计（`refreshTotals`）。批量设置前后比较，记入各物料的变更记录（`CHANGE_FIELDS` 含 `maxStock`、`alertMode`）。
- 导入导出带库存上限，导入的物料按总库存。删除仓库时删除该仓库的设置并重算合计（`deleteByWarehouses`）；删除物料时删除其设置。

### 预警口径

口径统一在 `WmsMaterialWarehouseLimitMapper.xml` 的 `materialAlerts` 片段，其他模块的 XML 以完整 refid 只读引用（`<include refid="com.lemon.erp.modules.wms.mapper.WmsMaterialWarehouseLimitMapper.materialAlerts"><property name="wh" value="..."/></include>`，`wh` 为仓库 ID 的参数表达式，不限仓库时写 `null`）。片段只含设置了下限或上限的物料，返回：

| 列 | 说明 |
| --- | --- |
| `min_qty`、`max_qty` | 预警用的下限、上限：按总库存取物料上的设置，分仓库取范围内各仓库设置之和 |
| `alert` | `LOW` / `HIGH`（`StockAlert`），正常为空。按总库存比较**所有仓库的合计**（库存查询选了仓库也按合计，因为上下限是针对合计设置的）；分仓库时任一仓库低于下限为 `LOW`，否则任一仓库高于上限为 `HIGH` |
| `low_count`、`high_count` | 分仓库时低于、高于的仓库数 |

使用处：

| 功能 | 说明 |
| --- | --- |
| 库存查询（按物料汇总） | `StockSummaryView` 返回 `stockAlert`、`lowWarehouses`、`highWarehouses`、`maxStock`、`alertMode`；查询参数「只看低于安全库存」`lowStock`、「只看高于库存上限」`highStock`（有仓库高于上限即列出，即使另一仓库低于下限，与首页待办的计数一致），两者都勾选时都列出。分仓库的物料选了仓库时上下限取该仓库的设置，不选时为各仓库之和。分仓库的预警标签（`views/wms/stock/StockAlertTag.vue`）点击时取 `GET /wms/stock/limits?materialId=`（`wms:stock:list`，`WarehouseAlertView`：各仓库的库存与上下限） |
| 首页待办 | `WmsTodoProvider`：库存低于安全库存（`/wms/stock?lowStock=1`）、库存高于库存上限（`aboveMax`，`/wms/stock?highStock=1`） |
| BI 预警指标 | `STOCK_BELOW_SAFETY`、新增 `STOCK_ABOVE_MAX`（`BiAlertMetric`，`BiInsightMapper.xml`，没有内置规则） |
| 仓储大屏 | 低库存列表和数量（`BiScreenMapper.xml`），安全库存显示为 `min_qty` |
| AI 问数 | 工具 `wms_stock`：参数 `highStockOnly`，结果字段 `maxStock`、`alertMode`、`aboveMax`（`WmsStockAiTools`） |
| 商品分析 · 缺货 | 选了仓库时分仓库的物料取该仓库的下限（`BiJxcMapper.xml` 的 `shortageSafety`），不选时取物料上的合计 |
| 补货建议 | 按全公司计算（安全库存取各仓库下限之和），`ReorderSuggestion` 增加 `alertMode`、`lowWarehouses`，页面提示可在仓库之间调拨 |
| 积压分析 | 积压基数为「库存上限」时取上限，见 [进销存报表开发 · 积压分析](./jxc-report#积压分析) |
| 库存预警（进销存报表） | 截至某日的库存按同一预警口径（按总库存比较所有仓库合计，分仓库按仓库）逐仓库判断，高于上限 / 低于下限的积压、补货数量与资金，见 [进销存报表开发 · 库存分析](./jxc-report#库存分析) |
| 小程序库存查询 | 显示「下限 ~ 上限」，低于标红、高于标橙，分仓库显示低于 / 高于的仓库数，可只看低于下限或高于上限 |

新增一个使用库存预警的地方时引用 `materialAlerts` 片段，不要自己比较 `safety_stock`，否则分仓库的物料会按合计误判。

## 批次 / 序列号管理的切换

物料列表「更多 → 批次管理」（`views/wms/material/MaterialTrackingModal.vue`），后端 `WmsMaterialTrackingService`：

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `GET /wms/material/{id}/tracking` | `wms:material:edit` | 切换前检查，返回 `TrackingView`：当前是否启用批次 / 序列号、是否发生过库存业务、库存合计 `stockQty`、无批次库存 `noBatchQty`、有库存的批次数 `batchCount`、阻止切换的单据 `openDocs` |
| `PUT /wms/material/{id}/tracking` | `wms:material:edit` | 切换，body 为 `TrackingRequest`：`batchEnabled`、`serialEnabled`，启用批次时已有库存归入的 `batchNo`（有无批次库存时必填）、`productionDate`、`expiryDate` |

### 切换规则

- **启用批次管理**：无批次的库存按库存位置（仓库 + 库位）整体归入填写的批次（前端默认「期初」）；该位置已有同批次记录时数量相加，否则改写批次号（`merge`）；在库序列号（`SerialStatus.IN_STOCK`、批次为空）同步归入该批次；批次登记到 `wms_batch`（已存在时只更新填写了的生产日期、有效期，有效期不能早于生产日期）。之后出入库必须填写批次号，出库时可选择该批次。
- **停用批次管理**：各批次的库存按库存位置合并为无批次（数量、冻结数量相加，删除合并掉的记录），在库序列号的批次清空。历史流水、序列号轨迹和批次登记保留原批次号，批次追溯照常查询；之后出入库不再要求批次（填写的批次号被清空）。
- 两者都不改变任何库存位置的数量合计，不产生库存流水，不影响成本。
- **并发**：切换时先锁物料的实时成本记录（`WmsMaterialCostMapper.selectForUpdate`），与库存变动（`StockService.apply` 同样先按物料锁成本记录）互斥，锁定后再检查进行中的单据和库存。
- 切换记入物料的变更记录（`ChangeLogger`，`WmsMaterialService.TRACKING_FIELDS`）。
- **序列号管理**只能在库存为 0 时切换（`wms.error.serialSwitchNeedsZeroStock`）：启用需要为每件在库物品登记序列号（相当于一次实物盘点，没法自动补），停用会使在库序列号的状态失真、以后再启用时冲突，都应先出库或盘点调整到 0。
- 多规格款式没有库存，不在这里切换（`wms.error.trackingStyleNotAllowed`），在 SKU 上切换。

### 阻止切换的单据

这些单据按已经确定的批次 / 序列号执行，不会再按物料的管理方式重新规范，存在时不能切换（`wms.error.trackingOpenDocs`，最多列出 5 个单号）：

| 单据 | 来源 |
| --- | --- |
| 未完结的在途调拨（在途、部分到货、验收异常：验收、退回按调出的批次 / 序列号执行）、审批中的仓库单据 | `WmsTrackingMapper.selectOpenStockDocs` |
| 草稿或审批中的盘点单（盘点按「库位 + 物料 + 批次」记录账面数） | `WmsTrackingMapper.selectOpenChecks` |
| 仍冻结的待检 / 不合格库存（放行按冻结记录的批次解冻） | `wms_stock_hold` |
| 其他模块登记的单据 | 实现 `MaterialTrackingGuard` 的 Bean |

**不阻止**的单据：出入库草稿、进销存单据草稿、组装拆卸草稿。它们在确认时按物料当前的管理方式重新校验（启用后须补填批次号，停用后自动清空）。库存预留只保证仓库可用量，不锁批次，不受影响。

### MaterialTrackingGuard

`wms` 不能依赖上层模块，其他模块中「已确定批次的进行中单据」由它们实现 `wms` 中的接口登记：

```java
package com.lemon.erp.modules.wms.service;

public interface MaterialTrackingGuard {
    /** 进行中单据的说明（如「发货通知 FH20261111001（未出库）」，已按当前语言），没有返回空列表 */
    List<String> openDocs(Long materialId);
}
```

scm 的实现 `ScmMaterialTrackingGuard`：尚未出库的发货通知（拣货明细已确定库位、批次和序列号），`ScmDeliveryMapper.selectOpenNosByMaterial` 查单号，说明文字用消息键 `scm.text.openDelivery`。新增一种会预先确定批次 / 序列号、确认时不再重新校验的单据时，在所属模块实现一个 `MaterialTrackingGuard` Bean 即可，`WmsMaterialTrackingService` 注入全部实现。

## 批次的生产日期

批次本来就有生产日期、有效期（`wms_batch.production_date` / `expiry_date`），在采购入库、其他入库、完工入库录入新批次时填写，库存查询和批次追溯显示。出库侧补充：

- 出库选择库位 / 批次时显示批次的生产日期：销售出库等用的 `components/scm/StockSlotSelect.vue`（选项中「生产 日期」），出库 / 调拨 / 盘点用的「选择库存」`components/wms/StockPicker.vue`（新增「生产日期」列）；
- 出入库单、进销存单据详情的批次列随批次带出登记的日期：明细的只读字段 `batchProductionDate` / `batchExpiryDate`（`WmsStockDocItem`、`ScmTradeDocItem`，mapper 中只读关联 `wms_batch`），前端用 `components/wms/wms.js` 的 `batchDates` 显示（入库填写的日期优先）；
- 小程序库存查询的批次明细显示生产日期。

没有另加 DOT 字段：DOT 本质上就是生产日期（周 / 年），按批次登记即可。

## 选择商品与动态盘点

盘点单明细只有「选择商品」「添加物料」（明细上直接选一个物料）和「账实相符」（issue #115、#123）。不在单据上一次按整仓库存或全部变动商品生成明细：大批发企业一次生成大量明细无法逐个核对，真实做法是每次盘一部分（按货位、分类、品牌），一个大盘点拆成多张盘点单；按仓库、按变动商品都只是「选择商品」窗口里的查询条件。动态盘点即只盘点一段时间内有过库存变动的物料（每天日终、次日早上、每周、每月），用「变动日期」条件实现。用户视角见用户手册 [盘点单 · 选择商品](../../manual/wms/check#选择商品)。

### 选择商品

`components/wms/CheckMaterialPicker.vue`，接口 `GET /wms/check/materials`（`WmsCheckService.pageMaterials` → `WmsCheckMapper.selectMaterialPage`，查询参数 `CheckMaterialQuery`，返回 `CheckMaterialView`）：

- 布局：顶部是查询条件（`SearchForm`，默认显示前三个，可展开），下面是物料列表；左侧勾选，可跨页、点击行勾选（`customRow`），「确定」加入明细并关闭，「加入并继续选择」加入后不关闭窗口、清空勾选，「全部符合条件的」加入全部；
- 数据来源是物料资料而不是库存，列出编码、名称、规格、单位、分类、品牌、货位、当前库存（盘点仓库，为 0 也列出）、最近变动时间、最新进货 / 销售日期（全公司最近一次已完成的采购入库 / 销售出库的业务日期）、条码；已在明细中的物料标「已在明细」；不列多规格款式；
- 货位列 `locations`：盘点仓库中有库存的库位编码（逗号分隔，`WmsCheckService.fillLocations` 按本页物料调用 `selectMaterialSlots`），没有库存时为物料在该仓库的默认库位（`default_location_id`，只在服务端使用，不返回前端）；
- 条件：
  - 仓库范围 `warehouseGoods`（默认 `true`，「本仓库货品」）：在盘点仓库有库存记录（`wms_stock`，含已出完、数量为 0 的）、有过库存流水，或默认库位在该仓库；`false`（「全部物料」）不限，用于盘点从没进过该仓库的实物；未传 `warehouseId` 时不生效（`warehouseGoodsOnly()`）；
  - 名称 / 规格 / 编码 / 条码（含检索列 `search_key`）；
  - 变动日期（`changed` 勾选后只列出 `changeBegin` ~ `changeEnd` 内在盘点仓库有过库存流水的物料，范围可空，快捷选项今天、昨天、本周（周一起）、本月，见 `components/wms/checkMaterials.js` 的 `changeRanges`）；
  - 分类（含下级）、品牌、货位（物料的默认库位是它，或在该库位有库存）；
  - 库存 `stock`（枚举 `StockSign`：`POSITIVE` &gt; 0、`ZERO` = 0、`NEGATIVE` &lt; 0，不传为全部），按盘点仓库的库存合计判断，与列表中的当前库存一致，`ZERO` 含没有库存记录的；旧参数 `inStock = true` 仍兼容，等同于 `POSITIVE`（`stockSign()`）；
  - 状态、最新进货 / 销售日期范围；
- 变动按库存流水的发生时间 `create_time`（确认时间，不是单据业务日期：账面在确认时变化），含出入库、调拨（含在途调拨的验收、退回）、组装拆卸、冲销等全部库存变动，**不含盘点本身的盘盈盘亏**（否则刚盘过、调整过的物料会在下一次动态盘点中再次出现）；
- 走库存流水索引 `idx_flow_material_wh`（`material_id, warehouse_id, create_time, biz_type`）。

原来「按库存生成」的效果：仓库范围「本仓库货品」+ 库存「&gt; 0」（可再加货位、分类）后加入全部；原来「按变动商品生成」：勾选变动日期并选快捷选项后加入全部。

「全部符合条件的」：每次 500 条（分页上限）分批取 ID（`fetchAllMaterialIds`），超过盘点明细上限 2000 行（`MAX_CHECK_LINES`，与后端 `CheckRequest.items` 一致）时提示缩小范围。

### 转为明细

`POST /wms/check/materials/items`（`CheckMaterialItemsRequest`：盘点仓库 + 物料 ID，每次最多 500 个，前端 `materialItems` 分批请求），只返回明细、不保存：

- 有库存的按库存位置各一行，带出账面数量和在库序列号；
- 盘点仓库没有库存的一行账面 0，库位取物料在该仓库的默认库位，前端作为手工行，可修改库位、批次；
- 已在明细中的库存位置 / 物料由前端去重（`CheckForm.vue` 的 `addMaterials`），已在明细中的物料也会请求，以补上明细中还没有的库存位置。

`GET /wms/check/snapshot`（按整仓库存生成明细）界面已不再使用，保留供接口调用。

### 手机端

手机端（Web `/m/check`、小程序 `pkg-wms/check`）是「选一个物料、录入实盘数量、再选下一个」，没有选择商品窗口：

- 扫码或搜索物料（没有条码时；Web 用 `MaterialSelect`，小程序用 `SearchSheet` + `materialOptions`）定位明细行（页面中的 `locate`）：扫描了库位时找该库位的行，否则找该物料的任一行；
- 明细中没有时随扫随加：调用 `materials/items` 取该物料在盘点仓库的库存位置（扫描了库位时只取该库位的、账面不为 0 的），按库存位置各加一行带出账面数量（标「新加入」）；没有库存时加一行账面 0 的盘盈行（标「盘盈」，批次物料要填批次号）；接口失败时按账面 0 添加，保存时后端仍按当时的库存计算账面数量；手机上新加入的行只保存填了实盘数量的；
- 有 `wms:check:add` 权限时可选择仓库直接新建盘点，第一次保存时调用新增接口生成盘点单（草稿），之后按修改保存；入口仍要求 `wms:check:edit`；确认盘点仍在电脑端。

## 产品类型与单位重量

issue #160。

- **产品类型**（`wms_material.product_type`，业务字典 `wms_product_type`，每个租户一份，内置取值标准品、定制品、配件、服务，可自行增改）是与物料分类（存货口径的多级树，决定存货科目）独立的业务分类，物料列表可按它筛选、显示列，导入导出按名称 / 取值对应。之所以不用物料分类、供应方式（生产计划属性）或自定义字段：分类决定存货科目和检验方案等，供应方式只对生产有意义，自定义字段不能筛选和导入导出。
- **单位重量**（`wms_material.weight`，千克 / 基本单位，`DECIMAL(18,6)`）统一按千克，不设重量单位：单据合计需要同一单位，按克、吨管理的物料录入时换算。采购 / 销售订单明细保存时按 数量（基本单位）× 单位重量 记录行重量（`scm_order_item.weight`），表头合计重量（`total_weight`）；出入库单明细按订单行的重量和数量比例折算（`scm_trade_doc_item.weight`），表头合计；订单变更后按新数量重算。重量是保存时的快照，之后修改物料的单位重量不影响已有单据；订单、出入库列表有「合计重量」列，打印模板有「重量」「合计重量」。

## 权限

| 功能 | 权限 |
| --- | --- |
| 复制物料 | `wms:material:add` |
| 商品图片查看 / 维护 | `wms:material:list` / `wms:material:edit`；批量取图登录即可 |
| 批次 / 序列号管理切换 | `wms:material:edit` |
| 批量设置库存上下限 | `wms:material:edit` |
| 分仓库预警明细 | `wms:stock:list` |
| 盘点单选择商品、转为明细（`/wms/check/materials`、`/wms/check/materials/items`） | `wms:check:add` 或 `wms:check:edit`（沿用盘点单新增 / 修改权限） |
| 手机端新建盘点（Web `/m/check`、小程序盘点） | 入口 `wms:check:edit`，新建另需 `wms:check:add` |

## 数据库

`sql/init.sql` 已包含新表 `wms_material_image` 和 `wms_material.image_url`；已有库执行 `sql/upgrade/20261111_wms_material_image.sql`（可重复执行），见 [升级与数据备份](../deploy/upgrade#数据库变更)。复制物料、批次管理的切换不需要改库。库存上下限：`wms_material.max_stock`、`alert_mode` 和新表 `wms_material_warehouse_limit`，系统字典 `wms_stock_alert_mode`，已有库执行 `sql/upgrade/20261112_stock_limit.sql`，原有的安全库存即库存下限、数据不变。动态盘点：库存流水索引 `wms_stock_flow.idx_flow_material_wh`，已有库执行 `sql/upgrade/20261115_check_dynamic.sql`（只加索引，没有数据变更）。
