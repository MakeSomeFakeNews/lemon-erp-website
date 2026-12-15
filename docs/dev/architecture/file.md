---
order: 11
---

# 文件与附件

柠檬ERP 的文件分为两类，分别存放在两个目录，访问方式和安全要求完全不同：

| 类别 | 示例 | 存储目录 | 访问方式 |
| --- | --- | --- | --- |
| 公开文件 | 用户头像、商品图片 | `lemon.upload.path`（默认 `./uploads`，prod 为 `UPLOAD_PATH`） | `GET /api/files/**` 直接访问，不需要登录 |
| 业务附件 | 合同、简历、原始凭证、物料图纸 | `lemon.upload.attachment-path`（默认 `./attachments`） | 不能直接访问，只能通过附件接口下载，按业务记录的功能权限和数据权限校验 |

两个目录都在本地磁盘，由 `framework/file/FileStorageService` 读写。多实例部署时需要挂载同一个共享存储（NFS 等）。

## 公开文件

`FileStorageService.storeImage(file, dir, maxSize)`：

- 只接受 `png`、`jpg`、`jpeg`、`gif`、`webp`，且 Content-Type 为 `image/*`；
- 按 `{业务目录}/{yyyy}/{MM}/{uuid}.{扩展名}` 保存，返回可直接访问的 URL，如 `/api/files/avatar/2026/10/xxx.png`；
- `WebMvcConfig` 把 `/files/**` 映射到上传根目录，`SecurityConfig` 对 GET `/files/**` 放行；
- `copyImage(url, dir)` 把一张公开图片复制到同一业务目录（新文件名随机，如复制物料时复制商品图片），`deleteImage(url)` 删除公开图片（URL 不在公开目录下或删除失败时忽略）。

目前使用公开文件的：用户头像（`avatar/`）、物料的商品图片（`material/`，`WmsMaterialImageService`，见 [物料资料与批次管理](../guide/material#商品图片)）。商品图片本来就要对外展示（后续电商小程序直接使用 URL），文件名为随机 UUID，不能枚举。

公开目录中的文件任何人知道地址即可访问，**不要把业务资料保存到公开目录**。

## 业务附件

### 存储与下载

`FileStorageService.storeAttachment(file, maxSize)`：

- 单个文件大小上限取参数「附件大小上限（MB）」（默认 20，最大 100；`spring.servlet.multipart.max-file-size` 为 100MB 兜底）；
- 禁止可执行文件和脚本：`exe`、`bat`、`cmd`、`com`、`msi`、`sh`、`ps1`、`vbs`、`js`、`jar`、`dll`、`scr`、`html`、`htm`、`svg`、`php`、`jsp`，扩展名只能是 0~10 位小写字母数字；
- 按 `{yyyy}/{MM}/{uuid}.{扩展名}` 保存在附件目录，数据库（`sys_attachment`）记录原文件名、大小、存储路径、所属业务类型和业务 ID；
- 解析存储路径时校验不能跳出附件目录。

附件接口（system 模块 `SysAttachmentController`，路径 `/api/system/attachment`）：

| 接口 | 说明 |
| --- | --- |
| `GET ?bizType=&bizId=` | 某条业务记录的附件列表；业务类型登记了附件锁定且单据已锁定时，他人上传的附件返回 `locked: true`（`sys_attachment` 之外的字段，只在列表中返回） |
| `POST /batch?bizType=`（请求体为记录 ID 列表） | 多条记录的附件，按记录 ID 分组返回附件信息（不含文件内容），用于列表中的缩略图（如小程序跟进记录的照片）；一次最多 500 条记录。与自定义字段的批量取值一样只校验业务类型的查看权限，下载时仍按记录的数据权限校验 |
| `POST ?bizType=&bizId=`（multipart，字段 `file`） | 上传 |
| `GET /{id}/download` | 下载：以附件形式返回（`Content-Disposition: attachment`），`X-Content-Type-Options: nosniff`，禁止浏览器按内容猜测类型 |
| `PUT /{id}/remark` | 修改附件备注（`sys_attachment.remark`，最多 255 字，如证件有效期），权限与上传相同 |
| `DELETE /{id}` | 删除记录和文件 |

这些接口不声明固定的菜单权限，而是按业务类型校验：查看、下载需要业务类型的 `viewPerm`，上传、删除、修改备注需要 `editPerm`，并且在业务类型的数据权限规则下能读到该业务记录；业务类型用 `withAttachmentPerms` 单独设置了附件权限时，附件按这组权限校验（见下文）。

### 登记业务记录类型

业务模块实现 `RecordTypeProvider`，登记哪些业务记录可以挂附件、记录变更历史：

```java
@Component
@RequiredArgsConstructor
public class WmsRecordTypes implements RecordTypeProvider {

    private final WmsMaterialMapper materialMapper;

    @Override
    public List<RecordType> recordTypes() {
        return List.of(new RecordType("wms_material", "wms.label.material", "wms:material:list", "wms:material:edit",
                null, materialMapper::selectById));
    }
}
```

`RecordType` 的参数：

| 参数 | 说明 |
| --- | --- |
| `code` | 类型编码，如 `wms_material`，即前端 `AttachmentPanel` / `ChangeLogPanel` 的 `biz-type` |
| `name` | 名称的消息键（登记在本模块的资源包中，输出时 `Messages.get`），如 `wms.label.material` |
| `viewPerm` | 查看附件、变更历史需要的权限，多个用逗号分隔（有其一即可，如内部与供应商门户共用的单据）；为空表示登录即可，由 `loader` 判断当前用户能否访问该记录（如通知公告只给接收人看，见[通知公告 → 附件可见性](./notice#附件可见性)） |
| `editPerm` | 上传、删除附件需要的权限，多个用逗号分隔 |
| `rule` | 业务记录的数据权限规则（`DataPermissionRule`），为 null 不按数据权限过滤 |
| `loader` | 按 ID 读取业务记录，在数据权限规则下执行；返回 null 表示不存在或无权访问 |

登记的业务类型同时用于附件、字段变更历史和 [自定义字段](../guide/custom-field)：三者都由系统模块的 `SysRecordAccessService` 按 `viewPerm` / `editPerm` 和数据权限规则校验访问（`viewPerm` 为空时跳过权限校验，只看 `loader` 是否返回记录）。

**附件单独的权限**：涉及隐私的附件可以用 `RecordType.withAttachmentPerms(查看, 管理)` 设置与变更历史、自定义字段分开的权限（issue #160）。例如员工档案 `hr_employee` 的附件为「员工附件查看」`hr:employee:attachment` / 「员工附件管理」`hr:employee:attachmentEdit`（`HrRecordTypes`，内置只授给人事专员），只有员工档案查看或修改权限的人看不到附件（前端隐藏附件页签、后端 `SysAttachmentService` 拒绝访问），变更历史仍按 `viewPerm`。

**附件锁定**：`RecordType.lockAttachmentsWhen(类型, 条件)` 在业务记录（`loader` 的返回值）满足条件时锁定附件（issue #168）：仍可追加上传，但删除、修改备注只能处理本人上传的（`create_by` 为当前用户），他人上传的作为审核依据保留，`SysAttachmentService.checkModify` 拒绝时报 `system.error.attachmentLocked`。资金单据的登记（`FinRecordTypes`）：

| 类型编码 | 单据 | 查看 / 上传权限 | 锁定条件 |
| --- | --- | --- | --- |
| `fin_claim` | 费用报销 | `fin:claim:list` / `fin:claim:add`、`fin:claim:pay` | 状态不是草稿（被拒绝、撤回后回到草稿，不锁定） |
| `fin_loan` | 员工借款 | `fin:loan:list` / `fin:loan:add`、`fin:loan:pay` | 状态不是草稿 |
| `fin_receipt`、`fin_payment` | 收款单、付款单（同一张表 `fin_settlement`，`loader` 按种类区分，种类不符返回 null） | `fin:{kind}:list` / `fin:{kind}:add`、`fin:{kind}:confirm` | 状态不是草稿、已拒绝 |
| `fin_advance` | 预收预付 | `fin:advance:list` / `fin:advance:add` | 始终锁定（保存即生效） |
| `fin_io` | 其他收支 | `fin:io:list` / `fin:io:add`、`fin:io:edit`、`fin:io:confirm` | 已确认 |
| `fin_transfer` | 账户调拨 | `fin:transfer:list` / `fin:transfer:edit` | 始终锁定（保存即生效） |

报销、借款的上传权限包含付款权限，出纳付款后可以补传银行回单、付款截图。

**审批人查看附件**：查看附件时没有业务类型的查看权限，但参与过该单据审批流程（流程的 `FlowBusiness` 用 `withRecord` 登记了单据类型，见[接入审批流](../guide/approval#单据附件)）的用户，`SysRecordAccessService.checkAttachment` 经 `FlowApi.isParticipant` 判断后放行，只按 `loader` 读取记录、不套数据权限规则；只用于查看、下载，上传、删除、修改备注仍按 `editPerm`。工作流模块是可选的，系统模块用 `ObjectProvider<FlowApi>` 注入。

**按附件做业务校验**：业务模块注入 `framework/record/AttachmentLookup`（系统模块 `SysAttachmentService` 实现）的 `count(bizType, bizId)` 统计附件个数，不校验访问权限，例如报销提交时检查业务参数「报销必须上传附件」（`fin.claim.attachmentRequired`，`FinClaimService.submit`）。

按部门隔离的单据要传入数据权限规则，例如采购合同 `new RecordType("scm_contract", "scm.label.purchaseContract", "scm:contract:list", "scm:contract:edit", ScmConstants.CONTRACT_RULE, contractMapper::selectById)`，这样其他部门的用户即使知道 ID 也无法下载附件。

### 前端

```vue
<AttachmentPanel biz-type="wms_material" :biz-id="material.id" :editable="userStore.hasPerm('wms:material:edit')" />
```

`AttachmentPanel` 的属性：

| 属性 | 说明 |
| --- | --- |
| `bizType`（必填）、`bizId` | 业务类型编码和记录 ID |
| `editable` | 是否显示上传、删除、修改备注；列表中 `locked` 的附件不显示删除、修改备注 |
| `deferred` | 新建单据还没有 ID 时，选择的文件先暂存在页面中（显示「待上传」，可移除），保存单据后由页面调用组件暴露的 `flush(id)` 逐个上传，返回失败个数（失败的留在列表中，并提示「N 个附件上传失败，可在详情中重新上传」）。`bizId` 有值时直接上传 |
| `initialFiles` | 打开时预先加入的文件（`File` 数组，与 `deferred` 一起用），如智能录入识别用的票据图片 |
| `thumbnails` | 图片显示缩略图（下载后生成本地地址），点击预览；资金单据和流程详情使用 |
| `accept` | 选择文件时的类型过滤（如 `image/*,.pdf`），为空不限 |
| `silent` | 列表加载失败时不提示、显示为空（流程详情中展示的单据附件，单据可能已删除）；接口 `listAttachment(bizType, bizId, silent)` 带 `silent` 时请求拦截器不弹出错误 |

上传方式：`a-upload` 多选（手机浏览器选择文件时可拍照）；上传按钮旁的粘贴框（`tabindex="0"`，点击获得焦点，不打开文件选择框）支持拖入文件和 Ctrl / ⌘ + V 粘贴，组件根元素监听 `paste`，只取剪贴板中的文件（文字照常粘贴到输入框），没有有意义文件名的截图按时间命名为 `screenshot-HHmmss.png`（多张时加序号）。上传前按公开配置中的附件大小上限在前端预先校验。图片（png、jpg、jpeg、gif、webp、bmp）和 PDF 显示「预览」：下载后按扩展名用固定的安全类型生成本地地址（`blob:`）在页面中显示，不使用服务端返回的类型；其他格式只能下载。附件备注显示在文件名下方。

新建时暂存附件的表单：`useFormDrawer` 的 `afterSave: (id) => attachRef.value?.flush(id)` 在保存成功后、关闭前执行（`id` 为修改的单据 ID 或新增接口的返回值），不用 `useFormDrawer` 的表单（收付款 `SettlementForm`、预收预付、员工借款）在保存成功后自行调用 `flush`：

```vue
<AttachmentPanel ref="attachRef" biz-type="fin_claim" :biz-id="form.id" editable deferred thumbnails :initial-files="aiFiles" />
```

## Excel 导入导出

Excel 的生成和解析都在前端完成（ExcelJS），后端只接收 JSON：

- **导出**：列表页把 `useTable` 返回的 `exportAll` 传给 `TableToolbar` 的 `exporter`，按当前查询条件、当前显示的列分页拉取（每页 500 条，最多 20 页即 1 万行）后生成 Excel；列定义中 `dict: '字典类型'` 导出字典标签，`exportValue: (record) => 值` 自定义；一列合并显示多项信息时用 `exportColumns: [{ title, dataIndex 或 exportValue, dict }]` 拆成多列导出（如订单的「订单 / 交货日期」导出为订单日期、交货日期两列）；操作列不导出。导出列为当前显示的列（用户在列设置中隐藏的列不导出；所有列默认显示，没有默认隐藏的列）。约定：金额、数量导出原始数值（不带货币符号和千分位），往来单位导出为「编码 名称」。采购 / 销售订单、采购入库 / 退货、销售出库 / 退货、入库单、出库单、调拨单在公共组件 `OrderPage`、`TradeDocPage`、`StockDocPage` 中接入，与列表查看权限相同，不另设导出权限。
- **导入**：前端 `ImportModal` 下载模板、解析文件，把字典标签、名称等转换为值和 ID 后按行提交；后端接收 `ImportRequest<T>`（一次最多 2000 行），调用 `ImportExecutor.run(req, 新增方法, 校验分组)`：在一个事务中逐行做 Bean Validation 并调用业务的新增方法（与手工新增走同一套校验），收集每行的错误，任何一行出错整批回滚，返回出错的行号和原因（最多 200 条）。

```java
@PostMapping("/import")
@PreAuthorize("@ss.hasPerm('wms:material:add')")
@OperLog(title = "物料管理-导入", type = OperType.IMPORT)
public R<ImportResult> importRows(@Valid @RequestBody ImportRequest<WmsMaterial> req) {
    return R.ok(importExecutor.run(req, materialService::create, Create.class));
}
```

## 单据打印

单据打印由后端用 JasperReports 生成 PDF（`modules/system/print`）：页面组装单据并按「系统管理 → 打印模板」的配置调整后提交 `POST /system/print/pdf`，`PrintService` 按上传的 JRXML、套打定位或 `PrintDesigner` 生成的默认版式排版、分页，返回 PDF 在预览窗口中打印或下载。PDF 使用阅读器内置的宋体、不嵌入字库，服务器需要安装中文字体用于排版时测量文字宽度。打印模板的配置、上传的 JRXML、套打底图都按租户保存在 `sys_print_template` 中，不占用文件目录。条码标签仍由前端生成 HTML 后调用浏览器打印。开发方法见 [单据编号与打印](../guide/doc-no-print)。

## 部署注意

- 两个目录都要持久化（容器部署时挂载卷）并纳入备份；
- 附件目录不要放在 Nginx 的静态目录下，也不要配置任何直接访问它的路径；
- Nginx 默认的请求体上限只有 1MB，需要调大 `client_max_body_size`，见 [Nginx 配置](../deploy/nginx)。
