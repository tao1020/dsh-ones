# dsh-ones

DeepSeek Harness（DSH）的 ONES 面板插件：在侧栏里回答「ONES 里我手头有什么、进展到哪了」，并且能直接在工作项上流转状态。

- **多个 ONES 站点 / 每个站点多个工程**：站点（地址、代理、认证方式）下挂多个「团队 + 工程」标签页，面板顶部每个工程一个标签。站点可单独配置代理（内网 ONES 走飞连等）与认证方式（**API Key** 或 **MCP 授权**）。顶部「聚合」按钮切成按工程分组的视图，一次看多个项目里「我负责的 / 我创建的」工作项，每组含名称、站点地址、数量和该组自己的错误；单个工程失败不影响其它组。
- 右键列表行弹出操作菜单：查看详情 / 复制引用 / 复制 ONES 链接 / 复制编号 / 复制标题 / 在 ONES 打开；「复制引用」得到 `[ONES 工作项 PROJ-123] 标题 — 状态 … — 详情 https://…（引用自 dsh-ones 面板）`，粘给 agent 就能认出是哪个工作项；复制失败会明确提示，不静默。
- 详情正文里的图片可直接显示：ONES 附件图片由宿主经 API Key 取临时地址并同源回传，点击可放大查看（纯外链图片按原地址加载）。
- 读：列表列 = 编号 / 标题（带模块标签）/ 状态 / 关联发布 / 负责人 / 创建；类型 chips + 搜索框，加三个**多选**筛选（状态按类型分组、负责人、模块，均带工作项数量）和范围（全部/我负责的/我创建的）+「含已关闭」开关；表格化的列表（编号 / 标题 / 状态 / 负责人 / 创建，标题后带模块标签）；工作项详情（描述、评论、可用流转）
- **评估字段（平凯云需求管理 / RM 工程）**：工作项带这些字段时，列表增加 **Size / 计划交付 / CloudPlan** 三列（其它工程保持原列，不强行占位）；详情抽屉的「评估字段」区可直接修改并保存：Size 单选、计划交付日期（`YYYY-MM-DD`，可清空）、CloudPlan 多选（Starter / Essential / Premium）。保存走宿主 `/api/dsh-ones/fields`：API Key 站点用 OpenAPI `PUT /project/issues/<id>` 的 `fieldValues`，MCP 站点用 `update_issue`；未改动字段不发请求。字段 ID 见 `docs/onesql.md`。默认站点只跟踪了「平凯云」工程；要在这里看到 RM 工作项，请到设置 → 跟踪的工程里勾选「平凯云需求管理」。
- **评估约定写入系统提示词**：插件加载时通过 `ctx.systemPrompt.section()` 注入一段 ONES 评估规则——接到新的 ONES 需求，评估完成后回写 Size、计划交付日期和 CloudPlan；评估时先看 CloudPlan 写明了哪些实例类型，就只支持哪些类型，没写的不支持。
- 记忆：筛选条件存在浏览器本地存储 localStorage，离开面板或切会话再回来保持上次的选择
- 本地缓存：列表与详情按筛选条件缓存在 localStorage（列表 7 天、详情 10 分钟），打开先出上次结果、同时后台核对，内容没变就不重绘
- 写：**状态流转**（终态 Done / Canceled 在面板内二次确认，缺必填字段时就地填）+ **详情里发评论 / 回复评论**
- 引用：一条格式化的引用文本（key + 标题 + 状态 + 负责人 + ONES 链接），可粘贴到对话里
- 其他写入（新建、改标题、改负责人、工时）不做面板 UI，交给同一 bundle 注册的 ONES MCP 工具

## 安装

```bash
# 本机目录即源码目录，link 安装
dsh plugin install /path/to/dsh-ones
```

安装后：侧栏出现 **ONES**，设置 → 插件里出现 `dsh-ones`（面板）和 `ones-mcp`（MCP 服务）两行。

## 配置

面板右上角「设置」会打开占满面板的双栏设置页：左侧是站点列表，右侧是三张按顺序完成的卡片（**站点配置 → 认证 → 跟踪的工程**）。流程是逐步的——先保存站点并完成认证，认证成功后才能列出该站点的团队/工程供勾选。

1. **站点**：一个站点 = 一个 ONES 部署。填 `baseUrl`（ONES 地址，如 `https://sz.ones.cn`）、可选 `webUrl`（「在 ONES 打开」的网页地址，留空时由 `baseUrl` 去掉 `sz.` 前缀得到）、可选 `proxy`（内网 ONES 用的代理，如飞连 `http://127.0.0.1:18888`，留空直连）、`auth`（API Key 或 MCP 授权）。点「新增站点」进入草稿，填完点「保存连接」才创建。
2. **认证（站点级）**：
   - **MCP 授权**：适用于不提供个人 API Key 的站点（如自建 `ones.pingcap.net`）。点「通过 MCP 授权」→ 浏览器打开该站点 MCP OAuth 授权页 → 用飞书登录并同意 → 插件在 127.0.0.1 起一次性 loopback 回调服务（不用 DSH webServer 的 `/api/*` 路由，避免跨站 navigate 被 403），换到 token 以 `grant` 记录存进 Harness 凭据库 `ones/mcp-<siteId>`，过期自动刷新。**授权是站点级的，授权一次后就能列出该站点下的全部工程**；此后面板的列表/详情/评论/流转都走该站点的 `/mcp` 工具。站点保存时不再要求填团队 ID。
   - **API Key**：ONES 右上角头像 → 个人设置 → 个人访问令牌，粘贴保存。默认站点用 `ones/api-key`（与 MCP 服务共享），其他站点用 `ones/api-key-<siteId>`。站点无工程时可以先保存 Key，不强制远程校验团队。
3. **跟踪的工程**：认证完成后点「选择工程」列出该站点的工程（MCP 用 `search_for_projects`；API Key 模式在弹层里填团队 ID 后按 `teamID` 查，即 `POST /api/dsh-ones/site/projects` 支持可选 `teamId`），**多选**要跟踪的工程并保存（`POST /api/dsh-ones/track`）。顶部每个被选中的工程一个标签页。移除工程只是不再跟踪它。`issueTypeIds` 仍在插件 config 里配置。
4. **存储与兼容**：站点和工程配置存在 `$DSH_HOME/data/dsh-ones/sites.json`（跟随 `DSH_HOME`，权限 0600，原子写入）；API Key 存在 Harness 凭据库内置 `api-key` 记录（默认站点 `ones/api-key`，其他站点 `ones/api-key-<siteId>`）；MCP OAuth token 存在内置 `grant` 记录 `ones/mcp-<siteId>`。凭据 key 一律是合法的两段式 `<scope>/<id>`。插件不往凭据库写自定义 kind。旧版（≤0.18.3）写下的 `ones/sites`、`ones/mcp/*`、`ones/config`、`ones/connections` 与新版 DSH 凭据校验不兼容：若 `.credentials.yaml` 里仍有这些记录，升级前请先备份并移除，否则 DSH 启动会失败、插件无法加载；站点配置可在面板设置里重新保存，或把旧 `ones/sites` 内容转成 `sites.json`。默认站点承载 MCP 共享的 API Key，不能删除；删除站点需在设置页二次点击确认。
5. **profile 默认值**：插件 config 里的 `baseUrl` / `teamId` / `projectId` / `projectKey` 作为默认站点/工程的初始值，仅在还没有保存过配置时生效。

## 多站点与聚合视图

- 站点级代理：连接内网 ONES 时在站点里填 `proxy`，宿主端所有该站点的请求（OpenAPI、MCP 工具、附件）都走该代理；测试会校验「填了代理就不会绕过代理直连」。
- 顶部工程标签页直接切换当前工程；之前保存的默认站点/工程自动作为第一个标签。
- 顶部「聚合」按钮：按工程分组列出「我负责的 / 我创建的」工作项，可切换这两种范围；每组单独显示条数与错误。
- 列表缓存与详情缓存按工程引用（`siteId:projectId`）隔离；写操作（状态流转、评论）和右键操作都带上该工作项所属的工程引用。

## 数据通道

面板默认走 ONES OpenAPI（`/openapi/v2/*`、ONESQL）；站点认证方式选 MCP 授权时，面板改走该站点的 `/mcp`（streamable-http + OAuth）工具。MCP 服务本身仍由配置中 ONES 地址下的 `/mcp` 单独提供，两条路互不依赖：面板挂了不影响 MCP 工具。请求全部由宿主进程发出（Bearer token 不出主进程），浏览器页面只访问本地 `/api/dsh-ones/*`。

## 状态流转

状态只能通过工作流变更：面板先取该工作项的可用工作流，按钮文案用的是**目标状态**（不是工作流名），点击后 `executeWorkflow`。若返回 `MissingRequiredFields`，面板就地列出必填字段（选项类会给下拉，其余手工输入），填好再提交。终态需要再点一次确认。

ONESQL 的写法、字段 UUID 和踩过的坑见 [docs/onesql.md](docs/onesql.md)。

## 开发

纯 JS，无构建步骤。宿主半边 `lib/index.js` 是普通 ESM 模块；浏览器半边 `lib/client.js` 由客户端加载器包装：

```js
window.__ModuleLoader__.load({
  id: "dsh-ones",
  factory: (require) => {
    const react = require("react");
    const exports = { inject: ["slots"], apply };
    return exports;
  },
});
```

- 测试：`npm test`（宿主半边纯 Node；客户端渲染检查需要 react/react-dom，本机可用 `DSH_TEST_MODULES=/Users/tao/.local/lib/dsh-peers/<版本>/node_modules npm test`）
- 样式只用主题 token（`--dsw-alias-*`），不写字面色值，跟随亮/暗主题
- 文案内联中英字典，`navigator.language` 以 `zh` 开头用中文
- 面板不注册 `settings` slot：那一槽位每个插件只有一个，留给更长表单的插件；本插件的设置在 ONES 面板右上角「设置」里
