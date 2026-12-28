---
order: 8
---

# 缓存

柠檬ERP 的缓存通过框架层的 `CacheService` 抽象访问，值统一以 JSON 字符串存储。默认实现为 Redis，本地体验时可以切换为进程内缓存。

## 两种实现

| `lemon.cache.type` | 实现类 | 说明 |
| --- | --- | --- |
| `redis`（默认，未配置时也是） | `RedisCacheService` | 基于 `StringRedisTemplate`；批量读取一次 `MGET`；按前缀列出 key 使用 `SCAN`（每批 500），不使用 `KEYS` |
| `memory` | `MemoryCacheService` | `ConcurrentHashMap` + 过期时间，同样以 JSON 存储以保持与 Redis 一致的语义；只适合单实例的本地体验，重启后全部丢失 |

两个实现通过 `@ConditionalOnProperty` 二选一注册，业务代码只注入 `CacheService` 接口。

## CacheService 接口

```java
public interface CacheService {
    <T> T get(String key, Class<T> type);
    default <T> List<T> getAll(List<String> keys, Class<T> type);   // 结果与 keys 顺序一致，不存在的为 null
    String getRaw(String key);                                        // 原始 JSON（缓存监控查看用）
    long getExpire(String key);                                       // 剩余秒数：-1 永不过期，-2 不存在
    void set(String key, Object value, Duration ttl);                 // ttl 为 null 表示不过期
    void delete(String key);
    Set<String> keys(String prefix);                                  // 列出指定前缀的 key
    default void deleteByPrefix(String prefix);
}
```

值使用 Spring 管理的 `ObjectMapper` 序列化，`get` 时按传入的类型反序列化。缓存的对象建议使用 record 或简单的 POJO，集合可以用数组类型读取（如 `cache.get(key, SysDictData[].class)`）。

## 已有缓存

| 前缀 | 名称 | 内容 | 过期 | 定义位置 |
| --- | --- | --- | --- | --- |
| `login:token:` | 登录会话 | `OnlineSession`，key 为会话 ID | 登录有效期 | `TokenService.TOKEN_KEY` |
| `login:perms:` | 用户权限 | `LoginUser`，key 为 `login:perms:{租户ID}:{用户ID}` | 30 分钟 | `TokenService.PERMS_KEY` |
| `dict:` | 字典数据 | 按字典类型缓存的字典数据：系统字典 `dict:{type}`，业务字典按租户 `dict:{租户ID}:{type}` | 24 小时 | `SysDictService.CACHE_KEY` |
| `login:fail:` | 登录失败 | 按用户名记录的连续失败次数（非平台租户带租户 ID） | 锁定时长 | `PasswordPolicy.FAIL_KEY` |
| `login:captcha:` | 登录验证码 | 验证码答案 | 2 分钟，校验一次作废 | `CaptchaService.CACHE_KEY` |
| `settings:all` | 系统参数 | 参数设置中修改过的参数 | 12 小时 | `SysConfigService.CACHE_KEY` |
| `bizrule:` | 业务参数 | 按租户缓存的业务参数（修改过的），key 为 `bizrule:{租户ID}` | 12 小时 | `SysBizRuleService.CACHE_KEY` |
| `company:` | 企业信息 | 各租户的[企业信息](../guide/company)（`sys_company` 一行：名称、税号、开票信息、纳税人类型、会计制度），key 为 `company:{租户ID}` | 12 小时，保存时清理（立即一次、事务提交后再一次） | `SysCompanyService.CACHE_KEY` |
| `storage:configs` | 存储配置 | 全部[对象存储配置](./file#存储配置)（SecretKey 为密文） | 12 小时，修改时清理（立即一次、事务提交后再一次） | `SysStorageConfigService.CACHE_KEY` |
| `im:token:` | 第三方集成令牌 | 钉钉、企业微信、飞书应用的 access_token，key 为 `im:token:{租户ID}:{平台}` | 平台返回的有效期减 5 分钟，保存集成配置时清理 | `ImHttp.TOKEN_KEY` |
| `im:state:` | 第三方授权 | 授权登录 / 绑定的 `State`（租户、平台、用途、用户、登录后进入的页面），key 为 `im:state:{随机数}` | 10 分钟，回调时删除（一次有效） | `SysImAuthService.STATE_KEY` |
| `tenant:reset:` | 账套初始化 | 正在执行[账套初始化](./tenant#账套初始化)的租户，key 为 `tenant:reset:{租户ID}`，存在期间拒绝本租户登录 | 1 小时，结束时删除 | `TenantResetGuard.KEY` |
| `tenant:migration:` | 租户迁移进度 | 租户[迁移到独立数据库](./tenant#迁移已有租户)或清理旧数据的进度，key 为 `tenant:migration:{租户ID}` | 7 天 | `SysTenantMigrationService.STATE_KEY` |
| `mp:token` | 小程序接口令牌 | 微信小程序的 access_token（发送订阅消息用），所有租户共用一个 | 微信返回的有效期减 5 分钟，令牌失效时重新获取 | `WeChatMiniClient.TOKEN_KEY` |
| `mp:session:` | 小程序登录会话 | 微信小程序登录过程中暂存的 openid，key 为 `mp:session:{随机数}` | 10 分钟，选择租户或绑定成功后删除 | `SysMiniappAuthService.SESSION_KEY` |

这些缓存都登记在 `CacheMonitorService.CACHES` 中，「系统监控 → 缓存监控」可以查看 key 数量、查看值、按 key 删除或清空整类缓存；缓存监控只开放这些前缀，不能通过接口查看或删除任意 key。Redis 模式下页面还显示 Redis 的运行信息和命令统计。

## 缓存一致性

- **修改后删除**：数据修改后删除对应缓存，下次读取时重新加载（Cache-Aside）。字典修改后删除对应的 `dict:{type}` 或 `dict:{租户ID}:{type}`，参数保存后删除 `settings:all`，业务参数保存后删除当前租户的 `bizrule:{租户ID}`。字典、业务参数在修改时立即删除一次，并在事务提交后再删除一次，避免并发请求在提交前把旧值重新加载进缓存。
- **权限缓存在事务提交后删除**：`TokenService.evictLoginUser` / `evictAllLoginUsers` 通过 `TransactionSynchronization.afterCommit` 在提交后执行，避免并发请求在提交前把旧权限重新加载进缓存。新增类似的缓存清理时可以参照。
- **直接改库**：直接用 SQL 修改了角色、菜单、字典等数据后，需要手工删除对应前缀（`login:perms:*`、`dict:*`），或在缓存监控中清空。与其他项目共用 Redis 时只按前缀删除，不要执行 `FLUSHDB`。

## 多租户

缓存键以租户内唯一的值（用户名、编码等）作 key 时要带上租户 ID，例如 `PasswordPolicy`：

```java
private String failKey(String username) {
    return TenantContext.isPlatform() ? FAIL_KEY + username : FAIL_KEY + TenantContext.require() + ":" + username;
}
```

按租户保存的整体数据直接以租户 ID 作 key，例如业务参数 `bizrule:{租户ID}`（`SysBizRuleService`，没有租户上下文时按平台租户）、第三方集成的 access_token `im:token:{租户ID}:{平台}`。第三方授权的 `im:state:` 以随机数作 key，租户 ID 保存在值中，回调时据此设置租户上下文。微信小程序所有租户共用一个，`mp:token` 不带租户；`mp:session:` 以随机数作 key，值只有 openid，租户在选择租户或绑定时确定。以用户 ID、单据 ID 作 key 时也要带租户 ID（如 `login:perms:{租户ID}:{用户ID}`），因为使用[独立数据库](./tenant#租户独立数据库)的租户各自编号，ID 会重复。以随机数（会话 ID）作 key，或缓存平台共享的数据（系统字典、参数设置、存储配置）时不需要带租户；业务字典每个租户一份，缓存键带租户 ID。

## 进程内缓存

除 `CacheService` 外，少数只读且与租户无关的数据使用进程内缓存，例如 `FlowMetaService` 按流程定义 ID 缓存流程设计（流程定义发布后不会变化）；`PrintService` 按报表设计内容的 SHA-256 缓存编译后的 JasperReports 报表（最多 256 个，`JasperReport` 不可序列化，内容相同即结果相同）。各模块登记的业务参数定义（`BizRuleProvider`）、业务记录类型（`RecordTypeProvider`）在首次使用时汇总后保存在 Bean 中。智能模块的四个注册表（`AiToolRegistry` 等）在启动时收集各模块的 AI 契约 Bean，同样保存在 Bean 中。这类缓存在多实例下天然一致，不需要登记到缓存监控。

智能（AI）模块没有使用 `CacheService`，也没有新增缓存前缀：「AI 设置」每次调用模型时从数据库读取（修改后立即生效），月度用量每次调用前用 `SUM` 统计，预警的 AI 分析结果不缓存（依据的数据随查看人的权限变化）。

## 前端缓存

- 字典：`store/dict.js` 按类型缓存字典数据，同一类型只请求一次；
- 公开配置：`store/config.js` 在进入页面前加载 `/auth/config`；
- 打印模板：`utils/printTemplates.js` 在首次打印时加载当前租户已保存的模板，打开打印模板管理页时重新加载；
- 自定义字段定义：`composables/useCustomFields.js` 按业务类型缓存启用的字段，同一页面只请求一次，自定义字段管理页修改定义后清理；
- AI 功能状态：`composables/useAiPrefill.js` 的 `loadAiStatus` 把 `/ai/config/status`（各 AI 功能是否可用）在内存中缓存 1 分钟，各页面共用，「AI 设置」修改后很快生效；智能录入跳转到业务页面时的识别结果也只保存在内存中（10 分钟内有效、只用一次）；
- 侧边栏折叠、菜单展开等个人偏好保存在 `localStorage`（`utils/storage.js`）；列表的列设置和视图随用户保存到服务端（`sys_user_setting`，登录后一次读取，见 [界面设置 · 列表设置](../guide/ui-settings#列表设置)）。

新增缓存的开发步骤见 [新增缓存](../guide/cache)。
