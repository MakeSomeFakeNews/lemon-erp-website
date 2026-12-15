---
order: 20.8
---

# 企业信息与税务开发

「系统管理 → 企业信息」（issue #146）每个租户保存一份企业基本信息：企业名称、纳税人识别号、法定代表人、注册地址、电话、开户行、银行账号，以及**纳税人类型**和**会计制度**。前者供打印抬头、发票等统一读取，后两者影响进项税额的处理和会计科目表。用户手册见 [企业信息](/manual/system/company)、[财务管理 · 企业信息与税务](/manual/fin/#企业信息与税务)。

## 数据与接口

| 项目 | 说明 |
| --- | --- |
| 表 | `sys_company`，每个租户一行（唯一键 `uk_company_tenant (tenant_id)`）：`name`、`tax_no`、`legal_person`、`address`、`phone`、`bank_name`、`bank_account`、`taxpayer_type`（`GENERAL` / `SMALL`，默认 `GENERAL`）、`accounting_standard`（`ENTERPRISE` / `SMALL_BUSINESS`，默认 `ENTERPRISE`） |
| 服务 | `SysCompanyService`（system 模块）实现 `framework/company/CompanyProfileProvider`，按租户缓存 `company:{租户ID}`（12 小时，保存时立即清理一次、事务提交后再清理一次，已登记到缓存监控） |
| 接口 | `SysCompanyController`：`GET /system/company` 读取（`sys:company:list`，返回 `CompanyView`，带 `fallbackName` 即名称留空时显示的租户名称）；`PUT /system/company` 保存（`sys:company:edit`，`@OperLog`，返回保存后的 `CompanyView`）；`GET /system/company/standard-check?standard=` 检查能否切换会计制度（`sys:company:edit`，返回 `{ allowed, reason }`，页面选择不同制度时调用）。其他页面需要的企业名称、税号随 `/auth/info` 返回，不需要本页面的权限 |
| 校验 | `CompanyRequest`：名称最长 128，纳税人识别号 `^\s*([0-9A-Za-z]{15,20})?\s*$`（统一社会信用代码 18 位，保存时去空格转大写），法定代表人 / 电话 / 银行账号 64，注册地址 255，开户行 128；纳税人类型、会计制度必填。清空的字段也写回（用 `lambdaUpdate().set(...)`，`updateById` 不更新 null） |
| 菜单 | 系统管理下「企业信息」（355，`system/company/index`）与按钮「企业信息修改」（3550）；普通用户只读，超级管理员拥有全部菜单，租户管理员随套餐 |
| 当前用户 | `GET /auth/info` 返回 `company`（`SysCompanyService.display()`，名称未填写时为租户名称），前端 `store/user` 的 `company`、小程序 `store/user.js` 的 `companyName`；页面保存后直接更新 `userStore.company` |
| 新租户 | `SysCompanyTenantInitializer`：企业名称为租户名称，一般纳税人，会计制度取平台的（新租户的科目表从平台复制，两者一致） |
| 账套初始化 | `sys_company` 在 `SysTenantDataCleaner` 中声明为保留 |

前端页面 `views/system/company/index.vue`，接口 `api/system/company.js`，语言包 `system.company.*`；枚举常量 `TaxpayerType`、`AccountingStandard` 由 `npm run gen:enums` 生成。

## CompanyProfileProvider 契约

业务模块不访问 `sys_company`，一律注入 framework 契约读取：

```java
public interface CompanyProfileProvider {
    /** 当前租户的企业信息，没有保存过时为默认值（一般纳税人、企业会计准则） */
    CompanyProfile current();
    /** 显示用的企业名称：企业信息中的名称，未填写时为租户名称（未开启 SaaS 模式时可能为空） */
    String companyName();
    /** 当前是否小规模纳税人（进项税额计入成本） */
    default boolean smallScale() { return current().smallScale(); }
    /** 当前的会计制度 */
    default AccountingStandard accountingStandard() { return current().accountingStandard(); }
}
```

`framework/company` 包中还有 `CompanyProfile`（record）、`TaxpayerType`、`AccountingStandard` 和 `AccountingStandardHandler`。已有的使用方：打印抬头、发票（手工登记填写本企业信息、导入时按税号识别方向）、出入库单（`ScmTradeDocService` 判断进项税是否计入成本）、应收应付单（`FinBillService.newBill` 记录 `small_scale`）、固定资产、增值税结转、科目换算（`FinAccountService`）。

切换会计制度需要处理本模块数据的，实现 `AccountingStandardHandler`：

```java
public interface AccountingStandardHandler {
    /** 校验能否切换到 target（如已有凭证时不能切换），不能时抛 BizException */
    void checkStandardChange(AccountingStandard target);
    /** 切换到 target：如按所选制度重新初始化科目表 */
    void applyStandardChange(AccountingStandard target);
}
```

`SysCompanyService.save` 在同一事务中先对全部实现调用 `checkStandardChange`，再调用 `applyStandardChange`，最后保存企业信息；`checkStandard` 只调用校验并把异常消息作为 `reason` 返回。实现方依赖系统模块的服务，`SysCompanyService` 用 `ObjectProvider<AccountingStandardHandler>` 延迟获取，避免循环依赖。目前只有财务模块的 `FinAccountTemplateService` 实现。

## 纳税人类型

小规模纳税人的进项税额不能抵扣、计入成本。纳税人类型可以随时修改，**只影响之后的业务**：出入库单在审核时、应收应付单在生成时记录当时的类型，已有单据、凭证和库存成本不变。

| 环节 | 实现 |
| --- | --- |
| 采购入库 / 退货 | 审核时 `kind.getOrderKind() == OrderKind.PURCHASE && companyProfile.smallScale()` 记录 `scm_trade_doc.tax_in_cost`；`ScmStockCosts.enrich(..., taxInCost, ...)` 的成本单价按含税金额（`grossPrice`：价税合计 / 数量，入库再加分摊运费，`withFreight` 不扣税额），退货按含税单价冲减。详情（`TradeDocDetail.vue`）对 `taxInCost` 的单据显示「进项税计入成本」标签 |
| 月末成本核算 | `FinCostSourceMapper.xml` 的 `selectTradeSums`、`selectCostEvents` 对 `tax_in_cost = 1` 的单据取含税金额；采购订单尾差调整单 `small_scale = 1` 时按含税差额（`close_adjust × 汇率`）计入 |
| 项目领料 | `PmCostMapper.xml` 的 `selectUnitCosts` 在没有成本核算单价、按采购均价估算时同样取含税金额 |
| 应收应付单 | `FinBillService.newBill` 记录 `fin_bill.small_scale`；生成凭证时：采购入库 / 退货借存货（净额 + 税额），订单尾差调整借存货（含税），费用类应付借费用（含税），都不记进项税额；采购返利（`REBATE`）按含税金额全部贷采购返利对方科目；应收单的税额贷 `AccountRole.SMALL_VAT`（预置 222108「应交增值税（小规模纳税人）」）而不是 `OUTPUT_VAT` |
| 固定资产 | `FinAssetService` 新增时，小规模纳税人且填写了税额：原值 = 原值 + 税额，按含税原值计提折旧，应付单 / 购置凭证不含税额 |
| 增值税结转 | `FinTaxService`：一般纳税人部分按销项 / 进项余额相抵结转未交增值税；小规模纳税人部分取本期应收单凭证在 222108 上的贷方净额（`FinVoucherEntryMapper.sumPeriodCreditBySource`，来源 `AR`）作为应纳税额，**不结转**（缴纳时手工凭证借 222108）；两者之和计提附加税费。两部分按科目计算、不看当前类型，年度中途变更的期间也正确；`VatResult` 增加 `smallVat`。只有小规模纳税人的增值税且附加税费率都为 0 时报 `fin.error.vatNothingToTransfer` |
| 结账检查 | `FinCloseCheckService`：有销项税额余额或 `taxService.smallVat(period) > 0` 时检查是否已结转 |

「凭证科目设置」按 `AccountRole.taxpayerType()` 默认隐藏不适用当前纳税人类型的增值税用途（只影响显示，取科目不受限制），见 [模块集成 - 自动凭证的科目](../architecture/integration#自动凭证的科目)。

改为小规模纳税人后应在业务参数中把默认税率（`scm.defaultTaxRate`）改为征收率，企业信息页面在默认税率高于 3% 时提示（`useBizRules` 读取）。

## 会计制度

程序中的预置科目编码一律按**企业会计准则**书写：`AccountRole` 的默认科目、财务报表和现金流量表的取数科目（`FinancialTemplate`）、报销 / 资产 / 易耗品页面的费用科目前缀、AI 报销识别的费用科目。小企业会计准则下由 `fin/model/AccountCodes` 换算：

- 所有者权益、成本、损益类的一级编码首位减 1（4、5、6 开头 → 3、4、5 开头），如 4103 本年利润 → 3103、5101 制造费用 → 4101、5401 合同履约成本 → 4401 工程施工、6001 主营业务收入 → 5001、6602 管理费用 → 5602，下级科目随一级换算；
- 小企业会计准则没有合同负债，2205 → 预收账款 2203；
- `AccountCodes.of(制度, 企业会计准则编码)`、`toEnterprise`（逆运算）、`convert(from, to, 编码)`。

后端取预置编码用 `FinAccountService.presetCode / presetCodes`（自动凭证取预置科目用 `presetAccount`：换算后经 `presetLeafCode` 在科目表中依次取存在的编码，后来增加的预置明细科目如 141101 / 141102 在没有建立的租户中沿用上级 1411），前端 `AccountSelect` 的 `prefix` 经 `GET /fin/account/preset-codes` 换算；现金流量表按企业会计准则编码归类，执行小企业会计准则时先换算回企业会计准则编码。新增代码中需要写预置科目编码时，按企业会计准则书写并经上述方法换算，不要按制度分别写死。

**科目模板**：`fin/account-templates/ENTERPRISE.txt`（与 `init.sql` 预置科目一致）和 `SMALL_BUSINESS.txt`，每行 `编码|名称|类别|余额方向|辅助核算`，上级按编码确定。两份模板都包含 222108，以及周转材料 1411 下的 141101 包装物、141102 低值易耗品。集成测试 `CompanyInfoTests` 检查两种制度下全部 `AccountRole` 都能取到科目。

**切换**（`FinAccountTemplateService` 实现 `AccountingStandardHandler`）：

1. `checkStandardChange`：没有凭证、科目期初，也没有使用科目的业务单据（`FinAccountMapper.countUsedInBooks`：凭证分录、科目期初、应收应付单费用科目、收付款、冲账单、其他收支、预收预付、易耗品领用、票据操作、账户调拨、银行对账单、报销、借款与还款、固定资产、预算、出入库单 / 草稿的运费账户、调拨单费用账户），否则报 `fin.error.standardChangeAccountsUsed`；
2. `applyStandardChange`：在同一事务中按模板重建科目表；凭证科目设置恢复默认；资金账户、收支类别的科目按编码换算对应（资金账户绑定的自建明细科目按原名称在新科目表中新建），对应不上的收支类别清空科目。

已有凭证后不能切换，可以先用账套初始化清空业务数据。

## 发票

- 手工登记（`FinInvoiceService.fillParties`）：销项的销售方、进项的购买方填本企业的名称（`companyName()`）和税号，对方填客户 / 供应商的名称和税号；
- 导入（数电票 XML、发票清单）：前端在企业信息填写了税号时（`detectableKind()`）显示「按本企业纳税人识别号逐张识别」，勾选时不传 `kind`，`detectKind(销售方税号, 购买方税号)` 逐张判断（销售方是本企业为销项，购买方是本企业为进项，比较时去空格转大写），都不是时该行报错；传了 `kind` 但与税号判断不一致时只放进 `InvoiceImportResult.warnings`（`fin.text.invoiceSellerIsSelf` / `invoiceBuyerIsSelf`），不强制；导入失败时前端把 warnings 与错误一起列出。`ImportModal` 增加插槽 `extra` 放导入选项。

## 升级

升级脚本 `sql/upgrade/20261206_company_info.sql`：建 `sys_company` 并为平台和已有租户各建一行（一般纳税人、企业会计准则），企业名称取原打印模板通用设置（`_common`）的公司名称后删除该设置；`scm_trade_doc.tax_in_cost`、`fin_bill.small_scale`（已有单据为 0）；各租户在 2221 下增加 222108；菜单与授权。见 [升级说明](../deploy/upgrade)。
