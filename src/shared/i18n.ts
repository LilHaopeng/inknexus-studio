import type { AppLocale } from './types'

export const LOCALE_OPTIONS: Array<{ id: AppLocale; label: string; shortLabel: string }> = [
  { id: 'zh-CN', label: '简体中文', shortLabel: '简' },
  { id: 'zh-TW', label: '繁體中文', shortLabel: '繁' },
  { id: 'en-US', label: 'English', shortLabel: 'EN' }
]

const DICT = {
  'zh-CN': {
    'nav.projects': '项目',
    'nav.works': '我的作品',
    'nav.workspace': '工作区',
    'nav.settings': '设置',
    'nav.newSession': '新建创作会话',
    'nav.sessionsHeader': '创作对话历史',
    'nav.noSessions': '暂无历史会话',

    'titlebar.connected': '已连接',
    'titlebar.disconnected': '未连接引擎',
    'titlebar.themeLight': '极光浅色',
    'titlebar.themeDark': '星夜深色',
    'titlebar.language': '界面语言',

    'role.coordinator': '总管',
    'role.writer': '作者',
    'role.reviewer1': '审查1',
    'role.reviewer2': '审查2',
    'role.world-architect': '世界观工程师',
    'role.outline-architect': '大纲工程师',
    'role.monitor': '监察哨',

    'home.tab.crew': '创作组成员',
    'home.tab.editor': '工程编辑器',
    'home.send': '发送',
    'home.stop': '停止',
    'home.webSearch': '联网查资料',
    'home.placeholder.idle': '描述你的故事灵感、题材卖点、想创作的章节，或粘贴/拖入图片素材…（Enter 发送，Shift+Enter 换行）',
    'home.editor.emptyCreating.title': '正在创作中，请稍后再来查看吧！',
    'home.editor.emptyCreating.desc': '创作组成员正在协同构思与撰写，相关世界观、大纲或正文文件落盘后，即可在此实时查看、划词批注与精修。',
    'home.editor.emptyIdle.title': '尚未在右侧打开作品工程',
    'home.editor.emptyIdle.desc': '在左侧对话点击作品卡片的「打开作品工程」，或在上方下拉框选择已有作品，即可边聊边看、划词批注与精修。',

    'plan.stopStage.label': '阶段交付与验收断点',
    'plan.stopStage.world': '仅完成世界观后暂停验收',
    'plan.stopStage.outline': '完成世界观+大纲后暂停验收',
    'plan.stopStage.full': '全部完成直至正文与审查交付',
    'checkpoint.continue': '确认通过，继续下一阶段',
    'checkpoint.revise': '先讨论修改',
    'checkpoint.doneBadge': '已确认并继续推进',
    'checkpoint.reviseBadge': '已暂停 · 讨论修改中',

    'crew.roomTitle': '创作协作房间',
    'crew.roomToggleShow': '展开房间',
    'crew.roomToggleHide': '收起房间',
    'crew.boardTitle': '成员协作动态',
    'crew.emptyBoard': '总管派单、作者交稿与审查打回记录将在此实时播报。',
    'crew.state.working': '工作中',
    'crew.state.waiting': '待命休眠',
    'crew.state.error': '异常',
    'crew.state.stopped': '已停',

    'workspace.title': '工作区',
    'workspace.subtitle': '批量启动小说与剧本，跟踪各作品的进度和验收结果',
    'workspace.activeSection': '实时协作与状态追踪（{count}）',
    'workspace.emptyActive': '当前暂无活跃写作或审查中的小说；在创作大厅发起项目并启动写作后，实时进度将在此同步显示。',
    'workspace.backToChat': '回到对话',
    'workspace.openWorkbench': '查看工作台',
    'workspace.currentRole': '当前角色：{role}',
    'workspace.updatedAt': '更新于 {time}',

    'settings.title': '设置中心',
    'settings.tab.appearance': '外观与通用',
    'settings.tab.agents': '本地 Agent CLI',
    'settings.tab.apis': 'API 供应商',
    'settings.tab.skills': 'Skill 规范扩展库',
    'settings.tab.storage': '数据与作品管理',
    'settings.tab.updater': '检查更新',
    'settings.tab.licenses': '开源许可声明',
    'settings.appearance.heading': '外观、语言与关闭行为',
    'settings.locale.label': '界面语言（简体中文 / 繁體中文 / English）',
    'settings.skills.syncBuiltin': '同步本地内置最新 Skill',
    'settings.skills.syncing': '同步中...'
  },
  'zh-TW': {
    'nav.projects': '專案',
    'nav.works': '我的作品',
    'nav.workspace': '工作區',
    'nav.settings': '設定',
    'nav.newSession': '新增創作對話',
    'nav.sessionsHeader': '創作對話歷史',
    'nav.noSessions': '暫無歷史對話',

    'titlebar.connected': '已連線',
    'titlebar.disconnected': '未連線引擎',
    'titlebar.themeLight': '極光淺色',
    'titlebar.themeDark': '星夜深色',
    'titlebar.language': '介面語言',

    'role.coordinator': '總管',
    'role.writer': '作者',
    'role.reviewer1': '審查1',
    'role.reviewer2': '審查2',
    'role.world-architect': '世界觀工程師',
    'role.outline-architect': '大綱工程師',
    'role.monitor': '監察哨',

    'home.tab.crew': '創作組成員',
    'home.tab.editor': '工程編輯器',
    'home.send': '發送',
    'home.stop': '停止',
    'home.webSearch': '聯網查資料',
    'home.placeholder.idle': '描述你的故事靈感、題材賣點、想創作的章節，或貼上/拖入圖片素材…（Enter 發送，Shift+Enter 換行）',
    'home.editor.emptyCreating.title': '正在創作中，請稍後再來查看吧！',
    'home.editor.emptyCreating.desc': '創作組成員正在協同構思與撰寫，相關世界觀、大綱或正文檔案落盤後，即可在此即時查看、劃詞批註與精修。',
    'home.editor.emptyIdle.title': '尚未在右側開啟作品工程',
    'home.editor.emptyIdle.desc': '在左側對話點擊作品卡片的「開啟作品工程」，或在上方下拉選單選擇已有作品，即可邊聊邊看、劃詞批註與精修。',

    'plan.stopStage.label': '階段交付與驗收斷點',
    'plan.stopStage.world': '僅完成世界觀後暫停驗收',
    'plan.stopStage.outline': '完成世界觀+大綱後暫停驗收',
    'plan.stopStage.full': '全部完成直至正文與審查交付',
    'checkpoint.continue': '確認通過，繼續下一階段',
    'checkpoint.revise': '先討論修改',
    'checkpoint.doneBadge': '已確認並繼續推進',
    'checkpoint.reviseBadge': '已暫停 · 討論修改中',

    'crew.roomTitle': '創作協作房間',
    'crew.roomToggleShow': '展開房間',
    'crew.roomToggleHide': '收起房間',
    'crew.boardTitle': '成員協作動態',
    'crew.emptyBoard': '總管派單、作者交稿與審查打回記錄將在此即時播報。',
    'crew.state.working': '工作中',
    'crew.state.waiting': '待命休眠',
    'crew.state.error': '異常',
    'crew.state.stopped': '已停',

    'workspace.title': '工作區',
    'workspace.subtitle': '批次啟動小說與劇本，追蹤各作品的進度與驗收結果',
    'workspace.activeSection': '即時協作與狀態追蹤（{count}）',
    'workspace.emptyActive': '目前暫無活躍寫作或審查中的小說；在專案大廳發起並啟動創作後，即時進度將在此同步顯示。',
    'workspace.backToChat': '回到對話',
    'workspace.openWorkbench': '查看工作台',
    'workspace.currentRole': '目前角色：{role}',
    'workspace.updatedAt': '更新於 {time}',

    'settings.title': '設定中心',
    'settings.tab.appearance': '外觀與通用',
    'settings.tab.agents': '本機 Agent CLI',
    'settings.tab.apis': 'API 供應商',
    'settings.tab.skills': 'Skill 規範擴展庫',
    'settings.tab.storage': '資料與作品管理',
    'settings.tab.updater': '檢查更新',
    'settings.tab.licenses': '開源授權聲明',
    'settings.appearance.heading': '外觀、語言與關閉行為',
    'settings.locale.label': '介面語言（简体中文 / 繁體中文 / English）',
    'settings.skills.syncBuiltin': '同步本機內建最新 Skill',
    'settings.skills.syncing': '同步中...'
  },
  'en-US': {
    'nav.projects': 'Projects',
    'nav.works': 'My Works',
    'nav.workspace': 'Workspace',
    'nav.settings': 'Settings',
    'nav.newSession': 'New Creation Session',
    'nav.sessionsHeader': 'Session History',
    'nav.noSessions': 'No sessions yet',

    'titlebar.connected': 'Connected',
    'titlebar.disconnected': 'No Engine',
    'titlebar.themeLight': 'Aurora Light',
    'titlebar.themeDark': 'Aurora Dark',
    'titlebar.language': 'Language',

    'role.coordinator': 'Coordinator',
    'role.writer': 'Writer',
    'role.reviewer1': 'Reviewer 1',
    'role.reviewer2': 'Reviewer 2',
    'role.world-architect': 'World Architect',
    'role.outline-architect': 'Outline Architect',
    'role.monitor': 'Monitor',

    'home.tab.crew': 'Crew Swarm',
    'home.tab.editor': 'Project Editor',
    'home.send': 'Send',
    'home.stop': 'Stop',
    'home.webSearch': 'Web Search',
    'home.placeholder.idle': 'Describe your story idea, trope hooks, or chapter goals, or paste/drop reference files & images… (Enter to send, Shift+Enter newline)',
    'home.editor.emptyCreating.title': 'Creation in progress — check back in a moment!',
    'home.editor.emptyCreating.desc': 'Crew specialists are actively drafting. Once world, outline, or chapter files are written to disk, you can inspect and annotate them here.',
    'home.editor.emptyIdle.title': 'No project opened in side editor',
    'home.editor.emptyIdle.desc': 'Click "Open Project" on a deliverable card or pick an existing work above to read, annotate, and polish alongside chat.',

    'plan.stopStage.label': 'Milestone Checkpoint',
    'plan.stopStage.world': 'Pause after Worldbuilding for review',
    'plan.stopStage.outline': 'Pause after World + Outline for review',
    'plan.stopStage.full': 'Run full pipeline to Prose & Review',
    'checkpoint.continue': 'Approve & Continue Next Stage',
    'checkpoint.revise': 'Discuss Revisions',
    'checkpoint.doneBadge': 'Approved · Continuing',
    'checkpoint.reviseBadge': 'Paused · Revising',

    'crew.roomTitle': 'Collaboration Studio',
    'crew.roomToggleShow': 'Show Room',
    'crew.roomToggleHide': 'Hide Room',
    'crew.boardTitle': 'Crew Activity Board',
    'crew.emptyBoard': 'Coordinator dispatches, drafts, and review verdicts stream here in real time.',
    'crew.state.working': 'Working',
    'crew.state.waiting': 'Standby',
    'crew.state.error': 'Error',
    'crew.state.stopped': 'Stopped',

    'workspace.title': 'Workspace',
    'workspace.subtitle': 'Launch batches of novels and scripts and track progress and approvals',
    'workspace.activeSection': 'Live Collaboration Tracker ({count})',
    'workspace.emptyActive': 'No actively writing or reviewing works right now. Start a creation workflow in Projects to monitor live progress here.',
    'workspace.backToChat': 'Back to Chat',
    'workspace.openWorkbench': 'Open Workbench',
    'workspace.currentRole': 'Active Role: {role}',
    'workspace.updatedAt': 'Updated {time}',

    'settings.title': 'Settings',
    'settings.tab.appearance': 'Appearance & General',
    'settings.tab.agents': 'Local Agent CLI',
    'settings.tab.apis': 'API Providers',
    'settings.tab.skills': 'Writing Skills',
    'settings.tab.storage': 'Storage & Works',
    'settings.tab.updater': 'Updates',
    'settings.tab.licenses': 'Open Source Licenses',
    'settings.appearance.heading': 'Appearance, Language & Close Behavior',
    'settings.locale.label': 'Interface Language (简体中文 / 繁體中文 / English)',
    'settings.skills.syncBuiltin': 'Sync Built-in Skills',
    'settings.skills.syncing': 'Syncing...'
  }
} as const

export type TranslationKey = keyof (typeof DICT)['zh-CN']

export function translate(
  locale: AppLocale | undefined,
  key: TranslationKey,
  vars?: Record<string, string | number>
): string {
  const loc: AppLocale = locale && locale in DICT ? locale : 'zh-CN'
  let raw: string = DICT[loc][key] ?? DICT['zh-CN'][key] ?? key
  if (vars) {
    for (const [k, v] of Object.entries(vars)) {
      raw = raw.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v))
    }
  }
  return raw
}

export function getAllLocaleKeys(): TranslationKey[] {
  return Object.keys(DICT['zh-CN']) as TranslationKey[]
}

export function hasTranslationKey(locale: AppLocale, key: TranslationKey): boolean {
  return Boolean(DICT[locale]?.[key])
}
