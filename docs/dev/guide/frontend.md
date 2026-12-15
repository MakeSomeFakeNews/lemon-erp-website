---
order: 2
---

# 前端开发规范

前端位于 `lemon-web`，使用 Vue 3 组合式 API（`<script setup>`）+ Ant Design Vue 4。本页介绍页面的标准写法，新页面请参照现有页面保持一致的交互。

## 目录与命名

| 位置 | 内容 |
| --- | --- |
| `src/api/<模块>/<功能>.js` | 接口函数，基于 `@/utils/request` |
| `src/views/<模块>/<页面>/index.vue` | 菜单页面，路径即菜单的「组件路径」（`wms/warehouse/index`） |
| `src/components/<模块>/` | 本模块的单据表单（`XxxForm.vue`）、详情（`XxxDetail.vue`）等组件 |
| `src/components/` | 通用组件：`TableToolbar`、`SearchForm`、`FormDrawer`、`SubPage`、`DictTag`、`StatusSwitch`、`AttachmentPanel`、`ChangeLogPanel`、`ImportModal` |
| `src/components/common/` | `RemoteSelect`（远程分页搜索下拉）、`LineItemsTable`（单据明细行表格）、`CustomFieldsForm`、`CustomFieldsView`（自定义字段的输入与只读显示） |
| `src/components/print/` | `PrintPreview`（全局打印预览窗口）、`OverlayDesigner`（套打设计器） |
| `src/composables/` | `useTable`、`useColumns`、`useTableSort`（列头排序）、`useFormDrawer`、`useDict`、`useAction`（单条操作）、`useLineItems`（明细行）、`useRemoteOptions`（远程搜索下拉）、`useCustomFields`、`useBizRules`（读取前端可读的业务参数） |
| `src/constants/enums.js` | 由后端枚举生成的状态、类型常量（`npm run gen:enums`），见 [状态与类型常量](#状态与类型常量) |
| `src/utils/number.js` | 金额、数量的格式化与舍入（`money`、`qty`、`round2` 等），见 [数字的显示与舍入](#数字的显示与舍入) |
| `src/locales/<语言>/<模块>.js` | 界面文字的语言包（`zh-CN`、`en-US`，键一致），`en-US/menu.js`、`dict.js` 是菜单和字典的英文译文，见 [国际化](./i18n) |

## 接口封装

```js
// src/api/wms/warehouse.js
import request from '@/utils/request'

const ids = (v) => [].concat(v).join(',')

export const pageWarehouse = (params) => request.get('/wms/warehouse', { params })
export const getWarehouse = (id) => request.get(`/wms/warehouse/${id}`)
export const addWarehouse = (data) => request.post('/wms/warehouse', data)
export const updateWarehouse = (id, data) => request.put(`/wms/warehouse/${id}`, data)
export const changeWarehouseStatus = (id, status) => request.put(`/wms/warehouse/${id}/status`, { status })
export const deleteWarehouse = (id) => request.delete(`/wms/warehouse/${ids(id)}`)
```

`request` 的 `baseURL` 为 `/api`，超时 15 秒。响应拦截器的处理：

- `code === 200`：直接返回 `data`（页面中 `const page = await pageWarehouse(params)` 拿到的就是 `{ records, total }`）；
- `code === 401` 或 HTTP 401：清除令牌，提示「登录已过期」后跳转登录页；
- 其他错误：`message.error` 显示后端的 `msg`，并给错误对象打上 `handled` 标记后 reject。

请求拦截器给每个请求加上 `Accept-Language: <界面语言>`（`zh-CN` / `en-US`），后端据此返回对应语言的 `msg`，所以页面直接显示后端的提示即可，不需要自己翻译。

因此页面中**不需要 catch 来提示错误**，用 `try / finally` 恢复 loading 状态即可；`main.js` 的全局错误处理会忽略已提示过的错误。

```js
async function remove(id) {
  await deleteWarehouse(id)      // 失败时拦截器已提示，后续代码不会执行
  message.success(t('common.msg.deleteSuccess'))
  load()
}
```

这种「调接口 → 提示成功 → 刷新」的单条操作一般直接用 [useAction](#单条操作-useaction) 生成。

文件下载用 `responseType: 'blob'`，成功时返回 Blob，失败时拦截器会把 JSON 错误解析出来提示。

## 列表页

列表页参照 `views/system/user/index.vue` 或 `views/wms/warehouse/index.vue`，结构固定：

```vue
<template>
  <div class="table-page">
    <a-card v-show="showSearch" :bordered="false" class="page-card">
      <SearchForm :model="query" @search="search" @reset="resetQuery">
        <a-form-item :label="$t('wms.common.warehouse')" name="keyword">
          <a-input v-model:value="query.keyword" :placeholder="$t('wms.flow.codeOrName')" allow-clear />
        </a-form-item>
        <a-form-item :label="$t('common.field.status')" name="status">
          <a-select v-model:value="query.status" :placeholder="$t('common.placeholder.all')" allow-clear :options="toOptions(dict.sys_common_status, true)" />
        </a-form-item>
      </SearchForm>
    </a-card>

    <a-card :bordered="false" class="page-card table-card">
      <TableToolbar
        :exporter="exportAll"
        v-model:size="size"
        v-model:checked="checked"
        v-model:show-search="showSearch"
        :columns="columns"
        @refresh="load"
      >
        <a-button v-perm="'wms:warehouse:add'" type="primary" @click="drawer.openCreate()">
          <template #icon><PlusOutlined /></template>{{ $t('wms.warehouse.createTitle') }}
        </a-button>
      </TableToolbar>

      <a-table
        row-key="id"
        :size="size"
        :columns="visibleColumns"
        :data-source="list"
        :loading="loading"
        :pagination="pagination"
        :scroll="{ x: scrollX, y: '100%' }"
        @change="onTableChange"
      >
        <template #bodyCell="{ column, record }">
          <template v-if="column.key === 'type'">
            <DictTag type="wms_warehouse_type" :value="record.type" />
          </template>
          <template v-else-if="column.key === 'action'">
            <TableActions
              :actions="[
                { type: 'edit', perm: 'wms:warehouse:edit', onClick: () => drawer.openEdit(record) },
                { key: 'location', label: $t('wms.common.location'), icon: EnvironmentOutlined, perm: 'wms:location:list', onClick: () => toLocations(record) },
                { type: 'delete', perm: 'wms:warehouse:remove', confirm: $t('wms.warehouse.confirmDelete', { name: record.name }), onClick: () => remove(record.id) }
              ]"
            />
          </template>
        </template>
      </a-table>
    </a-card>
  </div>
</template>

<script setup>
import { onMounted, reactive, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { EnvironmentOutlined, PlusOutlined } from '@ant-design/icons-vue'
import DictTag from '@/components/DictTag.vue'
import SearchForm from '@/components/SearchForm.vue'
import TableToolbar from '@/components/TableToolbar.vue'
import TableActions from '@/components/common/TableActions.vue'
import { actionColumn } from '@/components/common/tableActions'
import { pageWarehouse } from '@/api/wms/warehouse'
import { useColumns } from '@/composables/useColumns'
import { useDict } from '@/composables/useDict'
import { useTable } from '@/composables/useTable'
import { toOptions } from '@/utils/dict'

const { t } = useI18n()
const dict = useDict('sys_common_status', 'wms_warehouse_type')

// 切换语言会刷新整个页面，列定义直接用 t()，不需要 computed
const columns = [
  { title: t('wms.common.warehouse'), key: 'name', width: 200 },
  { title: t('common.field.type'), key: 'type', width: 150, dict: 'wms_warehouse_type' },
  { title: t('wms.warehouse.address'), dataIndex: 'address', width: 240, ellipsis: true },
  actionColumn(3) // 一行最多 3 个图标：编辑、库位、删除
]
const { checked, visibleColumns, scrollX } = useColumns(columns, 'wms-warehouse')
const showSearch = ref(true)

const query = reactive({ keyword: undefined, status: undefined })
const { list, loading, size, pagination, load, search, onTableChange, exportAll } = useTable(pageWarehouse, query)

function resetQuery() {
  Object.assign(query, { keyword: undefined, status: undefined })
  search()
}

onMounted(load)
</script>
```

要点：

- 根元素 `class="table-page"`，表格所在卡片加 `table-card`，表格设置 `:scroll="{ x: scrollX, y: '100%' }"`：表头固定，只有表格区域滚动，分页条始终可见；`scrollX` 由 `useColumns` 返回（显示中的列宽合计，有勾选列时 + 32），不要写死数字；
- `TableToolbar` 提供刷新、密度、列设置、显示 / 隐藏搜索栏、导出，默认插槽放操作按钮，`extra` 插槽放右侧附加按钮；
- `useColumns(columns, 存储键)` 记住用户的列设置：隐藏的列、列宽、列顺序和自定义视图（按存储键随用户保存到服务端，「恢复默认」显示全部列、恢复默认顺序和列宽，见下文「[列表自定义](#列表自定义)」）；存储键在系统内唯一，用页面所在模块开头（如 `scm-sales`），**不要改动已有的键**（改了用户的设置会失效）。所有列默认显示，没有默认隐藏的列；列宽按内容设置（单号、日期、金额不折行、不被截断），一列只放一项信息（往来单位的编码与名称、订单 / 交货日期这类成对的信息除外），**不靠收窄列宽、合并字段、隐藏列来避免横向滚动**，宽度不够时表格横向滚动；
- 字典标签列在列定义中写 `dict: 字典类型`（导出时也按它输出字典名称），`useColumns` 按当前语言最长的标签自动加宽（`dictColumnWidth`；省略显示的列 `ellipsis` 不处理）、较长的标签只在单词之间换行；所有列的宽度至少放得下单行表头（英文表头较长时自动加宽，不折成两行）；单元格中随语言变化较大的说明文字（`.sub-text`）用 `subTextWidth(最小宽度, t('xxx', { 典型参数 }))` 按当前语言测量列宽（`components/common/tableActions.js`），例如固定资产的折旧进度和净值、易耗品状态、不合格品的来源单据；
- 导出为当前显示的列（列设置中隐藏的列不导出，操作列不导出）；
- 列定义加 `dict: '字典类型'` 后导出 Excel 时输出字典标签，或用 `exportValue: (record) => 值` 自定义；一列合并显示多项信息时用 `exportColumns: [{ title, dataIndex 或 exportValue, dict }]` 拆成多列导出。金额、数量导出原始数值，往来单位导出为「编码 名称」；
- 查询条件放在 `<SearchForm>` 中，每个 `a-form-item` 一格，超过 3 个时可展开；收起时 1200 宽及以上条件与「查询」「重置」排在同一行（条件平分剩余宽度），放不下时按钮整体换行；日期范围等较宽的条件在 `a-form-item` 上写 `data-wide`（按两倍宽度分配）；
- 选择内部人员的字段用 `components/common/IdentityUserSelect.vue`（`GET /workflow/identity/users`，只返回启用的内部用户，不含门户账号；选项显示「昵称 · 部门（用户名）」），保存时后端用 `UserLookup.require(Active)` 校验；人力资源业务选员工档案用 `EmployeeSelect`；
- 操作列统一用 `<TableActions :actions="..." />` 渲染、`actionColumn(图标数, [单独出现时的文字])` 定义列，见下文「[操作列](#操作列)」；
- 页面上的文字全部用 `$t` / `t`，列 `title` 同时用作导出 Excel 的表头，导出也会跟随界面语言。

### useTable

```js
const { list, loading, size, pagination, selectedKeys, rowSelection, load, search, onTableChange, exportAll, sorter } =
  useTable(fetcher, query, { params: (q) => ({ ...q, beginTime: q.range?.[0], endTime: q.range?.[1], range: undefined }) })
```

| 返回值 | 说明 |
| --- | --- |
| `list` / `loading` / `pagination` | 绑定到 `a-table` |
| `load()` | 按当前页重新加载；快速切换条件时只采用最后一次请求的结果；删除最后一页的全部数据后自动回到上一页 |
| `search()` | 回到第 1 页并加载 |
| `onTableChange` | 绑定 `@change`，处理翻页、改每页条数、列头排序（排序变化时回到第 1 页） |
| `selectedKeys` / `rowSelection` | 多选 |
| `exportAll(columns, filename?)` | 按当前条件（含列头排序）导出 Excel，传给 `TableToolbar` 的 `exporter` |
| `sorter` | 服务端列头排序的状态（`useTableSort({ remote: true })`），见下文「[列头排序](#列头排序)」 |

`fetcher` 接收 `{ current, size, ...query }`，返回 `{ records, total }`。`options.params` 用于把查询条件转换为接口参数（如把时间范围拆成两个参数）。

### 操作列

行操作统一用 `components/common/TableActions.vue` 渲染，列定义用 `components/common/tableActions.js` 的 `actionColumn`：

```vue
<template v-else-if="column.key === 'action'">
  <TableActions :actions="rowActions(record)" />
</template>
```

```js
import TableActions from '@/components/common/TableActions.vue'
import { actionColumn } from '@/components/common/tableActions'

const columns = [
  // ...
  actionColumn(2, [t('common.action.view')]) // 一行最多 2 个图标（编辑与出库按状态互斥）；只剩「查看」时显示「图标 + 文字」
]

// 取自 components/scm/OrderPage.vue（销售订单）
const rowActions = (record) => [
  { type: 'view', onClick: () => openDetail(record) },
  { type: 'edit', show: record.status === OrderStatus.DRAFT, perm: 'scm:sales:edit', onClick: () => form.value.openEdit(record) },
  {
    key: 'trade',
    label: t('scm.order.outbound'),
    icon: ExportOutlined,
    show: [OrderStatus.APPROVED, OrderStatus.PARTIAL].includes(record.status),
    perm: 'scm:salesOut:add',
    onClick: () => openTrade('salesOut', record)
  }
]
// 不常用的操作加 more: true 放进「更多」，例如 { type: 'delete', confirm: t('common.msg.confirmDelete'), onClick: ..., more: true }
```

每个操作的属性：

| 属性 | 说明 |
| --- | --- |
| `type` | 常用操作（`view` / `detail` / `edit` / `delete` / `copy` / `print` / `submit` / `audit` / `unaudit` / `approve` / `confirm` / `reject` / `cancel` / `enable` / `disable` 等，见 `ACTION_TYPES`），决定默认图标、文字（`common.action.*`）和是否红色；`reverse` / `run` / `log` / `history` / `list` / `move` / `password` / `setting` 只给图标，文字由 `label` 传入 |
| `key` | 区分操作，默认取 `type` |
| `label` / `icon` | 文字（悬停提示和「更多」菜单中显示）、图标组件，覆盖 `type` 的默认值 |
| `onClick` | 点击时执行；有 `confirm` 时在确认后执行 |
| `perm` | 权限标识（字符串或数组，满足其一），代替 `v-perm` |
| `show` | 为 `false` 时不显示，代替 `v-if`（按状态出现的操作）；不可见的操作不占位 |
| `disabled` / `loading` / `danger` | 禁用、加载中、红色 |
| `tip` | 附加的悬停提示（如禁用原因） |
| `confirm` | 二次确认：标题文字或 `{ title, description, okType }`。直接显示的操作用气泡确认，「更多」中的用确认框 |
| `more` | 放进「更多」（三个点）下拉 |
| `slot` | 需要包一层自定义弹出组件（如需要先选择日期等再确认的弹出框）时使用：写插槽名，在插槽中用 `<TableActionButton :action :text />` 渲染按钮（插槽参数 `{ action, text }`），始终直接显示 |

显示规则（`layoutActions` 自动处理）：

- 操作显示为图标按钮，悬停显示文字，图标之间用竖线分隔；一行只有一个操作时显示「图标 + 文字」。
- 直接显示：查看、编辑、删除，以及单据按状态出现的主操作（审核、确认、提交、入库 / 出库、收货、冲销、发布等）；资料、日志、历史、附件、调整部门、重置密码、复制、设为默认、维护子项等不常用的操作写 `more: true`。
- 顺序：查看 → 编辑 → 主操作 → 删除 → 更多。
- 每行直接显示的图标（含「更多」）最多 4 个（`MAX_INLINE`），超过时从后往前把操作移进「更多」；「更多」中只有一个操作且放得下时直接显示，不为一个操作弹下拉。

`actionColumn(count, labels = [], extra = {})` 返回 `{ title: 操作, key: 'action', width, fixed: 'right', align: 'right' }`：`count` 是一行中最多同时出现的图标数（按状态互斥的操作只算一个，含「更多」，不超过 4）；某些行可能只剩一个操作时把它的文字（已翻译）放进 `labels`，保证「图标 + 文字」放得下；宽度按图标数和当前语言测量，不写死。`extra` 合并进列定义（如 `{ fixed: false }`）。

## 列头排序

查询报表的数值、金额、日期列和编码、名称列可以点击列头排序：升序 → 降序 → 取消（Ant Design Vue 的受控 `sortOrder`，列头提示随界面语言），合计行（`#summary`）不参与排序。公共逻辑在 `composables/useTableSort.js`，列定义写 `sortable: true` 即可，可排序的列会自动加宽 16px 放排序图标。

按数据的取法选择排序位置：

| 报表 | 排序位置 | 写法 |
| --- | --- | --- |
| 分页的报表（`useTable`） | 服务端，作用于全部数据 | `useTable` 返回的 `sorter` 传给 `useColumns(columns, key, { sorter })`（或直接 `sorter.columns(columns)`）；`onTableChange` 已处理排序变化 |
| 进销存的库存类报表（`useStockReport`） | 服务端 | 表格的列用返回的 `sortColumns(columns)`，`@change` 绑 `onChange`；`goodsColumns()` 提供可排序的商品列（编码、名称、类别、品牌、规格、单位） |
| 一次取全部数据的报表 | 前端 | `const sorter = useTableSort()`，列用 `sorter.columns([...])`，`@change="(p, f, s) => sorter.change(s)"`；导出时 `sorter.sortRows(rows, columns)` 得到与页面一致的顺序 |

```js
// 分页报表：服务端排序
const { list, pagination, onTableChange, exportAll, sorter } = useTable(pageInOut, query)
const { checked, visibleColumns, scrollX } = useColumns(COLUMNS, 'wms-inout', { sorter })

// 一次取全部数据：前端排序
const sorter = useTableSort()
const columns = computed(() => sorter.columns([
  { title: t('jxc.rfm.customer'), key: 'customer', sortable: true, sortValue: (r) => r.name },
  { title: t('jxc.rfm.score'), key: 'score', sortable: true, sortType: 'number', sortValue: (r) => r.r + r.f + r.m },
  { title: t('jxc.rfm.monetary'), key: 'monetary', align: 'right', sortable: true }
]))
```

- **服务端排序**的查询参数为 `sortField`（列的 `sortField`，默认取 `key`，再取 `dataIndex`，必须与后端白名单中的字段名一致）和 `sortOrder`（`asc` / `desc`），由 `sorter.params()` 合并到查询参数中，导出也带上同样的参数。后端写法见 [后端开发规范 · 列头排序](./backend#列头排序)，没有声明白名单的接口不要给列加 `sortable`。
- **前端排序**：右对齐的列（数量、金额）按数值比较，其他列按文本（`Intl.Collator`，按界面语言，数字部分按数值，ISO 日期即时间顺序）；`sortValue(record)` 指定排序值（如单元格显示的是名称或翻译后的文字），`sortType: 'number' | 'text'` 指定比较方式；空值无论升序降序都排在最后。
- 切换标签页、显示方式等导致列不同时调用 `sorter.reset()` 取消排序。
- 按固定顺序阅读的报表（资产负债表、利润表等财务报表，带期初 / 累计余额的账簿、对账单）不加列头排序。
- **单据列表**（issue #160）同样用服务端排序：销售 / 采购订单（`OrderPage`）、采购入库 / 退货、销售出库 / 退货（`TradeDocPage`）、入库单 / 出库单 / 调拨单（`StockDocPage`）、记账凭证、生产工单、请购单、报价单；没有列入白名单的单据列表不加 `sortable`。排序状态随列表视图保存。

## 列表自定义

列表页（使用 `useColumns` + `TableToolbar` 的全部页面）提供拖动列宽、列顺序、自定义视图（issue #160，用户手册见 [列表自定义与视图](/manual/guide/table-views)）：

| 功能 | 实现 |
| --- | --- |
| 列宽 | `useColumns` 给写了数字宽度的列（操作列除外，列定义可写 `resizable: false`）加 `resizable` 和拖动回调，`main.js` 给 `a-table` 的 `resizeColumn` 事件设置了默认处理（调用列上的回调），页面不用监听 |
| 列顺序 | `components/common/ColumnSettings.vue`（工具栏「列设置」）中拖动；固定在左 / 右侧的列和操作列不能拖动，始终在原位置。只记录可移动的列，以后新增的列按默认顺序插在它前面的列之后、默认显示；导出按调整后的列顺序 |
| 视图 | `components/common/TableViews.vue`（工具栏「列表视图」）：多套命名视图（列的显示、顺序、宽度，可选同时保存当前查询条件和列头排序），每页最多 20 个，名称最多 30 字；「默认列表」为不使用视图，星标设为默认视图（打开页面时按它显示和查询；从待办、联查等带地址参数打开时不恢复视图的查询条件），可重命名、删除，「更新查询条件」用当前的查询条件和排序更新视图；使用视图时调整的列自动保存到该视图，不使用视图时保存到「默认列表」。只是个人设置，不做共享视图 |
| 与表格的关联 | `TableToolbar` 按传入的 `columns`（与传给 `useColumns` 的是同一个数组）找到列设置（`tableSettingsOf`），列随条件变化的页面用 `useColumns(columns, key, { adjust })` 并给工具栏传 `:settings`（如物料、欠交清单）。视图的查询条件取组件中唯一的 `useTable`（`tableOf`，有多个时 `useColumns(..., { table })`），排序取 `options.sorter`；查询条件中的日期（dayjs）保存为文本，恢复时转回 |
| 保存 | `utils/tableSettings.js` 登录后一次读取全部页面的设置（`GET /profile/table-settings`，不是每个表格一个请求），修改后按页面 800ms 防抖保存（`PUT /profile/table-settings/{页面}`，恢复默认且没有视图时 `DELETE`），退出登录前、页面关闭时（`keepalive`）发出未保存的修改；读取完成前打开的页面先按本地旧设置显示，读取后应用。旧版本保存在本浏览器的隐藏列（`table-hidden-columns:页面`）第一次加载时迁移到服务端并删除本地的。演示模式只保存在本浏览器。后端见 [界面设置 · 列表设置](./ui-settings#列表设置) |

## 表单：useFormDrawer + FormDrawer

新增 / 编辑表单统一用 `useFormDrawer` 管理状态，`FormDrawer` 渲染外壳（标题、保存 / 取消按钮、加载状态）：

```vue
<FormDrawer :drawer="drawer" :create-title="$t('wms.warehouse.createTitle')" :edit-title="$t('wms.warehouse.editTitle')">
  <a-form ref="formRef" :model="form" :rules="rules" layout="vertical">
    <a-form-item :label="$t('wms.warehouse.code')" name="code">
      <a-input v-model:value="form.code" :maxlength="32" />
    </a-form-item>
    <a-form-item :label="$t('wms.warehouse.name')" name="name">
      <a-input v-model:value="form.name" :maxlength="64" />
    </a-form-item>
  </a-form>
</FormDrawer>
```

```js
const rules = {
  code: [{ required: true, message: t('wms.warehouse.inputCode') }],
  name: [{ required: true, whitespace: true, message: t('wms.warehouse.inputName') }]
}
const drawer = useFormDrawer({
  emptyForm: () => ({ id: undefined, code: '', name: '', type: 'NORMAL', remark: '' }),
  fetch: (record) => getWarehouse(record.id),   // 编辑时加载详情，不传则直接用表格行数据
  create: addWarehouse,
  update: updateWarehouse,
  toPayload: ({ code, name, type, remark }) => ({ code, name, type, remark }),   // 可选，默认去掉 id 和只读字段
  onSuccess: load
})
const { formRef, form } = drawer
```

| 选项 | 说明 |
| --- | --- |
| `emptyForm` | 返回空表单（必填） |
| `beforeOpen(record)` | 打开前加载下拉选项等依赖数据，新增时 `record` 为 null |
| `fetch(record)` | 编辑时加载详情 |
| `create(payload)` / `update(id, payload)` | 保存，按表单是否有 `id` 调用 |
| `toPayload(form)` | 提交数据，默认去掉 `id`、`createTime`、`updateTime`、`children` |
| `onSuccess` | 保存成功后回调，一般用于刷新列表 |
| `successMessage` | 默认 `t('common.msg.saveSuccess')`（「保存成功」）；也可以传函数，在保存成功后取值，用于同一表单有多种保存方式时按方式提示（如出入库表单的「保存草稿」「审核」） |

自带的行为：打开时加载详情（失败自动关闭）、保存前校验、有未保存的修改时关闭会二次确认、`Ctrl / ⌘ + Enter` 快捷保存。返回值中的 `openCreate(defaults)`、`openEdit(record)` 打开表单。

### 抽屉还是子页

| 场景 | 写法 |
| --- | --- |
| 字段少的简单资料（仓库、库位、职位等） | 默认的抽屉：`<FormDrawer :drawer="drawer">` |
| 有明细行、字段多的单据（订单、出入库单、凭证等） | 子页：`<FormDrawer page :drawer="drawer" width="min(1200px, 100vw)">` |

需要替换底部的「保存」按钮时（如出入库表单的「保存草稿」「审核」，`components/scm/TradeDocForm.vue`），用 `FormDrawer` 的 `actions` 插槽，插槽参数为 `{ saving, loading }`，按钮中先记下保存方式再调用 `drawer.submit()`。

子页占满内容区、覆盖在列表之上，返回后列表的筛选、分页、滚动位置不变。单据表单一般封装为组件（如 `components/scm/OrderForm.vue`），通过 `defineExpose({ openCreate, openEdit: drawer.openEdit })` 暴露给列表页，保存成功后 `emit('success')` 通知列表页刷新；列表页需要据此刷新已打开的详情时带上单据 ID（如 `OrderForm`、`QuotationForm` 的 `emit('success', id)`）。

## 详情：SubPage

单据详情用 `SubPage`，用法与 `a-drawer` 一致（`open`、`title`、`@close`，插槽 `title`、`extra`、`footer`；`width` 等抽屉属性会被忽略）：

```vue
<template>
  <SubPage :open="open" :title="detail ? $t('oa.car.detailTitle', { no: detail.requestNo }) : $t('oa.car.title')" @close="emit('update:open', false)">
    <template #extra>
      <a-space>
        <a-button size="small" @click="print">{{ $t('common.action.print') }}</a-button>
        <a-button v-perm="'oa:car:edit'" size="small" @click="emit('edit', detail)">{{ $t('common.action.edit') }}</a-button>
      </a-space>
    </template>
    <a-spin :spinning="loading">
      <!-- 详情内容 -->
    </a-spin>
  </SubPage>
</template>

<script setup>
import { ref, watch } from 'vue'
import SubPage from '@/components/SubPage.vue'
import { getCarRequest } from '@/api/oa/car'

const props = defineProps({ open: Boolean, requestId: Number })
const emit = defineEmits(['update:open', 'edit'])

const detail = ref()
const loading = ref(false)

async function load() {
  loading.value = true
  try {
    detail.value = await getCarRequest(props.requestId)
  } finally {
    loading.value = false
  }
}

watch(() => [props.open, props.requestId], ([open]) => open && load(), { immediate: true })

defineExpose({ reload: load })
</script>
```

**从详情进入编辑时不要关闭详情**：编辑子页会叠在详情之上，保存后回到详情，由列表页调用详情组件暴露的 `reload()` 刷新：

```js
const detailRef = ref()
function onSaved(id) {
  load()   // 刷新列表
  if (detailOpen.value && id === detailId.value) detailRef.value?.reload()
}
```

多个子页叠加时后打开的在上面，返回时逐层关闭。

## 字典：useDict + DictTag

```js
import { useDict } from '@/composables/useDict'
import { toOptions } from '@/utils/dict'

const dict = useDict('sys_common_status', 'wms_warehouse_type')
// 模板中：dict.wms_warehouse_type 为该类型的字典数据数组
// 下拉选项：:options="toOptions(dict.wms_warehouse_type)"
```

```vue
<!-- 按字典显示带颜色的标签（颜色取字典数据的 tag_color） -->
<DictTag type="wms_warehouse_type" :value="record.type" />
```

字典数据由 `store/dict.js` 按类型缓存，同一类型只请求一次（接口 `/system/dict/data/type/{type}`，系统字典返回平台的取值，业务字典返回当前租户的取值）。加载后标签按界面语言翻译：英文译文在 `locales/en-US/dict.js`（`字典类型: { 字典值: '英文' }`），没有译文时显示数据库中的标签，所以新增内置字典时要同时加英文译文。状态、类型等取值一律通过字典显示，不在页面中硬编码标签文字。

字典分为两种（见 [字典](../architecture/tenant#字典)），前端的用法相同，区别在于取值能否写在代码里：

| 种类 | 维护 | 前端判断取值时 |
| --- | --- | --- |
| 系统字典（状态、单据类型等） | 平台在「系统管理 → 字典管理」中改名称、颜色、排序，不能增删取值 | 用 `@/constants/enums` 中的常量（字典值与后端枚举名称一致） |
| 业务字典（客户等级、商品品牌、收发类别等；物料分类按字典类型读取的用法相同，选择时用树形的 `MaterialCategorySelect`） | 租户在「系统管理 → 业务字典」中新增、改名、停用 | 下拉选项全部来自字典，不在页面中写死可选值；只有程序依赖的内置取值可以用字面量或在页面中定义常量 |

### 不能手工选择的取值

有些字典取值只能由业务单据自动产生（如出入库类型中的「采购入库」由采购入库单生成、项目费用中的「人工」来自工时、商机阶段中的「赢单 / 输单」由专门的操作产生），后端会拒绝手工录入。下拉中仍列出这些取值，但设为不可选并说明来源，让用户知道为什么不能选：

```js
// views/crm/opportunity/index.vue：新建只能选进行中的阶段，赢单 / 输单显示为禁用并提示在商机详情中推进
const openStageOptions = computed(() =>
  toOptions(dict.crm_opp_stage).map((o) => (OPEN_STAGES.includes(o.value) ? o : { ...o, label: t('crm.opportunity.closedStageHint', { label: o.label }), disabled: true }))
)
```

说明较长时放在选项右侧（`components/wms/wms.js` 的 `docTypeOptions` 返回 `{ value, label, disabled, hint }`，`StockDocForm.vue` 用 `#option` 插槽显示 `hint`，并设 `option-label-prop="label"` 让选中后只显示名称）。新增由业务单据生成的出入库类型时，在 `wms.js` 的 `AUTO_TYPE_SOURCES` 中登记来源。

## 状态与类型常量

页面中比较状态、类型等取值时使用 `@/constants/enums` 中的常量，不写 `'DRAFT'` 这样的字面量：

```js
import { OrderStatus, WorkOrderStatus } from '@/constants/enums'

if (record.status === WorkOrderStatus.DRAFT) { ... }
const editable = [OrderStatus.APPROVED, OrderStatus.PARTIAL].includes(d.status)
```

```vue
<a-button v-if="record.status === LoanStatus.DRAFT" ...>
```

- 该文件由 `npm run gen:enums`（`scripts/gen-enums.mjs`）从后端 `lemon-common`、`lemon-framework`、`lemon-modules` 中**文件名与枚举同名的顶层 Java 枚举**生成，**不要手工修改**；后端新增或修改枚举后重新生成并一起提交。
- 每个枚举导出一个冻结对象，键和值都是常量名（与数据库、JSON 中的取值一致），注释带 Java 类名和对应的字典。
- 导出名为 Java 简单类名；多个模块有同名枚举时全部加模块前缀（如 `WmsDocStatus`、`MesDocStatus`），`lemon-common` / `lemon-framework` 的前缀为 `Common` / `Framework`。
- `npm run i18n:check` 的最后一步（`gen-enums.mjs --check`）检查生成的文件是否与后端一致，不一致时提示重新生成。
- 业务字典（租户可扩展的分类）、Java 类内部的嵌套枚举、前端自己合成的取值不在其中，仍用字面量或在页面 / 模块的 js 中定义常量。
- 用 `@JsonValue` 自定义 JSON 取值的枚举不生成。目前只有启用 / 停用 `EnableStatus`，接口中是数字 1 / 0，前端用 `@/utils/constants` 中的 `STATUS_ENABLED`（1）/ `STATUS_DISABLED`（0），如新增表单的默认值 `status: STATUS_ENABLED`。

## 单条操作：useAction

删除、审核、关闭、提交等单条操作的流程都是「（可选的确认）→ 调接口 → 提示成功 → 刷新」，用 `useAction` 生成处理函数，不必每次写 `async function`：

```js
import { useAction } from '@/composables/useAction'

// 参数原样传给接口；a-popconfirm 已经确认过，不再弹确认框
const remove = useAction(deleteLoan, { successKey: 'common.msg.deleteSuccess', reload: () => load() })

// 先弹确认框；成功提示按接口返回值决定
const submit = useAction((r) => submitCarRequest(r.id), {
  confirm: (r) => t('oa.car.confirmSubmit', { no: r.requestNo }),
  successKey: (approving) => (approving ? t('oa.car.submittedFlow') : t('oa.car.approved')),
  reload: () => load()
})
```

```js
// 在操作列中使用：直接显示的操作用气泡确认（confirm），已确认过，useAction 不再弹框
const rowActions = (record) => [
  { type: 'submit', perm: 'oa:car:submit', show: record.status === CarRequestStatus.DRAFT, onClick: () => submit(record) },
  { type: 'delete', perm: 'oa:car:remove', confirm: t('common.msg.confirmDelete'), onClick: () => remove(record.id) }
]
```

| 选项 | 说明 |
| --- | --- |
| `confirm` | 先弹出 `Modal.confirm`：标题文字、`Modal.confirm` 的参数对象，或 `(...参数) => 前两者`（返回空时不确认） |
| `successKey` | 成功提示的消息键（默认 `common.msg.operationSuccess`），或 `(接口结果, ...参数) => 提示文字`（返回空不提示）；`false` 不提示 |
| `reload` | `(接口结果, ...参数) => 成功后执行`，一般是刷新列表或详情。写成 `() => load()`，即使声明在 `useTable` 之前也不会出错 |
| `loading` | 一个 `ref(false)`，调用期间为 `true`，用于按钮的 loading 状态 |

失败时由请求拦截器提示错误，返回的 Promise 会 reject；有确认框时确认框由 `Modal` 处理，不 reject。

## 单据明细：useLineItems + LineItemsTable

有明细行的单据表单用 `useLineItems` 管理增删行、行 key 和合计，表格用 `components/common/LineItemsTable.vue`：

```vue
<div class="items-head">
  <span>{{ $t('common.field.total') }} <b>{{ money(itemTotal) }}</b></span>
  <a-button size="small" @click="lines.addRow()">{{ $t('common.action.addRow') }}</a-button>
</div>
<LineItemsTable :items="form.items" :columns="itemColumns" :min-rows="1">
  <template #cell="{ column, record }">
    <template v-if="column.key === 'accountId'">
      <AccountSelect v-model:value="record.accountId" />
    </template>
    <template v-else-if="column.key === 'amount'">
      <a-input-number v-model:value="record.amount" :min="0.01" :precision="2" class="full" />
    </template>
  </template>
</LineItemsTable>
```

```js
import LineItemsTable from '@/components/common/LineItemsTable.vue'
import { useLineItems } from '@/composables/useLineItems'
import { money } from '@/utils/number'

const itemColumns = [
  { title: t('fin.claim.expenseAccount'), key: 'accountId', width: 260 },
  { title: t('common.field.amount'), key: 'amount', width: 140 },
  { title: t('common.action.operation'), key: 'action', width: 60 }   // key 为 action 的列默认是删除按钮
]

// 表单对象会被 useFormDrawer 整体替换，所以传函数
const lines = useLineItems(() => form.value.items, { newRow: () => ({ accountId: undefined, amount: undefined }) })
const itemTotal = lines.total('amount')      // computed，按 round2 舍入

// 编辑时给后端返回的明细补上 key
fetch: async (record) => {
  const d = await getClaim(record.id)
  return { ...d, items: d.items.map(lines.withKey) }
}
```

`useLineItems(items, { newRow, field })`：

| 返回值 | 说明 |
| --- | --- |
| `addRow(extra?, { first }?)` | 加一行并返回该行，`newRow(当前明细)` 的默认值被 `extra` 覆盖；`{ first: true }` 加在最前面 |
| `removeRow(行或下标)` | 删除一行（表格分页时传行对象） |
| `withKey(item)` | 给后端返回的明细补上 `key`（已保存的用 `item-{id}`，新增行生成临时 key）；也可以单独导入 `lineKey`、`rowKey` |
| `total(字段或函数, round?)` | 合计（computed），默认 `round2`，传 `(n) => n` 不舍入 |
| `itemName(record, 字段)` | 行内表单项的校验路径 `[field, 行位置, 字段]`，用于 `a-form-item` 的 `name`，`field` 默认 `items` |

`LineItemsTable` 的属性和插槽：

| 属性 / 插槽 | 说明 |
| --- | --- |
| `items`、`columns` | 必填。行 key 固定为 `key`；横向滚动宽度默认为各列 `width` 之和，可用 `scroll-x` 指定 |
| `min-rows` | 行数小于等于该值时删除按钮不可用（默认 0） |
| `confirm-remove` | `(行) => 确认框标题`，返回空时直接删除 |
| `pagination`、`empty-text` | 同 `a-table` |
| `#cell` | 除操作列外的单元格，参数同 `a-table` 的 `bodyCell`（`column`、`record`、`index`） |
| `#header` | 自定义列头，参数同 `a-table` 的 `headerCell`（`column` 等），不处理的列仍显示 `title`；示例为税率列头的「统一设置税率」，见 [开单取价 - 税率](./pricing#税率) |
| `#action` | 替换默认的删除按钮 |
| `@remove` | 删除一行后触发，参数为该行 |

完整的单据示例见 [单据开发公共组件](./doc-components)，现有页面可参考 `components/scm/QuotationForm.vue`、`components/wms/CheckForm.vue`、`views/fin/claim/index.vue`。

## 数字的显示与舍入

金额、数量的显示和舍入统一用 `utils/number.js`，与后端 `Decimals` 的精度一致（金额 2 位、数量和单价 4 位，四舍五入），不要在页面里再写 `toLocaleString`、`Math.round(x * 100) / 100`：

| 函数 | 说明 |
| --- | --- |
| `money(n, empty = '-')` | 千分位、2 位小数，空值显示 `empty` |
| `moneyOrBlank(n)` | 同上，0 或空值显示为空（账簿中更易读） |
| `price(n)` | 千分位、2～4 位小数 |
| `qty(n, digits = 4)` | 千分位，去掉多余的 0，最多 4 位小数，空值显示 `-` |
| `num(v, digits = 0)` | 千分位，最多 `digits` 位小数，空值或非数字显示 `-` |
| `formatDecimal(n, { min, max })` | 自定义小数位数 |
| `round2(n)` / `round4(n)` | 四舍五入到 2 位 / 4 位，提交前处理浮点误差（如 `0.3 - 0.1`） |
| `nz(n)` | 空值、非数字按 0 处理 |
| `sumBy(list, 字段或函数, round = round2)` | 求和 |

模块中已有的 `formatMoney`（`components/scm/scm.js`）、`formatQty`（`components/wms/wms.js`）等是这些函数的封装，可以继续使用。

## 选择资料的下拉

可能上千条的资料用远程搜索组件，不要一次性加载全部再在前端过滤：

| 资料 | 组件 |
| --- | --- |
| 客户 / 供应商（含承运商） | `components/scm/PartnerSelect.vue` |
| 物料（支持扫码） | `components/wms/MaterialSelect.vue` |
| 员工 | `components/hr/EmployeeSelect.vue` |
| 用户 | `components/user/UserSelect.vue`、`components/common/IdentityUserSelect.vue`（流程身份中的用户） |
| 设备 | `components/mes/EquipmentSelect.vue` |
| 项目 | `components/pm/ProjectSelect.vue` |

其他资料用通用的 `components/common/RemoteSelect.vue` 或组合式函数 `composables/useRemoteOptions.js`。`RemoteSelect` 的主要属性：

| 属性 | 说明 |
| --- | --- |
| `fetch({ keyword, current, size })` | 按关键字取一页，返回数组或 `{ records, total }` |
| `fetchByIds(ids)` | 按 ID 取已选记录的名称，用于回显 |
| `toLabel` | 记录转为显示文字 |
| `multiple` | 多选 |
| `pinned` | 置顶的记录（如报工时工序所在工作中心的设备） |
| `sourceKey` | 数据来源标识：`fetch` 依赖会变化的条件时必须传，变化后丢弃已加载的选项和记住的记录、作废进行中的请求，下次打开按新来源取第一页（`useRemoteOptions` 中对应 `reset()`） |

行为约定：

- 打开时取第一页（20 条），输入时防抖 300ms 搜索，滚动到底部加载下一页，并提示「滚动加载更多，或输入编码、名称、拼音首字母查找」；
- **按 ID 回显**：已选值优先用表单数据带的名称（`label`），没有时组件按 ID 取名称（接口的 `ids` 参数，`api` 中的 `xxxByIds`），不依赖把全部数据加载到前端；`utils/batchByIds.js` 把同一时刻多行的请求合并为一次（如凭证分录、报销明细每行的项目）；
- **数据来源切换**：`PartnerSelect` 的 `type`（客户 / 供应商）与 `carrier`、`ProjectSelect` 的 `mine`、`UserSelect` 的 `fetcher` 会改变数据来源，这些组件已把它们作为 `sourceKey` 传给 `RemoteSelect`；自己基于 `RemoteSelect` 写的组件同样处理。不要直接监听 `fetch`：模板中的箭头函数每次渲染都是新函数，会导致每次渲染都重置；
- **已选值由页面清空**：来源切换后组件不自动清空已选值（编辑时类型和已选值同时载入，自动清空会丢掉刚载入的值），切换类型的页面自己清空，避免带着客户 ID 提交供应商单据；
- 后端下拉接口的分页、`ids` 参数和关键字匹配规则见 [后端开发 → 主数据检索与下拉](./backend#主数据检索与下拉)。

小程序的搜索弹层 `pkg-wms/components/SearchSheet.vue` 同样输入防抖搜索、上拉加载下一页（`has-more` + `@more`，父组件按当前关键字加载下一页并追加）。

## 下拉框与表格的显示

全局约定（`main.js`、`style.css`、`utils/ellipsisTitle.js`），页面不需要额外处理：

- **下拉框按内容宽度展开**：`Select`、`TreeSelect` 的 `dropdownMatchSelectWidth` 默认改为 `false`，弹层不窄于输入框、最宽 560px，更长的选项换行显示而不是省略，所以放在表格窄列中的下拉框也能看全选项。`false` 会关闭虚拟滚动，**选项可能很多的下拉保留虚拟滚动**，给一个固定宽度的数字：物料、科目 `400`，客户 / 供应商、项目 `360`，员工、用户 `300`，仓库、库位 `280`（见 `MaterialSelect`、`AccountSelect`、`PartnerSelect` 等选择组件）。新写这类远程搜索的选择组件时同样设置 `:dropdown-match-select-width="数字"`。
- **编辑表格中的下拉框占满单元格**：表格单元格内的 `a-select` 默认 `width: 100%`（`:where()` 选择器，不增加优先级，组件中显式设置的宽度仍然生效）。可编辑明细表中放物料、库位、税率等下拉的列要留够宽度（物料约 290、库位约 200）。
- **省略单元格悬停显示全文**：列设置了 `ellipsis: true` 时，antd 只给纯文本单元格加 `title`；`installEllipsisTitle` 全局监听鼠标悬停，用 `#bodyCell` 插槽渲染的单元格内容被截断时也会显示完整文字。
- **表格中的标签换行**：非省略列中的 `a-tag`（如 `DictTag`）在窄列中换行显示，不会溢出单元格，英文界面的长标签也能完整显示。
- **子页标题**：`SubPage` 的标题过长被截断时悬停显示全文。

## 拆分大页面

页面超过约 500 行时，把弹窗、标签页、表单拆成同目录下的子组件，`index.vue` 只保留列表和组件的组装：

```
views/mes/wo/
├── index.vue            列表、查询、打开子组件
├── wo.js                本页面共用的常量和函数
├── WoForm.vue           新增 / 编辑
├── WoDetail.vue         详情（SubPage），内含 WoMaterialsTab、WoOpsTab、WoReportsTab、WoDocsTab
└── WoReportModal.vue、WoQtyModal.vue、WoSplitModal.vue、WoReworkModal.vue   各种操作弹窗
```

子组件通过 `defineExpose({ open })` 暴露打开方法，操作完成后 `emit('success')` 等事件通知页面刷新。被多个页面使用的表单、详情放到 `components/<模块>/` 下。

## 按钮权限：v-perm

```vue
<a-button v-perm="'wms:warehouse:add'" type="primary">{{ $t('wms.warehouse.createTitle') }}</a-button>
<!-- 数组：满足其一即可 -->
<a-button v-perm="['scm:purchase:add', 'scm:purchase:edit']">{{ $t('common.action.save') }}</a-button>

<!-- a-popconfirm 这类没有根元素的组件，外面包一层元素 -->
<span v-perm="'wms:warehouse:remove'">
  <a-popconfirm :title="$t('wms.warehouse.confirmDelete', { name: record.name })" @confirm="remove(record.id)">
    <a-button type="link" danger size="small">{{ $t('common.action.delete') }}</a-button>
  </a-popconfirm>
</span>
```

`v-perm` 在挂载时移除没有权限的元素。表格操作列中的操作不用 `v-perm`，写在 `TableActions` 操作的 `perm` 属性中（见「[操作列](#操作列)」）。需要在脚本中判断时用 `useUserStore().hasPerm(perm)`，例如 `StatusSwitch` 的 `:disabled="!userStore.hasPerm('wms:warehouse:edit')"`。

## 样式与深色模式

- 自定义样式使用全局 CSS 变量（定义在 `src/style.css`）：`--app-primary`、`--app-bg`、`--app-card`、`--app-border`、`--app-hover`、`--app-text`、`--app-text-2`、`--app-text-3` 等。亮色为默认值，`html[data-theme='dark']` 时切换为暗色，使用变量的样式自动适配深色模式。
- 主题色由用户在[界面设置](./ui-settings)中选择，强调色一律用 `--app-primary`、`--app-primary-bg`、`--app-primary-hover`、`--app-primary-border`（`components/ThemeVars.vue` 按 antd token 写到 html 上），半透明写 `color-mix(in srgb, var(--app-primary) 20%, transparent)`，**不要写死 `#1677ff`、`rgba(22, 119, 255, …)`**；图表系列色、状态色、第三方品牌色是数据颜色，不跟随主题色，见 [界面设置 · 主题色与 CSS 变量](./ui-settings#主题色与-css-变量)。
- 页面私有样式写在 `<style scoped>` 中。
- 必须针对深色模式单独写的样式（变量覆盖不到的渐变、图片透明度等），写在**非 scoped** 的 `<style>` 中，并用页面根类名限定范围，因为需要匹配根元素 `html` 上的 `data-theme`，而 scoped 样式中的 `:global()` 不生效：

```vue
<style scoped>
.hero {
  background: var(--app-card);
}
</style>

<style>
/* 暗色：需要匹配根元素的 data-theme，不能放在 scoped 中 */
html[data-theme='dark'] .workbench .hero {
  background: linear-gradient(100deg, rgba(255, 212, 59, 0.07), rgba(0, 0, 0, 0) 55%), var(--app-card);
}
</style>
```

## 移动端

- 页面要在窄屏下可用：表单用 `a-row` / `a-col` 的响应式栅格（`:xs="24" :sm="12"`），抽屉宽度用 `min(640px, 100vw)`。
- 手机 / PDA 的移动作业页面放在 `views/mobile` 下，菜单路径以 `/m` 开头，使用全屏的 `MobileLayout`。
- 微信小程序是单独的项目 `lemon-mp`（uni-app），与 Web 端共用后端接口和 `constants/enums.js`、`locales/en-US/dict.js`。修改这两个文件中已有的常量名或字典键时，同时检查小程序中的引用（`@web/...`）；首页待办、站内消息的链接在小程序中按 Web 端路由前缀转到对应页面，修改 Web 端路由时同步修改 `lemon-mp/src/config/entries` 中的 `links`。见 [微信小程序开发](./miniapp)。

## 数据大屏

数据大屏不使用后台布局，是两个静态路由（`router/index.js`）：

| 路由 | 页面 | 说明 |
| --- | --- | --- |
| `/screen/:key` | `views/screen/ScreenPage.vue` | 登录后查看，`key` 为 `factory`（生产车间）/ `progress`（生产进度）/ `warehouse` / `sales` / `quality`（不区分大小写）；`?rotate=factory,quality&interval=60` 轮播，`?workCenterId=` 生产车间、生产进度按工作中心显示（`screen.js` 的 `WORK_CENTER_SCREENS`） |
| `/screen-share/:token` | `views/screen/ShareScreenPage.vue` | 投屏链接，免登录。路由守卫对 `SCREEN_SHARE_PATH` 开头的路径直接放行，不加载用户和菜单（电视上可能残留过期的登录令牌） |

两者都交给 `ScreenRunner.vue`：轮播、每 30 秒刷新当前大屏、请求失败时保留上次数据并在标题栏提示离线。通用组件在 `components/screen`：

| 组件 | 作用 |
| --- | --- |
| `ScreenShell` | 外壳：按 1920 × 1080 设计、`transform: scale` 等比缩放铺满窗口；标题栏（企业名称、日期、时钟、更新时间 / 离线提示）、多屏切换、右下角轮播 / 全屏 / 返回按钮 |
| `ScreenKpi` | 指标卡（数字滚动动画），属性 `label`、`value`、`unit`、`digits`、`sub`、`subClass`（`up` / `down`）、`color` |
| `ScreenPanel` | 面板（标题 + `#extra` 插槽） |
| `ScrollList` | 自动滚动列表，`columns` 的 `width` 用 CSS Grid 写法（`140px`、`1fr`），`#cell` 插槽自定义单元格 |
| `screen.js` | `SCREENS` 大屏清单、`WORK_CENTER_SCREENS` 可按工作中心显示的大屏、配色 `COLORS` / `PALETTE`、`fmtNum` / `fmtMoney` / `fmtRate` 格式化、`axisStyle` / `tooltip` / `legend` / `gradient` 图表样式 |

图表使用 `<EChart :option height="100%" dark />`，`dark` 强制暗色配色，不跟随系统主题。大屏的数据请求在 `api/bi/screen.js` 中用独立的 axios 实例：失败时不弹全局提示、401 不跳转登录页（无人值守的电视不能被弹窗打断），投屏链接请求不带登录令牌。

### 新增一块大屏

1. 后端：在 `bi/model/ScreenKey` 中加枚举值（参数为大屏标题的消息键和能否按工作中心显示，如 `FACTORY("bi.label.factory", true)`，消息键在 `bi.properties`、`bi_en.properties` 中登记），在 `bi/dto/BiScreen` 中加一个实现 `ScreenData` 的 record（带 `key`、`title`、`time`，`ScreenData` 是 `sealed` 接口，要在 `permits` 中加上），在 `BiScreenService.data` 的 `switch` 中加一个方法，一次返回 `kpi`、各图表和列表的全部数据（统计查询的结果用带 setter 的类，不返回 `Map`）；统计 SQL 写在 `BiScreenMapper.xml` 中，按租户自动过滤，不加数据权限（大屏接口要求「全部数据」）。列表加 `LIMIT`，趋势类数据用 `fillDays` 补齐没有数据的日期。
2. 前端：在 `views/screen` 下新建 `XxxScreen.vue`（接收 `data` 属性，引入 `./screen.css` 使用 `screen-grid` 的「一行指标卡 + 两行面板」布局），在 `ScreenRunner.vue` 的 `COMPONENTS` 中登记，在 `components/screen/screen.js` 的 `SCREENS` 中加入 `key`、`label`、`desc`（用 `t('screen.screens.xxx')`，译文在 `locales/<语言>/screen.js`；数据大屏页面的卡片、投屏链接表单的选项都来自这里；能按工作中心显示的同时加入 `WORK_CENTER_SCREENS`）。大屏上直接拿到的字典值用 `dictLabel` / `withDictLabel` 按语言显示。
3. 投屏链接按 `ScreenKey` 保存（`bi_screen_share.screens` 逗号分隔），无需改表；如果 `screens` 的总长度可能超过 128 个字符，需要加宽该列。
4. 只适合部分用户看的数据（如薪资）不要放进大屏：大屏可以通过投屏链接免登录查看。

## 国际化

- **不要在页面中硬编码中文**：模板用 `$t('键')`，`<script setup>` 中 `const { t } = useI18n()`，普通 js 模块 `import { t } from '@/locales'`；键同时加到 `locales/zh-CN/<模块>.js` 和 `locales/en-US/<模块>.js`。
- 通用的操作、字段、状态、提示、校验优先复用 `common.*`（`common.action.save`、`common.field.status`、`common.msg.saveSuccess`、`common.rule.required` 等）。
- 带参数的句子写成一个完整的键（`'确定删除仓库「{name}」？'`），不要用 `t()` 拼接片段；文字中的 `@ | $ { }` 写成 `{'@'}`。
- 新增内置菜单时在 `locales/en-US/menu.js` 按菜单 ID 加英文名称，新增内置字典时在 `dict.js` 加译文。
- 只对中文有意义的处理（金额大写等）用 `isZh()` 判断；有意保留的中文在行内写 `i18n-ignore`。
- 提交前运行 `npm run i18n:check`，并切换为 English 检查布局（英文通常更长）。详见 [国际化](./i18n)。

## 其他约定

- 不使用 `alert`、`confirm`，确认用 `Modal.confirm` 或 `a-popconfirm`，提示用 `message`。
- 复用已有的格式化函数保持全站一致：金额、数量、单价用 `utils/number.js`（见 [数字的显示与舍入](#数字的显示与舍入)），金额大写 `components/fin/fin.js` 的 `moneyUpper`，文件大小、时长等用 `utils/format.js`。
- 打印使用 `utils/print.js` 的 `printDocs`（后端生成 PDF，在全局的打印预览窗口中打印或下载），见 [单据编号与打印](./doc-no-print)。
- 需要支持自定义字段的表单、列表、详情使用 `useCustomFields`、`CustomFieldsForm`、`useCustomColumns`、`CustomFieldsView`，见 [业务实体接入自定义字段](./custom-field)。
- 界面要随业务参数变化（如是否允许直接开单）时用 `useBizRules`，不要把参数写死在页面里，也不要为一个开关单独加接口，见 [新增业务参数](./biz-rule#前端按参数显示界面-publickeys-usebizrules)。
- 供应链单据需要带出单价、查看历史价格时复用 `defaultPrices`（`api/scm/pricing.js`）和 `components/scm/PriceReference.vue`，见 [开单取价与价格参考](./pricing)。
- 前端没有配置 lint 和测试，提交前请在浏览器中验证亮色、深色两种主题、中英文两种语言和窄屏显示；改动布局相关代码时还要验证[界面设置](./ui-settings#布局)的四种布局。
