---
order: 18.5
---

# 整单优惠、尾差与买赠

采购 / 销售订单、销售报价和出入库直接开单可以填写**整单优惠**（含税金额，抹零也用它）。整单优惠不作为单独的一行，而是在内部分摊进各行的行金额，所以下游的应收应付、库存成本、毛利、提成不需要感知它；代价是行金额不再等于 数量 × 单价，分批出入库、退货、订单变更、关闭时都要按「行金额」精确结算。对用户而言优惠只在合计处体现，明细、价格记忆、价格参考仍按优惠前单价，见[显示口径](#显示口径-不改变价格体系)。本页说明这套计算的实现和关键类、字段。用户操作见手册[销售订单 - 整单优惠与抹零](../../manual/scm/sales#整单优惠与抹零)。

## 数据结构

| 表 / 字段 | 含义 |
| --- | --- |
| `scm_order.whole_discount` | 整单优惠（订单币种，含税），已从各行金额中扣除；直接开单记在隐式订单上 |
| `scm_quotation.whole_discount` | 报价的整单优惠，已从价税合计中扣除，明细单价不变；转订单时带到订单上再分摊 |
| `scm_order_item.discount_share` | 分摊到本行的整单优惠（行金额已扣除） |
| `scm_order_item.orig_price` | 原价（行折扣、促销、返利、整单优惠之前；有行折扣时为折前单价），编辑草稿时按原价录入 |
| `scm_order_item.discount_rate` / `discount_amount`、`scm_order.line_discount` | 明细行折扣率、折扣额（含税、订单币种）和表头行折扣合计，见下文[明细行折扣](#明细行折扣-linediscounts) |
| `scm_order_item.done_amount` | 已出入库金额（订单币种；补发的退货扣减） |
| `scm_order_item.return_amount` | 已退款的退货金额（不补发的退货另计） |
| `scm_order_item.done_share` | 已出入库部分消耗的分摊额 |
| `scm_order_change.old_whole_discount` / `new_whole_discount` | 变更前后的整单优惠，`new` 为空表示不变 |
| `scm_order.close_adjust`、`scm_order_item.close_adjust` | 关闭时的尾差调整（订单币种），已计入 `done_amount` |
| `scm_order_item.close_adjust_net` | 尾差的不含税金额（本位币），采购订单计入月末成本核算 |
| `scm_order_item.gift` | 1 为买赠的赠品行（单价 0） |
| `scm_trade_doc.discount_amount` | 本单分摊的整单优惠（本位币，含税），优惠前合计 = 价税合计 + 本项；退货单为原单优惠分摊 |
| `scm_trade_doc.discount_adjust` | 采购入库修改的订单优惠与按订单分摊之差（本位币，含税），0 为与订单一致，见[采购入库的订单优惠](#采购入库的订单优惠) |
| `scm_trade_doc_item.gross_price` | 优惠前含税单价（本位币），为空同单价（`price` 仍是扣除分摊后的成交单价） |
| `scm_order_item.return_share` / `return_share_status` | 不补货的退款已消耗的合同优惠（订单币）及核对状态。历史行未核对时阻止相关操作 |
| `scm_order_item.pricing_base_qty` / `pricing_base_amount` / `pricing_base_doc_id` | 本行最近一次重新计价时已履约的数量、金额和单据边界 |
| `scm_order_item.replenish_open_qty` / `replenish_open_amount` / `replenish_open_share` | 尚未补回的数量、合同金额和优惠。`replenish_qty` 是累计选择补货的数量，两者用途不同 |
| `scm_order_item.close_adjust_base` | 关单的本位币含税差额 |
| `scm_trade_doc_item.amount_fc` / `discount_share_fc` / `line_discount_fc` | 实际成交净额、实际整单优惠和行折扣的订单币金额 |
| `scm_trade_draft.revision` / `order_discount_base` | 草稿版本和采购入库手工优惠的本位币金额 |
| `scm_trade_draft_item.quoted_amount` / `quoted_discount_share` | 保存草稿时的行成交额和优惠，均为本位币 |
| `scm_trade_doc_item.discount_share` | 本行分摊的整单优惠（本位币，含税） |
| `scm_inquiry_supplier.whole_discount` | 询价单供应商的整单优惠承诺 |

`ScmTradeDoc.wholeDiscount`（直接开单时取隐式订单的优惠）、`ScmTradeDocItem.gift` 是非表字段，只用于列表、详情展示。

## 明细行折扣：`LineDiscounts`

issue #160。采购 / 销售订单、出入库直接开单（含草稿、小程序快速开单）的明细可填写**折扣率**（%，如 10 表示优惠 10%）或**折扣额**（本行合计，含税、单据币种），此时单价为折前单价：

- 折扣率时 折后单价 = round4(单价 × (100 − 折扣率) / 100)，折扣额时 折后单价 = round4((round2(数量 × 单价) − 折扣额) / 数量)；
- 行金额 = round2(数量 × 折后单价)，实际折扣额 = 折前金额 − 行金额；两者都填时按折扣率。纯计算在 `scm/service/LineDiscounts`，前端 `components/scm/lineDiscount.js` 同一规则（`lineCalc`，录入时后录入的为准，`discountPayload` 只提交一项）；
- 页面上单价、折扣率、折扣额、折后单价、金额联动（`LineDiscountCell`、`LineAmountCell`），改折后单价或金额时按差额反算折扣额（超过折前时视为改单价）。

**口径**：都是含税金额，与单价、整单优惠一致；报表中的行折扣按行税率折算为不含税。**顺序**：行折扣 → 促销 → 返利抵扣 → 整单优惠（整单优惠按行折扣、促销后的行金额分摊，`PromotionCalculator` 以行折扣后的单价为基础）。

| 位置 | 记录 |
| --- | --- |
| 订单明细 | `orig_price`（折前单价，有行折扣时为它，否则仍为促销前的单价）、`discount_rate`、`discount_amount`，表头 `line_discount`；编辑时单价按原价录入、折扣按记录的折扣额（能由折扣率算出相同金额时按折扣率，`discountFields`） |
| 出入库单明细 | `TradeLineDiscounts` 按历史已执行和已退回的折扣净额分配剩余额度。订单币记入 `line_discount_fc`，本位币记入 `discount_amount`。全部退货时按余额冲平 |
| 出入库草稿明细 | `scm_trade_draft_item.discount_rate` / `discount_amount`（录入值，填了折扣率时折扣额为空） |

- 最低销售价按行折扣后（促销、整单优惠前）的单价比较；订单变更改了数量或单价的行，折扣额按原价重算（`ScmOrderChangeService`）。
- 列表的**折扣金额**：订单为 行折扣 + 促销优惠 + 整单优惠（返利抵扣不计入，`orderDiscount`），出入库单为 行折扣 + 本单分摊的整单优惠（`tradeDiscount`）；**折扣比例** = 折扣金额 / (价税合计 + 折扣金额)；折扣金额、合计重量可列头排序。
- 进销存报表（汇总、单据列表）、经营分析的销售毛利单列「行折扣」（不含税，只用于查看，货款、净额、销售收入已是行折扣后的金额，后端不支持按它排序，「整单优惠」列口径不变）。
- 打印模板（`utils/printTemplates.js`）增加原价、折扣率、折扣额、重量列和行折扣、合计重量字段。
- 外部订单导入、报价转订单等由来源单据定价的不涉及行折扣。

## 分摊：`WholeDiscounts`

纯计算类，没有依赖：

```java
// 按金额比例分摊：每行减少 round2(优惠 × 行金额 / 合计)，尾差优先调整金额最大的一行，受可调余额限制，
// 结果合计精确等于 原合计 − 优惠；优惠为负或超过合计时抛 BizException
List<BigDecimal> allocate(List<BigDecimal> amounts, BigDecimal discount)

// 订单明细应用整单优惠：改写 amount、taxAmount、price（= amount / qty，4 位小数），
// origPrice 为空时记入优惠前单价，分摊额累加到 discountShare
void apply(List<ScmOrderItem> items, BigDecimal discount)
```

- **顺序固定**：促销（`ScmPromotionService`，折扣 → 满减 → 买赠）→ 返利抵扣 → 整单优惠。`ScmOrderPricingService.applyWholeDiscount(req, items)` 在订单新建、修改、直接开单生成隐式订单时最后调用；赠品行金额为 0，不参与分摊。
- **直接保存行金额**：分摊后行金额是权威值，单价只是 行金额 / 数量 的展示值（4 位小数，乘回去不一定等于行金额）。凡是需要金额的地方都取 `amount`，不要用 `qty × price` 重算。
- 草稿编辑时前端按 `origPrice` 回填单价，保存时整单重新应用促销、返利和整单优惠；限价（`checkPriceLimit`）按原价校验。
- 报价单（`ScmQuotationService`）只用 `allocate` 计算分摊后的税额和合计，明细单价不变；转订单时把 `wholeDiscount` 传给订单，由订单按同样规则分摊。报价审批的最低折扣率按「分摊后行金额 / (目录价 × 数量)」计算，与转成订单后的成交价一致。

## 显示口径：不改变价格体系

分摊只用于内部计算（部分出入库、退货、毛利、采购成本），**整单优惠不改变价格体系**（issue #43）：

- **明细显示优惠前**：订单、出入库单的明细、打印显示优惠前的单价和金额。订单改价取 `OrderLineAmounts.grossPrice(item)`，有未履约数量时按剩余优惠前金额计算，待补回部分先按原金额还原；出入库明细在生成时记录 `gross_price`（本位币，外币按单据汇率折算）和本行分摊额 `discount_share`，前端 `components/scm/scm.js` 的 `grossPrice(i)`（优先取 `grossPrice`，否则按订单口径计算）/ `grossAmount(i)` = `amount + discountShare` 统一换算；
- **合计处扣减**：出入库单记录本单分摊的优惠 `scm_trade_doc.discount_amount`（= 各行 `discount_share` 之和），详情 / 打印为「优惠前合计 − 整单优惠 = 优惠后合计」；订单为 `totalAmount + wholeDiscount` − `wholeDiscount`。打印模板的合计取优惠前合计（`print.name.grossTotal` / `discountedTotal`）；
- **退货**按正式单据的剩余成交余额计算。合同优惠用 `done_share − return_share` 与剩余可退数量分摊，实际退回的优惠按历史交易核算。详情分别显示「原单优惠分摊」和「退款金额」。
- **价格记忆、价格参考、供货价格**：`ScmPriceMemoryService` 登记 `COALESCE(gross_price, price)`；`ScmPricingMapper` 的销售 / 进货历史取 `COALESCE(i.gross_price, i.price)` 和 `amount + discount_share`，进货数量的均价同口径；`ScmSupplierPriceMapper` 的采购历史同样取优惠前单价。客户下次开单不会带出分摊后的零碎单价；
- **促销、返利抵扣**仍直接改变单价（成交价），按改变后的价格记忆；订单详情只在 `origPrice` 与优惠前单价不同时（有促销、返利）显示划线原价；
- **引用订单开单**时，`TradeDocItems.vue` 按明细顺序请求预览，展示优惠前单价、各行报价和优惠合计。即使总价不变也要保留各行的金额，供提交时逐行核对。

### 采购入库的订单优惠

issue #68：明细单价始终是订单 / 供应商送货单上的优惠前单价，不改单价；订单优惠作为整单减少应付，存货成本按各行金额比例冲减。引用订单的采购入库可以按供应商实际给的优惠修改本单的订单优惠：

- `TradeDocRequest.orderDiscount` 为含税、本位币金额。只有 `purchaseIn` 引用订单时可传。省略或传 `null` 表示按订单分摊，0 表示本次不优惠。范围为 0 到本次优惠前合计。
- `ScmTradeDocService.quote` 先按订单报价，再把本位币手工优惠整单除以汇率、舍入到分并限制在订单币合计内。全免时取完整订单币合计。`WholeDiscounts.allocate` 在两币种下分别分摊。旧草稿只有 `order_discount` 时按订单汇率换算。
- 合同消耗额与实际成交额分别记账。手工优惠改变本次实际应付、入库成本及可退金额，后续批次不把这次让利补扣回去。
- 无订单的小额采购用直接开单的整单优惠，直接开单传 `orderDiscount` 会被拒绝（`scm.error.orderDiscountNeedsOrder`）；只有采购入库可以修改（`scm.error.orderDiscountOnlyPurchaseIn`），销售出库的优惠由销售订单（审批）确定，出库时改会绕过审批，退货按原单计算。

升级脚本 `20261110_trade_discount_freight.sql` 按订单明细的分摊额回填已有出入库明细的 `gross_price`、`discount_share` 和单据的 `discount_amount`，并对含整单优惠的往来单位 × 物料重算价格记忆。

## 询价的整单优惠承诺

询价单录入供应商报价时可以填写整单优惠承诺（`scm_inquiry_supplier`：`inquiry_id` × `supplier_id` 唯一，`whole_discount` 按该供应商全部报价行 数量 × 单价 的合计计算，不能超过合计，`InquiryQuoteRequest.wholeDiscount`），重新录入时覆盖；详情接口返回 `offers`，比价表头显示「报价合计」和优惠。定标生成采购订单时 `ScmInquiryService.awardedDiscount` 计算带入订单的 `wholeDiscount`：全部中标取全额（不超过中标金额），部分中标按 round2(承诺 × 中标金额 / 报价合计)，再由订单按常规规则分摊。删除询价单时一并删除承诺。

## 分批出入库与退货：`OrderLineAmounts`

### 预览、保存与提交

`POST /scm/{kind}/preview` 供引用订单的采购入库、采购退货、销售出库和销售退货使用。需具备 `scm:{kind}:add` 或 `scm:{kind}:post` 权限。`kind` 依次为 `purchaseIn`、`purchaseReturn`、`salesOut`、`salesReturn`。例如一行订单分两个批次出库，请求 `POST /scm/salesOut/preview` 的 JSON 如下。

```json
{
  "orderId": 101,
  "items": [
    { "orderItemId": 201, "qty": 2 },
    { "orderItemId": 201, "qty": 3 }
  ]
}
```

- `TradePreviewRequest` 接受 1 至 500 行。`qty` 最多 4 位小数，预览时未填数量只回显价格。退货同步传 `replenish`，采购入库手工优惠传 `orderDiscount`。同一订单行拆行后依次扣减余额，不可将每一行都按起始余额计算。
- 响应 `data` 是与请求同序的 `Quote` 列表。`amount`、`discountShare`、`lineDiscount` 是本位币成交额、整单优惠和行折扣，带 `Fc` 的对应字段为订单币。另有 `price`、`grossPrice`、`defaultDiscountShare`、`currency`、`exchangeRate` 及 `taxAmount`。预览不占用履约余额。
- 提交 `TradeDocRequest` 时把各行 `amount` 按原顺序作为 `quotedLineAmounts`，合计作为 `quotedAmount`。修改数量、行顺序、优惠或补货选择后重新预览。后端按最新余额核对总额、行数和逐行金额。总额相等也不能交换两行报价。保存草稿与审核的版本约束见[草稿与审核](../architecture/integration#草稿与审核)。

### 履约、退货和补回

| 场景 | 核算依据 |
| --- | --- |
| 普通履约 | `OrderLineAmounts.outbound` 按本次数量和单价计算，部分履约限制在可分摊区间内，合同内最后一批结清剩余额度。允许超量的部分另按单价计价 |
| 退货 | `returned` 和 `returnShare` 按订单行剩余可退数量分配合同金额和合同优惠。`TradeReturnBalance` 根据正式单据取得实际可退余额。不能用当前单价或四位显示价格倒推 |
| 只退款 | 累加 `return_amount`、`return_share`，不把已经履约的优惠再分配给后续出入库 |
| 退后补收或补发 | 从已执行数量及金额、优惠中冲回并增加 `replenish_open_*`。下一次履约先补回冲减的原金额及优惠，再处理普通部分。旧库待补金额为空时按剩余合同推算，见[升级核对](../deploy/upgrade#业务一致性升级) |
| 旧记录和外币 | 原币行金额缺失时，按单据原币合计及各行本位币金额分摊。逐次扣减两币种的成交额、优惠、行折扣和相同税率的税额，最后一笔取余额。汇率或税率变化时按本次规则折算或计税 |

并发过账、变更生效和关单都要在订单锁内重新读取履约明细。扩展导入、扫码或移动端入口时，复用报价与过账服务，不要把预览响应作为可以直接入账的余额。

## 订单变更：重新分摊

`ScmOrderChangeService` 按 `OrderLineAmounts.reallocate(lines, discount)` 计算变更后的每一行：

- 变更按行判断。只改交期或其他行，原行保留待补余额。修改本行数量或单价时，以已执行数量、金额为基准，待补部分并入未履约数量重新计价。
- 只调整整单优惠时，先扣除已履约成交额与已消耗的优惠，再分摊未履约部分。曾改价的行不能用新旧成交额的混合均价重算历史。
- 剩余的优惠 = 新的整单优惠 − 已消耗的分摊额 − 不变行的分摊额，用 `WholeDiscounts.allocate` 按未出入库部分的金额比例分摊；剩余优惠小于 0 时抛 `scm.error.wholeDiscountBelowDone`，超过未出入库部分金额时抛 `scm.error.wholeDiscountExceedsOpen`；
- 提交时试算，审批通过**生效时按届时的出入库情况重新计算**（审批期间可能又有出入库）。

没有整单优惠的订单也走同一路径（优惠为 0）：已出入库部分不受改价影响。前端 `OrderChangeDrawer.vue` 的 `newTotal` 是同口径的试算，有优惠时列名改为「新优惠前单价」「优惠前金额」。

审批变量（`ScmFlowBusinesses`）：采购 / 销售订单 `wholeDiscount`；订单变更 `wholeDiscount`（变更后）、`wholeDiscountDelta`；销售报价 `wholeDiscount`、`wholeDiscountRate`（优惠 / 优惠前合计，%）。小程序审批详情中这几个变量全为 0 时不显示。

## 关闭时的尾差：`ScmOrderCloseAdjuster`

`ScmOrderService.close` 锁定订单、改为已关闭后调用 `closeAdjuster.adjust(order)`（`Propagation.MANDATORY`，与关闭同一事务）：

1. 按行核对履约金额。普通部分履约按合同内执行比例结算。重新计价的行保留基准数量和金额，只对变更后的剩余合同计算实际履约比例。不能只看整单版本号，已退款的部分不再计价。
2. 同时核对合同余额、实际过账余额、订单币和本位币及税额。分别记录原币 `close_adjust`、本位币 `close_adjust_base` 和不含税调整 `close_adjust_net`。例如全免入库不能再冲出负的采购成本。
3. 采购调整通过 `ScmTradeDocItemMapper.selectWmsDocs` 找入库单。冲减优先使用较新的入库金额，单笔最低为零，未冲完的金额再向前分配。
4. 合计原币、本位币或税额有差异时，在同一事务中发布 `OrderCloseAdjustedEvent`。

fin 的 `FinBillService.onOrderCloseAdjusted` 生成应收 / 应付单，来源 `BillSource.ORDER_ADJUST`（字典 `fin_bill_source`「订单尾差调整」），正数蓝字、负数红字，日期为关闭当天（`periodGuard.checkOpen`，期间已结账时关闭失败），到期日按往来单位账期，外币订单带币种、汇率和原币金额。凭证：应收 借 应收账款 / 贷 主营业务收入（按物料分类）、销项税额；应付 借 存货（按物料分类，取 `close_adjust_net`）、进项税额 / 贷 应付账款。月末成本核算通过 `FinCostSourceMapper.selectPurchaseAdjusts` 把采购尾差计入调整单日期所在期间的采购金额（不影响数量），总账存货与成本核算一致。

订单没有反关闭；关闭后的退货只能退款（`scm.error.closedOrderNoReplenish`）。

## 直接开单的买赠：`DirectGifts`

销售出库直接开单时，隐式订单按促销规则生成赠品行（`gift = 1`，单价 0），出库明细要对应到这些赠品行：

- 请求中带了赠品行（`TradeDocItemRequest.gift = true`）：各赠品物料的数量合计须等于促销计算的数量（`scm.error.giftQtyMismatch`），按顺序对应到订单赠品行，必要时拆行、序列号随数量拆分；没有适用的买赠时报 `giftNotApplicable`，物料不符报 `giftNotInPromotion`；
- 请求中没有赠品行：从表头仓库按先到期先出（排除已过期、冻结）自动选择库位批次补上，库存不足报 `giftStockShort`，赠品需要序列号报 `giftNeedsSerial`；
- 赠品行只能用于销售出库直接开单（`giftOnlySalesOut`），不能只有赠品（`directDocNeedsGoods`）。

赠品随单出库扣库存、结转成本，应收不含赠品；价格记忆不登记单价为 0 的赠品行。前端 `components/scm/giftRows.js` 的 `syncGifts(items, gifts, warehouseId)` 按 `/scm/promotion/preview` 的结果把赠品同步到明细末尾：数量与促销一致的赠品保留用户选的库位批次，其余按先到期先出重新带出（库存不够时剩余数量留在最后一行），促销中已没有的赠品行删除；`TradeDocItems.vue` 在商品、数量、单价、客户、日期变化时重新预览，表头仓库变化时重新选择赠品库位。小程序快速开单（`lemon-mp` 的 `pkg-wms/sale/gifts.js`）规则相同。

## 前端

- `components/scm/WholeDiscountBar.vue`：`<WholeDiscountBar v-model:value="form.wholeDiscount" :total="优惠前合计" :symbol="symbol" />`，显示合计、优惠输入（不超过合计）、「抹零」下拉（抹去分 / 角分 / 个位：把优惠后合计按分的整数向下取整到 0.1 / 1 / 10，差额累加到优惠）和优惠后合计。只负责录入，分摊在后端完成；
- `total` 要与后端的分摊基数一致：销售订单有促销预览时为预览的成交价按行舍入后求和（`OrderForm.vue` 的 `discountBase`），直接开单为合计 − 促销优惠（`TradeDocItems.vue`），报价为明细合计；
- 列表显示优惠：`$t('scm.wholeDiscount.value', { amount })`；详情、打印的明细用 `grossPrice` / `grossAmount`，合计处列出优惠前合计、整单优惠（出入库单读 `discountAmount`）、优惠后合计；订单详情的「关闭尾差调整」读 `detail.closeAdjust`；
- 直接开单只在不引用订单时提交 `wholeDiscount`（`TradeDocForm.vue`），引用订单时按订单已分摊的金额出入库。

## 其他入口

- **智能录入**：`ScmExtractSupport` 的提取字段增加 `wholeDiscount`（「整单优惠、抹零或折让金额」），提示词要求明细填优惠前单价，合计校验按优惠后的金额；
- **外部订单导入**：`ScmOrderImportService` 支持「整单优惠」列，同一外部单号各行相同或只填一行（`scm.error.importWholeDiscountMismatch`）；
- **经销商门户**：下单不能填优惠（价格取价目表），内勤在审核前编辑草稿订单填写；
- **报表**：进销存报表、经营分析的销售毛利把整单优惠单独列出：货款（优惠前，行金额 + 不含税的 `discount_share`）− 整单优惠 = 净额（成交金额），明细可把整单优惠作为底部调整行（issue #93，见[明细的调整项显示方式](./jxc-report#明细的调整项显示方式)）；价格参考类查询改取优惠前单价；收付款折让、冲账单、订单尾差调整只调整应收应付，只体现在资产状况中，见[进销存报表开发](./jxc-report)。

## 扩展时注意

::: warning 注意
- 新增会改写订单行金额的逻辑（例如新的折扣类型）时，放在 `WholeDiscounts.apply` 之前，保持「整单优惠最后」的顺序，并同步修改 `OrderForm.vue` 的分摊基数；
- 新的出入库来源（如新的移动端入口）必须走 `ScmTradeDocService` 回写订单，不要自己按 `qty × price` 生成应收应付，否则累计金额会与订单行金额差几分钱；
- 订单行上新增需要累计的金额字段时，用 `ScmOrderItemMapper` 中的原子累加 SQL（`col = col + #{delta}`），并在锁定订单之后执行。
:::
