# ONES OpenAPI / ONESQL 备忘（ones.example.com，实测）

只记录**在真实 ONES 工程上联网验证过**的写法和坑（2026-12-10 用个人 API Key 实测）。
插件 `lib/index.js` 的实现与这里逐条对应；改查询前先照这里的实测结果，不要凭文档猜。

## 读接口

| 用途 | 请求 |
| --- | --- |
| 查询工作项 | `POST /openapi/v3alpha/onesql/query?teamUUID=<team>`，body `{"query":"<ONESQL>"}` |
| 我的可访问工程 | `GET /openapi/v2/project/projects?teamID=<team>`（也用来验证 API Key） |
| 工作项类型 | `GET /openapi/v2/project/issueTypes?teamID=<team>` |
| 状态列表 | `GET /openapi/v2/project/issueStatuses?teamID=<team>&projectID=<p>&issueTypeID=<t>` |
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
WHERE uid(field006) = uid('project-test')
  AND uid(field007) = uid('type-req')
  AND uid(field005) IN (uid('status-todo'), uid('status-in-dev'))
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

> 详情接口 `GET /project/issues/{id}` 不返回自定义字段（`fieldValues` 为空），模块与关联发布要用一条
> `SELECT … FROM issue WHERE uuid = '{id}'` 的 ONESQL 补齐；多个模块/发布是数组。

工程 `project-test`（key `your-project-key`），团队 `team-test`。面板只用四类：需求 `type-req`、
缺陷 `type-bug`、子任务 `type-subtask`、发布 `type-release`（史诗 `type-epic` 和各类 xxx缺陷 不进列表）。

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
