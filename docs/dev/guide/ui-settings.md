---
order: 2.5
---

# 界面设置

顶栏的「界面设置」按钮（`SkinOutlined` 图标）打开右侧抽屉（`layout/components/settings/SettingDrawer.vue`），修改立即生效（实时预览），底部「恢复默认」（保留侧边栏折叠和语言）。用户手册见 [界面设置](/manual/guide/ui-settings)。本页说明设置项的实现、主题色变量和保存方式，**写自定义样式时请先看[主题色与 CSS 变量](#主题色与-css-变量)**。

## 设置项

默认值、预设主题色、取值校验在 `lemon-web/src/utils/uiSettings.js`（`DEFAULT_SETTINGS`、`PRESET_COLORS`、`normalizeSettings`）：

| 项 | 键 | 取值 | 默认 |
| --- | --- | --- | --- |
| 主题模式 | `themeMode` | `ThemeMode`：`light` / `dark` / `system` | `system`（随系统切换） |
| 主题色 | `primaryColor` | `#rrggbb`，10 个预设或自定义取色 | `#1677ff`（拂晓蓝，品牌色） |
| 布局 | `layout` | `LayoutMode`：`mix` / `side` / `top` / `column` | `mix` |
| 侧边栏分组 | `sideGroups` | `SideGroups`：`collapse` / `accordion` / `expand` | `collapse` |
| 显示多标签页 | `tabs` | 布尔 | `true` |
| 紧凑模式 | `compact` | 布尔，`theme.compactAlgorithm` | `false` |
| 侧边栏折叠 | `collapsed` | 布尔 | `false` |
| 界面语言 | `locale` | `LOCALES` 中的取值 | 见[语言](#语言) |

`normalizeSettings` 丢弃不认识的项、非法取值用默认值（本地缓存和服务端内容都可能来自旧版本或被修改过），并兼容旧版本本地缓存只有 `{ dark, collapsed }` 的情况。

- **主题模式**：`appStore.dark` 是实际是否深色（`system` 时按 `prefers-color-scheme` 计算并监听变化），`html[data-theme]` 随之切换，深色样式仍写在非 scoped 的 `html[data-theme='dark'] ...` 中（见 [前端开发规范 · 样式与深色模式](./frontend#样式与深色模式)）。顶栏原有的深浅色快捷切换保留。
- **主题色**：`App.vue` 把它作为 `colorPrimary` / `colorInfo`（链接色由 colorInfo 派生）交给 Ant Design 的 `ConfigProvider`，悬停、浅色背景等派生色由 antd 算法生成，深浅色各自正确。
- **没有提供**的项：「固定顶栏」（页头本来就固定，只有内容区滚动）、圆角和侧边栏宽度（收益小，保持简洁）。

## 主题色与 CSS 变量

Ant Design Vue 4 本身不输出 CSS 变量，原来页面里写的 `var(--ant-color-primary, #1677ff)` 实际一直取的是后备值。现在 `components/ThemeVars.vue` 用 `theme.useToken()` 把派生后的 token 写成 html 上的 CSS 变量，随主题色、深浅色、紧凑模式实时更新：

| 变量 | 含义 |
| --- | --- |
| `--app-primary` | 主题色 |
| `--app-primary-bg` | 主题色的浅色背景（选中行、标签底色等） |
| `--app-primary-hover` | 悬停色 |
| `--app-primary-border` | 主题色边框 |
| `--ant-color-primary`、`--ant-color-primary-bg` | 与 antd token 同名，兼容已有写法 |
| `--ant-color-success` / `warning` / `error`、`--ant-color-text-tertiary` 等 | 状态色、文字色 |

::: warning 注意
**自定义样式中的强调色一律用这些变量**，不要写死 `#1677ff`、`rgba(22, 119, 255, …)`，否则切换主题色后会残留蓝色。需要半透明时用 `color-mix`：

```css
.node.active {
  border-color: var(--app-primary);
  background: color-mix(in srgb, var(--app-primary) 20%, transparent);
}
```

图表系列色、状态色（运行中、等级等）、第三方品牌色（如钉钉蓝）是数据颜色，不跟随主题色，保持原值。
:::

## 布局

`layout/BasicLayout.vue` 按 `appStore.layout` 组合以下组件：

| 布局 | 组成 |
| --- | --- |
| `mix` 顶部模块 + 侧边菜单（默认） | 顶栏切换模块，侧边栏显示当前模块的分组和页面（`SideMenu` 的 `module` 模式） |
| `side` 侧边菜单 | 全部模块、分组、页面的多级树（`SideMenu` 的 `tree` 模式，分组按[侧边栏分组](#侧边栏分组)显示，展开一个模块时收起其他模块），顶栏显示完整面包屑 |
| `top` 顶部菜单 | 没有侧边栏，`TopMenu` 把全部菜单显示为水平菜单，模块的下拉面板按分组排成多列（`style.css` 的 `.top-menu-popup` / `.top-menu-cols-N`，列数按行数估算，分组不跨列），放不下的模块收进「…」；Logo 移到顶栏，不显示折叠按钮 |
| `column` 双栏 | 最左一列 `ModuleRail` 显示模块图标和名称，第二栏显示当前模块的分组和页面，收起时第二栏隐藏；首页等不属于模块的页面只显示模块栏 |

- 菜单项统一由 `layout/menuItems.js` 的 `toMenuItems` 从 `/auth/menus` 生成（已按权限过滤），各布局的高亮都按当前路由；多标签页、菜单搜索、面包屑与布局无关。新增页面只需按 [新增菜单与授权](./menu) 登记，四种布局自动出现。
- 小于 768px 时不区分布局，统一使用抽屉菜单；768 ~ 1199px 侧边栏默认收起。
- 移动作业（`MobileLayout`）、数据大屏、打印等独立页面不使用后台布局，不受影响。

### 侧边栏分组

`sideGroups`（issue #133，`utils/uiSettings.js` 的 `SideGroups`，抽屉中用 `a-segmented` 选择）决定模块下的二级目录（分组）在侧边栏中的显示方式，作用于 `mix` / `column`（`SideMenu` 的 `module` 模式）、`side`（`tree` 模式）布局和手机抽屉（`full` 模式）；`top` 布局的下拉面板、菜单搜索不受影响。

| 取值 | 效果 | 实现 |
| --- | --- | --- |
| `collapse` 可折叠（默认） | 分组是子菜单，当前页面所在的模块和分组总是展开，用户展开 / 收起的状态记在本浏览器 | `toMenuItems(..., { groups: 'submenu' })`；子菜单与分组标题一样不显示图标（各分组有的配了图标、有的没有，文字对不齐） |
| `accordion` 手风琴 | 同上，展开一项时收起同一层的其他项 | `menuItems.js` 的 `siblingKeys(items, key)` 返回同一父项下可展开项的 key，`SideMenu` 的 `openWith` 展开时过滤掉同层项 |
| `expand` 始终展开 | 分组为不可折叠的标题（旧版本样式） | `groups: 'group'` |

- **展开状态**：`SideMenu` 的 `openKeys` 保存在 `localStorage` 的 `lemon_erp_menu_open`（`utils/storage` 的 `load` / `save`，各布局共用；分组 key 为 `group-<菜单ID>`，模块为路由路径）。路由变化时用 `parentKeys` 把当前页面的上级并入展开项；`tree` 模式下模块（顶层）始终互斥，同时只展开一个模块。展开状态是浏览器本地的使用习惯，不随界面设置保存到服务端。
- **收起成图标**：`module` 模式且侧边栏收起时，分组按 `group` 生成后改为分隔线，不受此项影响；收起时子菜单是悬停弹出，`openChange` 不改变展开状态。
- **缩进**：侧边栏只有 220px，有可折叠的子菜单分组时 `inline-indent` 由 24px 改为 16px（`module` 模式下有子菜单即改；`tree` / `full` 模式下有两级子菜单时改），始终展开时与旧版相同。

## 保存

每个用户一份，**服务端为准、浏览器缓存**。

### 后端

- 表 `sys_user_setting`：`user_id`、`setting_key`、`setting_value`（JSON 文本），唯一约束 `(user_id, setting_key, tenant_id)`。单独建表而不是在 `sys_user` 上加 JSON 列：用户列表、登录等查询不带大字段；以后新增个人设置用新的 key 即可，不必加表；删除用户时一并删除。
- `UserSettingService` 只读写**当前登录用户**自己的设置（请求体里的 userId 只是内容，不能借此写别人的设置）。
- 接口 `GET` / `PUT /profile/settings/{key}`，界面设置的 key 为 `ui`，PUT 整体替换：

| 校验 | 规则 |
| --- | --- |
| key | 小写字母开头的字母、数字、下划线 |
| 内容 | 必须是 JSON 对象（不能是数组、字符串），不超过 8000 字符 |
| 数量 | 每人最多 20 项 |

- 修改较频繁，不记操作日志。
- 登录后 `/auth/info` 的 `uiSettings` 一并返回，不再单独请求；只在登录后读一次，按唯一索引查询，不加缓存。
- 已有库升级执行 `sql/upgrade/20261111_user_setting.sql`（只新建一张表，可重复执行），见 [升级说明](../deploy/upgrade)。

### 列表设置

列表的隐藏列、列宽、列顺序和自定义视图（issue #160，见 [前端开发规范 · 列表自定义](./frontend#列表自定义)）同样保存在 `sys_user_setting`，每个页面一行，key 为 `table:页面标识`（页面标识即 `useColumns` 的存储键，为字母、数字、`-` `_` `.`；`setting_key` 为 64 个字符，已有库执行 `20261215_table_settings.sql` 加长），与其他设置项分开校验和计数：

| 接口 | 说明 |
| --- | --- |
| `GET /profile/table-settings` | 一次返回当前用户全部页面的设置（按 `(user_id, setting_key)` 唯一索引的前缀范围读取），登录后读取一次 |
| `PUT /profile/table-settings/{页面}` | 保存单个页面，单页不超过 16000 字符（含多套视图），每人最多 300 个页面（超过时提示「保存列表设置的页面过多」） |
| `DELETE /profile/table-settings/{页面}` | 删除单个页面的设置（恢复默认且没有视图时） |

`/profile/settings/{key}` 不能读写列表设置。

### 前端

`store/app.js`：

- 修改后立即写入本地缓存 `lemon_erp_settings`，800ms 防抖保存到服务端；退出登录前、页面关闭或刷新时（`keepalive` 请求）把还没保存的修改发出去。
- 登录后应用服务端的设置；服务端还没有时，把本地设置（含旧版本只有 `{ dark, collapsed }` 的本地设置）上传。
- 登录页使用本地缓存的上次设置。
- 演示模式下所有人共用账号，只保存在本地，抽屉底部的提示相应改为「设置只保存在本浏览器」。

### 语言

切换语言仍保存在浏览器（`lemon_erp_locale`，登录页也能切换），已登录时同时写入界面设置的 `locale`。在没有选择过语言的浏览器上登录时采用服务端保存的语言（刷新一次页面）；选择过的以本浏览器为准，避免登录页刚选的语言被覆盖。

## 扩展

- **新增一个界面设置项**：在 `uiSettings.js` 的 `DEFAULT_SETTINGS` 中加默认值、在 `normalizeSettings` 中加校验，在 `SettingDrawer.vue` 中加控件，文字加到 `locales/<语言>/layout.js` 的 `layout.settings`；仍保存在 key `ui` 中，后端不用改。
- **新增一种个人设置**（与界面无关）：用新的 key 调用 `/profile/settings/{key}`，注意每人最多 20 项、单项不超过 8000 字符。已有的其他个人设置：`printFormats`（每种单据上次使用的打印格式 `{ 模板标识: 格式 ID }`，Web 与小程序共用，见[多份打印格式](./doc-no-print#多份打印格式)）、`quickLookup`（商品速查选择的价格 `{ price }`，Web 与小程序共用，见[商品速查](./pricing#商品速查)）。
- **新增预设主题色**：在 `PRESET_COLORS` 中加 `{ key, color }`，并在两种语言的 `layout.settings.colors.<key>` 中加名称。
