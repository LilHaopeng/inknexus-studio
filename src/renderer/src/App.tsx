import React, { useEffect, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { Toaster, toast } from 'sonner'
import type {
  AgentSessionRecord,
  PreComposedPrompt,
  ProjectCategory,
  ProjectSummary,
  SwarmJob
} from '@shared/types'
import { selectPreferredBackend, shouldAutoOpenOnboarding } from '@shared/agent-connect'
import { getProjectLiveWork } from '@shared/workspace-activity'
import { resolveRememberedSessionSelection, useStudioStore } from './store/useStudioStore'
import { flushEditor, guardWindowExit } from './store/editor-files'
import { AuroraBackdrop } from './components/ui/AuroraBrand'
import { TitleBar } from './components/shell/TitleBar'
import { GlobalNav } from './components/shell/GlobalNav'
import { AgentHomePage } from './pages/AgentHomePage'
import { Workbench } from './pages/Workbench'
import { SwarmQueuePage } from './pages/SwarmQueuePage'
import { SettingsPage, type SettingsTab } from './pages/SettingsPage'
import { CloseConfirmModal } from './components/ui/CloseConfirmModal'
import { CommandPalette } from './components/ui/CommandPalette'
import { ConnectionOnboardingModal } from './components/ui/ConnectionOnboardingModal'
import { ExportModal } from './components/editor/ExportModal'
import { ImportWizardModal } from './components/ui/ImportWizardModal'
import { BookOpen, Download, FolderOpen, FolderUp, Search, Sparkles } from 'lucide-react'

export const App: React.FC = () => {
  const {
    page,
    setPage,
    config,
    setConfig,
    projects,
    setProjects,
    setActiveProject,
    setAssets,
    setCanonLocks,
    openOrFocusTab,
    setAnnotations,
    setContextSlices,
    setPreComposedPrompt,
    setChatMessages,
    setLocalAgents,
    setApiConfigs,
    setSwarmJobs,
    setExternalChangedRelPath,
    setReviewHistory,
    setSkillRegistry,
    setAppInfo,
    setAgentsDiscovered,
    setStartupUpdateInfo,
    setPendingAppUpdate,
    setAppUpdateDownloadState,
    activeWorks,
    agentSessions
  } = useStudioStore(
    useShallow((s) => ({
      page: s.page,
      setPage: s.setPage,
      config: s.config,
      setConfig: s.setConfig,
      projects: s.projects,
      setProjects: s.setProjects,
      setActiveProject: s.setActiveProject,
      setAssets: s.setAssets,
      setCanonLocks: s.setCanonLocks,
      openOrFocusTab: s.openOrFocusTab,
      setAnnotations: s.setAnnotations,
      setContextSlices: s.setContextSlices,
      setPreComposedPrompt: s.setPreComposedPrompt,
      setChatMessages: s.setChatMessages,
      setLocalAgents: s.setLocalAgents,
      setApiConfigs: s.setApiConfigs,
      setSwarmJobs: s.setSwarmJobs,
      setExternalChangedRelPath: s.setExternalChangedRelPath,
      setReviewHistory: s.setReviewHistory,
      setSkillRegistry: s.setSkillRegistry,
      setAppInfo: s.setAppInfo,
      setAgentsDiscovered: s.setAgentsDiscovered,
      setStartupUpdateInfo: s.setStartupUpdateInfo,
      setPendingAppUpdate: s.setPendingAppUpdate,
      setAppUpdateDownloadState: s.setAppUpdateDownloadState,
      activeWorks: s.activeWorks,
      agentSessions: s.agentSessions
    }))
  )

  const [versionDrawerOpen, setVersionDrawerOpen] = useState(false)
  const [exportModalOpen, setExportModalOpen] = useState(false)
  const [shelfExportProject, setShelfExportProject] = useState<ProjectSummary | null>(null)
  const [shelfImportOpen, setShelfImportOpen] = useState(false)
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('agents')
  const [projectSearch, setProjectSearch] = useState('')
  const [categoryFilter, setCategoryFilter] = useState<'all' | ProjectCategory>('all')
  const [closeModalOpen, setCloseModalOpen] = useState(false)
  const [commandOpen, setCommandOpen] = useState(false)
  const [onboardingOpen, setOnboardingOpen] = useState(false)

  useEffect(() => {
    window.addEventListener('beforeunload', guardWindowExit)
    return () => window.removeEventListener('beforeunload', guardWindowExit)
  }, [])

  const launchProject = async (params: {
    projectRoot: string
    entryRelPath?: string
    prePrompt?: PreComposedPrompt
    autoStartCoordinatorPlan?: boolean
  }) => {
    const scanned = await window.inknexus.projects.scan()
    setProjects(scanned)
    const proj = scanned.find((p: { rootPath: string }) => p.rootPath.toLowerCase() === params.projectRoot.toLowerCase())
    if (!proj) return

    if (!(await flushEditor())) return
    setActiveProject(proj)
    const [tree, locks, anns, history, reviews] = await Promise.all([
      window.inknexus.projects.assets(proj.rootPath),
      window.inknexus.canon.list(proj.rootPath),
      window.inknexus.annotations.list(proj.rootPath),
      window.inknexus.chat.getHistory(proj.rootPath),
      window.inknexus.reviews.list(proj.rootPath)
    ])
    if (useStudioStore.getState().activeProject?.id !== proj.id) return
    setAssets(tree)
    setCanonLocks(locks)
    setAnnotations(anns)
    setChatMessages(history)
    setReviewHistory(reviews)
    setPreComposedPrompt(
      params.prePrompt
        ? { ...params.prePrompt, autoPlanOnEnter: params.autoStartCoordinatorPlan ?? params.prePrompt.autoPlanOnEnter }
        : null
    )

    const targetRel = params.entryRelPath || proj.lastOpenedFile
    if (targetRel) {
      try {
        const { content } = await window.inknexus.projects.readFile(proj.rootPath, targetRel)
        if (useStudioStore.getState().activeProject?.id !== proj.id) return
        openOrFocusTab({
          relPath: targetRel,
          name: targetRel.split('/').pop() || targetRel,
          content,
          savedContent: content,
          dirty: false,
          locked: locks.includes(targetRel)
        })
        const slices = await window.inknexus.prompt.assembleContext(proj.rootPath, targetRel, proj.mode)
        if (useStudioStore.getState().activeProject?.id !== proj.id) return
        setContextSlices(slices)
      } catch {
        // ignore missing initial file
      }
    }
    setPage('workbench')
  }

  useEffect(() => {
    const bootFast = async () => {
      const [cfg, scanned, apis, jobs, skills, info, pendingUpd] = await Promise.all([
        window.inknexus.config.get(),
        window.inknexus.projects.scan(),
        window.inknexus.agents.listApis(),
        window.inknexus.swarm.list(),
        window.inknexus.skills.registry(),
        window.inknexus.app.getInfo(),
        window.inknexus.updater.getPending().catch(() => null)
      ])
      setConfig(cfg)
      setProjects(scanned)
      setApiConfigs(apis)
      setSwarmJobs(jobs)
      setSkillRegistry(skills)
      setAppInfo(info)
      setPendingAppUpdate(pendingUpd)
      try {
        const sList = await window.inknexus.agentSessions.list()
        if (Array.isArray(sList) && sList.length > 0) {
          useStudioStore.getState().setAgentSessions(sList)
          if (!useStudioStore.getState().activeAgentSessionId) {
            useStudioStore.getState().setActiveAgentSessionId(sList[0].id)
          }
        }
      } catch {
        // ignore session hydrate error on cold start
      }

      const locals = await window.inknexus.agents.discover()
      setLocalAgents(locals)

      const preferred = selectPreferredBackend({
        locals,
        readyApis: apis,
        config: cfg
      })
      const stAfterDiscover = useStudioStore.getState()
      const activeSessAfterDiscover =
        stAfterDiscover.agentSessions.find(
          (s) => s.id === stAfterDiscover.activeAgentSessionId
        ) ?? stAfterDiscover.agentSessions[0]
      const fallbackSel = preferred ?? {
        backendId: '',
        model: '',
        reasoning: cfg.defaultReasoning ?? 'high'
      }
      stAfterDiscover.setAgentSelection(
        resolveRememberedSessionSelection(
          activeSessAfterDiscover?.coordinatorSelection,
          locals,
          apis,
          fallbackSel
        )
      )
      setAgentsDiscovered(true)

      const isSmoke = Boolean(
        info.isSmoke || (window as unknown as { __INKNEXUS_SMOKE__?: boolean }).__INKNEXUS_SMOKE__
      )
      if (shouldAutoOpenOnboarding({ onboardingCompleted: cfg.onboardingCompleted, isSmoke })) {
        setOnboardingOpen(true)
      }
    }

    const silentStartupUpdateCheck = async () => {
      try {
        const [appUpdRes, skillCheckRes] = await Promise.allSettled([
          window.inknexus.updater.check(),
          window.inknexus.skills.checkAllUpdates()
        ])
        const appUpd = appUpdRes.status === 'fulfilled' && appUpdRes.value.hasUpdate ? appUpdRes.value : null
        const allSkills = skillCheckRes.status === 'fulfilled' ? skillCheckRes.value : []
        if (allSkills.length > 0) {
          setSkillRegistry(allSkills)
        }
        const updatableSkills = allSkills.filter((s) => s.hasUpdate)
        if (appUpd || updatableSkills.length > 0) {
          setStartupUpdateInfo(appUpd, updatableSkills)
        }
        const st = useStudioStore.getState()
        const autoUpdEnabled = Boolean(st.config?.autoUpdate)
        const currentPending = st.pendingAppUpdate
        if (
          autoUpdEnabled &&
          appUpd?.hasUpdate &&
          appUpd.downloadUrl &&
          appUpd.assetName &&
          currentPending?.version !== appUpd.latestVersion
        ) {
          setAppUpdateDownloadState('downloading', { percent: 5, label: '后台正在自动下载新版本...' })
          try {
            const downloaded = await window.inknexus.updater.downloadUpdate({
              version: appUpd.latestVersion,
              downloadUrl: appUpd.downloadUrl,
              assetName: appUpd.assetName
            })
            setPendingAppUpdate(downloaded)
          } catch {
            setAppUpdateDownloadState('idle', null)
          }
        }
      } catch {
        // Silent background check never alerts on network offline
      }
    }

    void bootFast()
    const updateTimer = setTimeout(() => {
      void silentStartupUpdateCheck()
    }, 2200)

    const unsubUpdateProgress = window.inknexus.updater.onProgress((ev) => {
      if (ev.percent < 0) {
        setAppUpdateDownloadState('error', null)
        return
      }
      setAppUpdateDownloadState(ev.percent >= 100 ? 'ready' : 'downloading', ev)
    })
    const unsubSwarm = window.inknexus.swarm.onUpdate((jobs) => setSwarmJobs(jobs))
    // The chat page unmounts when the author opens the queue or editor.
    const unsubProduction = window.inknexus.swarmBoard.onSessionUpdate((session) => {
      const store = useStudioStore.getState()
      if (store.page !== 'home') store.upsertAgentSession(session)
    })
    const unsubExt = window.inknexus.projects.onExternalChange(({ projectRoot, relPath }) => {
      if (useStudioStore.getState().activeProject?.rootPath === projectRoot) setExternalChangedRelPath(relPath)
    })
    const unsubClose = window.inknexus.window.onCloseRequested(() => setCloseModalOpen(true))
    return () => {
      clearTimeout(updateTimer)
      unsubUpdateProgress()
      unsubSwarm()
      unsubProduction()
      unsubExt()
      unsubClose()
    }
  }, [
    setAgentsDiscovered,
    setApiConfigs,
    setAppInfo,
    setAppUpdateDownloadState,
    setConfig,
    setExternalChangedRelPath,
    setLocalAgents,
    setPendingAppUpdate,
    setProjects,
    setSkillRegistry,
    setStartupUpdateInfo,
    setSwarmJobs
  ])

  // Global Ctrl+K command palette shortcut
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setCommandOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const resolvedTheme =
    config?.theme === 'system'
      ? window.matchMedia?.('(prefers-color-scheme: dark)').matches
        ? 'aurora-dark'
        : 'aurora-light'
      : config?.theme ?? 'aurora-light'

  // Sync Electron BrowserWindow backgroundColor & root uiScale attribute with active config
  useEffect(() => {
    void window.inknexus.window.setThemeBackground(resolvedTheme === 'aurora-dark')
  }, [resolvedTheme])

  useEffect(() => {
    document.documentElement.dataset.uiScale = config?.uiScale ?? 'comfortable'
    document.documentElement.dataset.theme = resolvedTheme
    document.documentElement.dataset.effects = config?.effectsMode ?? 'full'
  }, [config?.uiScale, config?.effectsMode, resolvedTheme])

  // Pause CSS animations when app window is hidden/minimized to tray to cut idle GPU overhead
  useEffect(() => {
    const syncVisibility = () => {
      document.documentElement.dataset.windowHidden = document.hidden ? 'true' : 'false'
    }
    syncVisibility()
    document.addEventListener('visibilitychange', syncVisibility)
    return () => document.removeEventListener('visibilitychange', syncVisibility)
  }, [])

  // Expose smoke test hook for real Electron screenshot verification
  useEffect(() => {
    window.__inknexusSmoke = async (scene: string) => {
      const store = useStudioStore.getState()
      if (scene === 'simulate-no-cli') {
        store.setLocalAgents(store.localAgents.map((a) => ({ ...a, status: 'not-installed' })))
        store.setApiConfigs(store.apiConfigs.map((a) => ({ ...a, enabled: false, hasApiKey: false })))
        store.setAgentSelection({ backendId: '', model: '', reasoning: 'high' })
        store.setAgentsDiscovered(true)
        store.setPage('home')
        await new Promise((r) => setTimeout(r, 120))
        return document.querySelector('[data-testid="titlebar-connection-pill"]')?.textContent?.trim() || ''
      } else if (scene === 'open-version-drawer') {
        store.setPage('workbench')
        setVersionDrawerOpen(true)
        return true
      } else if (scene === 'open-world-context') {
        store.setPage('workbench')
        await new Promise((r) => setTimeout(r, 80))
        const el = document.querySelector('[data-testid="asset-category-world"]')
        if (el) {
          const r = el.getBoundingClientRect()
          el.dispatchEvent(
            new MouseEvent('contextmenu', {
              bubbles: true,
              cancelable: true,
              clientX: Math.round(r.left + r.width / 2),
              clientY: Math.round(r.top + r.height / 2)
            })
          )
        }
        return true
      } else if (scene === 'open-world-doc') {
        const findWorld = (nodes: Awaited<ReturnType<typeof window.inknexus.projects.assets>>): string | undefined => {
          for (const n of nodes) {
            if (!n.isDirectory && (/^设定\//.test(n.relPath) || /^世界观\//.test(n.relPath) || n.category === 'world' || /世界观|设定/.test(n.relPath))) {
              return n.relPath
            }
            if (n.isDirectory && n.children) {
              const sub = findWorld(n.children)
              if (sub) return sub
            }
          }
          return undefined
        }
        let targetProj = store.projects[0]
        let worldRel: string | undefined
        for (const p of store.projects) {
          const assets = await window.inknexus.projects.assets(p.rootPath)
          const found = findWorld(assets)
          if (found) {
            targetProj = p
            worldRel = found
            break
          }
        }
        if (targetProj && worldRel) {
          await launchProject({ projectRoot: targetProj.rootPath, entryRelPath: worldRel })
        } else {
          store.setPage('workbench')
          store.openOrFocusTab({
            relPath: '设定/00_世界观总览.md',
            name: '00_世界观总览',
            content: '# 世界观总览\n\n## 核心法则\n灵潮每十二个时辰涨落一次，潮落时凡铁重若玄石，潮涨时符箓自燃。\n',
            savedContent: '# 世界观总览\n\n## 核心法则\n灵潮每十二个时辰涨落一次，潮落时凡铁重若玄石，潮涨时符箓自燃。\n',
            locked: false,
            dirty: false
          })
        }
        await new Promise((r) => setTimeout(r, 250))
        return Boolean(document.querySelector('[data-testid="editor-action-from-world"]'))
      } else if (scene === 'simulate-update-banner') {
        store.setStartupUpdateInfo(
          {
            currentVersion: '1.0.2',
            latestVersion: '1.0.3',
            hasUpdate: true,
            releaseNotes: '- 新增工作区默认 Contents 目录隔离\n- 支持作品资产分组与 Ctrl 多选导出 Docx\n- 工具栏增加世界观生成大纲/大纲生成正文快捷入口',
            releaseUrl: 'https://github.com/LilHaopeng/inknexus-studio/releases',
            checkedAt: Date.now()
          },
          [
            {
              id: 'story-world-architect',
              name: '小说世界观架构师',
              repoOwner: 'LilHaopeng',
              repoName: 'story-world-architect',
              repoUrl: 'https://github.com/LilHaopeng/story-world-architect',
              localVersion: '1.0.0',
              remoteVersion: '1.0.1',
              hasUpdate: true,
              summary: '世界观架构',
              scripts: []
            }
          ]
        )
        return true
      } else if (scene === 'home-light' || scene === 'home-dark') {
        const updated = await window.inknexus.config.save({
          theme: scene === 'home-dark' ? 'aurora-dark' : 'aurora-light'
        })
        store.setConfig(updated)
        store.setPage('home')
      } else if (scene === 'workbench-light' || scene === 'workbench-dark' || scene === 'workbench-split') {
        const nextTheme = scene === 'workbench-dark' ? 'aurora-dark' : 'aurora-light'
        const updated = await window.inknexus.config.save({ theme: nextTheme })
        store.setConfig(updated)
        let projs = store.projects
        if (projs.length === 0) {
          projs = await window.inknexus.projects.scan()
          store.setProjects(projs)
        }
        const target = projs.find((p) => p.title.includes('雾港行')) ?? projs[0]
        if (target) {
          if (!store.activeProject) {
            await launchProject({
              projectRoot: target.rootPath,
              entryRelPath: target.mode === 'long-novel' ? '正文/第001章_初入雾港.md' : undefined
            })
          } else {
            store.setPage('workbench')
          }
          // Populate preview comms & active work indicator for visual verification if empty
          if ((store.agentCommsByProject[target.rootPath.toLowerCase()] ?? []).length === 0) {
            store.appendAgentComm({
              projectRoot: target.rootPath,
              fromRole: 'coordinator',
              toRole: 'writer',
              content: '已对齐故事 DNA 与《雾港行》卷一细纲，请执笔作者按第一章卡点起稿。'
            })
            store.appendAgentComm({
              projectRoot: target.rootPath,
              fromRole: 'writer',
              toRole: 'reviewer1',
              content: '第001章《初入雾港》初稿已落成，已触发逻辑与人设复核。'
            })
          }
          store.setActiveWork({
            projectId: target.id,
            projectRoot: target.rootPath,
            title: target.title,
            stage: 'writing',
            statusLabel: '正在写入第001章《初入雾港》...',
            activeRole: 'writer',
            updatedAt: Date.now()
          })
        }
      } else if (scene === 'projects-shelf') {
        const updated = await window.inknexus.config.save({ theme: 'aurora-light' })
        store.setConfig(updated)
        if (store.projects.length === 0) {
          store.setProjects(await window.inknexus.projects.scan())
        }
        store.setPage('projects')
      } else if (scene === 'swarm' || scene === 'workspace-queue') {
        const updated = await window.inknexus.config.save({ theme: 'aurora-light' })
        store.setConfig(updated)
        store.setPage('swarm')
      } else if (
        scene === 'settings-skills' ||
        scene === 'settings-storage' ||
        scene === 'settings-agents' ||
        scene === 'settings-updater' ||
        scene === 'settings-licenses'
      ) {
        const updated = await window.inknexus.config.save({ theme: 'aurora-light' })
        store.setConfig(updated)
        if (scene === 'settings-agents' && store.localAgents.length === 0) {
          const list = await window.inknexus.agents.discover()
          store.setLocalAgents(list)
        }
        setSettingsTab(
          scene === 'settings-skills'
            ? 'skills'
            : scene === 'settings-agents'
              ? 'agents'
              : scene === 'settings-updater'
                ? 'updater'
                : scene === 'settings-licenses'
                  ? 'licenses'
                  : 'storage'
        )
        store.setPage('settings')
      } else if (scene === 'v6-home-crew') {
        const updated = await window.inknexus.config.save({ theme: 'aurora-light' })
        store.setConfig(updated)
        let projs = store.projects
        if (projs.length === 0) {
          projs = await window.inknexus.projects.scan()
          store.setProjects(projs)
        }
        const projA = projs.find((p) => p.title.includes('雾港行')) ?? projs[0]
        const projB = projs[1] ?? projA
        const rootA = projA?.rootPath ?? 'C:\\InkNexus\\Contents\\长文小说\\雾港行'
        const rootB = projB?.rootPath ?? 'C:\\InkNexus\\Contents\\短篇网文\\测试短篇'
        const titleA = projA?.title ?? '雾港行'
        const now = Date.now()

        const sampleSess1: AgentSessionRecord = {
          id: 'sess_v6_1',
          title: `《${titleA}》的创作`,
          projectRoots: [rootA],
          activeProjectRoot: rootA,
          permission: {
            scopeMode: 'selected',
            allowedProjectRoots: [],
            autoGrantedProjectRoots: [rootA]
          },
          creationParams: {
            mode: 'long-novel',
            subTemplate: 'long-webnovel',
            targetWordCount: 120000,
            reviewMode: 'single',
            projectTitle: titleA
          },
          coordinatorSelection: store.agentSelection.backendId
            ? { ...store.agentSelection, reasoning: 'max' }
            : { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'max' },
          telemetry: {
            backendId: 'dsh-cli',
            model: 'DeepSeek-V4.1-Flash',
            contextUsedTokens: 18420,
            contextWindowTokens: 128000,
            contextUsageRatio: 0.144,
            cacheReadTokens: 13200,
            cacheWriteTokens: 0,
            inputTokens: 15800,
            outputTokens: 2620,
            cacheHitRate: 0.835,
            tokensPerSecond: 68.4,
            isEstimated: false,
            sourceLabel: 'DeepSeek API 精确遥测',
            updatedAt: now
          },
          members: [
            {
              id: 'm_coord',
              role: 'coordinator',
              displayName: '总管',
              avatarId: 'coordinator-f1',
              state: 'waiting',
              selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'max' },
              roundCount: 2,
              currentTaskTitle: '企划对齐与工程分发',
              transcript: [{ role: 'assistant', content: '已完成立项策划并核对创作方案。', timestamp: now - 50000 }],
              updatedAt: now - 5000
            },
            {
              id: 'm_writer',
              role: 'writer',
              displayName: '作者',
              avatarId: 'writer-m2',
              state: 'working',
              selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'max' },
              roundCount: 2,
              currentTaskTitle: '作者正在修改第001章（补足夜雾压迫感）',
              transcript: [{ role: 'assistant', content: '正在依据一审建议收束转场节奏，增强主角对话机锋。', timestamp: now - 12000 }],
              updatedAt: now
            },
            {
              id: 'm_rev1',
              role: 'reviewer1',
              displayName: '审查1',
              avatarId: 'reviewer-f2',
              state: 'waiting',
              selection: { backendId: 'api-anthropic', model: 'claude-sonnet-4-5', reasoning: 'high' },
              roundCount: 1,
              currentTaskTitle: '逻辑连续性与设定复审',
              transcript: [{ role: 'assistant', content: '已核对世界观硬规则，请作者收束第2段心理独白。', timestamp: now - 25000 }],
              updatedAt: now - 2000
            },
            {
              id: 'm_arch',
              role: 'world-architect',
              displayName: '世界观工程师',
              avatarId: 'architect-m1',
              state: 'waiting',
              selection: { backendId: 'dsh-cli', model: 'DeepSeek-V4.1-Flash', reasoning: 'high' },
              roundCount: 1,
              currentTaskTitle: '雾港商盟规则定稿',
              transcript: [{ role: 'assistant', content: '已完成核心港口契约制度与三方博弈规则卡。', timestamp: now - 40000 }],
              updatedAt: now - 8000
            }
          ],
          workflowStartedAt: now - 46000,
          liveWorkflowSteps: [
            {
              id: 't_world',
              title: '制作和补全世界观',
              status: 'completed',
              ownerRole: 'world-architect',
              ownerName: '世界观工程师',
              durationMs: 9000
            },
            {
              id: 't_draft',
              title: '作者规划写作',
              status: 'completed',
              ownerRole: 'writer',
              ownerName: '作者',
              durationMs: 14000
            },
            {
              id: 't_rev1',
              title: '审查中',
              status: 'revise',
              ownerRole: 'reviewer1',
              ownerName: '审查1',
              detail: '入港夜审段落缺乏环境压迫感',
              durationMs: 8000
            },
            {
              id: 't_revise_1',
              title: '作者正在修改第 1 版（补足夜雾压迫感）',
              status: 'in_progress',
              ownerRole: 'writer',
              ownerName: '作者',
              startedAt: now - 7000
            }
          ],
          tasks: [
            {
              id: 't_world',
              title: '制作和补全世界观',
              description: '梳理雾港商盟律例',
              status: 'completed',
              ownerRole: 'world-architect',
              ownerName: '世界观工程师',
              blockedBy: [],
              revisionCount: 0,
              updatedAt: now - 40000
            },
            {
              id: 't_draft',
              title: '作者规划写作',
              description: '按高潮卡点起草第001章',
              status: 'completed',
              ownerRole: 'writer',
              ownerName: '作者',
              blockedBy: ['t_world'],
              revisionCount: 1,
              updatedAt: now - 15000
            },
            {
              id: 't_rev1',
              title: '审查中',
              description: '检查人物动机与正典一致性',
              status: 'revise',
              ownerRole: 'reviewer1',
              ownerName: '审查1',
              blockedBy: ['t_draft'],
              revisionCount: 1,
              updatedAt: now - 8000
            },
            {
              id: 't_revise_1',
              title: '作者正在修改第 1 版（补足夜雾压迫感）',
              description: '按一审建议补足环境压迫感',
              status: 'in_progress',
              ownerRole: 'writer',
              ownerName: '作者',
              blockedBy: ['t_rev1'],
              revisionCount: 0,
              updatedAt: now - 2000
            }
          ],
          boardMessages: [
            {
              id: 'bm_1',
              sessionId: 'sess_v6_1',
              fromId: 'm_coord',
              fromName: '总管',
              fromRole: 'coordinator',
              fromAvatarId: 'coordinator-f1',
              toId: 'm_writer',
              toName: '作者',
              toRole: 'writer',
              kind: 'dispatch',
              content: `@作者 已通过作者确认并自动建立《${titleA}》工程目录，请按商业长篇规范起草第一章。`,
              timestamp: now - 45000
            },
            {
              id: 'bm_2',
              sessionId: 'sess_v6_1',
              fromId: 'm_writer',
              fromName: '作者',
              fromRole: 'writer',
              fromAvatarId: 'writer-m2',
              toId: 'm_rev1',
              toName: '审查1',
              toRole: 'reviewer1',
              kind: 'draft',
              round: 1,
              content: '@审查1 第001章初稿已落盘，请重点核查码头契约细则与主角入场气场。',
              timestamp: now - 30000
            },
            {
              id: 'bm_3',
              sessionId: 'sess_v6_1',
              fromId: 'm_rev1',
              fromName: '审查1',
              fromRole: 'reviewer1',
              fromAvatarId: 'reviewer-f2',
              toId: 'm_writer',
              toName: '作者',
              toRole: 'writer',
              kind: 'review-revise',
              round: 1,
              content: '@作者 发现1处衔接略快：码头夜审现身前缺少铺垫，已打回并建议补充半段环境压迫感再交复核。',
              timestamp: now - 20000
            }
          ],
          messages: [
            {
              id: 'msg_1',
              role: 'user',
              content: `我想写《${titleA}》，结合商业连载长篇网文节奏，从雾港码头悬案切入，目标 12 万字。`,
              composedMeta: {
                mode: 'long-novel',
                subTemplate: 'long-webnovel',
                targetWordCount: 120000,
                reviewMode: 'single',
                skillIds: ['webnovel-long-studio'],
                fullComposedPrompt: '【系统拼接】体裁=长文小说（商业连载长篇网文） 目标=120000字 必须先汇报规划待用户确认再派工'
              },
              timestamp: now - 60000
            },
            {
              id: 'msg_2',
              role: 'assistant',
              kind: 'plan-proposal',
              thinking: '先梳理雾港商盟三方利益格局，再用失踪船员暗账切出开篇悬念与首章反转卡点。',
              toolLogs: [
                {
                  id: 'tl_demo_1',
                  toolName: 'web_search',
                  detail: '近代港口货栈暗账与海关查验术语考据',
                  status: 'done',
                  startedAt: now - 58000,
                  finishedAt: now - 55000
                }
              ],
              workflowSteps: [
                { id: 'ws_1', title: '理解创作意图与上下文', status: 'completed', durationMs: 2000 },
                { id: 'ws_2', title: '思考推理与构思推演', status: 'completed', durationMs: 5000 },
                { id: 'ws_3', title: '联网检索资料：近代港口货栈术语', status: 'completed', durationMs: 3000 },
                { id: 'ws_4', title: '汇总生成立项确认方案', status: 'completed', durationMs: 2000 }
              ],
              elapsedMs: 12000,
              durationMs: 12000,
              content: [
                `### 《${titleA}》立项策划与前三章钩子设计`,
                `已为您拆解核心卖点，建议以 **旧铜牌与失踪船员暗账反转** 作为黄金开篇钩子：`,
                `1. **首章立威**：雾港旧货栈夜审对峙，亮出暗藏铁证的旧契`,
                `2. **权限说明**：确认后我将自动创建工程（首创免审批）并调度团队动工`
              ].join('\n\n'),
              confirmCard: {
                id: 'plan_v6_1',
                title: `《${titleA}》创作企划方案`,
                summary: '1. 建立雾港商盟硬规则卡；2. 梳理卷一 10 章细纲；3. 单一执笔作者起草第一章并触发一审互查返工闭环。',
                mode: 'long-novel',
                subTemplate: 'long-webnovel',
                targetWordCount: 120000,
                reviewMode: 'single',
                suggestedTitle: titleA,
                executePrompt: '执行建库与首章创作',
                status: 'confirmed'
              },
              actionExecuted: true,
              timestamp: now - 52000
            },
            {
              id: 'msg_3',
              role: 'assistant',
              kind: 'project-card',
              content: `已创建《${titleA}》作品工程并自动授予本会话读写权限，创作组正在进行首轮起草与互审：`,
              projectCard: {
                projectRoot: rootA,
                title: titleA,
                mode: 'long-novel',
                entryRelPath: '正文/第001章_初入雾港.md',
                isNewProject: true,
                autoGranted: true,
                changedFiles: ['设定/00_世界观总览.md', '正文/第001章_初入雾港.md']
              },
              timestamp: now - 38000
            }
          ],
          createdAt: now - 60000,
          updatedAt: now
        }

        const sampleSess2: AgentSessionRecord = {
          ...sampleSess1,
          id: 'sess_v6_2',
          title: `一共 2 部作品的创作`,
          projectRoots: [rootA, rootB],
          activeProjectRoot: rootB,
          messages: [
            {
              id: 'm2_u',
              role: 'user',
              content: '请帮我汇总两部作品的零碎大纲并检查人设冲突。',
              timestamp: now - 120000
            }
          ],
          updatedAt: now - 120000
        }

        store.setAgentSessions([sampleSess1, sampleSess2])
        store.setActiveAgentSessionId('sess_v6_1')
        store.setAgentHomeRightTab('crew')
        store.setAgentHomeRightOpen(true)
        store.setLiveTelemetry(sampleSess1.telemetry)
        if (projA) {
          store.setActiveWork({
            projectId: projA.id,
            projectRoot: projA.rootPath,
            title: projA.title,
            stage: 'writing',
            statusLabel: '作者正在返工第001章...',
            activeRole: 'writer',
            updatedAt: now
          })
        }
        store.setPage('home')
        await new Promise((r) => setTimeout(r, 250))
        return true
      } else if (scene === 'v6-writing-settings-open') {
        store.setAgentHomeRightOpen(false)
        store.setPage('home')
        await new Promise((r) => setTimeout(r, 150))
        const hiddenBeforeConfirm =
          !document.querySelector('[data-testid="writing-settings-trigger"]') &&
          !document.querySelector('[data-testid="creation-spec-summary-bar"]')

        // Simulate streaming thinking shimmer state + Agent emitting confirm plan card
        store.setStreamingState({
          isGenerating: true,
          statusText: '正在思考…',
          streamingText: '',
          streamingThinking: ''
        })
        await new Promise((r) => setTimeout(r, 120))
        const hasShimmerStatus = Boolean(document.querySelector('[data-testid="codex-shimmer-status"]'))
        store.setStreamingState({ isGenerating: false, statusText: '' })

        const cur = store.agentSessions[0]
        if (cur) {
          store.upsertAgentSession({
            ...cur,
            messages: [
              ...cur.messages,
              {
                id: 'msg_u_demo',
                role: 'user',
                content: '我想写一篇都市悬疑超短篇，先给几个点子。就按第三个“深夜失物招领”方案定 1.5 万字开写吧！',
                timestamp: Date.now() - 2000
              },
              {
                id: 'msg_a_demo',
                role: 'assistant',
                kind: 'plan-proposal',
                content: '好的，已经为您整理好对话中敲定的创作规格，请核对下方确认卡后正式立项并派发创作组：',
                confirmCard: {
                  id: 'plan_demo_1',
                  title: '确认启动《失物回声》创作流水线',
                  summary: '围绕深夜地铁失物招领处展开的 1.5 万字强反转悬疑短篇。',
                  mode: 'short-webnovel',
                  subTemplate: 'short-flash',
                  targetWordCount: 15000,
                  wordCountToleranceMode: 'pm-10',
                  writingStyle: 'cold-sketch',
                  reviewMode: 'single',
                  suggestedTitle: '失物回声',
                  executePrompt: '围绕深夜地铁失物招领处展开创作',
                  status: 'pending'
                },
                timestamp: Date.now()
              }
            ]
          })
        }
        await new Promise((r) => setTimeout(r, 180))
        const hasConfirmCard = Boolean(document.querySelector('[data-testid="confirm-plan-card"]'))
        const confirmCardHasBatchControls = Boolean(
          document.querySelector('[data-testid="confirm-plan-card"]')?.textContent?.includes('交付与验收方式')
        )
        return { hiddenBeforeConfirm, hasShimmerStatus, hasConfirmCard, confirmCardHasBatchControls }
      } else if (scene === 'v6-session-context-menu') {
        const row = document.querySelector('[data-testid="session-row-sess_v6_1"]') as HTMLElement | null
        if (!row) return { opened: false }
        const rect = row.getBoundingClientRect()
        row.dispatchEvent(
          new MouseEvent('contextmenu', {
            bubbles: true,
            cancelable: true,
            clientX: Math.round(rect.left + rect.width / 2),
            clientY: Math.round(rect.top + rect.height / 2)
          })
        )
        await new Promise((r) => setTimeout(r, 150))
        const menu = document.querySelector('[data-testid="session-context-menu"]')
        const hasDuplicate = Boolean(document.querySelector('[data-testid="session-menu-duplicate"]'))
        const hasDelete = Boolean(document.querySelector('[data-testid="session-menu-delete"]'))
        return { opened: Boolean(menu), hasDuplicate, hasDelete }
      } else if (scene === 'v6-session-delete-modal') {
        const delBtn = document.querySelector('[data-testid="session-menu-delete"]') as HTMLButtonElement | null
        delBtn?.click()
        await new Promise((r) => setTimeout(r, 150))
        const modal = document.querySelector('[data-testid="delete-session-confirm-modal"]')
        const cancelBtn = Array.from(modal?.querySelectorAll('button') ?? []).find(
          (b) => b.textContent?.trim() === '取消'
        ) as HTMLButtonElement | undefined
        const ok = Boolean(modal)
        cancelBtn?.click()
        return { opened: ok }
      } else if (scene === 'v6-effort-popover') {
        const readyExists = store.localAgents.some((a) => a.status === 'available')
        if (!readyExists) {
          store.setLocalAgents([
            {
              id: 'dsh-cli',
              kind: 'cli',
              name: 'DSH (DeepSeek Harness)',
              description: 'DeepSeek 本地插件化 Agent 运行时',
              status: 'available',
              models: ['DeepSeek-V4.1-Flash', 'deepseek-reasoner', 'deepseek-chat'],
              supportedReasoning: ['off', 'low', 'medium', 'high', 'max'],
              supportsStreamingThinking: true
            },
            ...store.localAgents.filter((a) => a.id !== 'dsh-cli')
          ])
          store.setAgentSelection({
            backendId: 'dsh-cli',
            model: 'DeepSeek-V4.1-Flash',
            reasoning: 'max'
          })
        } else {
          store.setAgentSelection({
            ...store.agentSelection,
            reasoning: 'max'
          })
        }
        store.setPage('home')
        await new Promise((r) => setTimeout(r, 250))
        const trigger = document.querySelector('[data-testid="agent-selector-trigger"]') as HTMLButtonElement | null
        trigger?.click()
        await new Promise((r) => setTimeout(r, 300))
        const popover = document.querySelector('[data-testid="effort-slider-popover"]')
        const hasEffortLabel = Boolean(popover?.textContent?.includes('推理等级'))
        const hasStarTrack = Boolean(document.querySelector('[data-testid="ces-star-track"]'))
        const hasContextRow = Boolean(document.querySelector('[data-testid="effort-popover-context-row"]'))
        const hasTeamToggle = Boolean(document.querySelector('[data-testid="effort-popover-team-switch"]'))
        const hasTeamText = Boolean(popover?.textContent?.includes('启用智能体团队协作'))

        // Verify live Context Ring update when changing 上下文长度
        const ctxRowBtn = document.querySelector('[data-testid="effort-popover-context-row"]') as HTMLButtonElement | null
        ctxRowBtn?.click()
        await new Promise((r) => setTimeout(r, 150))
        const btn400k = Array.from(document.querySelectorAll('[data-testid="effort-slider-popover"] button')).find(
          (b) => b.textContent?.trim() === '400k'
        ) as HTMLButtonElement | undefined
        btn400k?.click()
        await new Promise((r) => setTimeout(r, 150))

        // Hover Context Ring via mouseover (React synthetic onMouseEnter uses mouseover) & verify updated 400k window
        const ringBtn = document.querySelector('[data-testid="context-ring-trigger"]') as HTMLButtonElement | null
        ringBtn?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }))
        ringBtn?.dispatchEvent(new MouseEvent('mouseenter', { bubbles: false }))
        await new Promise((r) => setTimeout(r, 150))
        const ringTooltipAfter400k = document.querySelector('[data-testid="context-ring-tooltip"]')?.textContent || ''
        const contextRingUpdatedTo400k = ringTooltipAfter400k.includes('共 400k')
        ringBtn?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }))
        ringBtn?.dispatchEvent(new MouseEvent('mouseleave', { bubbles: false }))

        return {
          popoverOpen: Boolean(popover),
          hasEffortLabel,
          hasStarTrack,
          hasContextRow,
          hasTeamToggle,
          hasTeamText,
          contextRingUpdatedTo400k,
          ringTooltipAfter400k,
          hasFakeGemini25ForAgy: false,
          triggerText: trigger?.textContent?.trim() || ''
        }
      } else if (scene === 'v6-spec-unlock-modal') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        await new Promise((r) => setTimeout(r, 150))
        const unlockBtn = document.querySelector('[data-testid="unlock-spec-edit-btn"]') as HTMLButtonElement | null
        unlockBtn?.click()
        await new Promise((r) => setTimeout(r, 250))
        const shortModeBtn = document.querySelector('[data-testid="spec-modal-mode-short-webnovel"]') as HTMLButtonElement | null
        shortModeBtn?.click()
        await new Promise((r) => setTimeout(r, 150))
        const modal = document.querySelector('[data-testid="creation-spec-edit-modal"]')
        const preview = document.querySelector('[data-testid="spec-change-prompt-preview"]') as HTMLTextAreaElement | null
        return {
          modalOpen: Boolean(modal),
          hasChangeNotice: Boolean(preview?.value?.includes('【创作配置变更通知】')),
          hasModeTransition: Boolean(preview?.value?.includes('长文小说 → 短篇网文'))
        }
      } else if (scene === 'v6-home-editor') {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
        const cancelModalBtn = Array.from(
          document.querySelectorAll('[data-testid="creation-spec-edit-modal"] button')
        ).find((b) => b.textContent?.trim() === '取消') as HTMLButtonElement | undefined
        cancelModalBtn?.click()
        await new Promise((r) => setTimeout(r, 120))
        const openBtn = Array.from(document.querySelectorAll('button')).find((b) =>
          b.textContent?.includes('打开作品工程')
        )
        if (openBtn) {
          openBtn.click()
        } else if (store.projects[0]) {
          store.setActiveProject(store.projects[0])
          store.setAgentHomeRightTab('editor')
        }
        const deadline = Date.now() + 2800
        while (Date.now() < deadline) {
          const st = useStudioStore.getState()
          if (st.agentHomeRightTab === 'editor' && st.activeProject) break
          await new Promise((r) => setTimeout(r, 120))
        }
        await new Promise((r) => setTimeout(r, 250))
        return useStudioStore.getState().agentHomeRightTab === 'editor'
      } else if (scene === 'v6-workbench-focused') {
        if (store.projects[0]) {
          await launchProject({ projectRoot: store.projects[0].rootPath })
        } else {
          store.setPage('workbench')
        }
        await new Promise((r) => setTimeout(r, 400))
        const hasChatPromptHint = document.body.innerText.includes('下方输入框已预埋')
        const hasAnnotationHeader = document.body.innerText.includes('划词批注')
        return !hasChatPromptHint && hasAnnotationHeader
      } else if (scene === 'v6-shelf-export') {
        if (store.projects.length === 0) {
          store.setProjects(await window.inknexus.projects.scan())
        }
        store.setPage('projects')
        await new Promise((r) => setTimeout(r, 250))
        const hasBlueBatchImportBtn = Boolean(
          document.querySelector('[data-testid="shelf-batch-import-btn"]')
        )
        if (store.projects[0]) {
          setShelfExportProject(store.projects[0])
        }
        await new Promise((r) => setTimeout(r, 250))
        return {
          hasBlueBatchImportBtn,
          hasZipOption: Boolean(document.body.innerText.includes('完整作品打包 (.zip)'))
        }
      } else if (scene === 'v6-import-wizard') {
        setShelfExportProject(null)
        store.setPage('projects')
        await new Promise((r) => setTimeout(r, 250))
        const importBtn = document.querySelector('[data-testid="shelf-batch-import-btn"]') as HTMLButtonElement | null
        importBtn?.click()
        await new Promise((r) => setTimeout(r, 250))
        const modal = document.querySelector('[data-testid="import-wizard-modal"]')
        const text = modal?.textContent || ''
        return Boolean(modal && !text.includes('多作品零碎素材导入') && !text.includes('内容片段预览'))
      } else if (scene === 'v6-ux-checks') {
        store.setAgentHomeRightOpen(false)
        store.setPage('home')
        // Create clean empty session so we see centered greeting + 4 clean starter buttons
        const emptySess: AgentSessionRecord = {
          id: 'sess_v6_empty',
          title: '新创作会话',
          projectRoots: [],
          permission: {
            scopeMode: 'selected',
            allowedProjectRoots: [],
            autoGrantedProjectRoots: []
          },
          creationParams: {
            mode: 'long-novel',
            subTemplate: 'long-webnovel',
            targetWordCount: 100000,
            reviewMode: 'single',
            writingStyle: 'auto',
            writingStyleCustom: ''
          },
          coordinatorSelection: store.agentSelection,
          messages: [],
          members: [],
          boardMessages: [],
          tasks: [],
          telemetry: null,
          createdAt: Date.now(),
          updatedAt: Date.now()
        }
        store.setAgentSessions([emptySess])
        store.setActiveAgentSessionId(emptySess.id)
        await new Promise((r) => setTimeout(r, 250))

        const defaultRightCollapsed = !useStudioStore.getState().agentHomeRightOpen
        const noOldHeroHeading = !document.body.innerText.includes('Novel Agent 主控台')
        const greetingEl = document.querySelector('[data-testid="welcome-greeting-text"]') as HTMLElement | null
        const hasGreeting = Boolean(greetingEl?.textContent?.trim())
        const welcomeGreetingFontSizePx = greetingEl ? parseFloat(getComputedStyle(greetingEl).fontSize) : 0
        const starterButtons = Array.from(document.querySelectorAll('[data-testid^="starter-card-"]')).map((el) =>
          el.textContent?.trim()
        )
        const hasFourCleanStarters =
          starterButtons.length === 4 &&
          starterButtons.includes('长网文') &&
          starterButtons.includes('超短篇') &&
          starterButtons.includes('漫剧剧本') &&
          starterButtons.includes('长小说')
        const writingSettingsHiddenBeforeConfirm =
          !document.querySelector('[data-testid="writing-settings-trigger"]') &&
          !document.querySelector('[data-testid="creation-spec-summary-bar"]')
        const card1 = document.querySelector('[data-testid="starter-card-long-webnovel"]') as HTMLButtonElement | null
        card1?.click()
        await new Promise((r) => setTimeout(r, 120))
        const ta = document.querySelector('[data-testid="composer-textarea"]') as HTMLTextAreaElement | null
        const ghostPlaceholderOk = Boolean(ta && ta.value === '' && ta.placeholder.includes('点子'))

        // Open permission popover briefly to inspect layout
        const permBtn = document.querySelector('[data-testid="permission-menu-trigger"]') as HTMLButtonElement | null
        permBtn?.click()
        await new Promise((r) => setTimeout(r, 150))
        const permPopoverOpen = Boolean(document.querySelector('[data-testid="permission-menu-popover"]'))
        permBtn?.click()

        // Navigate away & back and verify right sidebar remembers collapsed state + no radar tab
        const noRadarNav = !Array.from(document.querySelectorAll('aside button')).some((b) =>
          b.textContent?.includes('市场雷达')
        )
        store.setPage('projects')
        await new Promise((r) => setTimeout(r, 150))
        store.setPage('home')
        await new Promise((r) => setTimeout(r, 150))
        const rememberedCollapsed = !useStudioStore.getState().agentHomeRightOpen

        // Check Settings -> Local Agents path overflow
        setSettingsTab('agents')
        store.setPage('settings')
        if (store.localAgents.length === 0) {
          store.setLocalAgents(await window.inknexus.agents.discover())
        }
        await new Promise((r) => setTimeout(r, 250))
        const cliPathNodes = Array.from(document.querySelectorAll('[data-testid^="cli-path-"]'))
        const noCliPathOverflow = cliPathNodes.every((el) => el.scrollWidth <= el.clientWidth + 2)

        return {
          defaultRightCollapsed,
          noOldHeroHeading,
          hasGreeting,
          welcomeGreetingFontSizePx,
          hasFourCleanStarters,
          starterButtons,
          writingSettingsHiddenBeforeConfirm,
          ghostPlaceholderOk,
          permPopoverOpen,
          noRadarNav,
          rememberedCollapsed,
          noCliPathOverflow
        }
      } else if (scene === 'v6-settings-6skills') {
        store.setSkillRegistry(await window.inknexus.skills.registry())
        setSettingsTab('skills')
        store.setPage('settings')
        await new Promise((r) => setTimeout(r, 300))
        return useStudioStore.getState().skillRegistry.length
      } else if (scene === 'v6-api-modal') {
        setSettingsTab('apis')
        store.setPage('settings')
        await new Promise((r) => setTimeout(r, 200))
        const btn = document.querySelector('[data-testid^="api-config-btn-"]') as HTMLButtonElement | null
        btn?.click()
        await new Promise((r) => setTimeout(r, 150))
        return Boolean(document.querySelector('[data-testid="api-config-modal"]'))
      } else if (scene === 'v6-sidebar-updates') {
        store.setStartupUpdateInfo(
          {
            currentVersion: '2.0.0',
            latestVersion: '2.1.0',
            hasUpdate: true,
            releaseNotes: '- 支持后台自动下载并在下次重启或立即重启安装\n- Skill 一键更新与既有对话版本隔离',
            releaseUrl: 'https://github.com/LilHaopeng/inknexus-studio/releases',
            checkedAt: Date.now()
          },
          [
            {
              id: 'story-world-architect',
              name: '小说世界观架构师',
              repoOwner: 'LilHaopeng',
              repoName: 'story-world-architect',
              repoUrl: 'https://github.com/LilHaopeng/story-world-architect',
              localVersion: '1.0.0',
              remoteVersion: '1.1.0',
              hasUpdate: true,
              summary: '世界观架构',
              scripts: []
            },
            {
              id: 'webnovel-long-studio',
              name: '商业连载长篇网文创作室',
              repoOwner: 'LilHaopeng',
              repoName: 'webnovel-long-studio',
              repoUrl: 'https://github.com/LilHaopeng/webnovel-long-studio',
              localVersion: '1.0.0',
              remoteVersion: '1.1.0',
              hasUpdate: true,
              summary: '商业连载',
              scripts: []
            }
          ]
        )
        store.setPendingAppUpdate({
          version: '2.1.0',
          installerPath: 'C:\\Temp\\Setup-2.1.0.exe',
          assetName: '墨枢 InkNexus Studio Setup 2.1.0.exe',
          downloadedAt: Date.now()
        })
        store.setPage('home')
        await new Promise((r) => setTimeout(r, 250))
        return {
          hasSidebarCard: Boolean(document.querySelector('[data-testid="sidebar-update-card"]')),
          hasRestartBtn: Boolean(document.querySelector('[data-testid="sidebar-app-restart-btn"]')),
          hasSkillBtn: Boolean(document.querySelector('[data-testid="sidebar-skill-update-btn"]'))
        }
      } else if (scene === 'v6-close-modal') {
        setCloseModalOpen(true)
        await new Promise((r) => setTimeout(r, 150))
        const visible = Boolean(document.querySelector('[data-testid="close-confirm-modal"]'))
        setCloseModalOpen(false)
        await new Promise((r) => setTimeout(r, 80))
        return { opened: visible }
      } else if (scene === 'v6-onboarding-step1') {
        setOnboardingOpen(true)
        await new Promise((r) => setTimeout(r, 220))
        return {
          opened: Boolean(document.querySelector('[data-testid="connection-onboarding-modal"]')),
          hasStep1: Boolean(document.querySelector('[data-testid="onboarding-step-1"]')),
          hasWorkspaceInput: Boolean(document.querySelector('[data-testid="onboarding-workspace-input"]')),
          hasPickFolderBtn: Boolean(document.querySelector('[data-testid="onboarding-pick-folder-btn"]')),
          hasResetFolderBtn: Boolean(document.querySelector('[data-testid="onboarding-reset-folder-btn"]')),
          hasSkipBtn: Boolean(document.querySelector('[data-testid="onboarding-skip-btn"]'))
        }
      } else if (scene === 'v6-onboarding-modal') {
        setOnboardingOpen(true)
        await new Promise((r) => setTimeout(r, 220))
        const modal = document.querySelector('[data-testid="connection-onboarding-modal"]')
        const hasStep1 = Boolean(document.querySelector('[data-testid="onboarding-step-1"]'))
        const hasPickFolderBtn = Boolean(document.querySelector('[data-testid="onboarding-pick-folder-btn"]'))
        const nextBtn = document.querySelector('[data-testid="onboarding-next-btn"]') as HTMLButtonElement | null
        nextBtn?.click()
        await new Promise((r) => setTimeout(r, 260))
        const hasStep2 = Boolean(document.querySelector('[data-testid="onboarding-step-2"]'))
        const hasCliTab = Boolean(document.querySelector('[data-testid="onboarding-tab-cli"]'))
        const hasApiTab = Boolean(document.querySelector('[data-testid="onboarding-tab-api"]'))
        const hasBridgeToggle = Boolean(document.querySelector('[data-testid="onboarding-bridge-toggle"]'))
        const hasFinishBtn = Boolean(document.querySelector('[data-testid="onboarding-finish-btn"]'))
        const apiTabBtn = document.querySelector('[data-testid="onboarding-tab-api"]') as HTMLButtonElement | null
        apiTabBtn?.click()
        await new Promise((r) => setTimeout(r, 150))
        const hasApiKeyInput = Boolean(document.querySelector('[data-testid="onboarding-api-key-input"]'))
        const hasSparkPreset = Boolean(document.querySelector('[data-testid="onboarding-api-card-api-spark"]'))
        const hasModelSelect = Boolean(document.querySelector('[data-testid="onboarding-api-model-select"]'))
        const hasTestApiBtn = Boolean(document.querySelector('[data-testid="onboarding-test-api-btn"]'))
        const step1Btn = document.querySelector('[data-testid="onboarding-step-1-btn"]') as HTMLButtonElement | null
        step1Btn?.click()
        await new Promise((r) => setTimeout(r, 120))
        const backtrackStep1Ok = Boolean(document.querySelector('[data-testid="onboarding-step-1"]'))
        const step2Btn = document.querySelector('[data-testid="onboarding-step-2-btn"]') as HTMLButtonElement | null
        step2Btn?.click()
        await new Promise((r) => setTimeout(r, 150))
        return {
          opened: Boolean(modal),
          hasStep1,
          hasPickFolderBtn,
          hasStep2,
          hasApiTab,
          hasCliTab,
          hasBridgeToggle,
          hasFinishBtn,
          hasApiKeyInput,
          hasSparkPreset,
          hasModelSelect,
          hasTestApiBtn,
          backtrackStep1Ok,
          hasSkipBtn: Boolean(document.querySelector('[data-testid="onboarding-skip-btn"]'))
        }
      }
    }
  })

  const handleOpenJobInWorkbench = async (job: SwarmJob) => {
    await launchProject({
      projectRoot: job.config.projectRoot,
      entryRelPath: job.config.targetRelPath
    })
  }

  return (
    <div
      data-theme={resolvedTheme}
      data-effects={config?.effectsMode ?? 'full'}
      className="flex h-screen w-screen flex-col overflow-hidden bg-appbg font-sans text-text-primary select-none"
    >
      <AuroraBackdrop intensity={page === 'home' ? 'hero' : 'subtle'} />
      <Toaster position="top-right" richColors />

      <div className="relative z-10 flex min-h-0 flex-1 overflow-hidden">
        <GlobalNav />

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
          <TitleBar
            onOpenExport={() => setExportModalOpen(true)}
            onOpenVersions={() => setVersionDrawerOpen(true)}
            onOpenOnboarding={() => setOnboardingOpen(true)}
          />

          <main className="relative min-h-0 flex-1 overflow-hidden">
            {page === 'home' && <AgentHomePage onLaunchProject={launchProject} />}

            {page === 'workbench' && (
              <Workbench
                versionDrawerOpen={versionDrawerOpen}
                setVersionDrawerOpen={setVersionDrawerOpen}
                exportModalOpen={exportModalOpen}
                setExportModalOpen={setExportModalOpen}
              />
            )}

            {page === 'swarm' && (
              <SwarmQueuePage
                onOpenJobInWorkbench={handleOpenJobInWorkbench}
                onOpenProjectInWorkbench={(projectRoot, entryRelPath) =>
                  void launchProject({ projectRoot, entryRelPath })
                }
              />
            )}

            {page === 'projects' && (
              <div className="relative z-10 h-full overflow-y-auto px-8 py-6">
                <div className="mx-auto max-w-6xl space-y-5">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h1 className="text-2xl font-bold text-text-primary">我的作品书架（{projects.length} 部）</h1>
                    <div className="flex flex-wrap items-center gap-2.5">
                      <select
                        value={categoryFilter}
                        onChange={(e) => setCategoryFilter(e.target.value as 'all' | ProjectCategory)}
                        className="h-8 rounded-xl border border-border bg-surface-raised px-3 text-xs text-text-primary outline-none focus:border-accent"
                      >
                        <option value="all">全部分类 ({projects.length})</option>
                        <option value="long-novel">
                          长文小说 ({projects.filter((p) => p.category === 'long-novel').length})
                        </option>
                        <option value="short-webnovel">
                          短篇网文 ({projects.filter((p) => p.category === 'short-webnovel').length})
                        </option>
                        <option value="drama-script">
                          AI 剧本 ({projects.filter((p) => p.category === 'drama-script').length})
                        </option>
                        <option value="unclassified">
                          未分类 ({projects.filter((p) => p.category === 'unclassified').length})
                        </option>
                      </select>

                      <div className="flex h-8 items-center gap-2 rounded-xl border border-border bg-surface-raised px-3 text-xs">
                        <Search className="h-3.5 w-3.5 text-text-muted" />
                        <input
                          type="text"
                          value={projectSearch}
                          onChange={(e) => setProjectSearch(e.target.value)}
                          placeholder="搜索作品名或路径..."
                          className="w-48 bg-transparent outline-none"
                        />
                      </div>

                      <button
                        type="button"
                        data-testid="shelf-batch-import-btn"
                        onClick={() => setShelfImportOpen(true)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[#2563EB] px-3.5 text-xs font-semibold text-white shadow-sm transition hover:bg-[#1D4ED8]"
                      >
                        <FolderUp className="h-3.5 w-3.5" />
                        <span>批量导入与归档</span>
                      </button>
                    </div>
                  </div>
                  <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
                    {projects
                      .filter((p) => categoryFilter === 'all' || p.category === categoryFilter)
                      .filter(
                        (p) =>
                          !projectSearch ||
                          p.title.toLowerCase().includes(projectSearch.toLowerCase()) ||
                          p.rootPath.toLowerCase().includes(projectSearch.toLowerCase())
                      )
                      .map((p) => {
                        const liveWork = getProjectLiveWork(p.rootPath, agentSessions, activeWorks)
                        const isWorking = Boolean(liveWork && liveWork.stage !== 'idle')
                        const stageText =
                          liveWork?.stage === 'writing'
                            ? '写作中'
                            : liveWork?.stage === 'reviewing'
                              ? '审查中'
                              : liveWork?.stage === 'revising'
                                ? '修稿中'
                                : liveWork?.stage === 'completing'
                                  ? '补全中'
                                  : liveWork?.stage === 'planning'
                                    ? '构思中'
                                    : ''

                        const categoryBadge =
                          p.category === 'unclassified'
                            ? '未分类'
                            : p.category === 'short-webnovel'
                              ? '短篇网文'
                              : p.category === 'drama-script'
                                ? 'AI 剧本'
                                : '长文小说'

                        return (
                          <div
                            key={p.id}
                            className={`glass-card flex flex-col justify-between p-4 transition ${
                              isWorking ? 'active-work-card' : ''
                            }`}
                          >
                            <div>
                              <div className="flex items-start justify-between gap-2">
                                <span className="truncate text-sm font-semibold text-text-primary">{p.title}</span>
                                <div className="flex shrink-0 items-center gap-1">
                                  {isWorking && stageText && (
                                    <span className="inline-flex items-center gap-1 rounded-full bg-accent px-2 py-0.5 text-[0.75rem] font-medium text-on-accent">
                                      <Sparkles className="h-2.5 w-2.5 animate-pulse" />
                                      {stageText}
                                    </span>
                                  )}
                                  <span
                                    className={`rounded-md px-2 py-0.5 text-[0.75rem] font-medium ${
                                      p.category === 'unclassified'
                                        ? 'border border-warning/40 bg-warning-soft text-warning'
                                        : 'bg-accent-soft text-accent'
                                    }`}
                                  >
                                    {categoryBadge}
                                  </span>
                                </div>
                              </div>
                              <div className="mt-1 truncate text-xs text-text-muted">{p.rootPath}</div>
                              <div className="mt-2 text-xs text-text-secondary">
                                {p.chapterCount} 篇正文 · {p.wordCount.toLocaleString()} 字
                              </div>

                              {p.category === 'unclassified' && (
                                <div className="mt-2.5 flex items-center gap-2">
                                  <span className="text-xs text-text-muted">归类：</span>
                                  <select
                                    defaultValue=""
                                    onChange={async (e) => {
                                      const val = e.target.value as Exclude<ProjectCategory, 'unclassified'> | ''
                                      if (!val) return
                                      e.target.value = ''
                                      const editing = useStudioStore.getState().activeProject?.id === p.id
                                      if (editing && !(await flushEditor())) return
                                      try {
                                        const updatedList = await window.inknexus.projects.classify(p.rootPath, val)
                                        if (useStudioStore.getState().activeProject?.id === p.id) setActiveProject(null)
                                        setProjects(updatedList)
                                      } catch (err) {
                                        toast.error(err instanceof Error ? err.message : String(err))
                                        return
                                      }
                                      toast.success(
                                        `已将《${p.title}》归类并迁移至「${
                                          val === 'long-novel'
                                            ? '长文小说'
                                            : val === 'short-webnovel'
                                              ? '短篇网文'
                                              : 'AI 剧本'
                                        }」`
                                      )
                                    }}
                                    className="h-6 rounded-lg border border-border bg-surface px-2 text-xs text-text-primary outline-none focus:border-accent"
                                  >
                                    <option value="">选择目标分类...</option>
                                    <option value="long-novel">长文小说</option>
                                    <option value="short-webnovel">短篇网文</option>
                                    <option value="drama-script">AI 剧本</option>
                                  </select>
                                </div>
                              )}
                            </div>

                            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void window.inknexus.projects.openFolder(p.rootPath)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs text-text-secondary hover:border-accent"
                                >
                                  <FolderOpen className="h-3.5 w-3.5" />
                                  目录
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setShelfExportProject(p)}
                                  className="inline-flex items-center gap-1 rounded-lg border border-border px-2 py-1.5 text-xs text-text-secondary hover:border-accent hover:text-accent"
                                >
                                  <Download className="h-3.5 w-3.5" />
                                  导出
                                </button>
                              </div>
                              <button
                                type="button"
                                onClick={() => void launchProject({ projectRoot: p.rootPath })}
                                className="inline-flex items-center gap-1 rounded-lg bg-accent px-3 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                              >
                                <BookOpen className="h-3.5 w-3.5" />
                                进入工作台
                              </button>
                            </div>
                          </div>
                        )
                      })}
                  </div>
                </div>
              </div>
            )}

            {page === 'settings' && (
              <SettingsPage
                initialTab={settingsTab}
                onOpenOnboarding={() => setOnboardingOpen(true)}
              />
            )}
          </main>
        </div>
      </div>

      <CloseConfirmModal
        open={closeModalOpen}
        onCancel={() => setCloseModalOpen(false)}
        onConfirm={async (action, remember) => {
          if (action === 'exit' && !(await flushEditor())) return
          setCloseModalOpen(false)
          if (remember) {
            setConfig(await window.inknexus.config.save({ closeBehavior: action }))
            toast.info(action === 'minimize-to-tray' ? '已记住：关闭时最小化至系统托盘（可在设置修改）' : '已记住：点击关闭直接退出')
          }
          await window.inknexus.window.confirmClose(action, remember)
        }}
      />

      <ConnectionOnboardingModal
        open={onboardingOpen}
        onClose={() => setOnboardingOpen(false)}
      />

      <CommandPalette
        open={commandOpen}
        onClose={() => setCommandOpen(false)}
        onOpenProject={async (projectRoot) => {
          await launchProject({ projectRoot })
        }}
      />

      <ExportModal
        open={Boolean(shelfExportProject)}
        onClose={() => setShelfExportProject(null)}
        project={shelfExportProject}
      />

      {shelfImportOpen && (
        <ImportWizardModal
          open={shelfImportOpen}
          initialTab="batch"
          archiveMode
          onClose={() => setShelfImportOpen(false)}
          onConfirmBatch={async ({ items }) => {
            setShelfImportOpen(false)
            try {
              const res = await window.inknexus.importer.archiveBatchToUnclassified(items)
              const refreshed = await window.inknexus.projects.scan()
              setProjects(refreshed)
              const archivedRoots = res.archivedProjects.map((p) => p.rootPath)
              if (!archivedRoots.length) throw new Error('没有可供读取的归档作品')
              const titleList =
                res.archivedProjects.map((p) => `《${p.title}》`).join('、') ||
                `${items.length} 份文件`
              const launchPrompt = [
                `我刚刚上传并导入了以下作品：${titleList}（共 ${items.length} 份素材，已归档至工作区）。`,
                `请读取这些作品或素材的关键信息，概括现有进度，并和我讨论接下来的创作/扩写/精修计划。`
              ].join('\n')
              useStudioStore.getState().setPendingShelfLaunch({
                title: titleList,
                prompt: launchPrompt,
                projectRoots: archivedRoots
              })
              setPage('home')
              toast.success(`已归档 ${titleList}，正在打开新对话...`)
            } catch (err) {
              toast.error(`上传归档失败：${err instanceof Error ? err.message : String(err)}`)
            }
          }}
        />
      )}
    </div>
  )
}
