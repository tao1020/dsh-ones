# ONES OpenAPI / ONESQL 备忘（实测）

只记录**在真实 ONES 工程上联网验证过**的写法和坑（2026-12-10 用个人 API Key 实测）。
插件 `lib/index.js` 的实现与这里逐条对应；改查询前先照这里的实测结果，不要凭文档猜。

## 读接口

| 用途 | 请求 |
| --- | --- |
| 查询工作项 | `POST /openapi/v3alpha/onesql/query?teamUUID=<team>`，body `{"query":"<ONESQL>"}` |
| 我的可访问工程 | `GET /openapi/v2/project/projects?teamID=<team>`（也用来验证 API Key） |
| 工作项类型 | `GET /openapi/v2/project/issueTypes?teamID=<team>` |
| 状态列表 | `GET /openapi/v2/project/issueStatuses?teamID=<team>&projectID=<p>&issueTypeID=<t>` |
| 属性目录（含选项） | `GET /openapi/v2/project/issueFields?teamID=<team>`（返回 `id/name/options[{id,value}]`，用于 Size / CloudPlan 名称与选项） |
| 工作项详情 | `GET /openapi/v2/project/issues/<uuid>?teamID=<team>` |
| 可用流转 | `GET /openapi/v2/project/issues/<uuid>?teamID=<team>&action=executableWorkflow` |
| 评论 | `GET /openapi/v2/project/issues/<uuid>/comments?teamID=<team>` |

鉴权头 `Authorization: Bearer <个人 API Key>`。`teamUUID` 必须是 query 参数，放 body 会报 `Request teamUUID teamUUID is required`。
v2 的 `/openapi/v2/onesql/query` 是 `Not Found`，ONESQL 只有 v3alpha。

## ONESQL 响应结构（关键）

```json
{"result": "SUCCESS", "error_code": "", "data": {"data": [{"type": "item", "item": {...}}]}}
```

- 行在 `data.data`，不是 `data.items`；每条是 `{type:'item', item:{…}}`。
- **别名落在字段对象内部**：`field005.name as status` → `item.field005.status`；
  `field004.uuid as ownerUuid` → `item.field004.ownerUuid`。只有顶层系统字段（`uuid`、`display_id`）和
  文本字段别名（`field001 as title`）直接落在 `item` 上。
- 插件里用 `collectRows()` 容错取行、`aliasOf()` 取嵌套别名，别写死 `data.items`。

## 语法要点

```sql
SELECT uuid, display_id, field001 as title, field005.name as status,
       field004.name as assignee, field004.uuid as ownerUuid,
       field007.name as typeName, field012.name as priority, field010 as created
FROM issue
WHERE uid(field006) = uid('<project-id>')
  AND uid(field007) = uid('<issue-type-id>')
  AND uid(field005) IN (uid('<status-id-1>'), uid('<status-id-2>'))
  AND uid(field004) = currentUser()
  AND field001 ~ '登录'
ORDER BY field010 DESC
LIMIT 1000, 1000
```

- **状态不能按名字过滤**：`field005.name IN ('TODO','In Dev')` 返回 `FAIL / NotFound`。
  要先用 `/project/issueStatuses` 把名字换成状态 uuid，再写 `uid(field005) IN (uid('…'), uid('…'))`（实测通过）。
- 状态 uuid 要**按类型分别取**：同一个状态名在需求和缺陷下是不同 uuid，混用会查不到。
- `LIMIT offset, count`；实测 `LIMIT 0, 1000` 一次能取回 799 行，未见 200 上限。
- 同一个字段不能 AND 两次，多值一律 `IN (...)`。
- 日期比较用 `TODATE(field010) == TODATE("2026-12-10")`。
- 字符串包含用 `~`；排序只认字段 UUID（`field010`）且方向要显式。
- `SELECT` 里必须带 `field001`；不支持 JOIN / 子查询 / 跨字段 OR。

## 本工程常用的字段

| 字段 | 含义 |
| --- | --- |
| `field001` | 标题 |
| `field003` | 创建人 |
| `field004` | 负责人 |
| `field005` | 状态 |
| `field006` | 所属工程 |
| `field007` | 工作项类型 |
| `field010` | 创建时间（毫秒时间戳） |
| `field012` | 优先级 |
| `field037` | 关联发布（`publish_Version`，数组 `[{releaseName, releaseUuid}]`） |
| `field016` | 描述（富文本 `<ones-editor-doc>`，需转纯文本） |

> 详情接口 `GET /project/issues/{id}` 在字段有值时会返回 `fieldValues`（数组，元素形如
> `{fieldID, type, value}`）：单选 `type:1` + 选项 uuid 字符串、多选 `type:16` + 选项 uuid 数组、
> 日期 `type:5` + 毫秒时间戳。字段为空时可能省略该条；名称仍需用属性目录的 `options` 映射。
> 之前只在没填这些字段的工程里看到空数组，不要据此以为详情永不返回自定义字段。模块与关联发布仍然要
> 用一条 `SELECT … FROM issue WHERE uuid = '{id}'` 的 ONESQL 补齐；多个模块/发布是数组。

## 评估字段（平凯云需求管理 RM 工程，2026-12-23 实测）

这三个是团队级自定义字段，只在部分工程的工作项表单出现；在别的工程（如平凯云 DM）上查询或选择它们
ONESQL 不报错，只是不返回。字段定义来自 `/openapi/v2/project/issueFields`，按 `id` 匹配，选项按
`options[].id / value` 映射（MCP 的 `get_issue_fields` 返回 `uuid / value`，同一含义）。

| 字段 | 字段 ID | 类型 | 选项 / 取值 |
| --- | --- | --- | --- |
| Size | `2Ws1AFC3` | 单选（必填） | `DotmmjsG` 未评估、`4CkcFvQa` XS - 1 人天、`XfKgBd1N` S - 3 人天、`MTZF287r` M - 5 人天、`TSyXyC8y` L - 10 人天、`VX713moM` XL - 20 人天、`9fDswwfV` XXL - 30 人天、`MrHbkB7C` XXXL - 30 人天以上 |
| 计划交付日期 | `HCdVb4NJ` | 日期（非必填） | `YYYY-MM-DD`；空值在 ONESQL 里是 `null` |
| CloudPlan | `Gi7UTy9M` | 多选（必填） | `UU29waaZ` Starter、`LaMM21Kg` Essential、`A53PHqS6` Premium |

ONESQL 选法（别名为空时字段会省略，需容错）：

```sql
SELECT uuid, display_id, field001 as title,
       2Ws1AFC3.name as sizeName, 2Ws1AFC3 as sizeId,
       TODATE(HCdVb4NJ, 'YYYY-MM-DD') as plannedDelivery,
       Gi7UTy9M.name as cloudPlanName, Gi7UTy9M as cloudPlanRaw
FROM issue
WHERE uid(field006) = uid('<RM 工程 id>')
LIMIT 1000, 50
```

返回形状（RM-47 实测）：

- 单选名称在字段对象里：`{"2Ws1AFC3":{"sizeName":"未评估"}}`，ID 走顶层 `"sizeId":"DotmmjsG"`。
- 多选名称是对象数组：`"Gi7UTy9M":[{"cloudPlanName":"Starter"},…]`，ID 数组走顶层 `"cloudPlanRaw":["UU29waaZ",…]`。
- 日期是顶层字符串或 null：`"plannedDelivery":"2026-12-23"` / `null`。

插件保存时发的 `fieldValues`（REST `PUT /openapi/v2/project/issues/<uuid>?teamID=<team>`）：

- 单选：`{"fieldID":"2Ws1AFC3","type":1,"value":"DotmmjsG"}`。
- 多选：`{"fieldID":"Gi7UTy9M","type":16,"value":["LaMM21Kg","A53PHqS6"]}`。
- 日期：`{"fieldID":"HCdVb4NJ","type":2,"value":<当天 00:00 +08:00 的 epoch 秒>}`（沿用 DM 发布日期字段
  `field036` 的实测配方；回读是毫秒且比输入晚约 20 小时，按日期核对），清空发 `value:null`。
- MCP 站点改发 `update_issue` 的 `fieldValues`：选项传 uuid（多选传数组），日期传 `YYYY-MM-DD`，清空传 `null`。
- 写接口的 `type` 取值官方文档列的是 1 单选 / 5 日期 / 16 多选，日期写入则沿用实测的 2；这里的写入
  payload 先由单测固定形状，尚未在真实工单上做写入验证（避免改动生产数据），第一次保存后请回读核对。

工作项类型 UUID 随工程不同，由 `/project/issueTypes` 获取。面板默认使用该工程返回的全部类型；
需要固定展示范围时，在插件设置 `issueTypeIds` 里配置要保留的类型 UUID。史诗、各类缺陷等是否进入
列表，同样由这个配置决定。

## 写接口

| 用途 | 请求 |
| --- | --- |
| 改状态（唯一途径） | `POST /openapi/v2/project/issues/<uuid>?teamID=<team>&action=executeWorkflow`，body `{"id":"<工作流 id>"}` |
| 改标题/负责人 | `PUT /openapi/v2/project/issues/<uuid>?teamID=<team>` |
| 加评论 | `POST /openapi/v2/project/issues/<uuid>/comments?teamID=<team>`（服务端限 128 字符） |

- 普通 `PUT` 改不了状态，必须走 `executeWorkflow`；工作流 id 从 `action=executableWorkflow` 拿。
- 缺必填字段时返回 400 + `MissingRequiredFields`，`errorData.fields` 列出缺的字段，填好重试。
- `assignee` 传错 uuid 会直接换掉负责人，写前先记录原值。

## 坑

- 终态名是 `Done` / `CANCELED`，判断「未完成」只排除这两个（`In Review` 不是终态）。
- 状态显示名带空格/大小写（`In Dev`、`READY FOR RELEASE`），只能整串精确匹配到 uuid 再比对。
- 富文本里有 `<p>`、`<br>`、`&nbsp;`，先按标签切行再去标签，否则整段粘成一行。
- 接口 200 但 `result: "FAIL"` 也是失败（`error_code` 会给原因），别只看 HTTP 状态码。
