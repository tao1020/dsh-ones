# dsh-ones

DeepSeek Harness（DSH）的 ONES 面板插件：在侧栏里回答「ONES 里我手头有什么、进展到哪了」，并且能直接在工作项上流转状态。

- **多个 ONES 站点 / 每个站点多个工程**：站点（地址、代理、认证方式）下挂多个「团队 + 工程」标签页，面板顶部每个工程一个标签。站点可单独配置代理（内网 ONES 走飞连等）与认证方式（**API Key** 或 **MCP 授权**）。顶部「聚合」按钮切成按工程分组的视图，一次看多个项目里「我负责的 / 我创建的」工作项，每组含名称、站点地址、数量和该组自己的错误；单个工程失败不影响其它组。
- 右键列表行弹出操作菜单：查看详情 / 复制引用 / 复制 ONES 链接 / 复制编号 / 复制标题 / 在 ONES 打开；「复制引用」得到 `[ONES 工作项 PROJ-123] 标题 — 状态 … — 详情 https://…（引用自 dsh-ones 面板）`，粘给 agent 就能认出是哪个工作项；复制失败会明确提示，不静默。
- 详情正文里的图片可直接显示：ONES 附件图片由宿主经 API Key 取临时地址并同源回传，点击可放大查看（纯外链图片按原地址加载）。
- 查询：按工作项类型、标题、状态、负责人、模块和创建日期筛选。列表显示编号、标题、模块、状态、关联发布、负责人和创建时间。
- **评估字段（平凯云需求管理 / RM 工程）**：工作项带这些字段时，列表增加 **Size / 计划交付 / CloudPlan** 三列（其它工程保持原列，不强行占位）；详情抽屉的「评估字段」区可直接修改并保存：Size 单选、计划交付日期（`YYYY-MM-DD`，可清空）、CloudPlan 多选（Starter / Essential / Premium）。保存走宿主 `/api/dsh-ones/fields`：API Key 站点用 OpenAPI `PUT /project/issues/<id>` 的 `fieldValues`，MCP 站点用 `update_issue`；未改动字段不发请求。字段 ID 见 `docs/onesql.md`。默认站点只跟踪了「平凯云」工程；要在这里看到 RM 工作项，请到设置 → 跟踪的工程里勾选「平凯云需求管理」。
- **评估约定写入系统提示词**：插件加载时通过 `ctx.systemPrompt.section()` 注入一段 ONES 评估规则——接到新的 ONES 需求，评估完成后回写 Size、计划交付日期和 CloudPlan；评估时先看 CloudPlan 写明了哪些实例类型，就只支持哪些类型，没写的不支持。
- 单工程筛选条件保存在浏览器本地，切换会话后可以继续用。聚合筛选只在当前面板保留。
- 本地缓存：列表最多保留 6 组、有效期 7 天，详情最多保留 20 条、有效期 10 分钟。打开详情时先显示缓存，核对成功后才能写入。
- 写入：在详情中流转状态、修改评估字段、发表评论或回复评论。
- 引用：一条格式化的引用文本（key + 标题 + 状态 + 负责人 + ONES 链接），可粘贴到对话里
- 其他写入（新建、改标题、改负责人、工时）不做面板 UI，交给同一 bundle 注册的 ONES MCP 工具

## 安装

从源码安装需要 Node.js 20 或更高版本、Rust 1.87 或更高版本、Cargo 和本机编译工具。请用与 DSH 宿主相同的操作系统和 CPU 架构构建。浏览器需要支持 WebAssembly。Linux 还需要 OpenSSL 开发包和 pkg-config。

在仓库根目录执行。先为当前 Rust 工具链添加浏览器编译目标：

```bash
rustup target add wasm32-unknown-unknown
```

构建宿主原生模块和面板。构建产物不进 Git，切换源码版本后要重新构建：

```bash
npm run build
```

构建成功后，用源码目录的绝对路径链接安装：

```bash
dsh plugin install /path/to/dsh-ones
```

安装后，侧栏出现 **ONES**，设置 → 插件里出现 `dsh-ones`（面板）和 `ones-mcp`（MCP 服务）两行。已链接的目录更新后，请重启 DSH 宿主，再刷新页面。只刷新页面不会替换已加载的原生模块。

升级沿用原有站点配置和 DSH 凭据，不需要导出密钥。若要回退，请重新链接到单独保留的旧版目录（例如 `05d867a`），再重启宿主并刷新页面。不要把新版生成的面板与旧版宿主混用。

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

- 要修改已有站点的地址或切换认证方式，请先清除该站点的 API Key 或退出 MCP 授权。插件不会拿旧凭据校验新地址。默认站点的 API Key 与 MCP 服务共享，清除前请确认影响。
- 站点级代理：连接内网 ONES 时在站点里填 `proxy`，宿主端所有该站点的请求（OpenAPI、MCP 工具、附件）都走该代理；测试会校验「填了代理就不会绕过代理直连」。
- 顶部工程标签页直接切换当前工程；之前保存的默认站点/工程自动作为第一个标签。
- 点「聚合」按工程分组，可以看我负责的、我创建的、他人创建的或全部工作项。创建人和状态可以多选，某个工程查询失败不影响其他组。
- 两种视图都支持搜索标题、筛选创建日期和勾选「含已关闭」。自定义日期可以只填一端。起止日期颠倒时，面板提示修改，不发请求。
- 选项太多时，打开多选框，按名称或 ID 查找。单工程中，选具体负责人会取消个人范围，反过来也一样。「重置筛选」恢复当前视图的默认条件和排序。
- 可以按创建时间或计划交付日期排序。每个工程先对查询返回的全部工作项排序，未填日期的排在最后。首批显示 48 行，滚动到末尾时继续加载，也可点击「显示更多工作项」。
- 列表、详情、筛选选项和附件按工程与授权隔离。换账号、改连接或重启宿主后，旧缓存不再复用。另一个窗口改过授权时，请重新打开面板，核对当前工程。

## 数据通道

面板默认走 ONES OpenAPI（`/openapi/v2/*`、ONESQL）；站点认证方式选 MCP 授权时，面板改走该站点的 `/mcp`（streamable-http + OAuth）工具。MCP 服务本身仍由配置中 ONES 地址下的 `/mcp` 单独提供，两条路互不依赖：面板挂了不影响 MCP 工具。请求全部由宿主进程发出（Bearer token 不出主进程），浏览器页面只访问本地 `/api/dsh-ones/*`。

## 状态流转

在工作项上按 Enter 或空格打开详情，按 Esc 返回。若正在查看图片或确认流转，Esc 先关闭当前层。评论或工作流加载失败时，可以单独看到失败提示，点「重新加载」刷新详情。

宿主在写入前重新读取工作项，核对工作项 ID 和工程归属。旧版接口没有返回工程信息时，详情只读。工作项或工程不匹配时，面板拒绝加载，避免把别的工作项和本条评论混在一起。

点目标状态后，先核对工作项编号、原状态和目标状态，再点「确定移动」。只有回读的状态 ID 与目标一致，面板才显示「状态已更新」。如果未确认，点「重新加载」只会读取，不会再次流转。如果 ONES 返回 `MissingRequiredFields`，按提示到 ONES 补齐字段。

修改评估字段后，先保存或撤销，再流转或发评论。保存只发送改动的字段。若回读值不符或缺少字段，面板保留草稿，不把未返回的日期当作已清空。请先到 ONES 核对，不要直接重复提交。关闭详情时，如有未提交的评估修改或评论，面板会询问是否放弃。

ONESQL 的写法、字段 UUID 和踩过的坑见 [docs/onesql.md](docs/onesql.md)。

## 开发

- `src/`：Rust 通过 Node-API 在宿主进程内运行，不启动常驻子进程。负责 ONES 请求、授权、配置、缓存、工作项校验和读写。`lib/index.js` 负责 DSH 路由、凭据服务和本机 OAuth 回调监听。
- `ui/src/`：Rust 编译为 WebAssembly，负责筛选、排序、缓存、详情、设置和引用。`ui/bridge.js` 对接 DSH 插槽、React 和浏览器 API。样式和中英文文案分别在 `ui/style.css` 和 `ui/i18n.json`。
- `scripts/build.mjs`：生成当前平台的 `lib/ones-<platform>-<arch>.node`，把 WebAssembly 和样式嵌入 `lib/client.js`。不要直接修改生成文件。`npm pack` 会先构建；打包产物只适用于对应平台。

构建后，在仓库根目录运行以下检查。渲染和交互测试需要 React、react-dom 和 jsdom。可用 `DSH_TEST_MODULES` 指定已有的 `node_modules` 目录。如果输出 `SKIP`，说明没有完成前端验证。测试只使用模拟数据、临时目录和本机回环服务，不需要 ONES 账号。

```bash
cargo fmt --all --check
cargo clippy --locked --workspace --all-targets -- -D warnings
cargo clippy --locked -p dsh-ones-ui --target wasm32-unknown-unknown -- -D warnings
cargo test --locked --workspace
npm test
```

### 离线性能对比

以下脚本需要本地 Git 历史中有 `05d867a`（旧版 JS 实现）。每个版本在独立 Node.js 进程里处理 1,000 条模拟工作项，输出耗时和进程峰值常驻内存（RSS）。

```bash
node bench/host.mjs 05d867a .
node bench/panel.mjs
```

宿主测试使用内存响应，比较预热后的列表处理和元数据缓存命中。面板测试用 jsdom，分别测量冷启动、收到响应后显示首批工作项、全量排序。旧版一次渲染全部行，新版按需渲染。结果不包含真实 ONES 网络延迟，也不代表整个 DSH 的内存占用。
