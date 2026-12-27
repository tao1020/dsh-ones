/**
 * dsh-ones — browser half.
 *
 * A sidebar entry ("ONES") that opens a work-item panel in the main slot:
 * free-form filters (type / status / owner / title), a detail drawer with
 * comments, and status changes through the executable workflow. All ONES access
 * goes through the host bridge registered in ./index.js.
 */

window.__ModuleLoader__.load({
  id: 'dsh-ones',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const react = require('react')
    const h = react.createElement
    const { useState, useEffect, useMemo, useRef, useCallback } = react

    // ── text ────────────────────────────────────────────────────────────────

    const DICT = {
      zh: {
        sidebar: 'ONES',
        title: 'ONES 工作项',
        mine: '我负责的',
        created: '我创建的',
        search: '搜索标题…',
        mentionSection: 'ONES 工作项',
        mentionEmpty: '没有可引用的 ONES 工作项',
        mentionEmptyHint: '当前活动工程里还没有可引用的工作项。',
        mentionNoMatch: '没有匹配的 ONES 工作项',
        mentionNoMatchHint: '没有匹配这个关键词的 ONES 工作项，换个关键词再试。',
        mentionFailed: '无法搜索 ONES 工作项',
        mentionFailedHint: '请在 ONES 面板检查连接和授权。',
        refresh: '刷新',
        resetFilters: '重置筛选', invalidRange: '请检查创建日期，开始日期不能晚于结束日期。',
        findOption: '查找选项', sort: '排序', originalOrder: '默认顺序', newest: '最新创建', oldest: '最早创建', due: '交付日期最早',
        discard: '有未提交的修改，确定放弃吗？', undoFields: '撤销修改', unsaved: '请先保存或撤销评估修改，再流转或发评论。', unavailable: '加载失败', confirmMove: '确认变更状态？',
        stale: '仅供查看，请刷新后再操作。', metaError: '筛选和评估选项加载失败', retryLoad: '重新加载',
        unverifiedIssue: '无法核实工作项归属，当前只读。',
        movePending: '已提交，但尚未确认目标状态。请重新加载或前往 ONES 核对，不要重复提交。',
        includeClosed: '含已关闭',
        desc: '描述',
        imageHint: '点击图片可放大',
        copyFailed: '复制失败，请手动复制',
        imageAlt: '工作项图片',
        closeImage: '关闭图片',
        timeAll: '全部时间',
        last3: '近 3 天',
        last7: '近 7 天',
        last30: '近 30 天',
        thisMonth: '本月',
        timeCustom: '自定义',
        dateFrom: '起始日期',
        dateTo: '结束日期',
        anyStatus: '全部状态',
        anyOwner: '全部负责人',
        module: '模块',
        anyModule: '全部模块',
        colKey: '编号',
        colTitle: '标题',
        colRelease: '关联发布',
        colStatus: '状态',
        colOwner: '负责人',
        colCreated: '创建',
        colSize: 'Size',
        colPlannedDelivery: '计划交付',
        colCloudPlan: 'CloudPlan',
        assessTitle: '评估字段',
        pleaseSelect: '请选择',
        cloudPlanPlaceholder: '选择实例类型',
        clearDate: '清空',
        saveFields: '保存字段',
        savingFields: '保存中…',
        fieldsSaved: '评估字段已保存', fieldsUnverified: '已提交，但回读未确认修改。请核对 ONES 后再操作。',
        fieldsNoChange: '没有变更',
        fieldsFailed: '保存失败',
        scopeAll: '全部范围',
        empty: '当前筛选条件下没有工作项',
        loading: '加载中…',
        comments: '评论',
        noComments: '暂无评论',
        commentPlaceholder: '写评论…（Enter 发送，Shift+Enter 换行）',
        commentSend: '发送评论',
        commentSending: '发送中…',
        commentReply: '回复',
        commentReplyTo: '回复',
        commentCancelReply: '取消回复',
        commentSent: '评论已发送',
        commentEmpty: '评论内容不能为空',
        commentFailed: '评论发送失败',
        workflow: '改状态',
        noWorkflow: '当前状态没有可流转的下一步',
        open: '在 ONES 打开',
        copy: '复制引用',
        copied: '已复制引用',
        rightTip: '右键行打开操作菜单',
        copied: '已复制',
        menuView: '查看详情',
        menuCopyRef: '复制引用',
        menuCopyUrl: '复制 ONES 链接',
        menuCopyKey: '复制编号',
        menuCopyTitle: '复制标题',
        menuOpenOnes: '在 ONES 打开',
        copiedUrl: '已复制链接',
        copiedKey: '已复制编号',
        copiedTitle: '已复制标题',
        close: '关闭',
        confirmTitle: '这是终态，确定要移过去吗？',
        confirmYes: '确定移动',
        confirmNo: '再想想',
        updated: '状态已更新',
        keyTitle: '连接 ONES',
        keyHint: '粘贴 ONES「设置 → Open API」里的个人 API Key。它保存在 Harness 凭据库，不写进配置文件。',
        keySave: '保存并测试',
        keySaving: '测试中…',
        keyPlaceholder: '粘贴 API Key',
        needKey: '还没有配置 ONES API Key。',
        configure: '去配置',
        clear: '清除 Key',
        settings: '设置',
        apiKey: 'API Key',
        keySaved: '已保存：',
        connection: '连接配置',
        fieldBaseUrl: 'ONES 地址',
        fieldWebUrl: '网页地址（可选）',
        fieldTeamId: '团队 ID',
        fieldProjectId: '工程 ID',
        fieldProjectKey: '工程标识（可选）',
        helpLabel: '说明',
        helpBaseUrl: 'ONES 服务地址，例如 https://ones.example.com；末尾斜杠会自动去掉。',
        helpWebUrl: '浏览器里打开工作项用的网页地址，例如 https://ones.cn；留空时用 ONES 地址并去掉 sz. 前缀（API 在 sz.ones.cn 时网页通常登录在 ones.cn）。',
        helpTeamId: 'ONES 团队 ID（UUID），在 ONES 团队设置或 Open API 信息里可以找到。',
        helpProjectId: 'ONES 工程 ID（UUID），工作项查询与状态流转按它过滤。',
        helpProjectKey: '网页链接里的工程标识（如 PROJ），可选；留空时链接使用工程 ID。',
        configSave: '保存连接',
        configSaving: '校验中…',
        clearSel: '清空',
        owner: '负责人',
        all: '全部',
        terminal: '已关闭',
        items: '条',
        refreshing: '刷新中…',
        needsFields: '这条流转还有必填字段没填，先去 ONES 补上：',
        retry: '重试',
        modeSingle: '单项目',
        modeAggregate: '聚合',
        aggHint: '按连接分组显示筛选后的工作项，每组独立统计',
        aggEmpty: '这个连接下没有匹配的工作项',
        aggFailed: '查询失败：',
        aggCreated: '我创建的',
        aggOthers: '别人创建的',
        aggAll: '全部范围',
        aggCreator: '指定创建人',
        allConnections: '全部项目',
        connectionName: '连接名称（可选）',
        helpConnectionName: '显示在切换器和聚合分组标题里的名字，例如「自建 ONES · 需求」；留空时用工程标识或工程 ID。',
        addConnection: '新增连接',
        removeConnection: '删除连接',
        removeConfirm: '再点一次确认删除',
        newConnection: '新连接',
        connList: '连接列表',
        connActive: '当前',
        connActivate: '设为当前',
        apiKeyHint: '点「保存并测试」校验并保存 API Key；仅站点级的 API Key，所有工程共用。',
        apiKeyLabel: '个人访问令牌',
        authorized: '已认证',
        notAuthorized: '未认证',
        stepAuth: '认证',
        teamIdPlaceholder: '团队 ID（API Key 模式用于列出工程）',
        loadProjects: '加载该团队下的工程',
        saved: '已保存',
        newSite: '新增站点',
        draft: '未保存',
        fieldSiteTeamId: '团队 ID（拉取工程列表用）',
        helpSiteTeamId: 'API Key 模式下，按这个团队 ID 列出该站点下的全部工程供勾选；MCP 授权模式下不需要，工程团队 ID 从工程地址自动识别。',
        mcpNeedAuthFirst: '先完成 MCP 授权，再拉取该站点的工程列表',
        apiKeyNeedFirst: '先保存 API Key，再拉取该站点的工程列表',
        trackedProjects: '跟踪的工程',
        pickProjects: '选择工程',
        collapse: '收起',
        saveTracked: '保存跟踪的工程',
        noSiteProjects: '这个站点下没有找到工程',
        noTrackedProjects: '还没有跟踪任何工程，点「选择工程」从站点里多选',
        trackOne: '跟踪',
        untrackOne: '取消跟踪',
        back: '返回列表',
        siteList: '站点与工程',
        addSite: '新增站点',
        removeSite: '删除站点',
        addProject: '新增工程',
        removeProject: '删除工程',
        cancel: '取消',
        saveProject: '保存工程',
        newProject: '新工程',
        projectConfig: '工程配置',
        projectName: '工程名称（可选）',
        projectNamePlaceholder: '例如 需求 / 平台',
        siteConfig: '站点配置',
        siteNamePlaceholder: '例如 平凯云 / 自建 ONES',
        fieldProxy: '代理地址（可选）',
        fieldAuth: '认证方式',
        authApiKey: 'API Key',
        authMcp: 'MCP 授权',
        helpProxy: '访问内网 ONES 时填代理地址，例如飞连 http://127.0.0.1:18888；留空则直连。',
        mcpHint: '该站点不提供 API Key，点「通过 MCP 授权」在浏览器里登录 ONES 并同意授权，令牌保存在 Harness 凭据库。',
        mcpAuth: '通过 MCP 授权',
        mcpReauth: '重新授权',
        mcpLogout: '取消授权',
        mcpStarting: '打开授权页…',
        mcpAuthOpened: '已打开授权页，登录并同意后回到设置，面板会自动生效。',
        unnamed: '未命名站点',
      },
      en: {
        sidebar: 'ONES',
        title: 'ONES work items',
        mine: 'Assigned to me',
        created: 'Created by me',
        search: 'Search title…',
        mentionSection: 'ONES work items',
        mentionEmpty: 'No ONES work items to reference',
        mentionEmptyHint: 'The active project has no ONES work item to reference yet.',
        mentionNoMatch: 'No matching ONES work items',
        mentionNoMatchHint: 'No ONES work item matches this keyword; try another one.',
        mentionFailed: "Couldn't search ONES work items",
        mentionFailedHint: 'Check the connection and authorization in the ONES panel.',
        refresh: 'Refresh',
        resetFilters: 'Reset filters', invalidRange: 'Check the creation dates. The start cannot be later than the end.',
        findOption: 'Find options', sort: 'Sort', originalOrder: 'Default order', newest: 'Newest first', oldest: 'Oldest first', due: 'Earliest delivery',
        discard: 'Discard unsaved changes?', undoFields: 'Undo changes', unsaved: 'Save or undo assessment edits before moving or commenting.', unavailable: 'Could not load', confirmMove: 'Change status?',
        stale: 'Read only. Refresh before editing.', metaError: 'Could not load filter and assessment options', retryLoad: 'Retry',
        unverifiedIssue: 'Unable to verify the project. This item is read only.',
        movePending: 'Submitted, but the new status is not confirmed. Reload or check ONES before submitting again.',
        includeClosed: 'Include closed',
        desc: 'Description',
        imageHint: 'Click an image to enlarge',
        copyFailed: 'Copy failed',
        imageAlt: 'Work item image',
        closeImage: 'Close image',
        timeAll: 'All time',
        last3: 'Last 3 days',
        last7: 'Last 7 days',
        last30: 'Last 30 days',
        thisMonth: 'This month',
        timeCustom: 'Custom',
        dateFrom: 'From date',
        dateTo: 'To date',
        anyStatus: 'All statuses',
        anyOwner: 'All owners',
        module: 'Module',
        anyModule: 'All modules',
        colKey: 'Key',
        colTitle: 'Title',
        colRelease: 'Release',
        colStatus: 'Status',
        colOwner: 'Owner',
        colCreated: 'Created',
        colSize: 'Size',
        colPlannedDelivery: 'Delivery',
        colCloudPlan: 'CloudPlan',
        assessTitle: 'Assessment fields',
        pleaseSelect: 'Select…',
        cloudPlanPlaceholder: 'Select instance types',
        clearDate: 'Clear',
        saveFields: 'Save fields',
        savingFields: 'Saving…',
        fieldsSaved: 'Assessment fields saved', fieldsUnverified: 'Submitted but not verified. Check ONES before trying again.',
        fieldsNoChange: 'No changes',
        fieldsFailed: 'Save failed',
        scopeAll: 'Anyone',
        empty: 'No work items match these filters',
        loading: 'Loading…',
        comments: 'Comments',
        noComments: 'No comments yet',
        commentPlaceholder: 'Write a comment… (Enter to send, Shift+Enter for new line)',
        commentSend: 'Send comment',
        commentSending: 'Sending…',
        commentReply: 'Reply',
        commentReplyTo: 'Replying to',
        commentCancelReply: 'Cancel reply',
        commentSent: 'Comment sent',
        commentEmpty: 'Comment cannot be empty',
        commentFailed: 'Failed to send comment',
        workflow: 'Change status',
        noWorkflow: 'No transition from the current status',
        open: 'Open in ONES',
        copy: 'Copy reference',
        copied: 'Reference copied',
        rightTip: 'Right-click a row for actions',
        copied: 'Copied',
        menuView: 'View details',
        menuCopyRef: 'Copy reference',
        menuCopyUrl: 'Copy ONES link',
        menuCopyKey: 'Copy key',
        menuCopyTitle: 'Copy title',
        menuOpenOnes: 'Open in ONES',
        copiedUrl: 'Link copied',
        copiedKey: 'Key copied',
        copiedTitle: 'Title copied',
        close: 'Close',
        confirmTitle: 'This is a terminal state. Move it?',
        confirmYes: 'Move it',
        confirmNo: 'Not yet',
        updated: 'Status updated',
        keyTitle: 'Connect ONES',
        keyHint: 'Paste the personal API key from ONES → Settings → Open API. It is stored in the Harness credential store, never in a config file.',
        keySave: 'Save and test',
        keySaving: 'Testing…',
        keyPlaceholder: 'Paste API key',
        needKey: 'No ONES API key configured yet.',
        configure: 'Configure',
        clear: 'Clear key',
        settings: 'Settings',
        apiKey: 'API Key',
        keySaved: 'Saved: ',
        connection: 'Connection',
        fieldBaseUrl: 'ONES URL',
        fieldWebUrl: 'Web URL (optional)',
        fieldTeamId: 'Team ID',
        fieldProjectId: 'Project ID',
        fieldProjectKey: 'Project key (optional)',
        helpLabel: 'Help',
        helpBaseUrl: 'ONES service URL, e.g. https://ones.example.com. Trailing slashes are removed automatically.',
        helpWebUrl: 'Web origin used for "Open in ONES" links, e.g. https://ones.cn. When empty, the ONES URL with its sz. prefix removed is used.',
        helpTeamId: 'ONES team ID (UUID), found in ONES team settings or Open API info.',
        helpProjectId: 'ONES project ID (UUID) used to filter queries and transitions.',
        helpProjectKey: 'Project key shown in web links (e.g. PROJ). Optional; links use the project ID when empty.',
        configSave: 'Save connection',
        configSaving: 'Checking…',
        clearSel: 'Clear',
        owner: 'Owner',
        all: 'All',
        terminal: 'Closed',
        items: 'items',
        refreshing: 'Refreshing…',
        needsFields: 'This transition needs required fields. Fill them in ONES first:',
        retry: 'Retry',
        modeSingle: 'Single',
        modeAggregate: 'Combined',
        aggHint: 'Filtered work items grouped by connection',
        aggEmpty: 'No matching work items in this connection',
        aggFailed: 'Query failed: ',
        aggCreated: 'Created by me',
        aggOthers: 'Created by others',
        aggAll: 'All scopes',
        aggCreator: 'Specific creators',
        allConnections: 'All projects',
        connectionName: 'Connection name (optional)',
        helpConnectionName: 'Shown in the switcher and group titles, e.g. "Internal ONES · Requirements". Falls back to the project key or ID.',
        addConnection: 'Add connection',
        removeConnection: 'Remove connection',
        removeConfirm: 'Click again to confirm removal',
        newConnection: 'New connection',
        connList: 'Connections',
        connActive: 'Active',
        connActivate: 'Use',
        apiKeyHint: 'Click Save and test to verify and store the API key; it applies to every project on this site.',
        apiKeyLabel: 'Personal access token',
        authorized: 'Authorized',
        notAuthorized: 'Not authorized',
        stepAuth: 'Authentication',
        teamIdPlaceholder: 'Team ID (API key mode lists its projects)',
        loadProjects: 'Load projects of this team',
        saved: 'Saved',
        newSite: 'New site',
        draft: 'Unsaved',
        fieldSiteTeamId: 'Team ID (for listing projects)',
        helpSiteTeamId: 'API-key mode lists projects of this team so you can pick them; MCP mode reads it from the project URL.',
        mcpNeedAuthFirst: 'Authorize via MCP first, then fetch the site projects',
        apiKeyNeedFirst: 'Save an API key first, then fetch the site projects',
        trackedProjects: 'Tracked projects',
        pickProjects: 'Pick projects',
        collapse: 'Collapse',
        saveTracked: 'Save tracked projects',
        noSiteProjects: 'No projects found on this site',
        noTrackedProjects: 'No tracked projects yet; click "Pick projects" to select from the site',
        trackOne: 'Track',
        untrackOne: 'Untrack',
        back: 'Back',
        siteList: 'Sites & projects',
        addSite: 'Add site',
        removeSite: 'Remove site',
        addProject: 'Add project',
        removeProject: 'Remove project',
        cancel: 'Cancel',
        saveProject: 'Save project',
        newProject: 'New project',
        projectConfig: 'Project',
        projectName: 'Project name (optional)',
        projectNamePlaceholder: 'e.g. Requirements / Platform',
        siteConfig: 'Site',
        siteNamePlaceholder: 'e.g. PingKai / Self-hosted ONES',
        fieldProxy: 'Proxy (optional)',
        fieldAuth: 'Authentication',
        authApiKey: 'API Key',
        authMcp: 'MCP authorization',
        helpProxy: 'Proxy for reaching an internal ONES, e.g. http://127.0.0.1:18888. Leave empty for direct access.',
        mcpHint: 'This site provides no API keys. Click "Authorize via MCP", sign in and consent in the browser; tokens are stored in the Harness credential store.',
        mcpAuth: 'Authorize via MCP',
        mcpReauth: 'Re-authorize',
        mcpLogout: 'Revoke authorization',
        mcpStarting: 'Opening...',
        mcpAuthOpened: 'Authorization page opened; return after signing in and consenting.',
        unnamed: 'Unnamed site',
      },
    }

    let lang = 'zh'
    const t = (key) => (DICT[lang] ?? DICT.zh)[key] ?? DICT.zh[key] ?? key

    // ── bridge ──────────────────────────────────────────────────────────────

    const BASE = 'api/dsh-ones/'

    async function call(name, body, options = {}) {
      const url = new URL(BASE + name, document.baseURI).toString()
      const response = await fetch(url, {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
        signal: options.signal,
      })
      const text = await response.text()
      let data = null
      try {
        data = text ? JSON.parse(text) : null
      } catch {
        throw new Error(text.slice(0, 200) || `HTTP ${response.status}`)
      }
      if (!response.ok) throw Object.assign(new Error(data?.error ?? `HTTP ${response.status}`), { status: response.status })
      return data
    }

    // ── helpers ─────────────────────────────────────────────────────────────

    function typeLabel(meta, id) {
      const found = meta?.types?.find((item) => item.id === id)
      return found?.name ?? id
    }

    function statusTone(name) {
      const value = String(name ?? '').toLowerCase()
      if (value === 'done') return 'success'
      if (value === 'canceled' || value === 'cancelled') return 'dim'
      if (value.includes('release')) return 'info'
      if (value.includes('dev') || value.includes('progress')) return 'info'
      if (value.includes('review') || value.includes('test')) return 'warn'
      return 'warn'
    }

    function isTerminal(meta, name) {
      return (meta?.terminal ?? []).some((value) => value.toLowerCase() === String(name ?? '').toLowerCase())
    }

    function invalidRange(range) {
      if (range?.preset !== 'custom') return false
      const { from, to } = range
      return Boolean((from && parseDay(from) == null) || (to && parseDay(to) == null) || (from && to && from > to))
    }

    function ordered(items, order) {
      if (!order) return items
      const value = (item) => order === 'due' ? item.plannedDelivery || null : item.createdAt || null
      return [...items].sort((a, b) => {
        const x = value(a), y = value(b)
        if (x == null || y == null) return Number(x == null) - Number(y == null)
        if (order === 'due') return x.localeCompare(y)
        return order === 'newest' ? y - x : x - y
      })
    }

    /** 把下拉里的时间范围换算成 [起, 止] 毫秒；止取当天 23:59:59.999，这样「本月」就是整月。 */
    function rangeBounds(range) {
      const preset = range?.preset || 'all'
      if (preset === 'all') return null
      const now = new Date()
      const startOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
      const endOfDay = (date) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + 1).getTime() - 1
      if (preset === 'custom') {
        const from = parseDay(range.from)
        const to = parseDay(range.to)
        if (from == null && to == null) return null
        return { from, to: to == null ? null : endOfDay(new Date(to)) }
      }
      if (preset === 'month') {
        return {
          from: new Date(now.getFullYear(), now.getMonth(), 1).getTime(),
          to: endOfDay(new Date(now.getFullYear(), now.getMonth() + 1, 0)),
        }
      }
      const days = preset === '3d' ? 3 : preset === '7d' ? 7 : 30
      return { from: startOfDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - days + 1)), to: endOfDay(now) }
    }

    /** 宿主接口用的是 createdFrom / createdTo，这里显式映射，不要再直接展开 {from,to}。 */
    function toRequestRange(range) {
      const bounds = rangeBounds(range)
      if (!bounds) return {}
      return {
        ...(bounds.from == null ? {} : { createdFrom: bounds.from }),
        ...(bounds.to == null ? {} : { createdTo: bounds.to }),
      }
    }

    function parseDay(text) {
      if (typeof text !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(text)) return null
      const [year, month, day] = text.split('-').map(Number)
      const date = new Date(year, month - 1, day)
      return date.getFullYear() === year && date.getMonth() === month - 1 && date.getDate() === day ? date.getTime() : null
    }

    function formatTime(value) {
      const stamp = Number(value)
      if (!stamp) return ''
      const date = new Date(stamp)
      if (Number.isNaN(date.getTime())) return ''
      const pad = (n) => String(n).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
    }

    async function copyText(text) {
      try {
        await navigator.clipboard.writeText(text)
        return true
      } catch {
        /* fall through: clipboard API is unavailable in some embedded pages */
      }
      try {
        const area = document.createElement('textarea')
        area.value = text
        area.setAttribute('readonly', '')
        area.style.position = 'fixed'
        area.style.opacity = '0'
        document.body.appendChild(area)
        area.select()
        const copied = document.execCommand('copy')
        document.body.removeChild(area)
        return copied
      } catch {
        return false
      }
    }

    /**
     * 引用串是给人看、也给 agent 认的：开头标明来自 dsh-ones 面板与 ONES 工作项编号，
     * 中间是状态/负责人，末尾是能直接打开的详情链接（里面有工作项 uuid）。
     */
    const URL_PATTERN = /(https?:\/\/[^\s<>()（）]+)/g

    /** 纯文本兜底：把裸露 URL 拆成可点链接，其它保持原样。 */
    function linkify(text) {
      const source = String(text ?? '')
      if (!source) return ''
      const nodes = []
      let last = 0
      let match
      URL_PATTERN.lastIndex = 0
      while ((match = URL_PATTERN.exec(source))) {
        if (match.index > last) nodes.push(source.slice(last, match.index))
        nodes.push(
          h(
            'a',
            { key: `u-${match.index}`, href: match[1], target: '_blank', rel: 'noreferrer noopener', className: 'dso-link' },
            match[1],
          ),
        )
        last = match.index + match[1].length
      }
      if (last < source.length) nodes.push(source.slice(last))
      return nodes
    }

    function buildRef(issue) {
      if (!issue) return ''
      const parts = [`[ONES 工作项 ${issue.key ?? ''}] ${issue.title ?? ''}`]
      parts.push(`状态 ${issue.statusName || '—'}`)
      if (issue.ownerName) parts.push(`负责人 ${issue.ownerName}`)
      if (issue.moduleNames?.length) parts.push(`模块 ${issue.moduleNames.join('/')}`)
      if (issue.url) parts.push(`详情 ${issue.url}`)
      parts.push(`（引用自 dsh-ones 面板）`)
      return parts.join(' — ')
    }

    // ── styles ──────────────────────────────────────────────────────────────

    const CSS = `
      .dso-root { display: flex; flex-direction: column; height: 100%; min-height: 0;
        color: var(--dsw-alias-label-primary); background: var(--dsw-alias-bg-base); position: relative; }
      .dso-root :focus-visible { outline: 2px solid var(--dsw-alias-state-business-primary); outline-offset: -2px; }
      .dso-root button:disabled { opacity: .55; cursor: not-allowed; }
      .dso-ms-actions { align-items: center; gap: 6px; }
      .dso-ms-actions .dso-search { min-width: 0; }
      .dso-head { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; padding: 14px 18px 8px; }
      .dso-head h2 { font-size: 15px; font-weight: 600; margin: 0; letter-spacing: .01em; }
      .dso-count { font-size: 12px; color: var(--dsw-alias-label-tertiary); }
      .dso-grow { flex: 1; }
      .dso-btn { display: inline-flex; align-items: center; gap: 5px; border: 1px solid var(--dsw-alias-border-l2);
        background: transparent; color: var(--dsw-alias-label-secondary); font: inherit; font-size: 12px;
        padding: 4px 9px; border-radius: 7px; cursor: pointer; }
      .dso-btn:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dso-btn[disabled] { opacity: .45; cursor: default; }
      .dso-filters { display: flex; flex-wrap: wrap; gap: 6px; align-items: center; padding: 0 18px 6px; }
      .dso-chip { border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary);
        font: inherit; font-size: 12px; padding: 3px 10px; border-radius: 999px; cursor: pointer; white-space: nowrap; }
      .dso-chip:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-chip[data-on="1"] { background: var(--dsw-alias-button-ghost-active-fill, var(--dsw-alias-interactive-bg-active));
        color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3); }
      .dso-sep { width: 1px; height: 16px; background: var(--dsw-alias-border-l1); margin: 0 2px; }
      .dso-search { flex: 1; min-width: 140px; border: 1px solid var(--dsw-alias-border-l2); background: transparent;
        color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 5px 10px; border-radius: 8px; outline: none; }
      .dso-search:focus { border-color: var(--dsw-alias-state-business-primary); }
      .dso-select { border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary);
        font: inherit; font-size: 12px; padding: 4px 8px; border-radius: 8px; outline: none; max-width: 150px; }
      .dso-ms { position: relative; }
      .dso-ms-btn { display: inline-flex; align-items: center; gap: 6px; max-width: 190px; height: 30px;
        padding: 0 9px; border-radius: 8px; font-size: 12px; cursor: pointer;
        border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-secondary); }
      .dso-ms-btn:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-ms-on { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3); }
      .dso-ms-label { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-ms-caret { font-size: 9px; opacity: .7; }
      .dso-ms-backdrop { position: fixed; inset: 0; z-index: 40; }
      .dso-ms-pop { position: fixed; z-index: 41; border-radius: 10px; overflow: hidden; display: flex; flex-direction: column;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l2);
        box-shadow: 0 12px 32px rgba(0,0,0,.18); }
      .dso-ms-actions { display: flex; justify-content: flex-end; padding: 5px 8px; border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dso-link { border: none; background: transparent; color: var(--dsw-alias-link); font-size: 11px; cursor: pointer; padding: 2px 4px; }
      .dso-ms-list { overflow: auto; padding: 4px; }
      .dso-ms-group { padding: 6px 8px 2px; font-size: 10px; color: var(--dsw-alias-label-caption); letter-spacing: .03em; }
      .dso-ms-item { display: flex; align-items: center; gap: 7px; padding: 5px 8px; border-radius: 6px; cursor: pointer; font-size: 12px; }
      .dso-ms-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-ms-name { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-ms-count { font-size: 10px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
      .dso-check { display: inline-flex; align-items: center; gap: 5px; font-size: 12px;
        color: var(--dsw-alias-label-secondary); cursor: pointer; white-space: nowrap; }
      .dso-check input { accent-color: var(--dsw-alias-state-business-primary); }
      .dso-query { margin: 0 18px 8px; font-size: 10px; line-height: 1.5; word-break: break-all;
        color: var(--dsw-alias-label-caption); font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
      .dso-list { flex: 1; overflow: auto; padding: 0 10px 18px; }
      /* 表头与每行共用同一套网格列宽，空单元格也占位，保证逐列对齐。 */
      .dso-thead, .dso-row { display: grid; grid-template-columns: 64px 300px 140px 120px 72px 88px;
        gap: 12px; align-items: center; }
      .dso-thead.dso-assess, .dso-row.dso-assess {
        grid-template-columns: 64px minmax(220px, 1fr) 120px 78px 96px 110px 100px 64px 78px;
        gap: 10px; }
      .dso-assess-cell { display: block; min-width: 0; font-size: 12px;
        color: var(--dsw-alias-label-secondary); white-space: nowrap;
        overflow: hidden; text-overflow: ellipsis; }
      .dso-thead { padding: 8px 10px; position: sticky; top: 0; z-index: 1;
        font-size: 11px; color: var(--dsw-alias-label-caption); background: var(--dsw-alias-bg-base);
        border-bottom: 1px solid var(--dsw-alias-border-l2); letter-spacing: .02em; }
      .dso-row { padding: 10px; cursor: pointer;
        border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dso-row:last-child { border-bottom: none; }
      .dso-row:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-key { font-size: 11px; font-variant-numeric: tabular-nums; color: var(--dsw-alias-label-tertiary);
        letter-spacing: .02em; white-space: nowrap; }
      .dso-title { min-width: 0; max-width: none; display: flex; align-items: center; gap: 6px;
        font-size: 13px; overflow: hidden; white-space: nowrap; }
      .dso-title-text { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-col-release { display: flex; gap: 4px; overflow: hidden; align-items: center; min-height: 16px; }
      .dso-rel { flex: none; font-size: 10px; padding: 1px 6px; border-radius: 6px; white-space: nowrap;
        color: var(--dsw-alias-label-secondary); border: 1px solid var(--dsw-alias-border-l2);
        font-variant-numeric: tabular-nums; }
      .dso-rel-more { color: var(--dsw-alias-label-tertiary); border-style: dashed; }
      .dso-tag { flex: none; font-size: 10px; padding: 1px 6px; border-radius: 6px;
        color: var(--dsw-alias-label-tertiary); border: 1px solid var(--dsw-alias-border-l1);
        max-width: 96px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-col { display: flex; justify-content: flex-start; min-width: 0; }
      .dso-col-status { display: flex; justify-content: flex-start; min-width: 0; }
      .dso-col-owner { justify-content: flex-start; font-size: 12px;
        color: var(--dsw-alias-label-secondary); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-col-date { justify-content: flex-end; font-size: 11px;
        color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
      .dso-daterange { display: inline-flex; align-items: center; gap: 6px; }
      .dso-date { font: inherit; font-size: 12px; color: var(--dsw-alias-label-secondary);
        background: transparent; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
        padding: 4px 8px; color-scheme: light dark; }
      .dso-date:focus { outline: none; border-color: var(--dsw-alias-state-business-primary); }
      .dso-meta { font-size: 11px; color: var(--dsw-alias-label-tertiary); white-space: nowrap; }
      .dso-pill { font-size: 11px; padding: 2px 8px; border-radius: 999px; white-space: nowrap;
        border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
      .dso-pill[data-tone="success"] { color: var(--dsw-alias-state-success-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary) 40%, transparent); }
      .dso-pill[data-tone="warn"] { color: var(--dsw-alias-state-warn-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary) 40%, transparent); }
      .dso-pill[data-tone="info"] { color: var(--dsw-alias-state-business-primary); border-color: color-mix(in srgb, var(--dsw-alias-state-business-primary) 40%, transparent); }
      .dso-pill[data-tone="dim"] { color: var(--dsw-alias-label-caption); border-color: var(--dsw-alias-border-l1); }
      .dso-empty { padding: 32px 18px; text-align: center; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
      .dso-error { margin: 8px 18px; padding: 8px 10px; border-radius: 8px; font-size: 12px;
        color: var(--dsw-alias-state-error-primary); background: var(--dsw-alias-bg-layer-1); border: 1px solid var(--dsw-alias-border-l1); }
      .dso-backdrop { position: fixed; inset: 0; z-index: 29;
        background: var(--dsw-alias-bg-mask-1, rgba(0,0,0,.18)); }
      .dso-drawer { position: fixed; top: 0; right: 0; bottom: 0; z-index: 30; width: min(620px, 94vw);
        background: var(--dsw-alias-bg-layer-1); border-left: 1px solid var(--dsw-alias-border-l2);
        display: flex; flex-direction: column; box-shadow: -12px 0 32px rgba(0,0,0,.12); }
      .dso-dhead { flex: none; padding: 16px 20px 14px;
        border-bottom: 1px solid var(--dsw-alias-border-l1);
        background: var(--dsw-alias-bg-layer-1); }
      .dso-dtitle { font-size: 15px; font-weight: 600; line-height: 1.5; margin: 8px 0 10px;
        word-break: break-word; }
      .dso-dbody { flex: 1; min-height: 0; overflow: auto; padding: 16px 20px 24px; }
      .dso-rich { font-size: 13px; line-height: 1.75; color: var(--dsw-alias-label-primary); }
      .dso-rich p { margin: 0 0 12px; }
      .dso-rich p:last-child { margin-bottom: 0; }
      .dso-rich ul, .dso-rich ol { margin: 0 0 12px; padding-left: 22px; }
      .dso-rich li { margin-bottom: 4px; }
      .dso-rich h1, .dso-rich h2, .dso-rich h3, .dso-rich h4 { margin: 18px 0 10px; line-height: 1.4; }
      .dso-rich h1 { font-size: 16px; } .dso-rich h2 { font-size: 15px; }
      .dso-rich h3 { font-size: 14px; } .dso-rich h4 { font-size: 13px; }
      .dso-rich a, .dso-link { color: var(--dsw-alias-link, var(--dsw-alias-state-business-primary));
        text-decoration: underline; text-underline-offset: 2px; word-break: break-all; }
      .dso-rich code { padding: 1px 5px; border-radius: 5px; font-size: 12px;
        background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); }
      .dso-rich pre { margin: 0 0 12px; padding: 10px 12px; border-radius: 8px; overflow: auto;
        background: var(--dsw-alias-bg-layer-2, rgba(127,127,127,.12)); }
      .dso-rich blockquote { margin: 0 0 12px; padding-left: 12px;
        border-left: 3px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-secondary); }
      .dso-rich .dso-imgmark { display: inline-block; font-size: 11px; padding: 1px 7px; border-radius: 6px;
        color: var(--dsw-alias-label-tertiary); border: 1px dashed var(--dsw-alias-border-l2); }
      .dso-rich .dso-img { display: block; max-width: 100%; height: auto; margin: 8px 0;
        border-radius: 8px; border: 1px solid var(--dsw-alias-border-l1); cursor: zoom-in;
        background: var(--dsw-alias-bg-layer-2, transparent); }
      .dso-imgzoom { position: fixed; inset: 0; z-index: 60; display: flex; align-items: center; justify-content: center;
        padding: 24px; background: rgba(0,0,0,.72); cursor: zoom-out; }
      .dso-imgzoom img { max-width: 96vw; max-height: 92vh; object-fit: contain; border-radius: 8px;
        box-shadow: 0 24px 64px rgba(0,0,0,.45); }
      .dso-block { padding: 14px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dso-block:first-child { border-top: none; padding-top: 2px; }
      .dso-assess-grid { display: grid; grid-template-columns: 92px minmax(0, 1fr);
        gap: 8px 10px; align-items: center; }
      .dso-assess-grid .dso-select { min-width: 0; max-width: 100%; }
      .dso-assess-field { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; min-width: 0; }
      .dso-assess-note { margin-top: 8px; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
      .dso-assess-note[data-error="1"] { color: var(--dsw-alias-state-error-primary); }
      .dso-label { font-size: 11px; color: var(--dsw-alias-label-tertiary); margin-bottom: 8px;
        letter-spacing: .04em; text-transform: uppercase; }
      .dso-text { font-size: 13px; line-height: 1.7; white-space: pre-wrap; word-break: break-word;
        color: var(--dsw-alias-label-primary); }
      .dso-actions { display: flex; flex-wrap: wrap; gap: 6px; }
      .dso-rowbtns { display: flex; gap: 6px; }
      .dso-wf { border: 1px solid var(--dsw-alias-border-l2); background: transparent; color: var(--dsw-alias-label-primary);
        font: inherit; font-size: 12px; padding: 5px 11px; border-radius: 8px; cursor: pointer; }
      .dso-wf:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-wf[data-terminal="1"] { color: var(--dsw-alias-label-secondary); }
      .dso-confirm { margin-top: 8px; padding: 10px; border-radius: 9px; border: 1px solid var(--dsw-alias-border-l2);
        background: var(--dsw-alias-bg-layer-2, transparent); }
      .dso-confirm p { margin: 0 0 8px; font-size: 12px; }
      .dso-primary { border: none; background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-state-business-primary));
        color: var(--dsw-alias-label-primary-inverted, #fff); font: inherit; font-size: 12px; padding: 5px 12px; border-radius: 7px; cursor: pointer; }
      .dso-comment { padding: 8px 0; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dso-comment:first-child { border-top: none; }
      .dso-comment-head { display: flex; gap: 8px; font-size: 11px; color: var(--dsw-alias-label-tertiary); margin-bottom: 4px; }
      .dso-comment-head { align-items: center; }
      .dso-comment-reply { margin-left: auto; border: none; background: transparent; color: var(--dsw-alias-link);
        font: inherit; font-size: 11px; cursor: pointer; padding: 0 2px; text-decoration: none; }
      .dso-comment-reply:hover { text-decoration: underline; }
      .dso-comment-replied { font-size: 11px; color: var(--dsw-alias-label-tertiary); margin: 0 0 4px; }
      .dso-composer { margin-top: 10px; padding-top: 10px; border-top: 1px dashed var(--dsw-alias-border-l1); }
      .dso-composer-box { width: 100%; box-sizing: border-box; min-height: 54px; resize: vertical;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
        background: transparent; color: var(--dsw-alias-label-primary); }
        font: inherit; font-size: 12px; line-height: 1.6; padding: 7px 9px; outline: none; }
      .dso-composer-box:focus { border-color: var(--dsw-alias-state-business-primary); }
      .dso-composer-actions { display: flex; align-items: center; gap: 8px; margin-top: 6px; }
      .dso-composer-error { font-size: 11px; color: var(--dsw-alias-state-error-primary); }
      .dso-toast { position: absolute; bottom: 16px; left: 50%; transform: translateX(-50%); font-size: 12px;
        padding: 6px 12px; border-radius: 999px; background: var(--dsw-alias-bg-layer-3, var(--dsw-alias-bg-layer-2));
        border: 1px solid var(--dsw-alias-border-l2); color: var(--dsw-alias-label-primary); }
      .dso-menu-backdrop { position: fixed; inset: 0; z-index: 54; }
      .dso-menu { position: fixed; z-index: 55; min-width: 172px; padding: 5px; border-radius: 10px;
        background: var(--dsw-alias-bg-layer-2); border: 1px solid var(--dsw-alias-border-l2);
        box-shadow: 0 12px 32px rgba(0,0,0,.18); display: flex; flex-direction: column; }
      .dso-menu-title { padding: 3px 8px 6px; font-size: 11px; color: var(--dsw-alias-label-tertiary);
        border-bottom: 1px solid var(--dsw-alias-border-l1); margin-bottom: 4px;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; max-width: 240px; }
      .dso-menu-item { display: flex; align-items: center; gap: 8px; width: 100%; box-sizing: border-box;
        border: none; background: transparent; color: var(--dsw-alias-label-primary); font: inherit;
        font-size: 12px; text-align: left; padding: 6px 9px; border-radius: 7px; cursor: pointer;
        text-decoration: none; }
      .dso-menu-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-menu-item[disabled] { opacity: .45; cursor: default; }
      .dso-menu-sep { height: 1px; margin: 4px 2px; background: var(--dsw-alias-border-l1); }
      .dso-settings-head { display: flex; align-items: center; gap: 8px; margin-bottom: 10px; }
      .dso-settings-head h3 { margin: 0; font-size: 14px; }
      .dso-settings-head .dso-grow { flex: 1; }
      .dso-section { padding-top: 12px; margin-top: 12px; border-top: 1px solid var(--dsw-alias-border-l1); }
      .dso-settings-note { margin: 0 0 6px; font-size: 11px; color: var(--dsw-alias-label-tertiary); }
      .dso-span2 { grid-column: 1 / -1; }
      .dso-input { width: 100%; box-sizing: border-box; border: 1px solid var(--dsw-alias-border-l2); border-radius: 8px;
        background: transparent; color: var(--dsw-alias-label-primary); font: inherit; font-size: 12px; padding: 6px 9px; outline: none; }
      .dso-input:focus { border-color: var(--dsw-alias-state-business-primary); }
      .dso-keyrow { display: flex; gap: 8px; margin-top: 10px; align-items: center; flex-wrap: wrap; }
      .dso-help { position: relative; display: inline-flex; align-items: center; }
      .dso-help-btn { width: 15px; height: 15px; padding: 0; border-radius: 50%; border: 1px solid var(--dsw-alias-border-l2);
        background: transparent; color: var(--dsw-alias-label-tertiary); font: inherit; font-size: 10px; line-height: 1;
        display: inline-flex; align-items: center; justify-content: center; cursor: pointer; }
      .dso-help-btn:hover { color: var(--dsw-alias-label-primary); border-color: var(--dsw-alias-border-l3); }
      .dso-help-btn:focus-visible { outline: 1px solid var(--dsw-alias-state-business-primary); outline-offset: 1px; }
      .dso-help-pop { display: none; position: absolute; right: 0; top: calc(100% + 5px); z-index: 50; width: 230px;
        padding: 7px 9px; border-radius: 7px; font-size: 11px; line-height: 1.5; font-weight: 400;
        color: var(--dsw-alias-label-secondary); background: var(--dsw-alias-bg-layer-2);
        border: 1px solid var(--dsw-alias-border-l2);
        box-shadow: 0 8px 24px color-mix(in srgb, var(--dsw-alias-label-primary) 16%, transparent); }
      .dso-help:hover .dso-help-pop, .dso-help-btn:focus-visible + .dso-help-pop,
      .dso-help-pop[data-open="1"] { display: block; }
      .dso-link { color: var(--dsw-alias-link); text-decoration: none; font-size: 12px; }
      .dso-spin { opacity: .6; }
      .dso-switch { display: inline-flex; align-items: center; gap: 4px; flex-wrap: wrap; }
      .dso-agg { flex: 1; overflow: auto; padding: 0 10px 18px; }
      .dso-agg-group { margin-bottom: 18px; border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px; overflow: hidden; }
      .dso-agg-head { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; padding: 9px 12px;
        background: var(--dsw-alias-bg-layer-1); border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dso-agg-name { font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-primary); }
      .dso-agg-host { font-size: 11px; color: var(--dsw-alias-label-caption); }
      .dso-agg-count { font-size: 11px; color: var(--dsw-alias-label-tertiary); font-variant-numeric: tabular-nums; }
      .dso-agg-body { padding: 0 6px; overflow-x: auto; }
      .dso-agg-body .dso-row { padding: 8px 6px; }
      .dso-agg-error { margin: 8px 12px; padding: 8px 10px; border-radius: 8px; font-size: 12px;
        color: var(--dsw-alias-state-error-primary); border: 1px solid var(--dsw-alias-border-l1); }
      .dso-agg-empty { padding: 14px 12px; font-size: 12px; color: var(--dsw-alias-label-tertiary); }
      .dso-connrow { display: flex; align-items: center; gap: 8px; padding: 7px 9px; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1); margin-bottom: 6px; cursor: pointer; }
      .dso-connrow:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-connrow[data-on="1"] { border-color: var(--dsw-alias-border-l3); background: var(--dsw-alias-interactive-bg-active); }
      .dso-connrow-name { flex: 1; min-width: 0; font-size: 12px; color: var(--dsw-alias-label-primary);
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-connrow-meta { font-size: 11px; color: var(--dsw-alias-label-caption); overflow: hidden;
        text-overflow: ellipsis; white-space: nowrap; max-width: 150px; }
      .dso-connrow-actions { display: flex; gap: 4px; flex: none; }
      .dso-connrow-actions .dso-link { font-size: 11px; }
      .dso-danger { color: var(--dsw-alias-state-error-primary); }
      .dso-root.dso-settings { padding: 0; }
      .dso-settings { display: flex; flex-direction: column; }
      .dso-settings > .dso-head { display: none; }
      .dso-settings .dso-settings-head { display: flex; align-items: center; gap: 10px; padding: 12px 18px;
        border-bottom: 1px solid var(--dsw-alias-border-l1); flex: none; }
      .dso-settings .dso-settings-head h2 { font-size: 15px; font-weight: 600; margin: 0; }
      .dso-settings-body { flex: 1; min-height: 0; display: flex; }
      .dso-settings-nav { width: 240px; flex: none; border-right: 1px solid var(--dsw-alias-border-l1);
        padding: 12px 10px; overflow: auto; box-sizing: border-box; }
      .dso-nav-title { font-size: 11px; font-weight: 600; color: var(--dsw-alias-label-tertiary);
        letter-spacing: .04em; text-transform: uppercase; padding: 2px 8px 8px; }
      .dso-site-item { border-radius: 8px; margin-bottom: 4px; }
      .dso-site-main { display: flex; align-items: center; gap: 7px; width: 100%; box-sizing: border-box;
        border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-primary);
        font: inherit; font-size: 12px; text-align: left; padding: 7px 8px; border-radius: 8px; cursor: pointer; }
      .dso-site-main:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-site-item.is-on .dso-site-main { background: var(--dsw-alias-interactive-bg-active);
        border-color: var(--dsw-alias-border-l3); }
      .dso-site-dot { width: 6px; height: 6px; border-radius: 50%; flex: none;
        background: var(--dsw-alias-state-success-primary); }
      .dso-site-dot[data-off="1"] { background: var(--dsw-alias-state-error-primary); }
      .dso-site-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-site-auth { flex: none; font-size: 10px; color: var(--dsw-alias-label-caption);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 5px; padding: 1px 5px; }
      .dso-site-projects { padding: 2px 0 6px 20px; display: flex; flex-direction: column; gap: 2px; }
      .dso-nav-project { border: none; background: transparent; color: var(--dsw-alias-label-secondary);
        font: inherit; font-size: 12px; text-align: left; padding: 4px 8px; border-radius: 6px; cursor: pointer;
        overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-nav-project:hover { background: var(--dsw-alias-interactive-bg-hover); color: var(--dsw-alias-label-primary); }
      .dso-nav-project.is-on { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-interactive-bg-active); }
      .dso-nav-add { color: var(--dsw-alias-link); }
      .dso-settings-pane { flex: 1; min-width: 0; overflow: auto; padding: 16px 22px 28px; box-sizing: border-box; }
      .dso-auth-choice { display: flex; gap: 6px; }
      .dso-tabs { display: flex; gap: 4px; align-items: flex-end; flex-wrap: wrap; padding: 0 18px;
        border-bottom: 1px solid var(--dsw-alias-border-l1); }
      .dso-tab { border: none; background: transparent; color: var(--dsw-alias-label-secondary); font: inherit;
        font-size: 12px; padding: 7px 10px 8px; border-bottom: 2px solid transparent; cursor: pointer;
        display: inline-flex; align-items: center; gap: 6px; white-space: nowrap; }
      .dso-tab:hover { color: var(--dsw-alias-label-primary); }
      .dso-tab[data-on="1"] { color: var(--dsw-alias-label-primary); border-bottom-color: var(--dsw-alias-state-business-primary);
        font-weight: 600; }
      .dso-tab-site { font-size: 10px; color: var(--dsw-alias-label-caption); font-weight: 400; }
      .dso-tracked { display: flex; flex-direction: column; gap: 4px; margin-bottom: 8px; }
      .dso-tracked-row { display: flex; align-items: center; gap: 8px; padding: 6px 8px; border-radius: 8px;
        border: 1px solid var(--dsw-alias-border-l1); }
      .dso-tracked-name { flex: 1; min-width: 0; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-tracked-meta { font-size: 11px; color: var(--dsw-alias-label-caption); }
      .dso-picker { border: 1px solid var(--dsw-alias-border-l1); border-radius: 10px;
        padding: 8px; margin-bottom: 8px; max-height: 280px; overflow: auto; }
      .dso-picker-list { display: flex; flex-direction: column; gap: 2px; }
      .dso-picker-note { font-size: 12px; color: var(--dsw-alias-label-tertiary); padding: 6px 4px; }
      .dso-tab-dot { width: 6px; height: 6px; border-radius: 50%; background: var(--dsw-alias-state-success-primary); }
      .dso-tab-dot[data-off="1"] { background: var(--dsw-alias-state-error-primary); }
      /* v4 settings: DSH-settings look — larger type, roomy card rows */
      .dso-settings { font-size: 14px; }
      .dso-settings .dso-settings-head { padding: 18px 28px; gap: 14px; }
      .dso-settings .dso-settings-head h2 { font-size: 20px; font-weight: 600; }
      .dso-settings-head .dso-btn { font-size: 13px; padding: 7px 14px; border-radius: 10px; }
      .dso-settings-nav { width: 260px; padding: 18px 14px; }
      .dso-nav-title { font-size: 12px; padding: 4px 10px 10px; letter-spacing: .06em; }
      .dso-site-item { display: flex; align-items: center; gap: 9px; width: 100%; box-sizing: border-box;
        border: 1px solid transparent; background: transparent; color: var(--dsw-alias-label-primary);
        font: inherit; font-size: 14px; text-align: left; padding: 10px 12px; border-radius: 10px; cursor: pointer; }
      .dso-site-item:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .dso-site-item.is-on { background: var(--dsw-alias-interactive-bg-active);
        border-color: var(--dsw-alias-border-l3); font-weight: 600; }
      .dso-site-dot { width: 8px; height: 8px; border-radius: 50%; flex: none;
        background: var(--dsw-alias-state-success-primary); }
      .dso-site-dot[data-off="1"] { background: var(--dsw-alias-state-error-primary); }
      .dso-site-name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .dso-site-auth { flex: none; font-size: 11px; font-weight: 400; color: var(--dsw-alias-label-caption);
        border: 1px solid var(--dsw-alias-border-l1); border-radius: 6px; padding: 1px 7px; }
      .dso-settings-pane { padding: 22px 32px 40px; }
      .dso-card { max-width: 720px; margin: 0 0 20px; padding: 18px 22px;
        border: 1px solid var(--dsw-alias-border-l2); border-radius: 16px;
        background: var(--dsw-alias-bg-layer-1); box-sizing: border-box; }
      .dso-card.is-locked { opacity: .62; }
      .dso-card-title { font-size: 15px; font-weight: 600; color: var(--dsw-alias-label-primary);
        margin-bottom: 12px; }
      .dso-rows { display: flex; flex-direction: column; }
      .dso-row-field { display: flex; align-items: center; gap: 16px; padding: 12px 0;
        border-top: 1px solid var(--dsw-alias-border-l1); min-height: 44px; }
      .dso-row-field:first-child { border-top: none; padding-top: 2px; }
      .dso-row-label { flex: 0 0 200px; display: inline-flex; align-items: center; gap: 6px;
        font-size: 14px; color: var(--dsw-alias-label-primary); }
      .dso-row-field .dso-input { flex: 1; min-width: 0; font-size: 14px; padding: 9px 12px; border-radius: 10px; }
      .dso-row-field .dso-auth-choice { flex: 1; }
      .dso-settings .dso-chip { font-size: 13px; padding: 6px 14px; }
      .dso-settings .dso-primary, .dso-settings .dso-btn { font-size: 13px; padding: 8px 16px; border-radius: 10px; }
      .dso-settings .dso-settings-note { font-size: 13px; line-height: 1.6; margin: 0 0 10px;
        color: var(--dsw-alias-label-secondary); }
      .dso-settings .dso-error { font-size: 13px; margin: 8px 0; }
      .dso-settings .dso-meta { font-size: 13px; }
      .dso-settings .dso-keyrow { margin-top: 12px; gap: 10px; }
      .dso-settings .dso-help-btn { width: 17px; height: 17px; font-size: 11px; }
      .dso-status-line { display: flex; align-items: center; gap: 8px; font-size: 13px;
        color: var(--dsw-alias-label-secondary); margin: 0 0 12px; }
      .dso-status-dot { width: 8px; height: 8px; border-radius: 50%; flex: none;
        background: var(--dsw-alias-state-success-primary); }
      .dso-status-dot[data-off="1"] { background: var(--dsw-alias-state-error-primary); }
      .dso-settings .dso-tracked-row { padding: 10px 12px; border-radius: 10px; }
      .dso-settings .dso-tracked-name { font-size: 14px; }
      .dso-settings .dso-tracked-meta { font-size: 12px; }
      .dso-settings .dso-picker { padding: 10px; border-radius: 12px; max-height: 320px; }
      .dso-picker-team { display: flex; gap: 8px; align-items: center; margin-bottom: 8px; }
      .dso-picker-team .dso-input { flex: 1; font-size: 13px; }
      .dso-settings .dso-ms-item { font-size: 13px; padding: 7px 9px; }
      .dso-settings .dso-ms-count { font-size: 12px; }
    `

    // ── pieces ──────────────────────────────────────────────────────────────

    function Chip({ on, onClick, children }) {
      return h('button', { type: 'button', className: 'dso-chip', 'data-on': on ? '1' : '0', 'aria-pressed': on, onClick }, children)
    }

    function Pill({ name }) {
      if (!name) return null
      return h('span', { className: 'dso-pill', 'data-tone': statusTone(name) }, name)
    }

    function HelpTip({ text }) {
      const [open, setOpen] = useState(false)
      return h(
        'span',
        { className: 'dso-help' },
        h(
          'button',
          {
            type: 'button',
            className: 'dso-help-btn',
            'aria-label': t('helpLabel'),
            'aria-expanded': open ? 'true' : 'false',
            onClick: () => setOpen((value) => !value),
          },
          '?',
        ),
        h('span', { className: 'dso-help-pop', role: 'tooltip', 'data-open': open ? '1' : '0' }, text),
      )
    }

    function SettingsPage({ info, onSaved, onClose }) {
      const sites = info?.sites ?? []
      const [siteId, setSiteId] = useState(() => info?.activeSiteId ?? sites[0]?.id ?? 'default')
      const [creatingSite, setCreatingSite] = useState(false)
      const [siteForm, setSiteForm] = useState(() => formForSite(sites.find((s) => s.id === siteId)))
      const [siteError, setSiteError] = useState('')
      const [siteNotice, setSiteNotice] = useState('')
      const [savingSite, setSavingSite] = useState(false)
      const [keyValue, setKeyValue] = useState('')
      const [keyBusy, setKeyBusy] = useState(false)
      const [keyError, setKeyError] = useState('')
      const [keyNotice, setKeyNotice] = useState('')
      const [mcpBusy, setMcpBusy] = useState(false)
      const [mcpError, setMcpError] = useState('')
      const [mcpNotice, setMcpNotice] = useState('')
      const [mcpWaiting, setMcpWaiting] = useState(false)
      const [confirmRemoveSite, setConfirmRemoveSite] = useState('')
      const [trackedIds, setTrackedIds] = useState([])
      const [pickerOpen, setPickerOpen] = useState(false)
      const [pickTeam, setPickTeam] = useState('')
      const [available, setAvailable] = useState({ loading: false, error: '', projects: [] })
      const [trackBusy, setTrackBusy] = useState(false)
      const [trackError, setTrackError] = useState('')

      const site = creatingSite ? null : sites.find((s) => s.id === siteId) ?? sites[0] ?? null
      const projects = site?.projects ?? []
      const siteAuth = siteForm.auth
      const currentSite = site ?? sites.find((s) => s.id === siteId) ?? null

      useEffect(() => {
        if (creatingSite) return
        setSiteId((current) => (sites.some((s) => s.id === current) ? current : sites[0]?.id ?? 'default'))
      }, [sites.length, creatingSite])

      useEffect(() => {
        setSiteForm(formForSite(currentSite))
        setSiteError('')
        setSiteNotice('')
        setKeyError('')
        setKeyNotice('')
        setMcpError('')
        setMcpNotice('')
        setMcpWaiting(false)
        setKeyValue('')
        setConfirmRemoveSite('')
        setPickerOpen(false)
        setAvailable({ loading: false, error: '', projects: [] })
        setTrackError('')
        setPickTeam(currentSite?.teamId ?? currentSite?.projects?.[0]?.teamId ?? '')
        setTrackedIds((currentSite?.projects ?? []).map((p) => p.projectId))
      }, [currentSite?.id, currentSite?.projects?.length, currentSite?.teamId])

      const statusRead = useRef(null)
      useEffect(() => () => statusRead.current?.abort(), [])
      const applySaved = async (result) => {
        statusRead.current?.abort()
        if (result) await onSaved(result)
      }

      const refreshStatus = useCallback(async () => {
        if (statusRead.current && !statusRead.current.signal.aborted) return null
        const controller = new AbortController()
        statusRead.current = controller
        try {
          const latest = await call('status', {}, { signal: controller.signal })
          if (controller.signal.aborted) return null
          if (latest) await onSaved(latest, false)
          return latest
        } catch {
          return null
        } finally {
          if (statusRead.current === controller) statusRead.current = null
        }
      }, [onSaved])

      // Returning from the ONES authorization tab (focus / visibility) re-reads status,
      // and while waiting for an MCP authorization poll every 2s so the red dot turns green.
      useEffect(() => {
        const onVisible = () => {
          if (document.visibilityState === 'visible') refreshStatus()
        }
        window.addEventListener('focus', refreshStatus)
        document.addEventListener('visibilitychange', onVisible)
        return () => {
          window.removeEventListener('focus', refreshStatus)
          document.removeEventListener('visibilitychange', onVisible)
        }
      }, [refreshStatus])

      useEffect(() => {
        if (!mcpWaiting) return
        const timer = setInterval(async () => {
          const latest = await refreshStatus()
          const refreshed = (latest?.sites ?? []).find((entry) => entry.id === siteId)
          if (refreshed?.configured) {
            setMcpWaiting(false)
            setMcpNotice('')
          }
        }, 2000)
        return () => clearInterval(timer)
      }, [mcpWaiting, refreshStatus, siteId])

      const saveSite = async (event) => {
        if (event && event.preventDefault) event.preventDefault()
        if (savingSite) return
        setSavingSite(true)
        setSiteError('')
        setSiteNotice('')
        try {
          const result = await call('config', {
            siteId: creatingSite ? 'new' : site.id,
            name: siteForm.name.trim(),
            baseUrl: siteForm.baseUrl.trim(),
            webUrl: siteForm.webUrl.trim(),
            proxy: siteForm.proxy.trim(),
            teamId: siteForm.teamId.trim(),
            auth: siteForm.auth,
          })
          if (creatingSite) {
            const created = (result.sites ?? []).find((s) => !sites.some((old) => old.id === s.id))
            setCreatingSite(false)
            if (created) setSiteId(created.id)
          }
          setSiteNotice(t('saved'))
          await applySaved(result)
        } catch (failure) {
          setSiteError(String(failure?.message ?? failure))
        } finally {
          setSavingSite(false)
        }
      }

      const startNewSite = () => {
        setCreatingSite(true)
        setSiteForm({ name: '', baseUrl: '', webUrl: '', proxy: '', teamId: '', auth: 'apiKey' })
        setSiteError('')
        setSiteNotice('')
        setKeyValue('')
        setKeyError('')
        setKeyNotice('')
        setMcpError('')
        setMcpNotice('')
        setConfirmRemoveSite('')
        setPickerOpen(false)
      }

      const removeSite = async () => {
        if (!site) return
        if (confirmRemoveSite !== site.id) {
          setConfirmRemoveSite(site.id)
          return
        }
        setConfirmRemoveSite('')
        try {
          const result = await call('remove-site', { siteId: site.id })
          setCreatingSite(false)
          setSiteId('')
          await applySaved(result)
        } catch (failure) {
          setSiteError(String(failure?.message ?? failure))
        }
      }

      const saveKey = async () => {
        if (keyBusy || !keyValue.trim() || !site || siteForm.auth === 'mcp') return
        setKeyBusy(true)
        setKeyError('')
        setKeyNotice('')
        try {
          const result = await call('key', { siteId: site.id, key: keyValue.trim() })
          setKeyValue('')
          setKeyNotice(t('saved'))
          await applySaved(result)
        } catch (failure) {
          setKeyError(String(failure?.message ?? failure))
        } finally {
          setKeyBusy(false)
        }
      }

      const clearKey = async () => {
        if (keyBusy || !site) return
        setKeyBusy(true)
        setKeyError('')
        try {
          const result = await call('key', { siteId: site.id, key: '' })
          setKeyValue('')
          await applySaved(result)
        } catch (failure) {
          setKeyError(String(failure?.message ?? failure))
        } finally {
          setKeyBusy(false)
        }
      }

      const startMcp = async () => {
        if (mcpBusy || !site) return
        setMcpBusy(true)
        setMcpError('')
        setMcpNotice('')
        try {
          const result = await call('mcp/start', { siteId: site.id })
          if (result.authorizationUrl) window.open(result.authorizationUrl, '_blank', 'noreferrer')
          setMcpWaiting(true)
          setMcpNotice(t('mcpAuthOpened'))
        } catch (failure) {
          setMcpError(String(failure?.message ?? failure))
        } finally {
          setMcpBusy(false)
        }
      }

      const logoutMcp = async () => {
        if (!site) return
        setMcpError('')
        try {
          const result = await call('mcp/logout', { siteId: site.id })
          await applySaved(result)
        } catch (failure) {
          setMcpError(String(failure?.message ?? failure))
        }
      }

      const loadProjects = async () => {
        if (!site) return
        setTrackError('')
        setAvailable({ loading: true, error: '', projects: [] })
        try {
          const args = { siteId: site.id }
          if (siteAuth === 'apiKey' && pickTeam.trim()) args.teamId = pickTeam.trim()
          const result = await call('site/projects', args)
          setAvailable({ loading: false, error: '', projects: result.projects ?? [] })
        } catch (failure) {
          setAvailable({ loading: false, error: String(failure?.message ?? failure), projects: [] })
        }
      }

      const openPicker = async () => {
        if (!site) return
        if (pickerOpen) {
          setPickerOpen(false)
          return
        }
        setPickerOpen(true)
        await loadProjects()
      }

      const toggleTracked = (projectId) => {
        setTrackedIds((current) =>
          current.includes(projectId) ? current.filter((id) => id !== projectId) : [...current, projectId],
        )
      }

      const saveTracked = async () => {
        if (!site || trackBusy) return
        const known = new Set(projects.map((p) => p.projectId))
        const picked = []
        for (const id of trackedIds) {
          const fromAvailable = available.projects.find((p) => p.projectId === id)
          if (fromAvailable) {
            picked.push(fromAvailable)
            continue
          }
          if (known.has(id)) {
            const existing = projects.find((p) => p.projectId === id)
            picked.push({ projectId: id, teamId: existing?.teamId ?? site.teamId ?? '', name: existing?.name ?? '' })
          }
        }
        setTrackBusy(true)
        setTrackError('')
        try {
          const result = await call('track', { siteId: site.id, projects: picked })
          setPickerOpen(false)
          await applySaved(result)
        } catch (failure) {
          setTrackError(String(failure?.message ?? failure))
        } finally {
          setTrackBusy(false)
        }
      }

      const updateSite = (key) => (event) => setSiteForm((prev) => ({ ...prev, [key]: event.target.value }))

      const authed = Boolean(site?.configured)
      const canPick = authed

      const head = h(
        'div',
        { className: 'dso-settings-head' },
        h('button', { type: 'button', className: 'dso-btn', disabled: savingSite || keyBusy || mcpBusy || trackBusy, onClick: onClose }, `← ${t('back')}`),
        h('h2', null, t('settings')),
        h('span', { className: 'dso-grow' }),
        h('button', { type: 'button', className: 'dso-btn', onClick: startNewSite }, `+ ${t('addSite')}`),
      )

      const field = (key, label, placeholder, help) =>
        h(
          'label',
          { className: 'dso-row-field' },
          h('span', { className: 'dso-row-label' }, label, help ? h(HelpTip, { text: help }) : null),
          h('input', {
            className: 'dso-input',
            type: 'text',
            placeholder,
            value: siteForm[key] ?? '',
            onChange: updateSite(key),
          }),
        )

      const siteSection = h(
        'form',
        { className: 'dso-card', onSubmit: saveSite },
        h('div', { className: 'dso-card-title' }, creatingSite ? t('newSite') : t('siteConfig')),
        h('div', { className: 'dso-rows' },
          field('name', t('connectionName'), t('siteNamePlaceholder')),
          field('baseUrl', t('fieldBaseUrl'), 'https://ones.example.com', t('helpBaseUrl')),
          field('webUrl', t('fieldWebUrl'), 'https://ones.cn', t('helpWebUrl')),
          field('proxy', t('fieldProxy'), 'http://127.0.0.1:18888', t('helpProxy')),
          h(
            'div',
            { className: 'dso-row-field' },
            h('span', { className: 'dso-row-label' }, t('fieldAuth')),
            h(
              'div',
              { className: 'dso-auth-choice' },
              h('button', { type: 'button', className: 'dso-chip', 'data-on': siteAuth === 'apiKey' ? '1' : '0', onClick: () => setSiteForm((prev) => ({ ...prev, auth: 'apiKey' })) }, t('authApiKey')),
              h('button', { type: 'button', className: 'dso-chip', 'data-on': siteAuth === 'mcp' ? '1' : '0', onClick: () => setSiteForm((prev) => ({ ...prev, auth: 'mcp' })) }, t('authMcp')),
            ),
          ),
        ),
        siteError ? h('div', { className: 'dso-error' }, siteError) : null,
        siteNotice ? h('div', { className: 'dso-meta' }, siteNotice) : null,
        h(
          'div',
          { className: 'dso-keyrow' },
          h('button', { type: 'submit', className: 'dso-primary', disabled: savingSite, onClick: saveSite }, savingSite ? t('configSaving') : t('configSave')),
          creatingSite ? h('button', { type: 'button', className: 'dso-btn', onClick: () => setCreatingSite(false) }, t('cancel')) : null,
          !creatingSite && site && site.id !== 'default' && sites.length > 1
            ? h('button', { type: 'button', className: 'dso-btn dso-danger', onClick: removeSite }, confirmRemoveSite === site.id ? t('removeConfirm') : t('removeSite'))
            : null,
        ),
      )

      const authSection =
        !site || creatingSite
          ? null
          : h(
              'div',
              { className: 'dso-card' },
              h('div', { className: 'dso-card-title' }, t('stepAuth')),
              h('div', { className: 'dso-settings-note' }, siteAuth === 'mcp' ? t('mcpHint') : t('apiKeyHint')),
              siteAuth === 'mcp'
                ? h(
                    react.Fragment,
                    null,
                    site.configured ? h('div', { className: 'dso-status-line' }, h('span', { className: 'dso-status-dot' }), `${t('authorized')} · ${site.masked ?? ''}`) : h('div', { className: 'dso-status-line' }, h('span', { className: 'dso-status-dot', 'data-off': '1' }), t('notAuthorized')),
                    mcpError ? h('div', { className: 'dso-error' }, mcpError) : null,
                    mcpNotice ? h('div', { className: 'dso-meta' }, mcpNotice) : null,
                    h(
                      'div',
                      { className: 'dso-keyrow' },
                      h('button', { type: 'button', className: 'dso-primary', disabled: mcpBusy, onClick: startMcp }, mcpBusy ? t('mcpStarting') : site.configured ? t('mcpReauth') : t('mcpAuth')),
                      site.configured ? h('button', { type: 'button', className: 'dso-btn', onClick: logoutMcp }, t('mcpLogout')) : null,
                    ),
                  )
                : h(
                    react.Fragment,
                    null,
                    site.configured ? h('div', { className: 'dso-status-line' }, h('span', { className: 'dso-status-dot' }), `${t('authorized')} · ${site.masked ?? ''}`) : h('div', { className: 'dso-status-line' }, h('span', { className: 'dso-status-dot', 'data-off': '1' }), t('notAuthorized')),
                    h('label', { className: 'dso-row-field' }, h('span', { className: 'dso-row-label' }, t('apiKeyLabel')),
                      h('input', {
                        className: 'dso-input',
                        type: 'password',
                        placeholder: t('keyPlaceholder'),
                        value: keyValue,
                        onChange: (event) => setKeyValue(event.target.value),
                        onKeyDown: (event) => { if (event.key === 'Enter') saveKey() },
                      }),
                    ),
                    keyError ? h('div', { className: 'dso-error' }, keyError) : null,
                    keyNotice ? h('div', { className: 'dso-meta' }, keyNotice) : null,
                    h(
                      'div',
                      { className: 'dso-keyrow' },
                      h('button', { type: 'button', className: 'dso-primary', disabled: keyBusy || !keyValue.trim(), onClick: saveKey }, keyBusy ? t('keySaving') : t('keySave')),
                      site.configured ? h('button', { type: 'button', className: 'dso-btn', onClick: clearKey }, t('clear')) : null,
                    ),
                  ),
            )

      const trackedSection =
        !site || creatingSite
          ? null
          : h(
              'div',
              { className: 'dso-card' + (canPick ? '' : ' is-locked') },
              h('div', { className: 'dso-card-title' }, `${t('trackedProjects')}${projects.length ? `（${projects.length}）` : ''}`),
              canPick
                ? null
                : h('div', { className: 'dso-settings-note' }, siteAuth === 'mcp' ? t('mcpNeedAuthFirst') : t('apiKeyNeedFirst')),
              h(
                'div',
                { className: 'dso-keyrow' },
                h(
                  'button',
                  { type: 'button', className: 'dso-primary', disabled: !canPick, onClick: openPicker },
                  pickerOpen ? t('collapse') : `+ ${t('pickProjects')}`,
                ),
              ),
              projects.length
                ? h(
                    'div',
                    { className: 'dso-tracked' },
                    projects.map((project) =>
                      h(
                        'div',
                        { key: project.ref, className: 'dso-tracked-row' },
                        h('span', { className: 'dso-tracked-name', title: project.projectId }, project.name || project.projectKey || project.projectId),
                        h('span', { className: 'dso-tracked-meta' }, project.projectId),
                      ),
                    ),
                  )
                : h('div', { className: 'dso-settings-note' }, t('noTrackedProjects')),
              pickerOpen
                ? h(
                    'div',
                    { className: 'dso-picker' },
                    siteAuth === 'apiKey'
                      ? h(
                          'div',
                          { className: 'dso-picker-team' },
                          h('input', {
                            className: 'dso-input',
                            type: 'text',
                            placeholder: t('teamIdPlaceholder'),
                            value: pickTeam,
                            onChange: (event) => setPickTeam(event.target.value),
                          }),
                          h('button', { type: 'button', className: 'dso-btn', onClick: loadProjects }, t('loadProjects')),
                        )
                      : null,
                    available.loading
                      ? h('div', { className: 'dso-picker-note' }, t('loading'))
                      : available.error
                        ? h('div', { className: 'dso-error' }, available.error)
                        : available.projects.length === 0
                          ? h('div', { className: 'dso-picker-note' }, t('noSiteProjects'))
                          : h(
                              'div',
                              { className: 'dso-picker-list' },
                              available.projects.map((project) =>
                                h(
                                  'label',
                                  { key: project.projectId, className: 'dso-ms-item' },
                                  h('input', { type: 'checkbox', checked: trackedIds.includes(project.projectId), onChange: () => toggleTracked(project.projectId) }),
                                  h('span', { className: 'dso-ms-name' }, project.name),
                                  h('span', { className: 'dso-ms-count' }, project.projectId),
                                ),
                              ),
                            ),
                    trackError ? h('div', { className: 'dso-error' }, trackError) : null,
                    available.error
                      ? h('div', { className: 'dso-keyrow' }, h('button', { type: 'button', className: 'dso-btn', onClick: loadProjects }, t('retry')))
                      : h(
                          'div',
                          { className: 'dso-keyrow' },
                          h('button', { type: 'button', className: 'dso-primary', disabled: trackBusy || available.loading, onClick: saveTracked }, trackBusy ? t('configSaving') : t('saveTracked')),
                        ),
                  )
                : null,
            )

      return h(
        'div',
        { className: 'dso-root dso-settings' },
        h('style', null, CSS),
        head,
        h(
          'div',
          { className: 'dso-settings-body' },
          h(
            'aside',
            { className: 'dso-settings-nav' },
            h('div', { className: 'dso-nav-title' }, t('siteList')),
            sites.map((entry) =>
              h(
                'button',
                {
                  key: entry.id,
                  type: 'button',
                  className: 'dso-site-item' + (!creatingSite && entry.id === site?.id ? ' is-on' : ''),
                  onClick: () => {
                    setCreatingSite(false)
                    setSiteId(entry.id)
                  },
                },
                h('span', { className: 'dso-site-dot', 'data-off': entry.configured ? '0' : '1' }),
                h('span', { className: 'dso-site-name', title: entry.baseUrl }, entry.name || entry.baseUrl || t('unnamed')),
                h('span', { className: 'dso-site-auth' }, entry.auth === 'mcp' ? 'MCP' : 'Key'),
              ),
            ),
            creatingSite
              ? h('div', { className: 'dso-site-item is-on' }, h('span', { className: 'dso-site-dot', 'data-off': '1' }), h('span', { className: 'dso-site-name' }, t('newSite')), h('span', { className: 'dso-site-auth' }, t('draft')))
              : null,
          ),
          h('section', { className: 'dso-settings-pane' }, siteSection, authSection, trackedSection),
        ),
      )
    }

    function formForSite(site) {
      return {
        name: typeof site?.name === 'string' ? site.name : '',
        baseUrl: typeof site?.baseUrl === 'string' ? site.baseUrl : '',
        webUrl: typeof site?.webUrl === 'string' ? site.webUrl : '',
        proxy: typeof site?.proxy === 'string' ? site.proxy : '',
        teamId: typeof site?.teamId === 'string' ? site.teamId : '',
        auth: site?.auth === 'mcp' ? 'mcp' : 'apiKey',
      }
    }

    function formForSite(site) {
      return {
        name: typeof site?.name === 'string' ? site.name : '',
        baseUrl: typeof site?.baseUrl === 'string' ? site.baseUrl : '',
        webUrl: typeof site?.webUrl === 'string' ? site.webUrl : '',
        proxy: typeof site?.proxy === 'string' ? site.proxy : '',
        teamId: typeof site?.teamId === 'string' ? site.teamId : '',
        auth: site?.auth === 'mcp' ? 'mcp' : 'apiKey',
      }
    }

    function assessment(issue) {
      return { size: issue.sizeId ?? '', plannedDelivery: issue.plannedDelivery ?? '', cloudPlan: issue.cloudPlanIds ?? [] }
    }

    function changedFields(issue, assessDraft) {
      const fields = {}
      if (!issue || !assessDraft) return fields
      if (assessDraft.size !== (issue.sizeId ?? '')) fields.size = assessDraft.size
      if (assessDraft.plannedDelivery !== (issue.plannedDelivery ?? '')) fields.plannedDelivery = assessDraft.plannedDelivery
      if (JSON.stringify([...assessDraft.cloudPlan].sort()) !== JSON.stringify([...(issue.cloudPlanIds ?? [])].sort())) {
        fields.cloudPlan = assessDraft.cloudPlan
      }
      return fields
    }

    function Details({ id, connectionId, cacheScope, meta, metaWarning, onClose, onChanged }) {
      const cacheKey = detailKey(connectionId, id, cacheScope)
      const [state, setState] = useState({ loading: true, error: '', issue: null, comments: [], workflows: [] })
      const [confirming, setConfirming] = useState(null)
      const [busy, setBusy] = useState(false)
      const [notice, setNotice] = useState('')
      const [required, setRequired] = useState(null)
      const [zoom, setZoom] = useState('')
      const [draft, setDraft] = useState('')
      const [replyTo, setReplyTarget] = useState(null)
      const [sending, setSending] = useState(false)
      const [commentError, setCommentError] = useState('')
      const [assessDraft, setAssessDraft] = useState(null)
      const [savingFields, setSavingFields] = useState(false)
      const [fieldNotice, setFieldNotice] = useState('')
      const [fieldError, setFieldError] = useState('')
      const [unknownFields, setUnknownFields] = useState([])
      const [movePending, setMovePending] = useState(null)

      const read = useRef(null)
      const writing = useRef(false)
      const drawer = useRef(null)
      const fields = changedFields(state.issue, assessDraft)
      // An omitted value must not count as confirmation of a cleared date.
      for (const key of unknownFields) fields[key] = assessDraft[key]
      const dirty = Object.keys(fields).length > 0
      const pending = busy || sending || savingFields
      const locked = pending || state.loading || !state.issue?.identityVerified || !cacheScope || Boolean(state.error || movePending)
      const beginWrite = () => {
        if (writing.current || read.current || locked) return false
        writing.current = true
        setConfirming(null)
        return true
      }
      const close = () => {
        if (writing.current) return
        if ((dirty || draft.trim()) && !window.confirm(t('discard'))) return
        onClose()
      }

      const load = useCallback(async ({ edits, move } = {}) => {
        read.current?.abort()
        const controller = new AbortController()
        read.current = controller
        const { signal } = controller
        setConfirming(null)
        setState((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const data = await call('detail', { id, connectionId, cacheScope }, { signal })
          if (signal.aborted) return
          if (data?.issue?.id !== id || data.issue.connectionId !== connectionId || data.issue.cacheScope !== cacheScope) {
            throw new Error(t('unavailable'))
          }
          const payload = { issue: data.issue, comments: data.comments ?? [], workflows: data.workflows ?? [], unavailable: data.unavailable ?? [] }
          if (cacheScope) writeDetailCache(cacheKey, payload)
          const next = { ...assessment(data.issue), ...edits }
          if (edits) {
            const unknown = Object.keys(edits).filter(key => !data.issue.identityVerified || !data.issue.assessKnown?.[key])
            const confirmed = !unknown.length && !Object.keys(changedFields(data.issue, next)).length
            setUnknownFields(unknown)
            setFieldError(confirmed ? '' : t('fieldsUnverified'))
            setFieldNotice(confirmed ? t('fieldsSaved') : '')
          }
          if (move?.endId && data.issue.identityVerified && move.endId === data.issue.statusId) {
            setMovePending(null)
            setNotice(t('updated'))
          }
          setAssessDraft(next)
          setState({ loading: false, error: '', ...payload })
        } catch (failure) {
          if (signal.aborted) return
          if (edits) setFieldError(t('fieldsUnverified'))
          setState((prev) => ({ ...prev, loading: false, error: String(failure?.message ?? failure) }))
        } finally {
          if (read.current === controller) read.current = null
        }
      }, [id, connectionId, cacheKey, cacheScope])

      const reload = () => {
        if (!writing.current) return load({ edits: dirty ? fields : null, move: movePending })
      }

      useEffect(() => {
        const previous = document.activeElement
        drawer.current?.focus()
        const cached = cacheScope && readDetailCache(cacheKey)
        if (cached?.issue?.id === id && cached.issue.cacheScope === cacheScope && cached.issue.connectionId === connectionId) {
          setState({ loading: true, error: '', issue: cached.issue, comments: cached.comments ?? [], workflows: cached.workflows ?? [], unavailable: cached.unavailable ?? [] })
          setAssessDraft(assessment(cached.issue))
        }
        load()
        return () => {
          read.current?.abort()
          previous?.focus?.()
        }
      }, [load, id, connectionId, cacheKey, cacheScope])

      const runTransition = async (workflow) => {
        if (dirty || !beginWrite()) return
        setBusy(true)
        setNotice('')
        setRequired(null)
        try {
          const result = await call('transition', { id, connectionId, cacheScope, workflowId: workflow.id })
          if (result?.ok === true) {
            setMovePending(workflow)
            setConfirming(null)
            dropDetailCache(cacheKey)
            clearListCache(connectionId)
            await load({ move: workflow })
            onChanged?.()
          } else {
            setRequired({ message: result?.error || t('unavailable'), fields: result?.requiredFields })
            setConfirming(null)
          }
        } catch (failure) {
          setRequired({ message: String(failure?.message ?? failure), fields: null })
        } finally {
          writing.current = false
          setBusy(false)
        }
      }

      const sendComment = async () => {
        const text = draft.trim()
        if (!text) {
          setCommentError(t('commentEmpty'))
          return
        }
        if (dirty || !beginWrite()) return
        setSending(true)
        setCommentError('')
        setNotice('')
        try {
          const payload = { id, connectionId, cacheScope, text }
          if (replyTo) payload.repliedMessageID = replyTo['id']
          const result = await call('comment', payload)
          if (result?.ok !== true) throw new Error(result?.error || t('unavailable'))
          setDraft('')
          setReplyTarget(null)
          setNotice(t('commentSent'))
          dropDetailCache(cacheKey)
          await load()
        } catch (failure) {
          setCommentError(t('commentFailed') + ': ' + String(failure && failure.message || failure))
        } finally {
          writing.current = false
          setSending(false)
        }
      }

      const saveAssess = async () => {
        if (!dirty || !beginWrite()) return
        setSavingFields(true)
        setFieldNotice('')
        setFieldError('')
        try {
          const result = await call('fields', { id, connectionId, cacheScope, fields })
          if (result?.ok !== true) throw new Error(result?.error || t('unavailable'))
          dropDetailCache(cacheKey)
          clearListCache(connectionId)
          await load({ edits: fields })
          onChanged?.()
        } catch (failure) {
          setFieldError(t('fieldsFailed') + ': ' + String(failure?.message ?? failure))
        } finally {
          writing.current = false
          setSavingFields(false)
        }
      }

      const retrySection = h('button', { type: 'button', className: 'dso-btn',
        disabled: pending || state.loading || (dirty && fieldError !== t('fieldsUnverified')), onClick: reload }, t('retryLoad'))
      const issue = state.issue
      const customFields = meta?.customFields ?? {}
      const assessReady =
        (issue?.assessPresent || dirty) &&
        (customFields.size || customFields.plannedDelivery || customFields.cloudPlan)

      return h(
        react.Fragment,
        null,
        h('div', { className: 'dso-backdrop', onClick: close }),
        h(
          'aside',
          { className: 'dso-drawer', ref: drawer, tabIndex: -1, role: 'dialog', 'aria-modal': true,
            'aria-label': issue?.title || t('loading'), 'aria-busy': pending || state.loading,
            onKeyDown: (event) => {
              if (event.nativeEvent?.isComposing) return
              if (event.key === 'Escape') {
                event.stopPropagation()
                if (zoom) setZoom('')
                else if (confirming) setConfirming(null)
                else close()
              }
              if (event.key === 'Tab') {
                const controls = drawer.current.querySelectorAll('a[href],button:enabled,textarea:enabled,input:enabled,select:enabled')
                const first = controls[0], last = controls[controls.length - 1]
                if (!first || event.target === drawer.current || event.target === (event.shiftKey ? first : last)) {
                  event.preventDefault()
                  ;(event.shiftKey ? last : first)?.focus()
                }
              }
            },
          },
          h(
            'div',
            { className: 'dso-dhead' },
            h(
              'div',
              { className: 'dso-rowbtns', style: { alignItems: 'center' } },
              h('span', { className: 'dso-key' }, issue?.key ?? ''),
              issue?.typeName ? h('span', { className: 'dso-meta' }, issue.typeName) : null,
              h('span', { className: 'dso-grow' }),
              h('button', { type: 'button', className: 'dso-btn', disabled: pending, onClick: close }, t('close')),
            ),
            h('div', { className: 'dso-dtitle' }, issue?.title ?? (state.loading ? t('loading') : '')),
            h(
              'div',
              { className: 'dso-rowbtns', style: { alignItems: 'center' } },
              h(Pill, { name: issue?.statusName }),
              issue?.ownerName ? h('span', { className: 'dso-meta' }, `${t('owner')}: ${issue.ownerName}`) : null,
              (issue?.releaseNames ?? []).length
                ? h('span', { className: 'dso-meta' }, `${t('colRelease')}: ${issue.releaseNames.join(' / ')}`)
                : null,
              (issue?.moduleNames ?? []).length
                ? h('span', { className: 'dso-meta' }, `${t('module')}: ${issue.moduleNames.join(' / ')}`)
                : null,
            ),
          ),
          h(
            'div',
            { className: 'dso-dbody' },
            metaWarning,
            state.loading ? h('div', { role: 'status', className: 'dso-meta' }, t('refreshing')) : null,
            state.error ? h('div', { className: 'dso-error', role: 'alert' }, state.error + ' ' + t('stale') + ' ', retrySection) : null,
            issue && (!issue.identityVerified || !cacheScope) && !state.loading && !state.error
              ? h('div', { className: 'dso-error', role: 'alert' }, t('unverifiedIssue'), ' ', retrySection) : null,
            movePending && !busy ? h('div', { role: 'status', className: 'dso-meta' }, t('movePending'), ' ', retrySection) : null,
            dirty ? h('div', { role: 'status', className: 'dso-meta' }, t('unsaved')) : null,
            fieldError ? h('div', { role: 'alert', className: 'dso-assess-note', 'data-error': '1' }, fieldError) : null,
            issue ? h(react.Fragment, null,

            h(
              'div',
              { className: 'dso-block' },
              h('div', { className: 'dso-label' }, t('workflow')),
              state.workflows.length === 0
                ? state.unavailable?.includes('workflows')
                  ? h('div', { role: 'alert', className: 'dso-error' }, t('unavailable'), ' ', retrySection)
                  : h('div', { className: 'dso-meta' }, t('noWorkflow'))
                : h(
                    'div',
                    { className: 'dso-actions' },
                    state.workflows.map((workflow) => {
                      const terminal = isTerminal(meta, workflow.endName)
                      return h(
                        'button',
                        {
                          key: workflow.id,
                          type: 'button',
                          className: 'dso-wf',
                          'data-terminal': terminal ? '1' : '0',
                          disabled: locked || dirty,
                          onClick: () => setConfirming(workflow),
                        },
                        `→ ${workflow.endName || workflow.name}`,
                      )
                    }),
                  ),
              confirming
                ? h(
                    'div',
                    { className: 'dso-confirm' },
                    h('p', null, `${isTerminal(meta, confirming.endName) ? t('confirmTitle') : t('confirmMove')} ${issue.key || id} · ${issue.statusName} → ${confirming.endName || confirming.name}`),
                    h(
                      'div',
                      { className: 'dso-rowbtns' },
                      h('button', { type: 'button', className: 'dso-primary', disabled: locked || dirty, onClick: () => runTransition(confirming) }, t('confirmYes')),
                      h('button', { type: 'button', className: 'dso-btn', onClick: () => setConfirming(null) }, t('confirmNo')),
                    ),
                  )
                : null,
              required
                ? h(
                    'div',
                    { className: 'dso-error', role: 'alert', style: { marginTop: '8px' } },
                    required.fields?.length ? t('needsFields') + ' ' + JSON.stringify(required.fields) : required.message,
                  )
                : null,
              notice ? h('div', { role: 'status', className: 'dso-meta', style: { marginTop: '8px' } }, notice) : null,
            ),

            h(
              'div',
              { className: 'dso-block' },
              h('div', { className: 'dso-actions' },
                issue?.url ? h('a', { className: 'dso-btn', href: issue.url, target: '_blank', rel: 'noreferrer' }, t('open')) : null,
                h(
                  'button',
                  {
                    type: 'button',
                    className: 'dso-btn',
                    onClick: async () => {
                      if (await copyText(buildRef(issue))) setNotice(t('copied'))
                      else setNotice(t('copyFailed'))
                    },
                  },
                  t('copy'),
                ),
              ),
            ),

            assessReady && assessDraft
              ? h(
                  'div',
                  { className: 'dso-block' },
                  h('div', { className: 'dso-label' }, t('assessTitle')),
                  h(
                    'div',
                    { className: 'dso-assess-grid' },
                    customFields.size
                      ? [
                          h('span', { key: 'size-label', className: 'dso-assess-label' }, customFields.size.name || t('colSize')),
                          h(
                            'select',
                            {
                              key: 'size-control', 'aria-label': t('colSize'),
                              className: 'dso-select',
                              value: assessDraft.size,
                              disabled: locked,
                              onChange: (event) =>
                                setAssessDraft((prev) => ({ ...prev, size: event.target.value })),
                            },
                            assessDraft.size ? null : h('option', { value: '' }, t('pleaseSelect')),
                            (customFields.size.options ?? []).map((option) =>
                              h('option', { key: option.id, value: option.id }, option.name),
                            ),
                          ),
                        ]
                      : null,
                    customFields.plannedDelivery
                      ? [
                          h(
                            'span',
                            { key: 'delivery-label', className: 'dso-assess-label' },
                            customFields.plannedDelivery.name || t('colPlannedDelivery'),
                          ),
                          h(
                            'div',
                            { key: 'delivery-control', className: 'dso-assess-field' },
                            h('input', {
                              type: 'date',
                              className: 'dso-date',
                              value: assessDraft.plannedDelivery, 'aria-label': t('colPlannedDelivery'),
                              disabled: locked,
                              onChange: (event) =>
                                setAssessDraft((prev) => ({ ...prev, plannedDelivery: event.target.value })),
                            }),
                            assessDraft.plannedDelivery
                              ? h(
                                  'button',
                                  {
                                    type: 'button',
                                    className: 'dso-btn',
                                    disabled: locked,
                                    onClick: () =>
                                      setAssessDraft((prev) => ({ ...prev, plannedDelivery: '' })),
                                  },
                                  t('clearDate'),
                                )
                              : null,
                          ),
                        ]
                      : null,
                    customFields.cloudPlan
                      ? [
                          h(
                            'span',
                            { key: 'cloud-label', className: 'dso-assess-label' },
                            customFields.cloudPlan.name || t('colCloudPlan'),
                          ),
                          h(
                            'div',
                            { key: 'cloud-control', className: 'dso-assess-field' },
                            h(MultiSelect, {
                              placeholder: t('cloudPlanPlaceholder'), disabled: locked,
                              clearLabel: t('clearSel'),
                              value: assessDraft.cloudPlan,
                              onChange: (value) =>
                                setAssessDraft((prev) => ({ ...prev, cloudPlan: value })),
                              groups: [
                                {
                                  label: '',
                                  options: (customFields.cloudPlan.options ?? []).map((option) => ({
                                    id: option.id,
                                    name: option.name,
                                  })),
                                },
                              ],
                            }),
                          ),
                        ]
                      : null,
                  ),
                  h(
                    'div',
                    { className: 'dso-actions', style: { marginTop: '10px' } },
                    h(
                      'button',
                      { type: 'button', className: 'dso-primary', disabled: locked || !dirty, onClick: saveAssess },
                      savingFields ? t('savingFields') : t('saveFields'),
                    ),
                    dirty ? h('button', { type: 'button', className: 'dso-btn', disabled: pending || state.loading, onClick: () => {
                      setAssessDraft(assessment(issue))
                      setUnknownFields([])
                      setFieldNotice('')
                      setFieldError('')
                    } }, t('undoFields')) : null,
                  ),
                  fieldNotice && !dirty ? h('div', { role: 'status', className: 'dso-assess-note' }, fieldNotice) : null,
                )
              : null,

            issue?.description || issue?.descriptionHtml
              ? h(
                  'div',
                  { className: 'dso-block' },
                  h('div', { className: 'dso-label' }, `${t('desc')}${issue?.hasImage ? ' · ' + t('imageHint') : ''}`),
                  issue?.descriptionHtml
                    ? h('div', {
                        className: 'dso-rich',
                        onClick: (event) => {
                          if (event.target?.tagName === 'IMG') setZoom(event.target.currentSrc || event.target.src || '')
                        },
                        dangerouslySetInnerHTML: { __html: issue.descriptionHtml },
                      })
                    : h('div', { className: 'dso-text' }, linkify(issue?.description ?? '')),
                )
              : null,

            h(
              'div',
              { className: 'dso-block' },
              h('div', { className: 'dso-label' }, state.unavailable?.includes('comments') ? t('comments') : `${t('comments')}（${state.comments.length}）`),
              state.comments.length === 0
                ? state.unavailable?.includes('comments')
                  ? h('div', { role: 'alert', className: 'dso-error' }, t('unavailable'), ' ', retrySection)
                  : h('div', { className: 'dso-meta' }, t('noComments'))
                : state.comments.map((comment, index) =>
                    h(
                      'div',
                      { key: comment.id ?? index, className: 'dso-comment' },
                      h(
                        'div',
                        { className: 'dso-comment-head' },
                        h('span', null, comment.author || '—'),
                        h('span', null, formatTime(comment.createdAt)),
                        h(
                          'button',
                          {
                            type: 'button',
                            className: 'dso-comment-reply', disabled: locked,
                            onClick: () => {
                              setReplyTarget({ id: comment.id, author: comment.author })
                              setCommentError('')
                            },
                          },
                          t('commentReply'),
                        ),
                      ),
                      comment.repliedMessageID
                        ? h('div', { className: 'dso-comment-replied' }, `↩ ${comment.repliedMessageID}`)
                        : null,
                      h('div', { className: 'dso-text' }, comment.text),
                    ),
                  ),
              h(
                'div',
                { className: 'dso-composer' },
                replyTo
                  ? h(
                      'div',
                      { className: 'dso-composer-actions' },
                      h('span', { className: 'dso-meta' }, `${t('commentReplyTo')} ${replyTo.author || replyTo.id}`),
                      h(
                        'button',
                        {
                          type: 'button',
                          className: 'dso-link',
                          disabled: locked, onClick: () => setReplyTarget(null),
                        },
                        t('commentCancelReply'),
                      ),
                    )
                  : null,
                h('textarea', {
                  className: 'dso-composer-box',
                  placeholder: t('commentPlaceholder'),
                  value: draft,
                  disabled: locked, 'aria-label': t('commentPlaceholder'),
                  onChange: (event) => setDraft(event.target.value),
                  onKeyDown: (event) => {
                    if (event.key === 'Enter' && !event.shiftKey && !event.repeat && !dirty && !event.nativeEvent?.isComposing) {
                      event.preventDefault()
                      sendComment()
                    }
                  },
                }),
                commentError ? h('div', { className: 'dso-composer-error', role: 'alert' }, commentError) : null,
                h(
                  'div',
                  { className: 'dso-composer-actions' },
                  h(
                    'button',
                    {
                      type: 'button',
                      className: 'dso-primary',
                      disabled: locked || dirty || !draft.trim(),
                      onClick: sendComment,
                    },
                    sending ? t('commentSending') : t('commentSend'),
                  ),
                ),
              ),
            ),
            ) : null,
          ),
        ),
        zoom
          ? h(
              'div',
              {
                className: 'dso-imgzoom',
                role: 'button',
                tabIndex: 0,
                'aria-label': t('closeImage'),
                onClick: () => setZoom(''),
                onKeyDown: (event) => {
                  if (event.key === 'Escape' || event.key === 'Enter') setZoom('')
                },
              },
              h('img', { src: zoom, alt: t('imageAlt') }),
            )
          : null,
      )
    }

    function MultiSelect({ placeholder, groups, value, onChange, clearLabel, disabled }) {
      const [query, setQuery] = useState('')
      const [open, setOpen] = useState(false)
      const [rect, setRect] = useState(null)
      const buttonRef = useRef(null)
      const resolved = groups ?? []
      const needle = query.trim().toLowerCase()
      const matches = !needle ? resolved : resolved.map((group) => ({ ...group, options: group.options.filter((option) =>
        [option.name, option.id].some((text) => String(text).toLowerCase().includes(needle)),
      ) })).filter((group) => group.options.length)
      const names = new Map()
      for (const group of resolved) for (const option of group.options ?? []) names.set(String(option.id), option.name)
      const chosen = value.map((id) => names.get(String(id)) ?? id)
      const label =
        chosen.length === 0
          ? placeholder
          : chosen.slice(0, 2).join('、') + (chosen.length > 2 ? ` +${chosen.length - 2}` : '')
      const toggleValue = (id) => {
        const key = String(id)
        onChange(value.includes(key) ? value.filter((entry) => entry !== key) : [...value, key])
      }
      return h(
        'div',
        { className: 'dso-ms', onKeyDown: (event) => {
          if (open && event.key === 'Escape') {
            event.stopPropagation()
            setOpen(false)
            buttonRef.current?.focus()
          }
        }, onBlur: (event) => {
          if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false)
        } },
        h(
          'button',
          {
            ref: buttonRef, disabled, 'aria-expanded': open, 'aria-label': chosen.length ? placeholder + ': ' + label : placeholder,
            type: 'button',
            className: 'dso-ms-btn' + (value.length ? ' dso-ms-on' : ''),
            title: chosen.length ? chosen.join('、') : placeholder,
            onClick: () => {
              if (open) {
                setOpen(false)
                return
              }
              setQuery('')
              const box = buttonRef.current?.getBoundingClientRect?.()
              if (!box) return
              const width = Math.min(Math.max(240, box.width), window.innerWidth - 16)
              const above = box.bottom + 326 > window.innerHeight && box.top > window.innerHeight - box.bottom
              setRect({
                width, left: Math.max(8, Math.min(box.left, window.innerWidth - width - 8)),
                ...(above ? { bottom: window.innerHeight - box.top + 6 } : { top: box.bottom + 6 }),
                maxHeight: Math.min(320, (above ? box.top : window.innerHeight - box.bottom) - 14),
              })
              setOpen(true)
            },
          },
          h('span', { className: 'dso-ms-label' }, label),
          h('span', { className: 'dso-ms-caret' }, '▾'),
        ),
        open && rect ? h('div', { className: 'dso-ms-backdrop', onClick: () => setOpen(false) }) : null,
        open && rect
          ? h(
              'div',
              {
                className: 'dso-ms-pop',
                style: rect,
              },
              h(
                'div',
                { className: 'dso-ms-actions' },
                h('input', { type: 'search', className: 'dso-search', autoFocus: true, value: query,
                  placeholder: t('findOption'), 'aria-label': t('findOption'), onChange: (event) => setQuery(event.target.value) }),
                h('button', { type: 'button', className: 'dso-link', onClick: () => onChange([]) }, clearLabel),
              ),
              h(
                'div',
                { className: 'dso-ms-list' },
                matches.length === 0 ? h('div', { className: 'dso-ms-group', role: 'status' }, t('empty')) : null,
                matches.map((group) => [
                  group.label ? h('div', { key: `group-${group.label}`, className: 'dso-ms-group' }, group.label) : null,
                  (group.options ?? []).map((option) =>
                    h(
                      'label',
                      { key: String(option.id), className: 'dso-ms-item' },
                      h('input', {
                        type: 'checkbox',
                        checked: value.includes(String(option.id)),
                        onChange: () => toggleValue(option.id),
                      }),
                      h('span', { className: 'dso-ms-name' }, option.name),
                      typeof option.count === 'number' ? h('span', { className: 'dso-ms-count' }, String(option.count)) : null,
                    ),
                  ),
                ]),
              ),
            )
          : null,
      )
    }

    function isReadyInfo(info) {
      return Boolean(
        info?.configured &&
          info?.connectionConfigured !== false &&
          info?.baseUrl &&
          info?.teamId &&
          info?.projectId,
      )
    }

    /** A stored connection is ready enough to list even before its key is set. */
    function connReady(conn) {
      return Boolean(conn?.connectionConfigured !== false && conn?.baseUrl && conn?.teamId && conn?.projectId)
    }

    function activeConnOf(info) {
      const connections = info?.connections ?? []
      return connections.find((conn) => conn.ref === info?.activeId) ?? connections[0] ?? null
    }

    /**
     * Older saved status objects (flat connection fields only, no `sites`) are upgraded
     * in memory so the settings page can always work from one shape.
     */
    function normalizeInfo(info) {
      if (!info || info.sites) return info
      const siteId = 'default'
      const project = {
        id: 'p-default',
        ref: siteId + ':p-default',
        siteId,
        siteName: info.name ?? '',
        name: info.name ?? '',
        label: info.name || info.projectKey || info.projectId || info.baseUrl || '',
        baseUrl: info.baseUrl ?? '',
        webUrl: info.webUrl ?? '',
        teamId: info.teamId ?? '',
        projectId: info.projectId ?? '',
        projectKey: info.projectKey ?? '',
        configured: Boolean(info.configured),
        masked: info.masked ?? null,
        connectionConfigured: info.connectionConfigured !== false,
        active: true,
        siteAuth: 'apiKey',
      }
      return {
        ...info,
        activeId: project.ref,
        activeSiteId: siteId,
        connections: [project],
        sites: [
          {
            id: siteId,
            name: info.name ?? '',
            baseUrl: info.baseUrl ?? '',
            webUrl: info.webUrl ?? '',
            proxy: info.proxy ?? '',
            auth: 'apiKey',
            configured: Boolean(info.configured),
            masked: info.masked ?? null,
            projects: [project],
          },
        ],
      }
    }

    function hasAssessItem(item) {
      return Boolean(item && (item.sizeName || item.plannedDelivery || (item.cloudPlanNames ?? []).length))
    }

    function AggRow({ item, onOpen, onMenu, menuTip, showAssess }) {
      return h(
        'div',
        {
          className: 'dso-row' + (showAssess ? ' dso-assess' : ''),
          title: menuTip, role: 'button', tabIndex: 0,
          onKeyDown: (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
              event.preventDefault()
              onOpen(item)
            }
          },
          onClick: () => onOpen(item),
          onContextMenu: (event) => {
            event.preventDefault()
            onMenu(item, event)
          },
        },
        h('span', { className: 'dso-key' }, item.key ?? ''),
        h(
          'span',
          { className: 'dso-title' },
          h('span', { className: 'dso-title-text' }, item.title),
          (item.moduleNames ?? []).map((name) => h('span', { key: name, className: 'dso-tag' }, name)),
        ),
        h('span', { className: 'dso-col-status' }, h(Pill, { name: item.statusName })),
        showAssess
          ? h('span', { className: 'dso-col dso-assess-cell', title: item.sizeName || '' }, item.sizeName || '—')
          : null,
        showAssess
          ? h('span', { className: 'dso-col dso-assess-cell', title: item.plannedDelivery || '' }, item.plannedDelivery || '—')
          : null,
        showAssess
          ? h(
              'span',
              { className: 'dso-col dso-assess-cell', title: (item.cloudPlanNames ?? []).join('、') },
              (item.cloudPlanNames ?? []).join(' / ') || '—',
            )
          : null,
        h(
          'span',
          { className: 'dso-col dso-col-release', title: (item.releaseNames ?? []).join('、') },
          (item.releaseNames ?? []).slice(0, 2).map((name) =>
            h('span', { key: name, className: 'dso-rel' }, name.replace(/^release-/, '')),
          ),
          (item.releaseNames ?? []).length > 2
            ? h('span', { className: 'dso-rel dso-rel-more' }, `+${item.releaseNames.length - 2}`)
            : null,
        ),
        h('span', { className: 'dso-col dso-col-owner' }, item.ownerName ?? ''),
        h('span', { className: 'dso-col dso-col-date' }, formatTime(item.createdAt)),
      )
    }

    function OnesPanel(props) {
      const [info, setInfo] = useState(() => normalizeInfo(props?.initialInfo ?? null))
      const [dictionary, setDictionary] = useState(null)
      const [switching, setSwitching] = useState(false)
      const switchLock = useRef(false)
      const [filters, setFilters] = useState(readFilters)
      const [data, setData] = useState({ items: [], owners: [], modules: [], warnings: [] })
      const [loading, setLoading] = useState(true)
      const [refreshing, setRefreshing] = useState(false)
      const [error, setError] = useState('')
      const [selected, setSelected] = useState(null)
      const [notice, setNotice] = useState('')
      const [showSettings, setShowSettings] = useState(false)
      const [tick, setTick] = useState(0)
      const [menu, setMenu] = useState(null)
      const [mode, setMode] = useState(readViewMode)
      const [aggregate, setAggregate] = useState({ groups: [], statuses: [], creators: [], loading: false, error: '' })
      const [aggFilters, setAggFilters] = useState(DEFAULT_AGG)
      // 首次自动转「全部范围」只在用户尚未主动点过范围 chip 时生效；之后保留主动组合。
      const aggExplicitRef = useRef(false)
      const aggRequestRef = useRef(0)
      const aggAbortRef = useRef(null)
      const listRequestRef = useRef(0)
      const listAbortRef = useRef(null)
      const [order, setOrder] = useState('')
      const isAggregate = mode === 'aggregate'
      const current = isAggregate ? aggFilters : filters
      const update = isAggregate ? setAggFilters : setFilters
      const rangeError = invalidRange(current.range)

      const connections = info?.connections ?? []
      const activeId = info?.activeId ?? connections[0]?.ref ?? 'default:p-default'
      const scopes = useMemo(() => Object.fromEntries((info?.connections ?? []).map(conn => [conn.ref, conn.cacheScope])), [info])
      const activeScope = scopes[activeId]
      const dictionaryId = selected?.connectionId ?? activeId
      const dictionaryScope = selected?.cacheScope ?? activeScope
      const currentDictionary = dictionary?.id === dictionaryId && dictionary.scope === dictionaryScope ? dictionary : null
      const meta = currentDictionary?.id === activeId ? currentDictionary.value : null
      const metaError = currentDictionary?.error

      useEffect(() => {
        if (!menu) return
        const onKey = (event) => {
          if (event.key === 'Escape') setMenu(null)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
      }, [menu])

      useEffect(() => {
        writeFilters(filters)
      }, [filters])

      useEffect(() => {
        writeViewMode(mode)
      }, [mode])

      const [statusTick, setStatusTick] = useState(0)
      useEffect(() => {
        const controller = new AbortController()
        const { signal } = controller
        call('status', {}, { signal }).then((result) => {
          if (!signal.aborted) {
            setInfo(normalizeInfo(result))
            setError('')
          }
        }).catch((failure) => {
          if (!signal.aborted) {
            setError(String(failure?.message ?? failure))
            setLoading(false)
          }
        })
        return () => controller.abort()
      }, [statusTick])

      const loadList = useCallback(async (current, connectionId, cacheScope) => {
        const requestId = ++listRequestRef.current
        listAbortRef.current?.abort()
        const controller = new AbortController()
        listAbortRef.current = controller
        // 先用上次的结果把界面填上，再后台核对；内容没变就不重绘，所以不会闪
        const signature = filterSignature(connectionId, current, cacheScope)
        const cached = cacheScope && readListCache(connectionId, signature)
        if (cached) {
          setData({
            items: cached.items,
            owners: cached.owners ?? [],
            modules: cached.modules ?? [],
            warnings: Array.isArray(cached.warnings) ? cached.warnings : [],
          })
          setLoading(false)
        } else {
          setLoading(true)
        }
        setRefreshing(true)
        setError('')
        try {
          const result = await call('list', {
            connectionId, cacheScope,
            types: current.types,
            statuses: current.statuses,
            owners: current.owners ?? [],
            modules: current.modules,
            mine: (current.owners ?? []).length ? '' : current.mine,
            keyword: current.keyword,
            includeClosed: current.includeClosed,
            ...toRequestRange(current.range),
          }, { signal: controller.signal })
          if (requestId !== listRequestRef.current || controller.signal.aborted) return
          const items = result.items ?? []
          const owners = result.owners ?? []
          const modules = result.modules ?? []
          const warnings = Array.isArray(result.warnings) ? result.warnings : []
          const nextSignature = itemsSignature(items)
          const facetsSignature = JSON.stringify([owners, modules])
          if (cacheScope) writeListCache(connectionId, signature, { at: Date.now(), items, owners, modules, warnings, signature: nextSignature, facets: facetsSignature })
          // Same items but new module/owner options (e.g. cached entry predates the modules field)
          // or new warnings must still update.
          if (
            !cached ||
            cached.signature !== nextSignature ||
            cached.facets !== facetsSignature ||
            JSON.stringify(cached.warnings ?? []) !== JSON.stringify(warnings)
          ) {
            setData({ items, owners, modules, warnings })
          }
        } catch (failure) {
          if (requestId !== listRequestRef.current || controller.signal.aborted) return
          setError(String(failure?.message ?? failure))
          if (!cached || [401, 403, 404, 409, 428].includes(failure?.status)) setData({ items: [], owners: [], modules: [], warnings: [] })
        } finally {
          if (requestId === listRequestRef.current) {
            listAbortRef.current = null
            setRefreshing(false)
            setLoading(false)
          }
        }
      }, [])

      const loadAggregate = useCallback(async (current, cacheScopes) => {
        const requestId = ++aggRequestRef.current
        aggAbortRef.current?.abort()
        const controller = new AbortController()
        aggAbortRef.current = controller
        setAggregate((prev) => ({ ...prev, loading: true, error: '' }))
        try {
          const result = await call(
            'aggregate',
            { cacheScopes, mine: current.mine, statuses: current.statuses, creators: current.creators,
              keyword: current.keyword, includeClosed: current.includeClosed, ...toRequestRange(current.range) },
            { signal: controller.signal },
          )
          if (requestId !== aggRequestRef.current || controller.signal.aborted) return
          const statuses = [...new Set(
            (Array.isArray(result?.statuses) ? result.statuses : [])
              .filter((name) => typeof name === 'string' && name.length > 0),
          )]
          const creatorMap = new Map()
          for (const creator of Array.isArray(result?.creators) ? result.creators : []) {
            if (!creator || (typeof creator.id !== 'string' && typeof creator.id !== 'number')) continue
            const id = String(creator.id)
            if (!id || creatorMap.has(id)) continue
            creatorMap.set(id, { id, name: String(creator.name ?? id) })
          }
          setAggregate({
            groups: Array.isArray(result?.groups) ? result.groups : [],
            statuses,
            creators: [...creatorMap.values()],
            loading: false,
            error: '',
          })
        } catch (failure) {
          if (requestId !== aggRequestRef.current || controller.signal.aborted) return
          setAggregate((prev) => ({ ...prev, groups: [], loading: false, error: String(failure?.message ?? failure) }))
        } finally {
          if (requestId === aggRequestRef.current) aggAbortRef.current = null
        }
      }, [])

      const ready = isReadyInfo(info)

      const [metaTick, setMetaTick] = useState(0)
      const needMeta = ready && !showSettings && (!isAggregate || Boolean(selected))
      useEffect(() => {
        if (!needMeta) return
        const controller = new AbortController()
        const { signal } = controller
        call('meta', { connectionId: dictionaryId, cacheScope: dictionaryScope }, { signal }).then((value) => {
          if (!signal.aborted) setDictionary({ id: dictionaryId, scope: dictionaryScope, value })
        }).catch((failure) => {
          if (!signal.aborted) setDictionary({ id: dictionaryId, scope: dictionaryScope, error: String(failure?.message ?? failure) })
        })
        return () => controller.abort()
      }, [needMeta, dictionaryId, dictionaryScope, metaTick])

      const retryMeta = () => setMetaTick((value) => value + 1)
      const metaWarning = metaError ? h('div', { className: 'dso-error', role: 'alert' },
        t('metaError') + ': ' + metaError + ' ', h('button', { type: 'button', className: 'dso-btn', onClick: retryMeta }, t('retryLoad'))) : null

      useEffect(() => {
        if (!ready || showSettings || switching || mode !== 'single' || invalidRange(filters.range)) return
        const timer = setTimeout(() => loadList(filters, activeId, activeScope), 220)
        return () => {
          clearTimeout(timer)
          listRequestRef.current += 1
          listAbortRef.current?.abort()
          listAbortRef.current = null
        }
      }, [ready, showSettings, switching, filters, tick, loadList, activeId, activeScope, mode])

      useEffect(() => {
        if (!ready || showSettings || mode !== 'aggregate' || invalidRange(aggFilters.range)) return
        const timer = setTimeout(() => loadAggregate(aggFilters, scopes), 220)
        return () => {
          clearTimeout(timer)
          aggRequestRef.current += 1
          aggAbortRef.current?.abort()
          aggAbortRef.current = null
        }
      }, [ready, showSettings, mode, aggFilters, tick, loadAggregate, scopes])

      const chooseAggMine = (mine) => {
        aggExplicitRef.current = true
        setAggFilters((prev) => (prev.mine === mine ? prev : { ...prev, mine }))
      }

      const chooseAggStatuses = (statuses) => {
        setAggFilters((prev) => ({
          ...prev,
          statuses,
          // 首次从默认「我负责的」选状态时转全部范围；主动选过范围后不再自动改。
          mine: !aggExplicitRef.current && prev.mine === 'assignee' && statuses.length > 0 ? 'all' : prev.mine,
        }))
      }

      const chooseAggCreators = (creators) => {
        setAggFilters((prev) => ({
          ...prev,
          creators,
          // 首次选具体创建人时转全部范围，避免和默认的「我负责的」叠加。
          mine: !aggExplicitRef.current && creators.length > 0 ? 'all' : prev.mine,
        }))
      }

      const statusGroups = useMemo(() => {
        const typeIds = filters.types.length ? filters.types : (meta?.types ?? []).map((item) => item.id)
        return typeIds
          .map((id) => ({
            id,
            name: typeLabel(meta, id),
            list: (meta?.statusesByType?.[id] ?? [])
              .map((status) => String(status?.name ?? ''))
              .filter(Boolean),
          }))
          .filter((group) => group.list.length)
      }, [meta, filters.types])

      const toggle = (key, value) =>
        setFilters((prev) => {
          const list = prev[key]
          return { ...prev, [key]: list.includes(value) ? list.filter((item) => item !== value) : [...list, value] }
        })

      const switchConnection = async (connectionId) => {
        if (connectionId === activeId || switchLock.current || selected) return
        switchLock.current = true
        setSwitching(true)
        setMenu(null)
        try {
          const next = normalizeInfo(await call('active', { connectionId }))
          setInfo(next)
          setDictionary(null)
          setFilters((prev) => ({
            ...prev,
            types: [],
            statuses: [],
            owners: [],
            modules: [],
          }))
          setData({ items: [], owners: [], modules: [], warnings: [] })
          setAggregate({ groups: [], statuses: [], creators: [], loading: false, error: '' })
          setTick((value) => value + 1)
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          switchLock.current = false
          setSwitching(false)
        }
      }

      if (info && (showSettings || !ready)) {
        return h(SettingsPage, {
          info,
          onSaved: async (next, changed = true) => {
            if (next) setInfo(normalizeInfo(next))
            if (!changed && JSON.stringify(next?.connections) === JSON.stringify(connections) && next?.activeId === activeId) return
            setData({ items: [], owners: [], modules: [], warnings: [] })
            setAggregate({ groups: [], statuses: [], creators: [], loading: false, error: '' })
            setMenu(null)
            if (next?.activeId !== activeId) setFilters((prev) => ({ ...prev, types: [], statuses: [], owners: [], modules: [] }))
            setDictionary(null)
            setSelected(null)
            clearListCache()
            writeStore(DETAIL_CACHE_KEY, {})
            setTick((value) => value + 1)
          },
          onClose: ready || showSettings ? () => setShowSettings(false) : null,
        })
      }

      const owners = data.owners ?? []
      const count = data.items.length
      const listShowAssess = data.items.some(hasAssessItem)
      const aggregateCount = (aggregate.groups ?? []).reduce((sum, group) => sum + (group.items?.length ?? 0), 0)

      const openDetails = (item, connectionId) => {
        if (switchLock.current || selected || !Object.hasOwn(scopes, connectionId)) return
        setSelected({ id: item.id, connectionId, cacheScope: scopes[connectionId] })
      }
      const openMenu = (item, event) => {
        if (switchLock.current || selected) return
        const x = Math.min(event.clientX, Math.max(8, window.innerWidth - 200))
        const y = Math.min(event.clientY, Math.max(8, window.innerHeight - 240))
        setMenu({ item, x, y })
      }

      return h(
        'div',
        { className: 'dso-root' },
        h('style', null, CSS),
        h(
          'div',
          { className: 'dso-head' },
          h('h2', null, t('title')),
          h(
            'span',
            { className: 'dso-count', role: 'status' },
            mode === 'aggregate'
              ? `${aggregateCount} ${t('items')}${aggregate.loading ? ` · ${t('refreshing')}` : ''}`
              : loading ? t('loading') : `${count} ${t('items')}${refreshing ? ` · ${t('refreshing')}` : ''}`,
          ),
          h('span', { className: 'dso-grow' }),
          h(
            'button',
            {
              type: 'button',
              className: 'dso-chip',
              'data-on': mode === 'aggregate' ? '1' : '0',
              disabled: switching || !!selected, onClick: () => setMode(mode === 'aggregate' ? 'single' : 'aggregate'),
              title: t('aggHint'),
            },
            mode === 'aggregate' ? t('modeSingle') : t('modeAggregate'),
          ),
          h('button', { type: 'button', className: 'dso-btn', onClick: () => {
            if (!info) setStatusTick((value) => value + 1)
            else { retryMeta(); setTick((value) => value + 1) }
          } }, t('refresh')),
          h(
            'button',
            {
              type: 'button',
              className: 'dso-btn',
              disabled: switching || !!selected, onClick: () => setShowSettings(true),
            },
            t('settings'),
          ),
        ),
        mode === 'single'
          ? h(
              'div',
              { className: 'dso-tabs', role: 'tablist', 'aria-label': t('tabs') },
              (info?.sites ?? []).flatMap((site) =>
                (site.projects ?? []).map((proj, index) =>
                  h(
                    'button',
                    {
                      key: proj.ref,
                      type: 'button',
                      role: 'tab', disabled: switching || !!selected,
                      className: 'dso-tab',
                      'data-on': proj.ref === activeId ? '1' : '0',
                      'aria-selected': proj.ref === activeId ? 'true' : 'false',
                      title: [proj.label, proj.baseUrl, proj.configured ? '' : t('needKey')].filter(Boolean).join(' · '),
                      onClick: () => switchConnection(proj.ref),
                    },
                    h('span', { className: 'dso-tab-dot', 'data-off': proj.configured ? '0' : '1' }),
                    proj.label || proj.name || proj.projectId,
                    index === 0 && (info?.sites?.length ?? 0) > 1 ? h('span', { className: 'dso-tab-site' }, proj.siteName || '') : null,
                  ),
                ),
              ),
            )
          : null,
        mode === 'aggregate'
          ? h(
              'div',
              { className: 'dso-filters' },
              [
                ['assignee', t('mine')],
                ['creator', t('aggCreated')],
                ['others', t('aggOthers')],
                ['all', t('aggAll')],
              ].map(([value, label]) =>
                h(
                  'button',
                  {
                    key: value,
                    type: 'button',
                    className: 'dso-chip',
                    'data-on': aggFilters.mine === value ? '1' : '0',
                    'aria-pressed': aggFilters.mine === value ? 'true' : 'false',
                    onClick: () => chooseAggMine(value),
                  },
                  label,
                ),
              ),
              h(MultiSelect, {
                placeholder: t('anyStatus'),
                clearLabel: t('clearSel'),
                value: aggFilters.statuses,
                onChange: chooseAggStatuses,
                groups: [
                  {
                    label: '',
                    options: aggregate.statuses.map((name) => ({ id: name, name })),
                  },
                ],
              }),
              h(MultiSelect, {
                placeholder: t('aggCreator'),
                clearLabel: t('clearSel'),
                value: aggFilters.creators,
                onChange: chooseAggCreators,
                groups: [
                  {
                    label: '',
                    options: aggregate.creators.map((creator) => ({ id: creator.id, name: creator.name })),
                  },
                ],
              }),
              h('span', { className: 'dso-meta' }, t('aggHint')),
            )
          : h(
              react.Fragment,
              null,
              h(
                'div',
                { className: 'dso-filters' },
                (meta?.types ?? []).map((type) =>
                  h(
                    Chip,
                    {
                      key: type.id,
                      on: filters.types.length === 0 || filters.types.includes(type.id),
                      onClick: () => toggle('types', type.id),
                    },
                    typeLabel(meta, type.id),
                  ),
                ),
              ),
              h(
                'div',
                { className: 'dso-filters' },
                h(MultiSelect, {
                  placeholder: t('anyStatus'),
                  clearLabel: t('clearSel'),
                  value: filters.statuses,
                  onChange: (value) => setFilters((prev) => ({ ...prev, statuses: value })),
                  groups: statusGroups.map((group) => ({
                    label: group.name,
                    options: group.list.map((name) => ({ id: name, name })),
                  })),
                }),
                h(MultiSelect, {
                  placeholder: t('anyOwner'),
                  clearLabel: t('clearSel'),
                  value: filters.owners,
                  onChange: (value) => setFilters((prev) => ({ ...prev, owners: value, mine: value.length ? '' : prev.mine })),
                  groups: [{ label: '', options: owners.map((owner) => ({ id: owner.id, name: owner.name, count: owner.count })) }],
                }),
                h(MultiSelect, {
                  placeholder: t('anyModule'),
                  clearLabel: t('clearSel'),
                  value: filters.modules,
                  onChange: (value) => setFilters((prev) => ({ ...prev, modules: value })),
                  groups: [
                    {
                      label: '',
                      options: (data.modules ?? []).map((module) => ({ id: module.id, name: module.name, count: module.count })),
                    },
                  ],
                }),
                h(
                  'select',
                  {
                    className: 'dso-select',
                    'aria-label': t('scopeAll'), value: filters.mine,
                    onChange: (event) => setFilters((prev) => ({ ...prev, mine: event.target.value, owners: event.target.value ? [] : prev.owners })),
                  },
                  h('option', { value: '' }, t('scopeAll')),
                  h('option', { value: 'assignee' }, t('mine')),
                  h('option', { value: 'creator' }, t('created')),
                ),
              ),
            ),
        h('div', { role: 'search', className: 'dso-filters', 'aria-label': t('search') },
          h('input', {
            type: 'search', className: 'dso-search', placeholder: t('search'), 'aria-label': t('search'),
            value: current.keyword, onChange: (event) => update({ ...current, keyword: event.target.value }),
          }),
          h(
            'select',
            {
              className: 'dso-select',
              'aria-label': t('timeAll'),
              value: current.range?.preset ?? 'all',
              onChange: (event) =>
                update((prev) => ({ ...prev, range: { ...prev.range, preset: event.target.value } })),
            },
            h('option', { value: 'all' }, t('timeAll')),
            h('option', { value: '3d' }, t('last3')),
            h('option', { value: '7d' }, t('last7')),
            h('option', { value: '30d' }, t('last30')),
            h('option', { value: 'month' }, t('thisMonth')),
            h('option', { value: 'custom' }, t('timeCustom')),
          ),
          current.range?.preset === 'custom'
            ? h(
                'span',
                { className: 'dso-daterange' },
                h('input', {
                  type: 'date',
                  className: 'dso-date',
                  'aria-label': t('dateFrom'),
                  value: current.range?.from ?? '',
                  onChange: (event) =>
                    update((prev) => ({ ...prev, range: { ...prev.range, from: event.target.value } })),
                }),
                h('span', { className: 'dso-meta' }, '→'),
                h('input', {
                  type: 'date',
                  className: 'dso-date',
                  'aria-label': t('dateTo'),
                  value: current.range?.to ?? '',
                  onChange: (event) =>
                    update((prev) => ({ ...prev, range: { ...prev.range, to: event.target.value } })),
                }),
              )
            : null,
          h(
            'label',
            { className: 'dso-check' },
            h('input', {
              type: 'checkbox',
              checked: current.includeClosed,
              onChange: (event) => update((prev) => ({ ...prev, includeClosed: event.target.checked })),
            }),
            t('includeClosed'),
          ),
          h('select', { className: 'dso-select', 'aria-label': t('sort'), value: order, onChange: (event) => setOrder(event.target.value) },
            ['', 'newest', 'oldest', 'due'].map((id) => h('option', { key: id, value: id }, t(id || 'originalOrder')))),
          h('button', { type: 'button', className: 'dso-btn', onClick: () => {
            if (isAggregate) aggExplicitRef.current = false
            update(isAggregate ? DEFAULT_AGG : DEFAULT_FILTERS)
            setOrder('')
          } }, t('resetFilters')),
        ),
        !selected && !isAggregate ? metaWarning : null,
        error && (!info || !isAggregate) ? h('div', { className: 'dso-error', role: 'alert' }, error) : null,
        rangeError ? h('div', { className: 'dso-error', role: 'alert' }, t('invalidRange')) :
        mode === 'aggregate'
          ? h(
              'div',
              { className: 'dso-agg' + (aggregate.loading ? ' dso-spin' : '') },
              aggregate.error ? h('div', { className: 'dso-error' }, aggregate.error) : null,
              aggregate.error || aggregate.groups.length
                ? null
                : h('div', { className: 'dso-empty' }, aggregate.loading ? t('loading') : t('empty')),
              aggregate.groups.map((group) => {
                const showAssess = (group.items ?? []).some(hasAssessItem)
                return h(
                  'div',
                  { key: group.id, className: 'dso-agg-group' },
                  h(
                    'div',
                    { className: 'dso-agg-head' },
                    h('span', { className: 'dso-agg-name' }, group.label || group.id),
                    h('span', { className: 'dso-agg-host' }, group.baseUrl),
                    h('span', { className: 'dso-grow' }),
                    h('span', { className: 'dso-agg-count' }, `${group.items?.length ?? 0} ${t('items')}`),
                  ),
                  group.warnings?.length
                    ? h('div', { className: 'dso-error' }, group.warnings.join(' · '))
                    : null,
                  group.error
                    ? h('div', { className: 'dso-agg-error' }, `${t('aggFailed')}${group.error}`)
                    : group.items.length === 0
                      ? h('div', { className: 'dso-agg-empty' }, t('aggEmpty'))
                      : h(
                          'div',
                          { className: 'dso-agg-body' },
                          h(
                            'div',
                            { className: 'dso-thead' + (showAssess ? ' dso-assess' : '') },
                            h('span', { className: 'dso-key' }, t('colKey')),
                            h('span', { className: 'dso-title' }, t('colTitle')),
                            h('span', { className: 'dso-col-status dso-col-head' }, t('colStatus')),
                            showAssess
                              ? h('span', { className: 'dso-col dso-assess-cell' }, t('colSize'))
                              : null,
                            showAssess
                              ? h('span', { className: 'dso-col dso-assess-cell' }, t('colPlannedDelivery'))
                              : null,
                            showAssess
                              ? h('span', { className: 'dso-col dso-assess-cell' }, t('colCloudPlan'))
                              : null,
                            h('span', { className: 'dso-col dso-col-release' }, t('colRelease')),
                            h('span', { className: 'dso-col dso-col-owner' }, t('colOwner')),
                            h('span', { className: 'dso-col dso-col-date' }, t('colCreated')),
                          ),
                          ordered(group.items, order).map((item) =>
                            h(AggRow, {
                              key: item.id,
                              item,
                              showAssess,
                              menuTip: t('rightTip'),
                              onOpen: (target) => openDetails(target, group.id),
                              onMenu: (row, event) => openMenu({ ...row, connectionId: group.id }, event),
                            }),
                          ),
                        ),
                )
              }),
            )
          : h(
              react.Fragment,
              null,
              data.warnings?.length ? h('div', { className: 'dso-error' }, data.warnings.join(' · ')) : null,
              data.query && data.items.length === 0 && !loading
                ? h('div', { className: 'dso-query' }, data.query)
                : null,
              h(
                'div',
                { className: 'dso-list' + (loading ? ' dso-spin' : '') },
                data.items.length
                  ? h(
                      'div',
                      { className: 'dso-thead' + (listShowAssess ? ' dso-assess' : '') },
                      h('span', { className: 'dso-key' }, t('colKey')),
                      h('span', { className: 'dso-title' }, t('colTitle')),
                      h('span', { className: 'dso-col-status dso-col-head' }, t('colStatus')),
                      listShowAssess
                        ? h('span', { className: 'dso-col dso-assess-cell' }, t('colSize'))
                        : null,
                      listShowAssess
                        ? h('span', { className: 'dso-col dso-assess-cell' }, t('colPlannedDelivery'))
                        : null,
                      listShowAssess
                        ? h('span', { className: 'dso-col dso-assess-cell' }, t('colCloudPlan'))
                        : null,
                      h('span', { className: 'dso-col dso-col-release' }, t('colRelease')),
                      h('span', { className: 'dso-col dso-col-owner' }, t('colOwner')),
                      h('span', { className: 'dso-col dso-col-date' }, t('colCreated')),
                    )
                  : null,
                data.items.length === 0 && !loading
                  ? h('div', { className: 'dso-empty' }, t('empty'))
                  : ordered(data.items, order).map((item) =>
                      h(AggRow, {
                        key: item.id,
                        item,
                        showAssess: listShowAssess,
                        menuTip: t('rightTip'),
                        onOpen: (target) => openDetails(target, activeId),
                        onMenu: openMenu,
                      }),
                    ),
              ),
            ),
        selected
          ? h(Details, {
              id: selected.id,
              connectionId: selected.connectionId,
              cacheScope: selected.cacheScope,
              key: detailKey(selected.connectionId, selected.id, selected.cacheScope),
              meta: currentDictionary?.value, metaWarning,
              onClose: () => setSelected(null),
              onChanged: () => setTick((value) => value + 1),
            })
          : null,
        menu
          ? h(
              react.Fragment,
              null,
              h('div', { className: 'dso-menu-backdrop', onClick: () => setMenu(null) }),
              h(
                'div',
                {
                  className: 'dso-menu',
                  role: 'menu',
                  style: { left: `${menu.x}px`, top: `${menu.y}px` },
                  onContextMenu: (event) => event.preventDefault(),
                },
                h('div', { className: 'dso-menu-title', title: menu.item.title }, menu.item.key ? `${menu.item.key} · ${menu.item.title}` : menu.item.title),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    className: 'dso-menu-item',
                    onClick: () => {
                      const id = menu.item.id
                      const connectionId = menu.item.connectionId ?? activeId
                      setMenu(null)
                      openDetails({ id }, connectionId)
                    },
                  },
                  t('menuView'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    className: 'dso-menu-item',
                    onClick: async () => {
                      setMenu(null)
                      if (await copyText(buildRef(menu.item))) setNotice(t('copied'))
                      else setNotice(t('copyFailed'))
                    },
                  },
                  t('menuCopyRef'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    className: 'dso-menu-item',
                    disabled: !menu.item.url,
                    onClick: async () => {
                      const url = menu.item.url
                      setMenu(null)
                      if (await copyText(url)) setNotice(t('copiedUrl'))
                      else setNotice(t('copyFailed'))
                    },
                  },
                  t('menuCopyUrl'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    className: 'dso-menu-item',
                    disabled: !menu.item.key,
                    onClick: async () => {
                      const key = menu.item.key
                      setMenu(null)
                      if (await copyText(String(key ?? ''))) setNotice(t('copiedKey'))
                      else setNotice(t('copyFailed'))
                    },
                  },
                  t('menuCopyKey'),
                ),
                h(
                  'button',
                  {
                    type: 'button',
                    role: 'menuitem',
                    className: 'dso-menu-item',
                    onClick: async () => {
                      const title = menu.item.title
                      setMenu(null)
                      if (await copyText(String(title ?? ''))) setNotice(t('copiedTitle'))
                      else setNotice(t('copyFailed'))
                    },
                  },
                  t('menuCopyTitle'),
                ),
                h('div', { className: 'dso-menu-sep' }),
                menu.item.url
                  ? h(
                      'a',
                      {
                        className: 'dso-menu-item',
                        role: 'menuitem',
                        href: menu.item.url,
                        target: '_blank',
                        rel: 'noreferrer',
                        onClick: () => setMenu(null),
                      },
                      t('menuOpenOnes'),
                    )
                  : null,
              ),
            )
          : null,
        notice ? h('div', { className: 'dso-toast' }, notice) : null,
      )
    }

    function OnesIcon() {
      return h(
        'svg',
        { width: 18, height: 18, viewBox: '0 0 24 24', fill: 'none', 'aria-hidden': 'true' },
        h('rect', { x: 3.2, y: 4.2, width: 17.6, height: 15.6, rx: 4.2, stroke: 'currentColor', strokeWidth: 1.7 }),
        h('path', { d: 'M7.6 9.4h5.2M7.6 12.4h8.8M7.6 15.4h6', stroke: 'currentColor', strokeWidth: 1.7, strokeLinecap: 'round' }),
        h('circle', { cx: 17.4, cy: 9.4, r: 1.5, fill: 'currentColor' }),
      )
    }

    // ── plugin ──────────────────────────────────────────────────────────────

    const inject = ['slots']

    const FILTERS_KEY = 'dsh-ones.filters.v1'
    const DEFAULT_FILTERS = {
      types: [],
      modules: [],
      statuses: [],
      owners: [],
      mine: '',
      keyword: '',
      includeClosed: false,
      range: { preset: 'all', from: '', to: '' },
    }

    const DEFAULT_AGG = { mine: 'assignee', statuses: [], creators: [], keyword: '', includeClosed: false, range: DEFAULT_FILTERS.range }

    function readFilters() {
      try {
        if (typeof window === 'undefined') return { ...DEFAULT_FILTERS }
        const raw = window.localStorage?.getItem(FILTERS_KEY)
        if (!raw) return { ...DEFAULT_FILTERS }
        const saved = JSON.parse(raw)
        const next = { ...DEFAULT_FILTERS }
        for (const key of Object.keys(DEFAULT_FILTERS)) {
          if (!(key in saved)) continue
          const fallback = DEFAULT_FILTERS[key]
          const value = saved[key]
          if (key === 'range') {
            const picked = ['all', '3d', '7d', '30d', 'month', 'custom']
            if (value && typeof value === 'object') {
              next.range = {
                preset: picked.includes(value.preset) ? value.preset : 'all',
                from: typeof value.from === 'string' ? value.from : '',
                to: typeof value.to === 'string' ? value.to : '',
              }
            }
          } else if (Array.isArray(fallback)) {
            if (Array.isArray(value)) next[key] = value.filter((entry) => typeof entry === 'string')
          } else if (typeof value === typeof fallback) {
            next[key] = value
          }
        }
        if (next.owners.length) next.mine = ''
        return next
      } catch {
        return { ...DEFAULT_FILTERS }
      }
    }

    const VIEW_MODE_KEY = 'dsh-ones.view-mode.v1'

    function readViewMode() {
      try {
        if (typeof window === 'undefined') return 'single'
        return window.localStorage?.getItem(VIEW_MODE_KEY) === 'aggregate' ? 'aggregate' : 'single'
      } catch {
        return 'single'
      }
    }

    function writeViewMode(mode) {
      try {
        if (typeof window === 'undefined') return
        window.localStorage?.setItem(VIEW_MODE_KEY, mode === 'aggregate' ? 'aggregate' : 'single')
      } catch {
        /* storage unavailable: in-memory state still applies */
      }
    }

    function writeFilters(filters) {
      try {
        if (typeof window === 'undefined') return
        window.localStorage?.setItem(FILTERS_KEY, JSON.stringify(filters))
      } catch {
        /* storage unavailable: in-memory state still applies for this page */
      }
    }

    // v2：0.12 修了「在 ONES 打开」的链接（task/<uuid> + 网页域名），旧缓存里的是坏地址，必须弃用
    const LIST_CACHE_KEY = 'dsh-ones.list-cache.v2'
    const DETAIL_CACHE_KEY = 'dsh-ones.detail-cache.v2'
    const LIST_CACHE_MAX = 6
    const LIST_CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000
    const DETAIL_CACHE_MAX = 20
    const DETAIL_CACHE_TTL_MS = 10 * 60 * 1000

    function filterSignature(connectionId, filters, cacheScope) {
      return JSON.stringify({
        cid: connectionId ?? '', cacheScope,
        t: filters.types,
        s: filters.statuses,
        o: filters.owners ?? [],
        m: filters.modules,
        mine: (filters.owners ?? []).length ? '' : filters.mine,
        k: filters.keyword,
        c: filters.includeClosed,
        r: toRequestRange(filters.range),
      })
    }

    function itemsSignature(items) {
      // Include assessment, release and module edits even if the title and status did not change.
      return JSON.stringify(items)
    }

    function readStore(key) {
      try {
        if (typeof window === 'undefined') return {}
        const raw = window.localStorage?.getItem(key)
        const value = raw && JSON.parse(raw)
        return value && typeof value === 'object' && !Array.isArray(value) ? value : {}
      } catch {
        return {}
      }
    }

    function writeStore(key, value) {
      try {
        if (typeof window === 'undefined') return
        window.localStorage?.setItem(key, JSON.stringify(value))
      } catch {
        /* 存不下就退化成每次直连，不影响功能 */
      }
    }

    function listCacheKey(connectionId, signature) {
      return `${connectionId ?? ''}:${signature}`
    }

    function readListCache(connectionId, signature) {
      const entry = readStore(LIST_CACHE_KEY)[listCacheKey(connectionId, signature)]
      if (!entry || !Array.isArray(entry.items)) return null
      if (Date.now() - Number(entry.at ?? 0) > LIST_CACHE_TTL_MS) return null
      return entry
    }

    function writeListCache(connectionId, signature, payload) {
      const all = readStore(LIST_CACHE_KEY)
      all[listCacheKey(connectionId, signature)] = payload
      const recent = Object.keys(all)
        .filter((key) => all[key]?.at)
        .sort((a, b) => Number(all[b].at) - Number(all[a].at))
        .slice(0, LIST_CACHE_MAX)
      const trimmed = {}
      for (const key of recent) trimmed[key] = all[key]
      writeStore(LIST_CACHE_KEY, trimmed)
    }

    function clearListCache(connectionId) {
      if (connectionId === undefined) {
        writeStore(LIST_CACHE_KEY, {})
        return
      }
      const all = readStore(LIST_CACHE_KEY)
      const prefix = `${connectionId ?? ''}:`
      for (const key of Object.keys(all)) if (key.startsWith(prefix)) delete all[key]
      writeStore(LIST_CACHE_KEY, all)
    }

    function detailKey(connectionId, id, cacheScope) {
      return JSON.stringify([connectionId, id, cacheScope])
    }

    function readDetailCache(id) {
      const entry = readStore(DETAIL_CACHE_KEY)[id]
      if (!entry || !entry.issue) return null
      if (Date.now() - Number(entry.at ?? 0) > DETAIL_CACHE_TTL_MS) return null
      return entry
    }

    function writeDetailCache(id, payload) {
      const all = readStore(DETAIL_CACHE_KEY)
      const now = Date.now()
      const recent = Object.entries(all).filter(([key, entry]) => key !== id && entry?.at >= now - DETAIL_CACHE_TTL_MS)
        .sort((a, b) => b[1].at - a[1].at).slice(0, DETAIL_CACHE_MAX - 1)
      writeStore(DETAIL_CACHE_KEY, { ...Object.fromEntries(recent), [id]: { at: now, ...payload } })
    }

    function dropDetailCache(id) {
      const all = readStore(DETAIL_CACHE_KEY)
      if (!(id in all)) return
      delete all[id]
      writeStore(DETAIL_CACHE_KEY, all)
    }

    // ── @ ONES work-item source ─────────────────────────────────────────────

    // The input-trigger routes a chip's codec by source *name*; keep this
    // constant stable across locales so saved drafts keep resolving.
    const ONES_MENTION_SOURCE = 'ONES 工作项'
    // Store the selection snapshot in the draft, not in a cross-project cache.
    function parseMention(ref) {
      const item = JSON.parse(ref)
      if (!item?.ref?.startsWith('dsh-ones:') || !/^https?:\/\//i.test(item.url)) throw new Error(t('mentionFailed'))
      return item
    }

    function createOnesMentionSource() {
      return {
        trigger: '@',
        name: ONES_MENTION_SOURCE,
        order: 40,
        async candidates(_session, { query, quoted, signal }) {
          query = query.trim()
          if (quoted || signal.aborted || /[/\\]|^[.~]|\.\w+$/.test(query) || query.length > 100) return []
          const section = t('mentionSection')
          const hint = (key) => [{ section, name: t(key), description: t(key + 'Hint') }]
          await new Promise((resolve) => setTimeout(resolve, 200))
          if (signal.aborted) return []
          try {
            const deadline = AbortSignal.any([signal, AbortSignal.timeout(8000)])
            const { items } = await call('reference/search', { query }, { signal: deadline })
            if (signal.aborted) return []
            if (!items.length) return hint(query ? 'mentionNoMatch' : 'mentionEmpty')
            return items.map((item) => ({
              name: [item.key, item.title].filter(Boolean).join(' ').slice(0, 120),
              description: [item.statusName, item.ownerName, item.projectName].filter(Boolean).join(' · ').slice(0, 160),
              icon: 'session', section, value: JSON.stringify(item),
            }))
          } catch {
            return signal.aborted ? [] : hint('mentionFailed')
          }
        },
        onPick({ candidate }) {
          if (!candidate.value) return undefined
          const ref = candidate.value
          return { insert: { source: ONES_MENTION_SOURCE, ref, label: candidate.name, clipboardText: parseMention(ref).url } }
        },
        codec: {
          clipboardText: (ref) => parseMention(ref).url,
          async serialize(ref, signal) {
            signal.throwIfAborted()
            return buildRef(parseMention(ref))
          },
        },
      }
    }

    function apply(ctx) {
      try {
        const locale = ctx.get?.('locale')
        const current = locale?.getLocale?.() ?? locale?.locale ?? navigator.language ?? ''
        if (String(current).toLowerCase().startsWith('en')) lang = 'en'
      } catch {
        /* locale is optional */
      }

      ctx.slots.inject('sidebar.panellist', () =>
        ctx.slots.register({ name: 'sidebar.panellist', id: 'dsh-ones', order: 31, label: () => t('sidebar') }, OnesIcon),
      )

      ctx.slots.inject('main', () => ctx.slots.register({ name: 'main', key: 'dsh-ones' }, OnesPanel))

      // The @ source is optional: profiles without input-trigger still get the panel.
      if (typeof ctx.inject === 'function') {
        ctx.inject(['inputTriggers'], (scope) => {
          const triggers = scope.inputTriggers ?? (typeof scope.get === 'function' ? scope.get('inputTriggers') : undefined)
          if (!triggers || typeof triggers.registerSource !== 'function') return
          const register = () => {
            try {
              return triggers.registerSource(createOnesMentionSource())
            } catch (error) {
              console.warn('dsh-ones: @ work-item source was not registered', error)
              return undefined
            }
          }
          if (typeof scope.effect === 'function') scope.effect(register, 'dsh-ones: @ work items')
          else if (typeof ctx.effect === 'function') ctx.effect(register, 'dsh-ones: @ work items')
          else register()
        })
      }
    }

    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
