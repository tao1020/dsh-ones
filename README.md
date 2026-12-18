# dsh-ones

DeepSeek Harness（DSH）的 ONES 面板插件：在侧栏里回答「ONES 里我手头有什么、进展到哪了」，并且能直接在工作项上流转状态。

- **多个 ONES 连接 / 聚合视图**：面板顶部有连接切换器，可维护多个连接（每个连接 = 一个 ONES 站点上的一个工程，可配自己的 Key 和名称）。顶部「聚合」按钮切成按连接分组的视图，一次看多个项目里「我负责的 / 我创建的」工作项，每组含连接名、站点地址、数量和该组自己的错误；单个连接失败不影响其它组。
- 右键列表行弹出操作菜单：查看详情 / 复制引用 / 复制 ONES 链接 / 复制编号 / 复制标题 / 在 ONES 打开；「复制引用」得到 `[ONES 工作项 PROJ-123] 标题 — 状态 … — 详情 https://…（引用自 dsh-ones 面板）`，粘给 agent 就能认出是哪个工作项；复制失败会明确提示，不静默。
- 详情正文里的图片可直接显示：ONES 附件图片由宿主经 API Key 取临时地址并同源回传，点击可放大查看（纯外链图片按原地址加载）。
- 读：列表列 = 编号 / 标题（带模块标签）/ 状态 / 关联发布 / 负责人 / 创建；类型 chips + 搜索框，加三个**多选**筛选（状态按类型分组、负责人、模块，均带工作项数量）和范围（全部/我负责的/我创建的）+「含已关闭」开关；表格化的列表（编号 / 标题 / 状态 / 负责人 / 创建，标题后带模块标签）；工作项详情（描述、评论、可用流转）
- 记忆：筛选条件存在浏览器 localStorage，离开面板或切会话再回来保持上次的选择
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

1. **API Key**：ONES 右上角头像 → 个人设置 → 个人访问令牌 生成，然后在面板里点「设置」粘贴。Key 存在 DSH 凭据库（`ones/api-key`），面板、MCP、CLI 共用这一份；也可以用环境变量 `DSH_ONES_API_KEY` 提供（只读，面板不能改）。
2. **连接配置**：在 ONES 面板右上角点「设置」，直接填写 `baseUrl`（ONES OpenAPI 地址，例如 `https://sz.ones.cn`）、`teamId`、`projectId`；`webUrl` 是「在 ONES 打开」用的网页地址（如 `https://ones.cn`），留空时自动由 `baseUrl` 去掉 `sz.` 前缀得到；`projectKey` 已不再用于拼链接，保留兼容。保存到 DSH 凭据库（`ones/config`），不写配置文件；已有 API Key 时会先用新配置做一次只读校验，失败不保存。面板暂不编辑 `issueTypeIds`，这一项仍在插件 config 里配置。
3. **profile 默认值**：插件 config 里的 `baseUrl` / `teamId` / `projectId` / `projectKey` 作为默认值，凭据库 `ones/config` 里的保存值会覆盖它，保存后下一次请求立即生效；可用 `issueTypeIds` 限定展示的工作项类型，留空则使用工程返回的全部类型。仓库不带任何真实团队、工程或域名默认值。
4. **多个连接**：在面板「设置」里点「新增连接」填另一个站点/工程的 `baseUrl`、`teamId`、`projectId`、`projectKey`（可选名称），再为该连接粘贴 API Key。每个连接独立保存（`ones/connections`），默认连接仍用 `ones/api-key`（与 MCP 共享），其它连接用 `ones/api-key/<connectionId>`；旧的单连接 `ones/config` 会自动作为默认连接使用，无需迁移。默认连接不能删除；删除其它连接需在设置页二次确认。

## 多连接与聚合视图

- 每个连接 = 一个 ONES 站点上的一个工程，独立 Key、独立元数据/筛选项缓存；列表与详情缓存按连接隔离。
- 顶部连接切换器切换「当前连接」；之前保存的默认连接（`ones/config` 或 profile 默认值）自动作为第一个连接。
- 顶部「聚合」按钮：按连接分组列出「我负责的 / 我创建的」工作项，可切换这两种范围；每组单独显示条数与错误。
- 所有写操作（状态流转、评论）和右键操作都带上工作项所属连接的 id。

## 数据通道

面板走 ONES OpenAPI（`/openapi/v2/*`），MCP 走配置中 ONES 地址下的 `/mcp`（streamable-http + OAuth），两条路并列注册、互不依赖：面板挂了不影响 MCP 工具。请求全部由宿主进程发出（Bearer token 不出主进程），浏览器只访问本地 `/api/dsh-ones/*`。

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
