# ONESQL 备忘（ones.example.com，实测）

本文件只记录**在真实 ONES 工程上验证过**的写法。工具可以从 `/onesql/grammar_help` 现查语法，这里记的是容易踩的坑。

## 接口

| 用途 | 请求 |
| --- | --- |
| 查询工作项 | `POST /openapi/v2/project/issues/onesql`，body `{ "query": "<ONESQL>" }`，可选 `need_comment_count`、`use_field_name` |
| 我的可访问工程 | `GET /openapi/v2/project/projects`（也用来验证 API Key 是否有效） |
| 工作项详情 | `POST /openapi/v2/project/issues/get`，body `{"issueID": "<uuid>"}`（`GET /project/issues/{uuid}` 会 404） |
| 详情页聚合 | `GET /openapi/v2/project/issues/{uuid}/detail`（`fields`、`workflows`、`subIssueTypes`） |
| 可用工作流 | `GET /openapi/v2/project/issues/{uuid}/workflows` |
| 执行工作流 | `POST /openapi/v2/project/issue/{uuid}/execute_workflow`，body `{"id","fieldValues"}` |
| 评论 | `GET /openapi/v2/project/issues/{uuid}/comments` |
| 流转历史 | `POST /openapi/v2/project/issues/activities`，body `{"issueIDs":[...]}` |
| 工作项类型 | `POST /openapi/v2/project/types/query` |
| 状态列表 | `POST /openapi/v2/project/status/query` |

鉴权 `Authorization: Bearer <个人 API Key>`。响应统一 `{code, data}`，取 `data`。

## 语法要点

```sql
SELECT uuid, display_id, field001 as title, field005 as status, field005.name as status_name,
       field004.name as owner_name, field007.name as type_name, field010 as created
FROM issue
WHERE uid(field006) = uid('project-test')
  AND uid(field007) = uid('type-req')
  AND field005.name IN ('TODO', 'In Dev')
  AND uid(field004) = currentUser()
  AND field001 ~ '登录'
ORDER BY field010 DESC
LIMIT 1000, 200
```

- `LIMIT offset, size` 是**游标分页**，不是常规 SQL：一次最多 200，翻页要把上一次条数当 offset 传。
- **同一个字段不能 AND 两次**（`field005.name == 'TODO' AND field005.name == 'Done'` 会报语法错），多值一律 `IN (...)`。
- 日期不能直接比：要 `TODATE(field010) == TODATE("2026-12-10")`。
- 字符串包含用 `~`；不等于用 `!=`；列表取反用 `NOT IN`。
- `currentUser()` 表示当前 token 的用户；比较 ID 用 `uid(field) = uid('...')`，比较名称用 `field.name = '...'`。
- `ORDER BY` 只认完整字段 UUID（`field010`），写成展示 ID（如 `PROJ-686`）不行，方向要显式写。
- 聚合必须配 `GROUP BY`，且分组键得是可命名字段：`SELECT field007.name AS t, COUNT() AS n FROM issue WHERE ... GROUP BY t`。
- `SELECT` 里必须包含 `field001`。
- 不支持 JOIN、子查询、跨字段 OR。

## 本工程用到的字段

| 字段 | 含义 |
| --- | --- |
| `field001` | 标题 |
| `field003` | 创建人 |
| `field004` | 负责人 |
| `field005` | 状态 |
| `field006` | 所属工程 |
| `field007` | 工作项类型 |
| `field010` | 创建时间 |
| `field012` | 优先级 |
| `field016` | 描述（富文本 `<ones-editor-doc>`，要转纯文本） |

工程 `project-test`（key `your-project-key`），团队 `team-test`。类型：需求 `type-req`、缺陷 `type-bug`、发布 `type-subtask`、子任务 `type-release`（史诗 `type-epic` 一般不在列表里出现）。

## 坑

- 状态只认名称不看 kind：这个团队的终态名是 `Done` / `CANCELED`，判断「未完成」要排除这两个（`In Review` 不是终态）。
- 有些状态的显示名带空格/大小写（`In Dev`、`Ready for Release`），拼 `IN (...)` 时照抄。
- 查不到状态时不要整条查询失败：把状态筛选去掉重查，再在本地过滤，并把这次回退记进 `warnings` 返回给调用方。
- 富文本描述里有 `<p>`、`<br>` 和 `&nbsp;`，先按标签切行再去标签，否则整段会粘成一行。
