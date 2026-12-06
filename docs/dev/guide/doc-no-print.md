---
order: 5
---

# 单据编号与打印

本页介绍新单据如何生成单据编号、如何接入「系统管理 → 编码规则」和「系统管理 → 打印模板」，以及后端用 JasperReports 生成 PDF 的打印机制。示例沿用 [新增一个业务模块](./new-module) 中的用车申请。

## 单据编号

### 取号：DocNoService

所有模块的单据编号都由仓库模块的 `com.lemon.erp.modules.wms.service.DocNoService` 生成（因此需要取号的模块要依赖 `lemon-wms`）：

```java
@Transactional
public Long create(CarRequestForm form) {
    OaCarRequest request = new OaCarRequest();
    request.setRequestNo(docNoService.next(OaCarRequestService.DOC_NO));   // 如 YC202610160001
    ...
}
```

`next(规则标识)` 的处理：

1. 按规则标识取当前租户的编码规则（「编码规则」页面修改过的规则），没有修改过时取 `DocNoCatalog` 中声明的默认规则，未声明的标识按「标识 + yyyyMMdd + 4 位当天流水」处理；
2. 按「规则 + 日期周期」得到流水键，在流水表中条件更新加 1，第一次使用时插入（并发插入冲突时重试加 1）；
3. 按规则格式化为编号。

`next` 声明为 `@Transactional(propagation = Propagation.MANDATORY)`，**必须在事务中调用**：流水行被锁到事务结束，单据保存失败时流水号一并回滚，不会跳号；并发取号也不会重复。所有模块共用同一张流水表，规则标识各不相同。

### 声明：DocNoCatalog

每个模块在 `service/<模块>DocNos` 中把自己的单据编号类型声明为 `DocNoCatalog` Bean，「编码规则」页面据此按模块分组列出可配置的单据（`@Order` 决定模块在页面中的顺序）：

```java
@Configuration
public class ScmDocNos {

    /** 供应商、客户编码规则标识：新增时编码留空则自动生成 */
    public static final String SUPPLIER = "GYS";
    public static final String CUSTOMER = "KH";

    /** 单据编号规则标识 */
    public static final String REQUISITION = "QG";
    public static final String INQUIRY = "XJ";
    // ...

    @Bean
    @Order(1)
    public DocNoCatalog scmDocNoCatalog() {
        List<DocNoCatalog.Type> types = new ArrayList<>();
        // 模块名、单据名写消息键（登记在 scm.properties / scm_en.properties），编码规则页面按请求语言显示
        types.add(doc(REQUISITION, "scm.label.purchaseRequisition"));
        types.add(doc(INQUIRY, "scm.label.rfq"));
        types.add(doc(ScmTenderService.DOC_NO, "scm.label.tender"));
        // 订单、出入库按种类枚举逐个登记，前缀和名称定义在枚举中
        Arrays.stream(OrderKind.values()).forEach(k -> types.add(doc(k.getPrefix(), k.getLabelKey())));
        // ...
        types.add(master(SUPPLIER, "scm.label.supplierCode"));
        types.add(master(CUSTOMER, "scm.label.customerCode"));
        return new DocNoCatalog("scm.label.supplyChainManagement", types);
    }
}
```

| 工厂方法 | 默认格式 | 适用 |
| --- | --- | --- |
| `Type.doc(key, name)` | 前缀 + `yyyyMMdd` + 4 位流水，每天重置 | 单据 |
| `Type.master(key, name)` | 前缀 + 6 位流水，不重置 | 主数据（物料、供应商、客户）：新增时编码留空则自动生成 |
| `new Type(key, name, dateFormat, seqLength, resetCycle)` | 自定义 | 其他 |

`key` 既是规则标识，也是默认前缀，与 `docNoService.next(key)` 的参数一致，**定义为常量**，取号时引用常量（如 `docNoService.next(FinDocNos.LOAN)`、`docNoService.next(ScmPurchaseContractService.DOC_NO)`），不在调用处写字符串；常量放在本模块的 `XxxDocNos` 或单据的 Service 中，按种类区分前缀的单据（订单、出入库）把前缀定义在种类枚举中。已使用的模块顺序：scm 1、wms 2、mes 3 和 4、fin 5、crm 6、hr 7，新模块取更大的值。

页面上可以修改：前缀、日期格式（`yyyyMMdd`、`yyMMdd`、`yyyyMM`、`yyMM`、`yyyy`、不含日期）、流水位数、重置周期（每天、每月、每年、不重置）。校验规则：日期部分至少要精确到重置周期（如按天重置时日期不能只到月，否则编号会重复）、前缀不能与其他单据重复。修改只影响之后的新编号；编码规则按租户保存。

## 单据打印

单据打印由后端用 JasperReports 生成 PDF：页面把单据组装为统一的结构，前端按「系统管理 → 打印模板」中的配置调整后提交给后端，后端排版、分页后返回 PDF，在预览窗口中打印或下载。使用方法见用户手册 [打印模板](/manual/system/print-template)。

### 整体流程

1. 页面调用 `utils/print.js` 的 `printDocs(doc, 标题, 模板标识)`；
2. `toPrintDoc` 把页面组装的单据规范化：表头字段、签字栏转为 `{ key, label, value }`，明细行转为「列标题 → 文本」，所有值转为字符串；
3. 读取当前租户已保存的打印模板（`GET /system/print-template`，首次打印时加载并缓存在前端）；该单据有多份启用的[打印格式](#多份打印格式)时先弹出格式选择，按选中格式的配置套用（只有一份时直接用它）；`applyTemplate` 按模板隐藏、排序、改名表头字段 / 明细列 / 签字栏，设置列宽和是否显示公司名称（名称由 `defaultCompanyName()` 取自企业信息）；`layoutOf` 把模板的纸张设置换算为 `layout`（宽、高、页边距 mm，字号 pt，已按纸张方向换算）；
4. `POST /system/print/pdf`，请求体为 `{ type, formatId, title, layout, docs, overlay }`（`PrintRequest`），前端超时 120 秒；
5. 后端 `modules/system/print/PrintService` 校验、规范化后选择版式：上传了 JRXML 的单据（带 `formatId` 时取该格式的 JRXML）按 JRXML，启用了套打的按套打定位，否则由 `PrintDesigner` 按单据结构和纸张生成默认版式；编译、填充、导出 PDF；
6. 前端把返回的 PDF 显示在 `components/print/PrintPreview.vue`（挂在 `App.vue` 中的全局预览窗口，使用浏览器内置的 PDF 阅读器），用户点「打印」或「下载 PDF」。

单据数据始终由页面组装（页面上已有、已按查看权限和数据权限取到的数据），打印接口只负责排版，所以 `POST /system/print/pdf` 不设菜单权限，登录用户都可以调用。打印按钮一般也不单独设权限，有查看权限即可打印。

### printDocs

```js
import { printDocs } from '@/utils/print'

printDocs(doc, '打印任务标题', '模板标识')
```

| 参数 | 说明 |
| --- | --- |
| `docs` | 一张单据对象或数组。多张时合并为一个 PDF，每张单独分页、单独编页码（工资条除外） |
| `title` | 打印任务标题，也是 PDF 的文档标题和下载时的文件名 |
| `type` | 打印模板标识（`PRINT_TYPES` 中的 `key`）。不传时不套用模板，按默认版式（A4 纵向、页边距 10mm、字号 10pt）打印 |

单据对象的结构：

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `title` | string | 单据名称，如「记账凭证」 |
| `no` | string | 单号，显示在标题下方（`No. 单号`） |
| `fields` | `[标签, 值, 是否整行][]` | 表头字段，每行三个，第三项为 `true` 时独占一行 |
| `columns` | `{ title, id?, key?, value?, align?, width? }[]` | 明细列：`key` 取行的字段，或 `value(row, index)` 计算；`align: 'right'` 右对齐；`width` 列宽（mm），一般不在代码中写，由打印模板设置（财务报表这类固定版式的报表在代码中给出默认列宽）；`id` 为打印模板匹配用的标识，默认同 `title`，同一张单据中有同名列时用它区分（如资产负债表左右两栏都有「行次」「期末余额」，右栏的 `id` 为「行次（右）」「期末余额（右）」，打印出来的列名仍是 `title`） |
| `rows` | object[] | 明细行 |
| `totals` | object | 合计行 `{ 列 key: 值 }`，按列的 `key` 对应到列上（没有 `key` 的列不能放合计值）；第一列没有值时显示「合计」 |
| `sections` | `{ title, columns, rows }[]` | 主明细之后的其他明细表（如生产任务单的工序），最多 5 个 |
| `signs` | array | 签字栏，元素为名称字符串或 `[名称, 值]`，如 `['审核', ['制单', '张三']]` |
| `note` | string | 备注，显示在明细之后 |
| `slip` | boolean | 条状单据（工资条）：一页连续打印多条，之间用虚线分隔，每条不跨页拆开 |

表头字段、明细列（有 `id` 时为 `id`）、签字栏的**中文名称就是它们的标识（匹配键）**：打印模板按名称匹配配置，套打按名称定位，上传的 JRXML 按名称取值（`$P{FIELDS}.get("供应商")`、`$F{物料名称}`）。因此同一张单据中的名称不要重复，也不要随意修改已有单据的名称，否则用户保存过的模板会对应不上。

**多语言**：匹配键始终是中文名称（`locales/zh-CN/print.js` 的 `name`），与界面语言无关，同一个模板、同一个 JRXML 在中英文界面下都能用；显示和打印出来的名称按界面语言。页面中组装单据时，名称直接写 `t()` 翻译后的文字即可：`toPrintDoc` 先按 `print.name` 的译文、再按全部语言包反查回中文匹配键（只接受该单据在 `PRINT_TYPES` 中登记过的名称）。反查不唯一或不是登记的名称时，用显式匹配键：字段 `[显示名称, 值, 是否整行, 匹配键]`、签字栏 `[显示名称, 值, 匹配键]`、明细列 `{ title, id: 匹配键 }`。详见 [国际化 → 打印](./i18n#打印)。

真实示例（`components/fin/VoucherDetail.vue`）：

```js
printDocs({
  // 打印模板按中文名称匹配，非中文界面下按译文名称打印
  title: t('fin.voucherDetail.title'),
  no: d.voucherNo,
  fields: [
    [t('common.field.date'), d.voucherDate],
    [t('fin.voucherDetail.printPeriod'), periodText(d.period)],
    [t('fin.voucherDetail.printAttachment'), t('fin.voucherDetail.attachmentN', { n: d.attachmentCount ?? 0 })]
  ],
  columns: [
    { title: t('fin.voucherDetail.summary'), key: 'summary' },
    { title: t('fin.voucherDetail.account'), value: (e) => `${e.accountCode} ${e.accountName}` },
    { title: t('fin.voucherDetail.deptAux'), key: 'deptName', value: auxText },
    { title: t('fin.voucherDetail.debit'), key: 'debit', value: (e) => moneyOrBlank(e.debit), align: 'right' },
    { title: t('fin.voucherDetail.credit'), key: 'credit', value: (e) => moneyOrBlank(e.credit), align: 'right' }
  ],
  rows: d.entries,
  // 大写金额只在中文界面打印
  totals: { summary: t('common.field.total'), deptName: isZh() ? moneyUpper(d.totalDebit) : '', debit: formatMoney(d.totalDebit), credit: formatMoney(d.totalCredit) },
  signs: [
    [t('fin.voucherDetail.signPrepared'), d.createByName],
    [t('fin.voucherDetail.signApproved'), d.auditByName],
    [t('fin.voucherDetail.signPosted'), d.postByName],
    t('fin.voucherDetail.signManager')
  ]
}, `${t('fin.voucherDetail.title')} ${d.voucherNo}`, 'fin.voucher')
```

「部门 / 辅助」列同时写了 `key` 和 `value`：明细行的值由 `value` 计算，`key` 只用于让合计行的大写金额对应到这一列。

物料明细的通用列可以用 `materialColumns()`（序号、物料编码、物料名称、规格型号、单位，标题按界面语言、匹配键为中文名称）。

公司名称显示在标题上方，取「系统管理 → 企业信息」（`sys_company`，issue #146）的企业名称：当前用户信息 `GET /auth/info` 的 `company`（`SysCompanyService.display()`，名称未填写时已换成租户名称）保存在 `store/user` 的 `company`，`utils/print.js` 的 `defaultCompanyName()` 依次取企业名称 → SaaS 模式下的租户名称 → 构建时的环境变量 `VITE_COMPANY_NAME` → 默认名称（`print.common.defaultCompany`：中文「柠檬ERP」、英文「Lemon ERP」）；小程序（`lemon-mp/src/store/user.js` 的 `companyName`、`pkg-wms/print.js`）同样。单据模板中关闭「显示公司名称」时不显示。原打印模板「通用设置」（模板标识 `_common`，`{ companyName }`）已由升级脚本 `20261206_company_info.sql` 迁移到企业信息并删除，`SysPrintTemplateService` 不再接受保存该标识（`system.error.invalidTemplateKey`），前端去掉了 `COMMON_KEY` 和 `applyTemplate` 的第三个参数。

### 默认版式

没有上传 JRXML、也没有启用套打时，`PrintDesigner` 按单据的结构（有哪些表头字段、明细列、签字栏）和纸张生成 Jasper 设计：

| 位置 | 内容 |
| --- | --- |
| 页眉（每页） | 公司名称、标题、单号、表头字段（每行三个） |
| 列头（每页重复） | 明细列标题，灰底 |
| 明细 | 每行一条，带边框，同一行等高，长文字自动换行 |
| 明细之后 | 合计行、其他明细表（表格组件，跨页时重复列头）、备注，放不下时只把放不下的部分移到下一页 |
| 页脚 | 末页：签字栏 + 页码；其他页：页码（「第 x 页 / 共 y 页」） |

- 列宽：模板中设置了宽度（mm）的列按设置；其余列按内容长度（列名和各行文字中最长的，中文算 2 个字符，最多按 30 个字符计）分配剩余宽度，不窄于列名；固定列宽合计超出纸张时按比例缩小；
- 工资条（`slip`）：所有条目合并为一个报表，每条一个明细区（表头字段每行四个），条目之间用虚线分隔，不跨页拆开；
- 纸张（`PrintLayout`）：宽 50~1000mm、高 50~2000mm，页边距 0~40mm，字号 6~24pt。打印模板中可选 A4、A5、B5、241mm 连续纸一 / 二 / 三等分（241 × 280 / 140 / 93）和自定义尺寸（`printTemplates.js` 的 `PAPERS`）；
- 编译后的报表按设计内容（生成的 JRXML 的 SHA-256）缓存在本机内存中，最多 256 个，同样结构、同样纸张的单据只编译一次。`JasperReport` 不可序列化，所以不经过 `CacheService`，多实例部署时各自编译。

### 字体

`PrintContext` 创建打印专用的 Jasper 环境：

- PDF 中的文字使用 PDF 阅读器内置的宋体（`STSong-Light`，编码 `UniGB-UCS2-H`），**不嵌入字体文件**，PDF 体积小，服务器也不需要提供字库给 PDF；
- 排版时需要测量文字宽度来换行，优先用 Java 逻辑字体 `SansSerif`（会回退到系统中文字体），不能显示中文时找一个能显示中文的系统字体；服务器上没有任何中文字体时按 JVM 默认字体测量（应用启动时日志警告「服务器没有能显示中文的字体……」），中文宽度偏窄，换行可能不准确。**部署的服务器应安装中文字体**（如 `fonts-noto-cjk`），见 [生产环境配置](../deploy/production#中文字体)；
- 宋体、黑体、微软雅黑、仿宋、楷体、PingFang SC、Noto Sans SC、思源黑体等常用字体名都注册为同一套字体，用 Jaspersoft Studio 设计的模板中选了这些字体也能正常输出中文；
- 报表表达式用 JDT（ECJ）编译：`javac` 在 Spring Boot 可执行 jar 中找不到 Jasper 等依赖的类。

### 名称与值：表达式安全

Jasper 报表中的表达式是 Java 代码，在服务器上编译执行。默认版式中要把字段名、列名写进表达式（如 `$P{FIELDS}.get("供应商")`），因此：

- **名称经过过滤才写入表达式**：`PrintService.normalize` 对表头字段、明细列、签字栏、明细表标题的名称调用 `safeName`，只保留文字、数字、空格和少量标点（`_ - / ( ) （ ） . · : ： % # × + 、`），去掉引号、反斜杠、花括号等，最长 40 个字；`PrintDesigner.literal(name)` 再次过滤后才拼成字符串字面量。明细行、合计中的 key 随之替换。过滤后为空或转换为 Java 标识符后重复的名称自动改为「字段1」「列2」或加序号；
- **单据的值只通过参数和数据源传入**：标题、单号、公司名称、备注作为参数，表头字段、签字栏、合计作为 Map 参数，明细行作为 `JRMapCollectionDataSource`，其他明细表作为参数中的列表；值只限制长度（最长 2000 字），不进入表达式；
- 数量限制：一次最多 1000 张单据、合计 20000 行明细，每张单据最多 60 个表头字段 / 明细列 / 签字栏、5 个其他明细表。

修改或扩展 `PrintDesigner` 时遵守同样的规则：表达式中只能出现常量和经 `literal()` 过滤的名称，任何来自单据的值都通过参数或数据源传入，不要拼接到表达式中。

### 上传 JRXML

需要完全自定义版式（加 Logo、改表格样式、特殊布局）时，在打印模板中点「下载默认模板」，后端按当前配置和示例单据生成默认版式的 JRXML（`POST /system/print/jrxml`），用 Jaspersoft Studio 7 修改后点「上传 JRXML」。之后该单据按上传的 JRXML 打印，模板中的字段、列、纸张配置不再生效（公司名称仍然取企业信息）；删除 JRXML 或「恢复默认」后改回按配置生成。

上传时 `PrintService.validateJrxml` 校验：不超过 1MB、能编译通过（需为 Jaspersoft Studio 7 的 JRXML）。JRXML 保存在 `sys_print_template.jrxml`（按租户），列表查询不读取。

JRXML 中的表达式会在服务器上执行，所以 **SaaS 模式下只有平台租户可以上传**（`checkUploadAllowed`），其他租户只能用可视化配置调整版式。单租户模式下有 `sys:printTemplate:edit` 权限即可上传。

JRXML 中可用的参数与字段：

| 名称 | 类型 | 内容 |
| --- | --- | --- |
| `$P{TITLE}`、`$P{NO}`、`$P{COMPANY_NAME}`、`$P{NOTE}` | String | 标题、单号、公司名称、备注 |
| `$P{FIELDS}` | Map | 表头字段：名称 → 文本，如 `$P{FIELDS}.get("供应商")` |
| `$P{SIGNS}` | Map | 签字栏：名称 → 已签的人 |
| `$P{TOTALS}` | Map | 合计：列名 → 文本 |
| `$P{SECTIONS}` | List | 其他明细表：`[{ title, rows }]`，`rows` 为「列名 → 文本」的列表 |
| `$F{列名}` | String | 明细行的字段，字段名为明细列的名称，如 `$F{物料名称}` |

工资条的 JRXML 中，数据源的每一行是一条工资条，字段名为表头字段的名称（如 `$F{实发工资}`）。

名称以单据中的原名称为准（不受模板中改名的影响），经过上面的过滤后作为 key。

### 套打

套打用于在预印的单据纸（如带格式的送货单、凭证纸）上只打印数据：每个字段按绝对位置输出，不打印表格线和标签。在打印模板中打开「套打」开关，点「设计套打位置」：

- 可以上传底图（扫描的空白单据，PNG / JPG，不超过 2MB），只用于在设计器中对位，**不打印**；底图保存在 `sys_print_template.background`（data URL，按租户），通过 `GET/PUT /system/print-template/{key}/background` 读写；
- 左侧列出可放置的内容：基本（标题、单号、公司名称、备注）、表头字段、合计、签字栏，点击后拖到纸张上，可设宽度、字号、对齐；明细列勾选后在明细区内按列定位；
- 明细区设置第一行的位置、行高和每页行数，明细超过每页行数时换页，定位字段在每页重复打印；
- 「整体偏移（校准打印机）」的 X / Y 用于校准打印机的进纸偏差（-50 ~ 50mm），所有定位一起移动。

配置保存在模板的 `overlay` 中，打印时随请求提交（`PrintOverlay`），后端 `PrintDesigner.overlayDesign` 生成页边距为 0 的报表：定位字段放在背景区（每页都打印），明细按行高逐行输出。位置单位为 mm，以纸张左上角为原点；纸张大小、方向和字号取模板设置，页边距不生效。

| 定位 key | 内容 |
| --- | --- |
| 表头字段名称 | 表头字段的值 |
| `$title`、`$no`、`$company`、`$note` | 标题、单号、公司名称、备注 |
| `$total:列名` | 该列的合计 |
| `$sign:名称` | 签字栏的值（已签的人） |

后端校验：最多 80 个定位字段、明细 30 列、每页 100 行，行高 3~50mm，字号 6~36pt，超出纸张的元素不输出。套打不适用于工资条；上传了 JRXML 的单据以 JRXML 为准，套打不生效。

### 多份打印格式

同一单据可以有多份打印格式（issue #96，如销售出库单的标准格式和只显示数量的发货单），打印时选择。

**数据**：`sys_print_template` 每行一份格式，字段 `name`（格式名称）、`is_default`、`sort`、`status`，唯一键 (`template_key`, `name`, `tenant_id`)；每份格式有自己的 `config`、`jrxml`、`background`。没有任何记录的单据按内置默认版式，新增第一份格式时先把它保存为默认的「标准格式」，所以没有改动的单据与原来完全一样。标签只有一份，不能新增格式。

**后端**（`SysPrintTemplateService`）：

- `GET /system/print-template` 仍返回各单据默认格式的配置；`GET /system/print-template/formats` 返回全部单据格式（含配置），所有登录用户可读，供打印时选择；
- `POST / PUT / DELETE /system/print-template/formats[/{id}]` 维护格式（沿用 `sys:printTemplate:edit`）。新增时带 `sourceId` 复制该格式的配置、JRXML 和底图；
- 每个单据有且只有一份默认格式：新增、修改、删除格式都先 `lockByKey`（`SELECT ... FOR UPDATE`）锁定该单据的格式再串行执行，设为默认时其他格式自动取消默认；默认格式不能停用，还有其他格式时不能删除；
- 按模板标识的接口（保存配置、恢复默认、JRXML 上传 / 下载 / 删除、套打底图）增加可选参数 `formatId`，带时操作该格式，不带时操作默认格式，因此标签和已有调用方不受影响；
- 打印请求带 `formatId` 时，`PrintService` 按它取该格式的 JRXML，不属于该单据或属于其他租户的格式报「打印格式不存在」；配置已由前端套用。

**前端**：

- `utils/printTemplates.js` 的 `loadFormats` / `formatsOf` / `formatConfig` / `formatLabel`。预置名称「标准格式」「发货单（不含价格）」存库为中文，`formatLabel` 按界面语言显示；
- `utils/print.js` 的 `printDocs` 在该单据有多份启用格式时，经 `formatPicker` 状态弹出 `components/print/PrintFormatPicker.vue`（挂在 `App.vue`），批量打印只选择一次；
- 预选用户上次使用的格式，没有时为默认格式。上次的选择保存在个人设置 `printFormats`（`/profile/settings/printFormats`，内容 `{ 模板标识: 格式 ID }`，见[界面设置](./ui-settings)），换浏览器 / 设备也能记住；首次需要选择时读取一次，选择与上次相同时不再保存，只保留仍存在的单据；
- 小程序打印 / 分享 PDF（`lemon-mp/src/pkg-wms/print.js`）按同样的规则选择格式，并与 Web 端共用 `printFormats`，见[微信小程序开发 - 手机开单的保存、草稿与打印](./miniapp)；
- 打印模板页面 `views/system/print-template` 按区域拆为同目录子组件：格式栏 `FormatBar.vue`、基本设置 `BasicSettings.vue`、JRXML `JrxmlPanel.vue`、套打 `OverlaySection.vue`、字段 / 列 / 签字栏 `SectionRows.vue`、预览 `PreviewPane.vue`，编辑配置的合并与整理在 `templateConfig.js`。

**预置格式**：销售出库单预置「发货单（不含价格）」（标题「发货单」，隐藏含税单价、税率、价税合计列和金额类表头字段，不作为默认），与默认的标准格式一起写在 `init.sql`。新租户由 `SysPrintTenantInitializer` 从平台复制（只复制名称和配置，不复制平台的 JRXML、底图；平台删除了这份示例时不复制）。已有库执行升级脚本 `sql/upgrade/20261111_print_formats.sql`，见[升级](../deploy/upgrade)。

测试：`PrintFormatTests`（增删改、复制、默认唯一、权限、按格式打印取对应 JRXML、预置格式、租户隔离）。

::: tip 只显示数量的格式
列配置本来就支持隐藏，合计行也跟着列走，所以复制一份格式后取消勾选单价、金额列和金额类表头字段即可，不需要写 JRXML。
:::

### 登记打印模板：PRINT_TYPES

要让新单据出现在「系统管理 → 打印模板」中、可以配置版式和套打，先把用到的名称加到两个语言包的 `print.name` 中（中文名称即匹配键）：

```js
// locales/zh-CN/print.js
export default {
  name: {
    // ...
    modOa: '行政',
    carRequest: '用车申请单',
    useDate: '用车日期',
    destination: '目的地',
    passengers: '乘车人数',
    applicant: '申请人',
    purpose: '事由',
    deptHead: '部门主管',
    adminOffice: '行政'
  }
}

// locales/en-US/print.js（键一致，值为显示的英文名称）
export default {
  name: {
    // ...
    modOa: 'Office',
    carRequest: 'Car Request',
    useDate: 'Use Date',
    destination: 'Destination',
    passengers: 'Passengers',
    applicant: 'Applicant',
    purpose: 'Purpose',
    deptHead: 'Dept. Head',
    adminOffice: 'Admin Office'
  }
}
```

再在 `utils/printTemplates.js` 的 `PRINT_TYPES` 中用 `n.xxx`（`n` 即 `zh-CN/print.js` 的 `name`，值为中文匹配键）登记：

```js
export const PRINT_TYPES = [
  // ...
  {
    key: 'oa.carRequest',
    module: n.modOa,
    name: n.carRequest,
    fields: [n.useDate, n.destination, n.passengers, n.applicant, n.status, n.purpose],
    signs: [n.applicant, n.deptHead, n.adminOffice],
    note: true
  }
]
```

`n.status` 等已有的通用名称直接复用，没有的再新增。

| 属性 | 说明 |
| --- | --- |
| `key` | 模板标识，`printDocs` 的第三个参数，建议「模块.单据」（只能包含字母、数字、下划线和点，最长 64 个字符） |
| `module` / `name` | 模板列表中的分组和名称（中文匹配键，显示时按界面语言翻译） |
| `fields` | 表头字段名称，**与 doc.fields 中的标签一致**（doc 中可以是 `t()` 后的译文，会反查回中文） |
| `columns` | 明细列标题，**与 doc.columns 中的 title 一致**（列有 `id` 时与 `id` 一致）；数字列可写 `{ title: n.quantity, align: 'right' }`（文件内的 `num(n.quantity)`） |
| `signs` | 签字栏名称，**与 doc.signs 中的名称一致** |
| `note` | 是否有备注 |
| `slip` | 是否条状单据 |

`PRINT_TYPES` 有三个用途：模板设计页按它列出可配置的字段、明细列、签字栏；套打设计器按它列出可定位的内容；`sampleDoc` 按它生成示例单据（3 行明细），用于模板设计页的 PDF 预览和「下载默认模板」。

模板按名称匹配：用户可以隐藏、调整顺序、重命名表头字段、明细列和签字栏，设置明细列宽度（mm），设置纸张、方向、页边距、字号、标题，是否显示公司名称和备注。doc 中有而模板中没有的条目（如之后新增的字段）按默认显示在末尾。模板配置的结构见 `printTemplates.js` 文件头的注释，按租户、按格式保存在 `sys_print_template.config`（JSON，最长 20000 字符）；公司名称不在模板中保存，取自企业信息。

### 示例：打印用车申请

```js
import { useI18n } from 'vue-i18n'
import { useDict } from '@/composables/useDict'
import { printDocs } from '@/utils/print'
import { findDict } from '@/utils/dict'

const { t } = useI18n()
const dict = useDict('oa_car_status')
const p = (id) => t(`print.name.${id}`)   // 打印名称的译文，打印时反查回中文匹配键

function print(r) {
  printDocs({
    title: p('carRequest'),
    no: r.requestNo,
    fields: [
      [p('useDate'), r.useDate],
      [p('destination'), r.destination],
      [p('passengers'), r.passengers],
      [p('applicant'), r.createByName],
      [p('status'), findDict(dict.oa_car_status, r.status)?.label],
      [p('purpose'), r.purpose, true]
    ],
    signs: [[p('applicant'), r.createByName], p('deptHead'), p('adminOffice')],
    note: r.remark
  }, `${p('carRequest')} ${r.requestNo}`, 'oa.carRequest')
}
```

在列表操作列的 `TableActions` 中加一个 `{ type: 'print', onClick: () => print(record) }`（打印图标），或在详情的 `extra` 插槽中加一个「打印」按钮调用即可。

### 新增单据打印的步骤

1. 在页面或详情组件中按上面的结构组装单据，调用 `printDocs(doc, 标题, 模板标识)`；
2. 在 `locales/zh-CN/print.js`、`en-US/print.js` 的 `name` 中加名称，在 `PRINT_TYPES` 中登记模板标识，`fields`、`columns`、`signs` 的名称与 doc 中一致（doc 中写中文名称或其译文均可）；
3. 在「系统管理 → 打印模板」中选择新单据，确认右侧 PDF 预览正常，再分别在中文、英文界面下到页面上实际打印一次，确认字段都能匹配到模板；
4. 已有单据新增字段时，在 doc 和 `PRINT_TYPES` 中同时加上；用户保存过的模板会把新字段显示在末尾，可以再调整。

后端不需要任何改动：`PrintService` 和 `PrintDesigner` 按单据结构通用处理（默认版式中「合计」「备注」等固定文字由后端按请求语言输出）。

::: tip 演示模式
`POST /system/print/pdf`、`/system/print/jrxml` 只生成文件、不修改数据，已在演示模式的白名单中，见 [搭建演示环境](../deploy/demo)。
:::

### 已登记的模板

| 标识 | 单据 |
| --- | --- |
| `scm.purchaseOrder`、`scm.salesOrder` | 采购订单、销售订单 |
| `scm.purchaseIn`、`scm.purchaseReturn`、`scm.salesOut`、`scm.salesReturn` | 采购入库、采购退货、销售出库、销售退货 |
| `scm.pickList`、`scm.wavePick`、`scm.packingList` | 拣货单、波次拣货单、装箱单 |
| `wms.in`、`wms.out`、`wms.transfer`、`wms.transferReceipt` | 入库单、出库单、调拨单、调拨验收单（在途调拨每次验收一张，`TransferTransitPanel.vue`） |
| `fin.voucher` | 记账凭证 |
| `fin.balanceSheet`、`fin.incomeStatement`、`fin.cashFlow` | 资产负债表、利润表、现金流量表（`views/fin/report`，明细列为报表的项目、行次和金额列） |
| `fin.partnerStatement` | 往来对账单（客户 / 供应商共用一个模板） |
| `fin.customerStatement` | 客户对账单（客户对账生成的快照） |
| `mes.workOrder` | 生产任务单 |
| `hr.payslip` | 工资条（条状） |

### 相关接口

| 接口 | 权限 | 说明 |
| --- | --- | --- |
| `POST /system/print/pdf` | 登录即可 | 生成 PDF（`Content-Disposition: inline`） |
| `POST /system/print/jrxml` | `sys:printTemplate:edit` | 按请求中的单据和配置生成默认版式的 JRXML |
| `GET /system/print-template` | 登录即可 | 各单据默认格式的已修改模板（上传了 JRXML 的带 `jrxml: true`） |
| `GET /system/print-template/formats` | 登录即可 | 全部单据的打印格式（含配置），打印时选择 |
| `POST /system/print-template/formats` | `sys:printTemplate:edit` | 新增格式，带 `sourceId` 时复制该格式 |
| `PUT` / `DELETE /system/print-template/formats/{id}` | `sys:printTemplate:edit` | 修改格式（名称、排序、状态、设为默认）/ 删除格式 |
| `PUT` / `DELETE /system/print-template/{key}` | `sys:printTemplate:edit` | 保存配置 / 恢复默认（同时删除 JRXML 和底图）；带 `formatId` 时只操作该格式，`DELETE` 不带时删除该单据的全部格式 |
| `GET` / `POST` / `DELETE /system/print-template/{key}/jrxml` | `sys:printTemplate:edit` | 下载 / 上传 / 删除 JRXML，可带 `formatId` |
| `GET` / `PUT /system/print-template/{key}/background` | `sys:printTemplate:list` / `edit` | 读取 / 保存套打底图，可带 `formatId` |

## 条码与标签

物料、库位、箱号的条码标签不经过 JasperReports，仍由前端生成：`utils/labels.js` 用 `jsbarcode` 生成 CODE128 条码、`qrcode` 生成二维码，拼成 HTML 后通过 `utils/print.js` 的 `printHtml(html)` 放入隐藏的 iframe 调用浏览器打印。标签类型登记在 `LABEL_TYPES` 中（模板标识以 `label.` 开头），尺寸、条码类型、显示的字段同样在「打印模板」中维护；相关组件为 `components/label/LabelPrintModal.vue`、`LabelTemplateEditor.vue`。移动作业页面扫码时按标签中的条码内容（物料条码或编码、库位编码、箱号）识别。
