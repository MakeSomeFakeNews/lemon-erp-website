---
order: 5
---

# SaaS 多租户

柠檬ERP 支持以 SaaS 方式为多家企业提供服务。默认共享数据库、共享表，业务数据按 `tenant_id` 隔离；也可以让某个租户使用[独立数据库](#租户独立数据库)，两种租户同时存在，业务代码相同。开关为 `lemon.tenant.enabled`（环境变量 `LEMON_TENANT_ENABLED`），默认关闭。

| 模式 | 行为 |
| --- | --- |
| 关闭（默认） | 只有平台租户（ID 1），所有数据的 `tenant_id` 都是 1，行为与单租户系统完全一致；不注册租户拦截器，登录不显示「租户」输入框，租户管理菜单隐藏 |
| 开启 | 登录时填写租户名称；租户拦截器自动为 SQL 追加租户条件；平台租户可在「系统管理 → 租户管理」开通租户、在「租户套餐」中限定租户可用的菜单 |

即使不打算开启 SaaS，新写的代码也要遵守本页的约定，这样以后开启时不需要改代码。

## 隔离方式

- 业务表都有 `tenant_id BIGINT NOT NULL DEFAULT 1` 列，唯一约束为「原有列 + `tenant_id`」，编码、单号在租户内唯一（如 `UNIQUE KEY uk_warehouse_code (code, tenant_id)`）。
- 开启后注册 MyBatis-Plus 的 `TenantLineInnerInterceptor`（处理器 `LemonTenantLineHandler`）：所有 SQL，包括 mapper XML 中的 JOIN、子查询、UNION，都自动追加 `tenant_id = 当前租户`；INSERT 自动填充 `tenant_id`。实体类中不需要 `tenantId` 字段，业务代码不需要关心租户。
- 平台共享的表没有 `tenant_id` 列，登记在 `TenantProperties.ignoreTables`：菜单（`sys_menu`）、字典类型（`sys_dict_type`）、定时任务（`sys_job`、`sys_job_log`）、租户与套餐（`sys_tenant`、`sys_tenant_database`、`sys_tenant_package`、`sys_tenant_package_menu`）、系统参数（`sys_config`）、存储配置（`sys_storage_config`），以及只以全局唯一 ID 关联的关系表（`sys_user_role`、`sys_role_menu`、`sys_role_dept`）。
- 字典数据（`sys_dict_data`）有 `tenant_id` 列，但同样登记在 `ignoreTables` 中、不由拦截器处理，由 `SysDictService` 按字典种类指定租户，见下文「字典」。
- 微信小程序绑定（`sys_miniapp_user`）同样有 `tenant_id` 列、登记在 `ignoreTables` 中，由 `SysMiniappBindings` 指定租户。
- Flowable 的 `ACT_*` / `FLW_*` 表不由拦截器处理，引擎按自己的 `TENANT_ID_` 隔离（见下文「工作流」）。

## 当前租户 TenantContext

`framework/tenant/TenantContext` 保存当前线程的租户 ID：

| 场景 | 由谁设置 |
| --- | --- |
| 已登录的请求 | `JwtAuthenticationFilter` 按会话中的租户设置，请求结束后清除 |
| 登录接口 | `AuthService.login` 按填写的租户名称设置 |
| `@Async` 异步方法 | `TenantTaskDecorator` 把提交任务时的租户传递到异步线程（Spring Boot 自动应用到默认线程池） |
| 定时任务 | `SysJobService` 按租户逐个执行（每个租户在自己的租户上下文中，某个租户失败不影响其他租户，日志汇总各租户结果） |
| 未开启 SaaS | 以上场景中均为平台租户 |

开启 SaaS 后，**没有租户上下文时访问租户表直接报错**（`TenantContext.require()` 抛出「当前操作缺少租户上下文」），避免漏加条件读写到其他租户的数据。

需要切换租户时：

```java
// 以指定租户执行，结束后恢复原租户
List<HrShift> shifts = TenantContext.callAs(TenantContext.PLATFORM_TENANT_ID,
        () -> shiftMapper.selectList(Wrappers.emptyWrapper()));
TenantContext.runAs(tenantId, () -> doSomething());

// 不加租户条件执行，只用于平台的跨租户统计、清理
long total = TenantContext.callIgnore(() -> mapper.selectCount(null));
```

登录前还不知道租户、需要按全局唯一的标识查找租户时（如微信小程序按 openid 查找绑定），数据统一存在平台库：表登记到 `TenantProperties.ignoreTables`，由专门的类在平台租户中读写并显式指定租户条件，例如 `SysMiniappBindings`（见 [微信小程序开发](../guide/miniapp#绑定关系)）。查到租户后再用 `callAs` 在该租户下继续处理。

`callIgnore` 和 `@InterceptorIgnore(tenantLine = "true")` 只去掉租户条件，**只覆盖当前所在的一个数据库**。需要处理全部租户时，还要逐个数据库执行，见 [跨租户处理](#跨租户处理)。

::: warning 自建线程与 @Scheduled
自己创建的线程、`@Scheduled` 方法没有租户上下文，开启 SaaS 后访问租户表会报错。异步处理用 `@Async`，定时任务实现 `JobHandler`（由调度器按租户执行），见 [新增定时任务](../guide/job)。
:::

## 租户独立数据库

开通租户时「数据隔离」选择「独立数据库」（`sys_tenant.isolation` = `DATABASE`，枚举 `TenantIsolation`），该租户的账号、业务数据、流程引擎的 `ACT_*` 表都在自己的库中。页面操作见用户手册 [独立数据库](/manual/system/tenant#独立数据库)。

租户库的表结构与平台库完全相同，仍保留 `tenant_id` 列和租户条件，因此 SQL、实体、mapper 都不需要区分两种租户。连接信息存于平台库的 `sys_tenant_database`，密码用 `SecretCipher` 加密、不返回前端；更换 `LEMON_SECRET_KEY`（未设置时为 `JWT_SECRET`）后需要重新填写。

### 主要的类

| 类 | 模块 | 职责 |
| --- | --- | --- |
| `TenantRoutingDataSource` | framework | 包装 `dataSource`，按 `TenantContext` 取连接，没有租户上下文时为平台库。MyBatis、Flowable、事务管理器都使用它 |
| `TenantDataSources` | framework | 各租户的连接池：首次访问时建立，空闲时释放连接。请求线程只读内存，连接信息由后台线程定期重新读取 |
| `TenantTransactionManager`、`TenantTransactionScope` | framework | 记录事务所在的数据库，事务中跨库时自动另开事务 |
| `TenantDatabaseGuard` | framework | 执行 SQL 前检查事务所在的库就是当前租户的库 |
| `TenantSchemaInstaller` | framework | 在空库中执行 `init.sql` 的建表、建索引语句 |
| `TableRows` | framework | 按表名读写整行，平台数据副本和租户迁移共用 |
| `SysTenantDatabaseService` | system | 连接信息的保存、校验，实现 `TenantDatabaseProvider` |
| `SysTenantOrganization` | system | 新租户的组织、角色、基础数据；套餐变化后同步角色菜单 |
| `SysTenantReplicator`、`SysTenantSyncService` | system | 平台数据的副本及其同步 |
| `SysTenantMigrationService` | system | 共享租户迁移到独立数据库、清理旧数据 |
| `FlowableTenantMigration` | workflow | 在租户库中建立、升级 `ACT_*` 表，实现 `TenantDatabaseMigration` |

租户不存在、登记为独立数据库但缺少连接信息、密码无法解密时都直接报错，不会当作共享租户处理。某个租户库不可用时，该租户的请求在取连接超时（默认 5 秒）后失败，平台和其他租户不受影响。

### 事务边界

一个事务只在一个数据库中，**没有分布式事务**：

- 事务中用 `TenantContext.callAs` / `runAs` 切换到另一个库的租户时，自动挂起当前事务，在目标库中另开一个。它**先提交，外层事务回滚时不会一起回滚**。跨库写入要能重复执行，或放到外层事务提交之后；
- 切换到同一个库的租户（都是共享租户）时，仍在原来的事务中，行为不变；
- 事务中直接用 `TenantContext.set` 换成另一个库的租户，执行 SQL 时报错「事务中切换到了使用另一个数据库的租户」。登录后才确定租户的流程，要在确定租户之后再开始事务。

### 平台数据的副本

权限、消息、大屏等 SQL 要与菜单、套餐、系统字典关联，关联的表必须在同一个库中，所以 `SysTenantReplicator` 把这些表复制到租户库：`sys_menu`、`sys_tenant_package`、`sys_tenant_package_menu`、`sys_dict_type`、平台的 `sys_dict_data`，以及本租户的 `sys_tenant` 记录。

- **平台库是唯一来源**，副本整表替换，不能在租户库中修改；
- 平台修改后发布 `PlatformDataChangedEvent`，事务提交后异步同步；启动时同步一次，之后定期对账（默认 10 分钟），补上失败的同步；也可以在页面上手动同步；
- 系统参数、存储配置、定时任务、租户状态不复制，由 Service 用 `TenantContext.callAs(PLATFORM_TENANT_ID, ...)` 读取。

新增平台共享的表时按用途选择：会在 SQL 中与租户表关联的，加入 `SysTenantReplicator.sources` 并在修改后发布事件；只由 Service 读取的，在平台租户中读取。

### ID 会重复

各租户库的自增主键各自编号，**不同租户的用户 ID、单据 ID 会相同**。缓存键、进程内的集合和锁、前端本地存储的键，用到 ID 时都要带上租户，见 [缓存](#缓存)。

### 跨租户处理

不加租户条件的查询、更新只覆盖一个库，用 `TenantDataSources` 的方法逐库执行：

```java
// 每个数据库执行一次，任何一个库失败时抛出：数据处理
tenantDataSources.forEachDatabase(this::backfill);

// 每个数据库查询一次，某个租户库不可用时跳过：统计展示
long total = tenantDataSources.queryEachDatabase(attachmentMapper::countLocal).stream().mapToLong(Long::longValue).sum();
```

免登录、不知道租户的入口，要能从请求中确定租户，不要逐库查找。例如大屏投屏链接，独立数据库的租户在令牌开头带租户 ID（`BiScreenShareService`）。

### 迁移已有租户

`SysTenantMigrationService` 在后台线程中执行：停用租户并踢下线 → 等待正在处理的请求结束 → 建表 → 复制数据（主键、流程实例 ID 不变）→ 核对行数 → 复制平台数据 → 切换 → 等所有实例换用新的连接 → 恢复启用。进度存于缓存 `tenant:migration:{租户ID}`，与账套初始化互斥（`TenantResetGuard`）。

共享库中的数据只读不改，切换前任何一步失败都恢复原状态。旧数据由平台确认后另行清理。

需要复制的表来自两处：

| 数据 | 来源 |
| --- | --- |
| 有 `tenant_id` 的表 | 各模块的 `TenantDataCleaner.tables()`（见 [账套初始化](#模块实现-tenantdatacleaner)），新表按约定声明后自动包含 |
| 没有 `tenant_id`、以 ID 关联的表 | 模块实现 `TenantDataTransfer`：`SysTenantDataTransfer`（用户角色、角色菜单、角色部门）、`WfTenantDataTransfer`（流程引擎的表） |

新增以 ID 关联、没有 `tenant_id` 的租户数据表时，必须登记到 `TenantDataTransfer`，否则迁移会遗漏：

```java
@Component
public class OaTenantDataTransfer implements TenantDataTransfer {

    /** 在有 tenant_id 的表复制之后调用 */
    @Override
    public void copy(TenantDataCopier copier) {
        copier.forEachPage("oa_car", "tenant_id", copier.tenantId(), "id",
                page -> copier.copyIn("oa_car_driver", "car_id", ids(page)));
    }

    /** 清理共享库中的旧数据，在有 tenant_id 的表删除之前调用 */
    @Override
    public void purge(TenantDataCopier copier) {
        copier.forEachPage("oa_car", "tenant_id", copier.tenantId(), "id",
                page -> copier.purgeIn("oa_car_driver", "car_id", ids(page)));
    }

    private static List<Object> ids(List<Map<String, Object>> page) {
        return page.stream().map(row -> row.get("id")).toList();
    }
}
```

::: warning 升级 Flowable
引擎没有跨库搬运数据的接口，`WfTenantDataTransfer` 直接按表复制，只包含本系统用到的表。升级 Flowable 大版本，或流程设计器使用了定时器、异步任务、子流程调用等新的节点类型时，要核对其中的表。
:::

## 平台租户

平台租户 ID 为 1（`TenantContext.PLATFORM_TENANT_ID`，`init.sql` 中的「柠檬科技」），是系统的运营方：

- 不受套餐限制，可以管理租户和套餐；
- 超级管理员 = 平台租户中的 `admin` 角色；
- 菜单、字典管理、参数设置、存储配置、租户与套餐、服务监控、缓存监控、定时任务是平台专属功能（`PlatformFeatures`，按权限前缀 `sys:menu:`、`sys:dict:`、`sys:config:`、`sys:storage:`、`sys:tenant`、`monitor:server:`、`monitor:cache:`、`monitor:job:` 判断），不能加入套餐，其他租户的用户即使被分配也不生效。「业务字典」（`sys:bizdict:*`）不是平台专属功能，可以加入套餐，由租户管理员维护本租户的业务字典。
- 编码规则、打印模板（含上传的 JRXML、套打底图）、业务参数、自定义字段、凭证科目设置按租户保存，新租户没有保存过时使用默认值，不需要初始化；其中**上传 JRXML 只允许平台租户**（JRXML 中的表达式在服务器上执行），其他租户只能用可视化配置调整打印版式。

## 字典

字典分为系统字典和业务字典（`sys_dict_type.kind`，枚举 `DictKind`）：

| | 系统字典 `SYSTEM` | 业务字典 `BUSINESS` |
| --- | --- | --- |
| 内容 | 程序内置的取值：状态、单据类型、业务类型等，代码按取值判断（后端有同名枚举） | 纯分类：客户等级、商品品牌、出入库类别、不良类型、假期类型、用工类型、工程变更原因、停机原因等 |
| 数据 | 全平台共用一份（`sys_dict_data.tenant_id = 1`），取值全部内置 | 每个租户各自一份：新租户开通时由 `SysDictTenantInitializer` 从平台复制 |
| 维护 | 平台在「系统管理 → 字典管理」（`sys:dict:*`，平台专属）中只能修改名称、颜色、排序、备注，不能新增、删除取值或修改键值 | 租户管理员在「系统管理 → 业务字典」（`sys:bizdict:list` / `edit`）中新增、改名、停用；程序依赖的取值标记为内置（`sys_dict_data.builtin = 1`，如职位类别的生产、假期类型的年假），不能删除、不能改键值 |
| 业务代码 | 字段用枚举类型 | 字段用 `String`，保存时用 framework 的 `DictLookup.check(字典, 值, 字段名称键)` 按当前租户的字典校验，不在代码里写死允许的取值；内置取值集中定义为常量（如 `HrDictValues`） |

- 「业务字典」页面的字典类型列表分页（issue #135）：`GET /system/biz-dict/types`（`SysDictService.pageBusinessTypes`）返回分页，参数 `current` / `size`、`keyword`（匹配名称、类型编码、备注）、`types`（前端 `views/system/bizDict/index.vue` 按界面语言的字典名称译文 `system.bizDict.types` 匹配到的类型编码，逗号分隔，与 `keyword` 任一匹配即可，英文界面因此能按英文名称搜索）、`sortField=type` / `sortOrder`（只允许按类型编码排序，名称按语言翻译、与数据库不一致，不参与排序；默认按类型编码升序）；前端输入关键字后 300ms 自动查询。字典管理的类型列表、两处字典数据本来就分页，前端取字典的 `/system/dict/data/type/{type}` 不变。
- 字典类型的编码和种类保存后不能修改；业务字典的键值以大写字母开头，只含大写字母、数字、下划线，不超过 16 位（存入业务表的编码字段，最短为 `VARCHAR(16)`）。
- 字典数据表不由租户拦截器处理：`SysDictService` 读写时，系统字典固定用平台租户，业务字典用 `TenantContext.currentOrPlatform()`（当前租户，没有租户上下文时为平台）。
- 按类型查询的结果缓存为 `dict:{type}`（系统）/ `dict:{租户ID}:{type}`（业务），修改后立即清理，事务提交后再清理一次。
- mapper XML 中关联 `sys_dict_data` 取名称时要加租户条件：系统字典 `tenant_id = 1`，业务字典用当前租户（示例 `BiScreenMapper.xml`）：

  ```xml
  <bind name="dictTenant" value="@com.lemon.erp.framework.tenant.TenantContext@currentOrPlatform()"/>
  LEFT JOIN sys_dict_data dd ON dd.dict_type = 'mes_stop_reason' AND dd.dict_value = s.reason AND dd.tenant_id = #{dictTenant}
  ```

- 前端用法相同（`useDict`、`DictTag`、`/system/dict/data/type/{type}` 自动返回当前租户的业务字典）；新增字典的步骤见 [新增一个业务模块](../guide/new-module#_2-建表与字典)。
- **扩展值**：个别业务字典的取值需要附带一个数字时（如发票类型 `scm_invoice_kind` 的税率），由使用它的模块声明 framework 的 `DictExtension` Bean（字典类型、名称消息键、小数位、范围；示例 `ScmTaxRates.Dicts`），字典页面（`views/system/dict/DataDrawer.vue`，按 `SysDictType.ext` 判断）多显示一列扩展值，新增 / 修改时必填并按范围、小数位校验（`system.error.dictExtRequired` / `dictExtInvalid`），存于 `sys_dict_data.ext_value`（新租户随业务字典复制）。业务代码用 `DictLookup.extValues(字典)` 读取（启用取值的 值 → 扩展值），前端字典数据带 `extValue`；没有声明的字典不保存扩展值。
- 需要层级、在业务页面维护的分类（如[物料分类](#物料分类)）由业务模块建表，实现 framework 的 `DictSource` 后仍可按字典类型读取：`SysDictService` 按类型读取时优先取 `DictSource`（只读、不缓存，不出现在字典管理和业务字典中）。

### 物料分类

物料分类是多级树（`wms_material_category`，每个租户一份，最多 5 级，`WmsMaterialCategoryService`），在「物料管理」页左侧的分类树中维护，不单独设菜单。按钮权限 `wms:material:category`（新增下级、编辑、删除、拖动排序 / 改上级），节点显示该分类及其下级分类的物料数；分类列表 `GET /wms/material-category` 登录即可访问。

**按分类编码关联**：物料（`wms_material.category`）以及检验方案、促销、返利项目、提成规则、凭证科目设置都保存**分类编码**，不改为 ID。编码保存后不能修改（新增时留空自动生成 `C0001`…），所以改名、移动、调整层级不影响已有数据。这样做的理由：

1. 已有数据不用转换：升级时原业务字典的取值原样变成一级分类（编码 = 原键值），所有引用处的值都不变；
2. 引用分类的表分布在 scm / mes / fin / bi（含 BI 事实表），按编码关联就不用逐表加列、回填；
3. 程序依赖的取值（原材料、半成品、成品、低值易耗品、包装物，凭证科目的预置值、低值易耗品领用）继续按编码使用。

**下级分类的规则**：分类有祖级 ID 路径 `ancestors`（如 `0,3,7`）。

- **按分类筛选时包含下级分类**：Java 中用 `tree().subtree(编码)`，mapper XML 中引用公共子查询（只读）：

  ```xml
  m.category IN (<include refid="com.lemon.erp.modules.wms.mapper.WmsMaterialCategoryMapper.subtreeCodes"><property name="code" value="q.category"/></include>)
  ```

  物料管理、商品价格、库存查询、收发存、库龄、进销存报表与商品分析、生产统计、销售预测、AI 问数的库存 / 收发存工具都是如此；进销存报表按分类汇总后穿透只取该分类本身（`JxcQuery.drillCategory`），与汇总口径一致。
- **按分类匹配规则时下级分类沿用上级的设置**，最近的优先（`MaterialCategoryTree.lineage` 返回自身及各级上级的编码）：检验方案（mapper 按祖级路径匹配，`QmsInspectionPlanMapper.selectMatch`）、促销（`PromotionCalculator`，指定分类的促销对下级分类的物料同样适用）、提成规则（同为指定分类时取最近的上级）、凭证科目设置（含预置科目，如低值易耗品的下级分类也是周转材料 - 低值易耗品）、低值易耗品领用。
- 按分类汇总的报表、BI 维度按物料的分类编码分组，名称显示完整路径（如「电子元器件 / 电阻」）。

**校验与删除**：同一上级下名称不重复；停用的分类及其下级不能再给物料选用（`checkUsable`，已有物料不受影响）；有下级、被物料引用、被其他单据引用（`ReferenceGuard`，`RefType.MATERIAL_CATEGORY`，各模块按编码只读关联分类表检查）或内置（原材料、半成品、成品、低值易耗品、包装物，程序按编码使用）的不能删除。包装物（`PACKAGE`，包装桶、周转箱等盛装产品的容器，存货科目预置为周转材料 - 包装物 141101）与包装材料（`PACKING`，包装纸、薄膜、标签等，按原材料 1403 核算）是两个分类，常量见 `fin/model/FinConstants.PACKAGE_CATEGORY`。

**导入导出**：物料导入的「分类」列可填分类编码、完整路径（`电子元器件/电阻`，`/` 两侧空格可有可无）或不重名的分类名称（`MaterialCategoryTree.resolve`，智能录入、数据整理同此规则），导出为完整路径。

**按字典读取（`DictSource`）**：原来的业务字典 `wms_material_category` 已迁移为一级分类并删除。分类服务实现 framework 的 `DictSource`，按字典类型 `wms_material_category` 读取（`/system/dict/data/type/...`、`DictLookup`、按字典显示名称的报表和 BI 维度）时提供「编码 → 完整路径」（只含可选用的分类），所以前端 `<DictTag type="wms_material_category">`、`useDict`、`DictLookup.check`（返利项目）都不用改。选择分类用 `components/wms/MaterialCategorySelect.vue`（树形，`usable-only` 用于表单），分类数据用 `composables/useMaterialCategories`（全局缓存，维护后 `reload`）。新租户由 `WmsTenantInitializer` 按层级复制平台的分类。

## 租户套餐与租户管理员

- **租户套餐**限定租户可用的菜单。其他租户的 `admin` 角色是租户管理员，菜单与套餐一致、随套餐修改自动同步；其他角色的权限也以套餐为上限。
- **新建租户**（`SysTenantService.create`，在新租户的上下文中执行；使用独立数据库的先建表并复制平台数据，跨两个库、不是一个事务，失败时删除登记的租户）：
  1. 开通根部门、租户管理员账号（首次登录需修改密码）；
  2. 从平台复制内置岗位角色，菜单取与套餐的交集；
  3. 按 `@Order` 顺序调用各模块的 `TenantInitializer`，建立企业信息（企业名称为租户名称，会计制度与平台相同），从平台复制基础数据：规格属性及属性值（wms）、会计科目和币种（fin）、班次（hr）、预警规则（bi）、流程模型（workflow，复制为未发布的草稿，审批角色换成新租户中对应的角色）。
- **租户生命周期**：停用或到期后无法登录，已登录的会话立即失效；删除只删除租户记录，业务数据保留；账号数量达到上限后不能再新增用户或录用开通账号。租户管理员可在「系统管理 → 账套初始化」中清空本租户的业务数据（可连同基础资料）重新开始，租户、账号、套餐不变，见下文 [账套初始化](#账套初始化)。

新模块需要为新租户准备基础数据时，实现 `TenantInitializer`，见 [新租户初始化](../guide/tenant-init)。

## 账套初始化

「系统管理 → 账套初始化」（issue #144，页面 `sys:dataReset:list`，按钮 `sys:dataReset:execute`，前端 `views/system/data-reset/index.vue`，服务 `SysDataResetService`）用于上线前清空本租户试用、测试期间录入的数据，恢复到开通时的状态。用户操作说明见用户手册 [账套初始化](/manual/system/data-reset)。

**授权**：超级管理员拥有全部菜单；包含用户管理的套餐带有该页面，其他租户的管理员随套餐授权；不授给其他内置角色。**只有角色编码为 `admin` 的用户**（平台的超级管理员、租户管理员）能执行，即使把按钮权限分给其他角色也会被拒绝；平台租户也可以执行（单租户模式下就是唯一的账套）；演示模式下禁止（`DemoModeInterceptor` 拦截 POST，服务中再检查一次）。

**两档范围**（`TenantResetScope`）：

| 范围 | 删除 |
| --- | --- |
| `BUSINESS` | 单据与流水（采购、销售、库存、生产、质量、凭证与会计期间、往来与收付款、资金、资产卡片与折旧、成本核算、预算、人事业务、商机跟进、项目、BI 事实表、AI 会话）；各项期初（科目期初、期初未达账；期初库存、期初往来、存货期初本身就是出入库单、应收应付单、成本核算记录，一起清除；资金账户的日记账 / 对账单期初清零）；流程实例与审批记录、抄送、站内消息、通知公告；业务单据的附件（含文件）、变更历史、自定义字段值 |
| `ALL` | 再清基础资料：物料（含图片文件、辅助单位、SKU）、客户、供应商及其价格、门户账号（随客户供应商删除，连同角色关联和绑定）、仓库库位、BOM、工作中心、工厂日历、设备、模具、技术文档、检验方案、职位、员工档案、劳动合同、薪资档案、社保方案、汇率、标准成本、提成规则、根部门以外的部门（用户改到根部门，角色的自定义数据权限去掉这些部门，部门与第三方平台的对应删除），并清空单据号流水（编号从头开始；只清业务时不清，因为物料、客户、供应商的自动编码共用流水表） |

**始终保留**：租户与套餐、企业信息（`sys_company`）、内部用户账号、角色与授权、菜单、系统字典和业务字典、系统参数、业务参数、编码规则、打印模板、自定义字段定义、第三方集成配置、会计科目、币种、收支类别、凭证科目设置、资金账户、物料分类、规格属性、价格列、班次、节假日、流程模型和已部署的流程定义、自定义报表与仪表盘、投屏链接、预警规则、AI 设置和 token 用量、操作日志与登录日志。这些「设置类」基础数据不按 `TenantInitializer` 重新复制：单租户模式和平台租户没有可复制的来源，保留租户已调整过的设置也更符合「重新录入业务」的需要。

**二次确认**：页面输入确认文字（SaaS 模式为租户名称，单租户模式为固定文字「确认初始化」/ `RESET`，消息键 `system.text.dataResetConfirmWord`）和本人登录密码，后端校验。

**执行**：

1. `TenantResetGuard` 标记租户正在初始化：同一租户不能并发执行，期间 `TokenService.createToken` 拒绝本租户登录（`framework.error.tenantResetting`），缓存前缀 `tenant:reset:`（已登记到缓存监控），最长 1 小时、结束时删除；
2. 让本租户除操作人以外的会话下线；
3. 按 `@Order` 调用各模块的 `TenantDataCleaner`（下游模块在前：AI、BI、项目、客户、人事、财务、生产、供应链、仓库、流程、监控、系统）；
4. 完成后清除本租户全部用户的权限缓存；结果（各表删除的行数、下线会话数、耗时）返回页面并记入操作日志（`@OperLog` 类型「清空」，密码隐藏），操作日志、登录日志本身不删除。

不包在一个大事务中：每批（`TenantResetContext.BATCH`，2000 行）删除单独提交，避免大表长时间锁表、撑大回滚段；中途失败时重新执行即可从剩余的数据继续（删除是幂等的），多步写入的处理（门户账号、部门调整）各自一个事务。只删当前租户的行：SQL 自带 `tenant_id = 当前租户`，SaaS 模式下租户插件再追加一次，平台共享表、其他租户不受影响。

### 模块实现 TenantDataCleaner

业务模块实现 `framework/tenant/reset/TenantDataCleaner`，只通过本模块的 Mapper 写本模块的表：

- `tables()` 声明本模块**每一张**有 `tenant_id` 的表的处理方式（`TenantTable.business / master / keep / custom`，多组用 `TenantTable.concat` 合并）：`BUSINESS` 两种范围都删除，`MASTER` 只在 `ALL` 时删除，`KEEP` 不删除，`CUSTOM` 由模块在 `clean` 中按条件处理；
- `clean(context)` 一般为 `context.deleteTables(this, mapper)`。本模块的 `XxxTenantDataMapper extends TenantDataMapper`，XML 中写 `DELETE FROM ${table} WHERE tenant_id = #{tenantId} LIMIT #{limit}`，表名只来自本模块的声明并由 `TenantResetContext` 校验格式；
- `custom` 的表（如保留根部门、只删门户账号、删除文件、期初清零）在 `clean` 中自行处理，并用 `context.count(表名, 行数)` 记录删除的行数；
- 附件、变更历史、自定义字段值按业务类型区分：属于基础资料的业务类型在 `masterRecordTypes()` 中返回（`BUSINESS` 范围保留），其他业务类型的一并删除。

```java
@Component
@Order(50)
@RequiredArgsConstructor
public class HrTenantDataCleaner implements TenantDataCleaner {

    private final HrTenantDataMapper mapper;

    @Override
    public List<TenantTable> tables() {
        return TenantTable.concat(
                TenantTable.business("hr_employee_change", "hr_attendance", "hr_leave", "hr_payroll", "hr_payroll_item" /* ... */),
                TenantTable.master("hr_position", "hr_employee", "hr_contract", "hr_salary" /* ... */),
                TenantTable.keep("hr_shift", "hr_holiday"));
    }

    @Override
    public Set<String> masterRecordTypes() {
        return Set.of("hr_employee");   // 员工档案的附件、变更历史在只清业务数据时保留
    }

    @Override
    public void clean(TenantResetContext context) {
        context.deleteTables(this, mapper);
    }
}
```

Flowable 实例由流程模块按 `TENANT_ID_` 经 `RuntimeService.bulkDeleteProcessInstances` / `HistoryService.bulkDeleteHistoricProcessInstances` 分批删除，不直接写 `ACT_*` 表。`DataResetTests.everyTenantTableIsDeclared` 扫描数据库，**新增有 `tenant_id` 的表时必须在所属模块的清理器中声明**，否则测试失败。

## 工作流

- 流程定义按租户部署（部署时 `tenantId` 为当前租户 ID），同一流程标识在各租户独立编号版本；
- 流程实例、任务继承流程定义的租户；按 ID 访问流程实例时都带上租户条件（`FlowTenant.current()`）。

## 缓存

缓存键以租户内唯一的值（用户名、编码等）作为 key 时，需要带上租户 ID。例如登录失败计数：

```java
// PasswordPolicy：平台租户为 login:fail:{username}，其他租户为 login:fail:{tenantId}:{username}
return TenantContext.isPlatform() ? FAIL_KEY + username : FAIL_KEY + TenantContext.require() + ":" + username;
```

以用户 ID、单据 ID 作为 key 时同样要带租户 ID（如 `login:perms:{租户ID}:{userId}`）：使用[独立数据库](#租户独立数据库)的租户各自编号，ID 会重复。缓存平台共享数据（如系统字典 `dict:{type}`）或以随机数作 key（如 `login:token:{tokenId}`）时不需要；业务字典按租户缓存为 `dict:{租户ID}:{type}`。

## 编写新代码的约定

| 约定 | 原因 |
| --- | --- |
| 新建业务表加 `tenant_id BIGINT NOT NULL DEFAULT 1`，唯一约束末尾加 `tenant_id` | 编码、单号在租户内唯一 |
| 平台共享的新表登记到 `TenantProperties.ignoreTables` | 没有 `tenant_id` 列，不能追加条件 |
| 不写 `INSERT ... SELECT`，改为先查询再批量 `INSERT ... VALUES`（示例 `BiEtlService`） | 拦截器对它处理不完整：SELECT 有 JOIN 时追加的列名有歧义，UNION 不加条件 |
| 不用 `TRUNCATE`，开启 SaaS 时改用带条件的 `DELETE`（示例 `SysOperLogService.clean`） | `TRUNCATE` 会清空所有租户的数据 |
| 缓存键、进程内的集合和锁以编码、用户名或 ID 作 key 时带上租户 ID | 不同租户可以有同名用户、同编码数据；独立数据库的租户 ID 也会重复 |
| 跨租户处理用 `TenantDataSources.forEachDatabase` / `queryEachDatabase` 逐库执行 | `callIgnore` 等只覆盖一个数据库 |
| 事务中跨租户写入时，注意目标可能在另一个数据库 | 它在独立的事务中先提交，外层回滚时不会一起回滚 |
| 没有 `tenant_id`、以 ID 关联的租户数据表登记到 `TenantDataTransfer` | 迁移到独立数据库时才会复制 |
| 不在自建线程、`@Scheduled` 中访问租户表 | 没有租户上下文会报错 |
| 新租户需要的基础数据实现 `TenantInitializer` | 新租户开通后即可使用 |
| 新建有 `tenant_id` 的表，在本模块的 `TenantDataCleaner.tables()` 中声明账套初始化时的处理方式（业务数据 / 基础资料 / 保留 / 自定义） | `DataResetTests.everyTenantTableIsDeclared` 扫描数据库检查，漏声明测试失败 |

`SysOperLogService.clean` 的写法：

```java
public void clean() {
    if (tenantProperties.isEnabled()) {
        operLogMapper.deleteAll();   // DELETE FROM sys_oper_log WHERE id > 0，租户条件由拦截器追加
    } else {
        operLogMapper.truncate();    // 单租户时可以 TRUNCATE
    }
}
```

## 登录

开启 SaaS 后：

- `GET /auth/config` 返回 `tenantEnabled: true`，登录页显示「租户」输入框；
- 用户名只在租户内唯一，登录请求需要带 `tenantName`；
- 租户不存在、已停用或已到期时登录失败。
