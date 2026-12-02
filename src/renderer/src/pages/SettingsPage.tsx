import React, { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'
import { toast } from 'sonner'
import type {
  AgentBackendInfo,
  AgentBridgePaths,
  ApiProviderConfig,
  AppDataStorageReport,
  AppLocale,
  AppUpdateInfo,
  BusySendMode,
  CloseBehavior,
  DiscoveredApiModel,
  ProjectSummary,
  ReasoningLevel,
  SkillId,
  SkillRegistryItem,
  ThemeMode,
  UiScaleMode,
  WebSearchProviderId,
  WebSearchSettingsSummary
} from '@shared/types'
import { useStudioStore } from '../store/useStudioStore'
import { LOCALE_OPTIONS, useI18n } from '../i18n'
import { buildAgentBridgeRepairPrompt, getAuthStateBadgeMeta } from '@shared/agent-connect'
import { REASONING_LABELS, REASONING_ORDER, REASONING_SHORT_LABELS, sortReasoningLevels } from '@shared/model-families'
import {
  AlertTriangle,
  BookOpenCheck,
  CheckCircle2,
  Copy,
  Cpu,
  Download,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderSearch,
  Github,
  Globe,
  HardDrive,
  KeyRound,
  Palette,
  Plus,
  RefreshCw,
  Scale,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X
} from 'lucide-react'

export type SettingsTab = 'appearance' | 'agents' | 'apis' | 'skills' | 'storage' | 'updater' | 'licenses'

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

function renderInlineClean(text: string): React.ReactNode {
  const parts = text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**')) {
      return (
        <strong key={idx} className="font-semibold text-text-primary">
          {part.slice(2, -2)}
        </strong>
      )
    }
    if (part.startsWith('`') && part.endsWith('`')) {
      return (
        <span
          key={idx}
          className="mx-0.5 rounded bg-accent-soft/60 px-1.5 py-0.5 font-mono text-xs text-accent"
        >
          {part.slice(1, -1)}
        </span>
      )
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>
  })
}

const CleanLicenseDocument: React.FC<{ raw: string }> = ({ raw }) => {
  const lines = raw.split(/\r?\n/)
  const elements: React.ReactNode[] = []
  let i = 0

  while (i < lines.length) {
    const trimmed = lines[i].trim()
    if (!trimmed) {
      i += 1
      continue
    }

    if (trimmed.startsWith('```')) {
      i += 1
      const blockLines: string[] = []
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        blockLines.push(lines[i])
        i += 1
      }
      i += 1
      elements.push(
        <div
          key={`code-${i}`}
          className="rounded-xl border border-border bg-surface p-4 text-xs leading-relaxed text-text-secondary whitespace-pre-wrap"
        >
          {blockLines.join('\n')}
        </div>
      )
      continue
    }

    if (trimmed.startsWith('|')) {
      const tableLines: string[] = []
      while (i < lines.length && lines[i].trim().startsWith('|')) {
        tableLines.push(lines[i].trim())
        i += 1
      }
      const parsedRows = tableLines
        .filter((row) => !/^\|[\s\-:|]+\|$/.test(row))
        .map((row) =>
          row
            .split('|')
            .slice(1, -1)
            .map((cell) => cell.trim())
        )
      if (parsedRows.length > 0) {
        const [header, ...body] = parsedRows
        elements.push(
          <div key={`tbl-${i}`} className="overflow-x-auto rounded-xl border border-border bg-surface">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-border bg-surface-raised/80 text-text-primary">
                <tr>
                  {header.map((h, colIdx) => (
                    <th key={colIdx} className="px-3.5 py-2.5 font-semibold">
                      {renderInlineClean(h)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-border/60">
                {body.map((row, rowIdx) => (
                  <tr key={rowIdx} className="hover:bg-surface-raised/40">
                    {row.map((cell, colIdx) => (
                      <td key={colIdx} className="px-3.5 py-2 text-text-secondary">
                        {renderInlineClean(cell)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      }
      continue
    }

    if (trimmed.startsWith('# ')) {
      elements.push(
        <h2 key={`h1-${i}`} className="text-base font-bold text-text-primary">
          {renderInlineClean(trimmed.slice(2))}
        </h2>
      )
      i += 1
      continue
    }

    if (trimmed.startsWith('## ')) {
      elements.push(
        <h3 key={`h2-${i}`} className="border-b border-border/70 pb-1.5 pt-2 text-sm font-semibold text-accent">
          {renderInlineClean(trimmed.slice(3))}
        </h3>
      )
      i += 1
      continue
    }

    if (trimmed.startsWith('### ')) {
      elements.push(
        <h4 key={`h3-${i}`} className="pt-1 text-xs font-semibold text-text-primary">
          {renderInlineClean(trimmed.slice(4))}
        </h4>
      )
      i += 1
      continue
    }

    if (trimmed.startsWith('- ') || trimmed.startsWith('* ')) {
      const bullets: string[] = []
      while (i < lines.length && (lines[i].trim().startsWith('- ') || lines[i].trim().startsWith('* '))) {
        bullets.push(lines[i].trim().slice(2))
        i += 1
      }
      elements.push(
        <ul key={`ul-${i}`} className="space-y-1.5 pl-4 text-xs text-text-secondary">
          {bullets.map((b, idx) => (
            <li key={idx} className="flex items-start gap-2">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
              <span className="leading-relaxed">{renderInlineClean(b)}</span>
            </li>
          ))}
        </ul>
      )
      continue
    }

    if (trimmed === '---' || trimmed === '***') {
      i += 1
      continue
    }

    elements.push(
      <p key={`p-${i}`} className="text-xs leading-relaxed text-text-secondary">
        {renderInlineClean(trimmed)}
      </p>
    )
    i += 1
  }

  return <div className="space-y-3">{elements}</div>
}

export const SettingsPage: React.FC<{
  initialTab?: SettingsTab
  onOpenOnboarding?: () => void
}> = ({ initialTab = 'appearance', onOpenOnboarding }) => {
  const {
    config,
    setConfig,
    localAgents,
    setLocalAgents,
    apiConfigs,
    setApiConfigs,
    projects,
    setProjects,
    activeProject,
    setActiveProject,
    skillRegistry,
    setSkillRegistry,
    appInfo,
    startupAppUpdate,
    pendingAppUpdate,
    setPendingAppUpdate,
    appUpdateDownloadStatus,
    appUpdateProgress,
    setAppUpdateDownloadState
  } = useStudioStore()

  const { t } = useI18n()
  const [tab, setTab] = useState<SettingsTab>(initialTab)
  const [syncingBuiltinSkills, setSyncingBuiltinSkills] = useState(false)
  const [testingAgent, setTestingAgent] = useState<string | null>(null)
  const [editingApi, setEditingApi] = useState<ApiProviderConfig | null>(null)
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [endpointInput, setEndpointInput] = useState('')
  const [baseUrlInput, setBaseUrlInput] = useState('')
  const [modelsList, setModelsList] = useState<string[]>([])
  const [selectedPrimaryModel, setSelectedPrimaryModel] = useState('')
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredApiModel[]>([])
  const [manualModelInput, setManualModelInput] = useState('')
  const [fetchingModels, setFetchingModels] = useState(false)
  const [contextWindowInput, setContextWindowInput] = useState('')
  const [customReasoningMode, setCustomReasoningMode] = useState<'auto' | 'custom'>('auto')
  const [customReasoningLevels, setCustomReasoningLevels] = useState<ReasoningLevel[]>(['off', 'low', 'medium', 'high'])
  const [testingApiId, setTestingApiId] = useState<string | null>(null)

  const [storageReport, setStorageReport] = useState<AppDataStorageReport | null>(null)
  const [deleteTargetProject, setDeleteTargetProject] = useState<ProjectSummary | null>(null)
  const [deletingProject, setDeletingProject] = useState(false)

  const [updateInfo, setUpdateInfo] = useState<AppUpdateInfo | null>(null)
  const [checkingUpdate, setCheckingUpdate] = useState(false)
  const [licenseText, setLicenseText] = useState('')
  const [skillBusyId, setSkillBusyId] = useState<SkillId | null>(null)
  const [importingLocalSkill, setImportingLocalSkill] = useState(false)
  const [showGithubSkillInput, setShowGithubSkillInput] = useState(false)
  const [githubSkillRepo, setGithubSkillRepo] = useState('')
  const [installingGithubSkill, setInstallingGithubSkill] = useState(false)
  const [showCreateSkillModal, setShowCreateSkillModal] = useState(false)
  const [customSkillId, setCustomSkillId] = useState('')
  const [customSkillName, setCustomSkillName] = useState('')
  const [customSkillDesc, setCustomSkillDesc] = useState('')
  const [customSkillContent, setCustomSkillContent] = useState('')
  const [creatingCustomSkill, setCreatingCustomSkill] = useState(false)
  const [bridgePaths, setBridgePaths] = useState<AgentBridgePaths | null>(null)
  const [webSearchSummary, setWebSearchSummary] = useState<WebSearchSettingsSummary | null>(null)
  const [webSearchProviderInput, setWebSearchProviderInput] = useState<WebSearchProviderId>('auto')
  const [tavilyKeyInput, setTavilyKeyInput] = useState('')
  const [serperKeyInput, setSerperKeyInput] = useState('')
  const [bochaKeyInput, setBochaKeyInput] = useState('')
  const [savingWebSearch, setSavingWebSearch] = useState(false)

  useEffect(() => {
    setTab(initialTab)
  }, [initialTab])

  const loadStorage = async () => {
    const [rep, scanned] = await Promise.all([window.inknexus.storage.report(), window.inknexus.projects.scan()])
    setStorageReport(rep)
    setProjects(scanned)
  }

  useEffect(() => {
    if (tab === 'storage') {
      void loadStorage()
    } else if (tab === 'licenses' && !licenseText) {
      void window.inknexus.storage.getLicenses().then(setLicenseText)
    } else if (tab === 'skills') {
      void window.inknexus.skills.registry().then(setSkillRegistry)
    } else if (tab === 'agents' && !bridgePaths) {
      void window.inknexus.agents.getBridgePaths().then(setBridgePaths)
    } else if (tab === 'apis') {
      if (!bridgePaths) {
        void window.inknexus.agents.getBridgePaths().then(setBridgePaths)
      }
      void window.inknexus.agents
        .getWebSearchConfig?.()
        .then((summary) => {
          if (summary) {
            setWebSearchSummary(summary)
            setWebSearchProviderInput(summary.provider)
          }
        })
        .catch(() => {})
    }
  }, [tab, licenseText, skillRegistry.length, setSkillRegistry, bridgePaths])

  const handleSaveConfig = async (patch: Partial<NonNullable<typeof config>>) => {
    const updated = await window.inknexus.config.save(patch)
    setConfig(updated)
    if (patch.workspaceRoot !== undefined) {
      const scanned = await window.inknexus.projects.scan(updated.workspaceRoot).catch(() => [])
      setProjects(scanned)
    }
    toast.success('设置已保存')
  }

  const handleRediscoverAgents = async () => {
    const list = await window.inknexus.agents.discover()
    setLocalAgents(list)
    const authedCount = list.filter((a) => a.status === 'available' && a.authState === 'authenticated').length
    const availCount = list.filter((a) => a.status === 'available').length
    toast.success(`已完成本地 Agent 探测（检测到 ${availCount} 项，其中 ${authedCount} 项已登录可用）`)
  }

  const handleTestLocal = async (agent: AgentBackendInfo) => {
    setTestingAgent(agent.id)
    const res = await window.inknexus.agents.testLocal(agent)
    setTestingAgent(null)
    const nextAuth: AgentBackendInfo['authState'] =
      res.authState === 'authenticated'
        ? 'authenticated'
        : res.authState === 'needs-login'
          ? 'needs-login'
          : 'unknown'
    setLocalAgents(
      localAgents.map((a) =>
        a.id === agent.id ? { ...a, authState: nextAuth, authHint: res.message } : a
      )
    )
    if (res.ok) toast.success(`${agent.name}：${res.message}`)
    else toast.error(`${agent.name}：${res.message}`)
  }

  const handleLaunchCliLogin = async (agent: AgentBackendInfo) => {
    const res = await window.inknexus.agents.launchLogin(agent)
    if (res.ok) toast.info(res.message)
    else toast.error(res.message)
  }

  const handlePickCliExecutable = async (agent: AgentBackendInfo) => {
    try {
      const res = await window.inknexus.agents.pickExecutable(agent.id)
      if (res.canceled) return
      if (res.agents) {
        setLocalAgents(res.agents)
      } else {
        const list = await window.inknexus.agents.discover()
        setLocalAgents(list)
      }
      toast.success(`已为「${agent.name}」绑定可执行文件：${res.executablePath}`)
    } catch (err) {
      toast.error(`绑定路径失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  useEffect(() => {
    if (!editingApi) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setEditingApi(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [editingApi])

  const openEditApi = (item: ApiProviderConfig) => {
    setEditingApi(item)
    setApiKeyInput('')
    setEndpointInput(item.endpointId ?? '')
    setBaseUrlInput(item.baseUrl)
    setModelsList([...item.models])
    setSelectedPrimaryModel(item.models[0] ?? '')
    setDiscoveredModels([])
    setManualModelInput('')
    setContextWindowInput(item.contextWindowTokens ? String(item.contextWindowTokens) : '')
    if (item.customSupportedReasoning && item.customSupportedReasoning.length > 0) {
      setCustomReasoningMode('custom')
      setCustomReasoningLevels(sortReasoningLevels(item.customSupportedReasoning))
    } else {
      setCustomReasoningMode('auto')
      setCustomReasoningLevels(
        sortReasoningLevels(
          item.supportedReasoning && item.supportedReasoning.length > 0
            ? item.supportedReasoning
            : ['off', 'low', 'medium', 'high']
        )
      )
    }
  }

  const handleSaveApi = async () => {
    if (!editingApi) return
    const manualClean = manualModelInput.trim()
    const baseModels = manualClean && !modelsList.includes(manualClean)
      ? [...modelsList, manualClean]
      : modelsList
    const primary = selectedPrimaryModel || baseModels[0] || ''
    const orderedModels = primary
      ? [primary, ...baseModels.filter((m) => m !== primary)]
      : baseModels
    const parsedWindow = Number(contextWindowInput.trim())
    const contextWindowTokens =
      contextWindowInput.trim() && Number.isFinite(parsedWindow) && parsedWindow > 0
        ? Math.round(parsedWindow)
        : null
    const updated = await window.inknexus.agents.saveApi(editingApi.presetId, {
      ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
      endpointId: endpointInput.trim() || undefined,
      baseUrl: baseUrlInput.trim(),
      models: orderedModels,
      supportedReasoning:
        customReasoningMode === 'custom' && customReasoningLevels.length > 0
          ? sortReasoningLevels(customReasoningLevels)
          : null,
      contextWindowTokens,
      enabled: Boolean(apiKeyInput.trim() || editingApi.hasApiKey)
    })
    setApiConfigs(updated)
    setEditingApi(null)
    toast.success(`已保存 ${editingApi.name}`)
  }

  const mergeFetchedModels = (fetched: DiscoveredApiModel[], currentModels: string[]): string[] => {
    return Array.from(new Set([...currentModels, ...fetched.map((m) => m.id)]))
  }

  const handleTestApi = async (presetId: string) => {
    setTestingApiId(presetId)
    try {
      if (editingApi && editingApi.presetId === presetId) {
        const savedList = await window.inknexus.agents.saveApi(presetId, {
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          endpointId: endpointInput.trim() || undefined,
          baseUrl: baseUrlInput.trim(),
          ...(modelsList.length > 0 ? { models: modelsList } : {}),
          enabled: Boolean(apiKeyInput.trim() || editingApi.hasApiKey)
        })
        setApiConfigs(savedList)
        const refreshed = savedList.find((a: ApiProviderConfig) => a.presetId === presetId)
        if (refreshed) setEditingApi(refreshed)
      }
      const res = await window.inknexus.agents.testApi(
        presetId,
        editingApi?.presetId === presetId ? selectedPrimaryModel || undefined : undefined
      )
      const fetched = res.discoveredModels ?? []
      if (res.ok && fetched.length > 0) {
        setDiscoveredModels(fetched)
        setModelsList((prev) => {
          const next = mergeFetchedModels(fetched, prev)
          if (!selectedPrimaryModel && next[0]) {
            setSelectedPrimaryModel(next[0])
          }
          void window.inknexus.agents
            .saveApi(presetId, { models: next, enabled: true })
            .then(setApiConfigs)
            .catch(() => {})
          return next
        })
        toast.success(`${res.message}（已读取 ${fetched.length} 个模型）`)
      } else if (res.ok) {
        toast.success(res.message)
      } else {
        toast.error(res.message)
      }
    } finally {
      setTestingApiId(null)
    }
  }

  const handleFetchModelsInModal = async () => {
    if (!editingApi) return
    setFetchingModels(true)
    try {
      if (apiKeyInput.trim() || baseUrlInput.trim()) {
        const savedList = await window.inknexus.agents.saveApi(editingApi.presetId, {
          ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
          endpointId: endpointInput.trim() || undefined,
          baseUrl: baseUrlInput.trim(),
          enabled: Boolean(apiKeyInput.trim() || editingApi.hasApiKey)
        })
        setApiConfigs(savedList)
      }
      const res = await window.inknexus.agents.fetchApiModels(editingApi.presetId)
      if (!res.ok) {
        toast.error(res.message || '拉取模型列表失败，可手动添加模型 ID')
        return
      }
      if (res.models.length === 0) {
        toast.info('该接口未返回模型列表，请在下方手动输入模型 ID 添加')
        return
      }
      setDiscoveredModels(res.models)
      const next = mergeFetchedModels(res.models, modelsList)
      setModelsList(next)
      if (!selectedPrimaryModel && next[0]) setSelectedPrimaryModel(next[0])
      const updated = await window.inknexus.agents.saveApi(editingApi.presetId, {
        models: next,
        enabled: Boolean(apiKeyInput.trim() || editingApi.hasApiKey)
      })
      setApiConfigs(updated)
      toast.success(`已同步 ${res.models.length} 个可用模型`)
    } finally {
      setFetchingModels(false)
    }
  }

  const handleAddManualModelInModal = () => {
    const clean = manualModelInput.trim()
    if (!clean) return
    setModelsList((prev) => (prev.includes(clean) ? prev : [...prev, clean]))
    setSelectedPrimaryModel(clean)
    setManualModelInput('')
  }

  const handleExportApiJson = async () => {
    const raw = await window.inknexus.agents.exportApiTemplate()
    await navigator.clipboard.writeText(raw)
    toast.success('脱敏 API 模板已复制到剪贴板')
  }

  const handleImportApiJson = async () => {
    try {
      const text = await navigator.clipboard.readText()
      if (!text.trim()) {
        toast.error('剪贴板为空，请先复制 JSON 模板')
        return
      }
      const next = await window.inknexus.agents.importApiTemplate(text)
      setApiConfigs(next)
      toast.success('已从剪贴板导入 API 配置模板')
    } catch (err) {
      toast.error(`导入失败：${err instanceof Error ? err.message : String(err)}`)
    }
  }

  const handleCheckSkill = async (skillId: SkillId) => {
    setSkillBusyId(skillId)
    try {
      const updatedItem = await window.inknexus.skills.checkUpdate(skillId)
      setSkillRegistry(skillRegistry.map((item) => (item.id === skillId ? updatedItem : item)))
      toast.info(
        updatedItem.hasUpdate
          ? `${updatedItem.name}：发现远端新版 ${updatedItem.remoteVersion || ''}`
          : `${updatedItem.name}：当前已是最新版本`
      )
    } catch (err) {
      toast.error(`检查更新失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSkillBusyId(null)
    }
  }

  const handlePullSkill = async (skillId: SkillId) => {
    setSkillBusyId(skillId)
    try {
      const updatedItem = await window.inknexus.skills.pullUpdate(skillId)
      setSkillRegistry(skillRegistry.map((item) => (item.id === skillId ? updatedItem : item)))
      toast.success(`${updatedItem.name}：已同步最新规范（${updatedItem.localVersion}）`)
    } catch (err) {
      toast.error(`同步规范失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSkillBusyId(null)
    }
  }

  const handleImportLocalSkill = async () => {
    setImportingLocalSkill(true)
    try {
      const pickedPath = await window.inknexus.skills.pickLocal()
      if (!pickedPath) return
      const next = await window.inknexus.skills.importLocal(pickedPath)
      setSkillRegistry(next)
      toast.success('已从本地导入 Skill 规范')
    } catch (err) {
      toast.error(`本地导入失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setImportingLocalSkill(false)
    }
  }

  const handleSyncBuiltinSkills = async () => {
    if (!window.inknexus.skills.syncBuiltin) return
    setSyncingBuiltinSkills(true)
    try {
      const res = await window.inknexus.skills.syncBuiltin()
      setSkillRegistry(res.registry)
      toast.success(
        res.updated.length > 0
          ? `已同步 ${res.updated.length} 项本地内置最新 Skill`
          : '全部本地内置 Skill 均已是最新版本'
      )
    } catch (err) {
      toast.error(`同步内置 Skill 失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSyncingBuiltinSkills(false)
    }
  }

  const handleInstallGithubSkill = async () => {
    const repo = githubSkillRepo.trim()
    if (!repo) {
      toast.error('请输入 GitHub 仓库地址或 owner/repo')
      return
    }
    setInstallingGithubSkill(true)
    try {
      const next = await window.inknexus.skills.installGithub(repo)
      setSkillRegistry(next)
      setGithubSkillRepo('')
      setShowGithubSkillInput(false)
      toast.success('已从 GitHub 安装 Skill 规范')
    } catch (err) {
      toast.error(`GitHub 安装失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setInstallingGithubSkill(false)
    }
  }

  const handleCreateCustomSkill = async () => {
    const id = customSkillId.trim()
    const name = customSkillName.trim()
    const description = customSkillDesc.trim()
    const content = customSkillContent.trim()
    if (!id || !name || !content) {
      toast.error('请填写 Skill ID、显示名称与 Markdown 规则正文')
      return
    }
    if (!/^[a-z0-9][a-z0-9-_]{1,48}$/i.test(id)) {
      toast.error('Skill ID 仅支持字母、数字、中划线或下划线（2-49位）')
      return
    }
    setCreatingCustomSkill(true)
    try {
      const next = await window.inknexus.skills.createCustom({ id, name, description, content })
      setSkillRegistry(next)
      setShowCreateSkillModal(false)
      setCustomSkillId('')
      setCustomSkillName('')
      setCustomSkillDesc('')
      setCustomSkillContent('')
      toast.success(`已创建自定义 Skill：${name}`)
    } catch (err) {
      toast.error(`创建失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setCreatingCustomSkill(false)
    }
  }

  const handleToggleSkillEnabled = async (skill: SkillRegistryItem) => {
    const nextEnabled = skill.enabled === false
    setSkillBusyId(skill.id)
    try {
      const next = await window.inknexus.skills.toggleEnabled(skill.id, nextEnabled)
      setSkillRegistry(next)
      toast.success(`${skill.name} 已${nextEnabled ? '启用' : '停用'}`)
    } catch (err) {
      toast.error(`切换状态失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSkillBusyId(null)
    }
  }

  const handleDeleteCustomSkill = async (skill: SkillRegistryItem) => {
    if (skill.isBuiltin || skill.source === 'builtin') return
    setSkillBusyId(skill.id)
    try {
      const next = await window.inknexus.skills.deleteCustom(skill.id)
      setSkillRegistry(next)
      toast.success(`已移除自定义 Skill：${skill.name}`)
    } catch (err) {
      toast.error(`删除失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setSkillBusyId(null)
    }
  }

  const handleClearTempCachesOnly = async () => {
    const rep = await window.inknexus.storage.clearTempCaches()
    setStorageReport(rep)
    toast.success('已清理临时缓存，正文、聊天记录与批注完整保留')
  }

  const handleConfirmDeleteProject = async () => {
    if (!deleteTargetProject) return
    setDeletingProject(true)
    try {
      const updatedProjects = await window.inknexus.projects.deleteFolder(deleteTargetProject.rootPath)
      setProjects(updatedProjects)
      if (activeProject?.rootPath.toLowerCase() === deleteTargetProject.rootPath.toLowerCase()) {
        setActiveProject(null)
      }
      const rep = await window.inknexus.storage.report()
      setStorageReport(rep)
      toast.success(`已永久删除《${deleteTargetProject.title}》`)
      setDeleteTargetProject(null)
    } catch (err) {
      toast.error(`删除失败：${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setDeletingProject(false)
    }
  }

  const handleCheckAppUpdate = async () => {
    setCheckingUpdate(true)
    try {
      const info = await window.inknexus.updater.check()
      setUpdateInfo(info)
    } catch (err) {
      const raw = err instanceof Error ? err.message : String(err)
      const clean = raw.replace(/^Error invoking remote method '[^']+':\s*(?:Error:\s*)?/i, '')
      toast.error(`检查更新失败：${clean}`)
    } finally {
      setCheckingUpdate(false)
    }
  }

  const navTabs: { id: SettingsTab; label: string; icon: React.FC<{ className?: string }> }[] = [
    { id: 'appearance', label: t('settings.tab.appearance'), icon: Palette },
    { id: 'agents', label: t('settings.tab.agents'), icon: Cpu },
    { id: 'apis', label: t('settings.tab.apis'), icon: KeyRound },
    { id: 'skills', label: t('settings.tab.skills'), icon: BookOpenCheck },
    { id: 'storage', label: t('settings.tab.storage'), icon: HardDrive },
    { id: 'updater', label: t('settings.tab.updater'), icon: RefreshCw },
    { id: 'licenses', label: t('settings.tab.licenses'), icon: Scale }
  ]

  return (
    <div className="relative z-10 flex h-full overflow-hidden">
      <aside className="w-56 shrink-0 border-r border-border bg-surface/65 p-4">
        <h2 className="mb-3 px-2 text-sm font-bold text-text-primary">{t('settings.title')}</h2>
        <div className="space-y-1">
          {navTabs.map((item) => {
            const Icon = item.icon
            const active = tab === item.id
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setTab(item.id)}
                className={`flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-xs font-medium transition ${
                  active ? 'bg-accent-soft text-accent' : 'text-text-secondary hover:bg-surface-raised hover:text-text-primary'
                }`}
              >
                <Icon className="h-4 w-4 shrink-0" />
                <span>{item.label}</span>
              </button>
            )
          })}
        </div>
      </aside>

      <div className="min-w-0 flex-1 overflow-y-auto p-8">
        <div className="mx-auto max-w-4xl space-y-6">
          {tab === 'appearance' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-xl font-bold text-text-primary">{t('settings.appearance.heading')}</h1>
              </div>

              <div className="glass-card space-y-4 p-5">
                <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                  <div>
                    <label className="text-xs font-medium text-text-secondary">主题方案</label>
                    <select
                      value={config?.theme ?? 'aurora-light'}
                      onChange={(e) => void handleSaveConfig({ theme: e.target.value as ThemeMode })}
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="aurora-light">极光浅紫（Aurora Light）</option>
                      <option value="aurora-dark">星夜深色（Aurora Dark）</option>
                      <option value="system">跟随系统主题</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-medium text-text-secondary">
                      {t('settings.locale.label')}
                    </label>
                    <select
                      data-testid="settings-locale-selector"
                      value={config?.locale ?? 'zh-CN'}
                      onChange={(e) => void handleSaveConfig({ locale: e.target.value as AppLocale })}
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      {LOCALE_OPTIONS.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-medium text-text-secondary">关闭窗口行为</label>
                    <select
                      value={config?.closeBehavior ?? 'ask'}
                      onChange={(e) => void handleSaveConfig({ closeBehavior: e.target.value as CloseBehavior })}
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="ask">每次关闭时询问</option>
                      <option value="minimize-to-tray">最小化到系统托盘后台运行</option>
                      <option value="exit">直接退出应用</option>
                    </select>
                  </div>
                </div>

                <div>
                  <label className="text-xs font-medium text-text-secondary">小说作品总目录（workspaceRoot）</label>
                  <div className="mt-1.5 flex flex-wrap gap-2">
                    <input
                      type="text"
                      value={config?.workspaceRoot ?? ''}
                      onChange={(e) => {
                        if (config) setConfig({ ...config, workspaceRoot: e.target.value })
                      }}
                      className="h-9 min-w-[220px] flex-1 rounded-xl border border-border bg-surface px-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
                    />
                    <button
                      type="button"
                      data-testid="settings-pick-workspace-btn"
                      onClick={async () => {
                        const picked = await window.inknexus.importer.pickFolder(config?.workspaceRoot)
                        if (picked) {
                          await handleSaveConfig({ workspaceRoot: picked })
                        }
                      }}
                      className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 text-xs font-medium text-text-primary hover:border-accent hover:text-accent"
                    >
                      <FolderSearch className="h-3.5 w-3.5" />
                      <span>选择文件夹</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleSaveConfig({ workspaceRoot: config?.workspaceRoot ?? '' })}
                      className="h-9 rounded-xl bg-accent px-4 text-xs font-medium text-on-accent hover:bg-accent-hover"
                    >
                      应用目录
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-medium text-text-secondary">视觉动效模式</label>
                    <select
                      value={config?.effectsMode ?? 'full'}
                      onChange={(e) =>
                        void handleSaveConfig({ effectsMode: e.target.value as 'full' | 'reduced' })
                      }
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="full">完整极光毛玻璃特效</option>
                      <option value="reduced">精简高性能模式</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-medium text-text-secondary">主编辑器纸张风格</label>
                    <select
                      value={config?.editorReadTheme ?? 'default'}
                      onChange={(e) =>
                        void handleSaveConfig({ editorReadTheme: e.target.value as 'default' | 'manuscript' })
                      }
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="default">现代净白 / 星夜</option>
                      <option value="manuscript">米黄稿纸护眼</option>
                    </select>
                  </div>

                  <div>
                    <label className="text-xs font-medium text-text-secondary">界面字号缩放</label>
                    <select
                      data-testid="settings-ui-scale-select"
                      value={config?.uiScale ?? 'comfortable'}
                      onChange={(e) =>
                        void handleSaveConfig({ uiScale: e.target.value as UiScaleMode })
                      }
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="standard">标准（紧凑大屏）</option>
                      <option value="comfortable">舒适（推荐默认）</option>
                      <option value="relaxed">宽松（清晰放大）</option>
                    </select>
                  </div>
                </div>
              </div>

              <div className="glass-card space-y-3 p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h2 className="text-sm font-semibold text-text-primary">对话与长工作流交互</h2>
                    <p className="mt-0.5 text-xs text-text-secondary">
                      默认 <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[0.7rem]">Enter</kbd> 发送、
                      <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[0.7rem]">Shift+Enter</kbd> 换行；
                      Agent 忙碌时按 <kbd className="rounded border border-border bg-surface px-1 py-0.5 font-mono text-[0.7rem]">Ctrl+Enter</kbd> 可单次切换相反发送策略
                    </p>
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                  <div>
                    <label className="text-xs font-medium text-text-secondary">
                      Agent 忙碌时发送消息的默认行为
                    </label>
                    <select
                      data-testid="settings-busy-send-mode"
                      value={config?.busySendMode ?? 'queue'}
                      onChange={(e) =>
                        void handleSaveConfig({ busySendMode: e.target.value as BusySendMode })
                      }
                      className="mt-1.5 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="queue">加入队列等待（排队，完成后按序执行）</option>
                      <option value="steer">立即插话引导（引导当前活跃任务方向）</option>
                    </select>
                  </div>
                </div>
              </div>
            </div>
          )}

          {tab === 'agents' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-xl font-bold text-text-primary">本地 Agent CLI 探测</h1>
                <div className="flex items-center gap-2">
                  {onOpenOnboarding && (
                    <button
                      type="button"
                      onClick={onOpenOnboarding}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3 py-2 text-xs font-medium text-text-primary hover:border-accent hover:text-accent"
                    >
                      <Sparkles className="h-3.5 w-3.5 text-accent" />
                      打开快速连接向导
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => void handleRediscoverAgents()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3.5 py-2 text-xs font-medium text-on-accent hover:bg-accent-hover"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    重新探测本机 CLI
                  </button>
                </div>
              </div>

              {(() => {
                const repairPrompt = buildAgentBridgeRepairPrompt(bridgePaths)
                return (
                  <div
                    data-testid="agent-repair-prompt-card"
                    className="glass-card space-y-2.5 border-accent/35 bg-accent-soft/25 p-4"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-text-primary">
                        如果无法成功探测或模型未更新，请将以下提示词复制到对应的 Agent 里修复：
                      </span>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            if (bridgePaths?.installDir) {
                              void window.inknexus.projects.openFolder(bridgePaths.installDir)
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
                        >
                          <FileText className="h-3 w-3" />
                          查看说明目录
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (bridgePaths?.configDir) {
                              void window.inknexus.projects.openFolder(bridgePaths.configDir)
                            }
                          }}
                          className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
                        >
                          <FolderOpen className="h-3 w-3" />
                          打开 custom-agents.json 目录
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(repairPrompt)
                            toast.success('已复制外部 Agent 对接与模型修复提示词')
                          }}
                          className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-on-accent hover:bg-accent-hover"
                        >
                          <Copy className="h-3 w-3" />
                          一键复制提示词
                        </button>
                      </div>
                    </div>
                    <pre className="whitespace-pre-wrap rounded-xl border border-border/70 bg-surface/85 p-3 font-mono text-xs leading-relaxed text-text-secondary select-all">
                      {repairPrompt}
                    </pre>
                  </div>
                )
              })()}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {localAgents.map((agent) => {
                  const badge = getAuthStateBadgeMeta(agent)
                  const badgeCls =
                    badge.tone === 'success'
                      ? 'bg-success-soft text-success'
                      : badge.tone === 'warning'
                        ? 'bg-warning-soft text-warning'
                        : badge.tone === 'info'
                          ? 'bg-accent-soft text-accent'
                          : 'border border-border bg-surface text-text-muted'
                  return (
                    <div key={agent.id} className="glass-card flex min-w-0 flex-col justify-between gap-3 overflow-hidden p-4">
                      <div className="min-w-0">
                        <div className="flex items-center justify-between gap-2">
                          <span className="truncate text-sm font-semibold text-text-primary">{agent.name}</span>
                          <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.72rem] font-medium ${badgeCls}`}>
                            {badge.label}
                          </span>
                        </div>
                        <div
                          data-testid={`cli-path-${agent.id}`}
                          title={agent.executablePath || agent.id}
                          className="mt-1 break-all font-mono text-xs leading-snug text-text-muted"
                        >
                          {agent.executablePath || agent.id}
                        </div>
                        {agent.authHint && (
                          <div className="mt-1.5 text-xs leading-relaxed text-text-secondary">
                            {agent.authHint}
                          </div>
                        )}
                        {agent.errorMessage && (
                          <div className="mt-1 text-xs text-warning">{agent.errorMessage}</div>
                        )}
                        {agent.version && <div className="mt-1 text-xs text-text-secondary">版本：{agent.version}</div>}
                      </div>
                      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
                        <span className="text-text-muted">{agent.models.length} 个模型</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handlePickCliExecutable(agent)}
                            className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-text-secondary hover:border-accent hover:text-accent"
                          >
                            <FolderSearch className="h-3 w-3" />
                            指定路径
                          </button>
                          {agent.status === 'available' && agent.loginCommand && (
                            <button
                              type="button"
                              onClick={() => void handleLaunchCliLogin(agent)}
                              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1 text-text-secondary hover:border-accent hover:text-accent"
                            >
                              <Terminal className="h-3 w-3" />
                              一键登录
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={agent.status !== 'available' || testingAgent === agent.id}
                            onClick={() => void handleTestLocal(agent)}
                            className="rounded-lg border border-border px-2.5 py-1 text-text-secondary hover:border-accent hover:text-accent disabled:opacity-45"
                          >
                            {testingAgent === agent.id ? '实测中...' : '连通测试'}
                          </button>
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {tab === 'apis' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h1 className="text-xl font-bold text-text-primary">API 供应商</h1>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={async () => {
                      const list = await window.inknexus.agents.listApis()
                      setApiConfigs(list)
                      toast.success('已同步配置文件并刷新 API 供应商列表')
                    }}
                    className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs text-text-secondary hover:border-accent"
                  >
                    <RefreshCw className="h-3.5 w-3.5" />
                    同步自动配置
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleExportApiJson()}
                    className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs text-text-secondary hover:border-accent"
                  >
                    <Download className="h-3.5 w-3.5" />
                    导出脱敏模板
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleImportApiJson()}
                    className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs text-text-secondary hover:border-accent"
                  >
                    <Upload className="h-3.5 w-3.5" />
                    导入 JSON 模板
                  </button>
                </div>
              </div>

              {(() => {
                const repairPrompt = buildAgentBridgeRepairPrompt(bridgePaths)
                return (
                  <div className="glass-card flex flex-wrap items-center justify-between gap-2 border-accent/35 bg-accent-soft/20 px-4 py-3">
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-semibold text-text-primary">
                        让外部 Agent 自动匹配 API / CLI 配置（AGENT_AUTO_CONFIG.md）
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[0.72rem] text-text-secondary">
                        {bridgePaths?.autoConfigPath || 'AGENT_AUTO_CONFIG.md'}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (bridgePaths?.installDir) {
                            void window.inknexus.projects.openFolder(bridgePaths.installDir)
                          }
                        }}
                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
                      >
                        <FileText className="h-3 w-3" />
                        打开配置手册目录
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          void navigator.clipboard.writeText(repairPrompt)
                          toast.success('已复制 Agent 自动配置提示词（支持 CLI + API）')
                        }}
                        className="inline-flex items-center gap-1 rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-on-accent hover:bg-accent-hover"
                      >
                        <Copy className="h-3 w-3" />
                        复制自动配置提示词
                      </button>
                    </div>
                  </div>
                )
              })()}

              <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
                {apiConfigs.map((item) => (
                  <div key={item.presetId} className="glass-card flex flex-col justify-between gap-3 p-4">
                    <div>
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-semibold text-text-primary">{item.name}</span>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[0.75rem] font-medium ${
                            item.enabled && item.hasApiKey
                              ? 'bg-success-soft text-success'
                              : 'border border-border bg-surface text-text-muted'
                          }`}
                        >
                          {item.enabled && item.hasApiKey ? '已启用' : '未配置密钥'}
                        </span>
                      </div>
                      <div className="mt-1 truncate font-mono text-xs text-text-muted">{item.baseUrl}</div>
                      <div className="mt-2 flex flex-wrap gap-1">
                        {item.models.slice(0, 4).map((m) => (
                          <span key={m} className="rounded bg-surface px-1.5 py-0.5 text-[0.72rem] text-text-secondary">
                            {m}
                          </span>
                        ))}
                        {item.contextWindowTokens && (
                          <span className="rounded bg-accent-soft/75 px-1.5 py-0.5 text-[0.72rem] text-accent">
                            上下文 {Math.round(item.contextWindowTokens / 1000)}k
                          </span>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center justify-end gap-2 border-t border-border/60 pt-2.5 text-xs">
                      <button
                        type="button"
                        disabled={!item.hasApiKey || testingApiId === item.presetId}
                        onClick={() => void handleTestApi(item.presetId)}
                        className="rounded-lg border border-border px-2.5 py-1 text-text-secondary hover:border-accent disabled:opacity-45"
                      >
                        {testingApiId === item.presetId ? '测试中...' : '测试连通'}
                      </button>
                      <button
                        type="button"
                        data-testid={`api-config-btn-${item.presetId}`}
                        onClick={() => openEditApi(item)}
                        className="rounded-lg bg-accent px-3 py-1 font-medium text-on-accent hover:bg-accent-hover"
                      >
                        {item.hasApiKey ? '修改配置' : '填写配置'}
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div
                data-testid="settings-web-search-card"
                className="glass-card space-y-3 p-5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <Globe className="h-4 w-4 text-accent" />
                    <div>
                      <h2 className="text-sm font-semibold text-text-primary">
                        联网资料检索（API 模型可选 Key 配置）
                      </h2>
                      <p className="text-xs text-text-secondary">
                        全部留空也可使用免 Key 公开搜索摘要；配置专业搜索 Key 后检索更稳定精准（AES/系统凭据加密存储）
                      </p>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid="web-search-save-btn"
                    disabled={savingWebSearch}
                    onClick={async () => {
                      if (!window.inknexus.agents.saveWebSearchConfig) return
                      setSavingWebSearch(true)
                      try {
                        const saved = await window.inknexus.agents.saveWebSearchConfig({
                          provider: webSearchProviderInput,
                          ...(tavilyKeyInput.trim() ? { tavilyKey: tavilyKeyInput.trim() } : {}),
                          ...(serperKeyInput.trim() ? { serperKey: serperKeyInput.trim() } : {}),
                          ...(bochaKeyInput.trim() ? { bochaKey: bochaKeyInput.trim() } : {})
                        })
                        setWebSearchSummary(saved)
                        setTavilyKeyInput('')
                        setSerperKeyInput('')
                        setBochaKeyInput('')
                        if (config) {
                          setConfig({ ...config, webSearchProvider: saved.provider })
                        }
                        toast.success('已保存联网检索设置')
                      } catch (err) {
                        toast.error(`保存失败：${err instanceof Error ? err.message : String(err)}`)
                      } finally {
                        setSavingWebSearch(false)
                      }
                    }}
                    className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                  >
                    {savingWebSearch ? '保存中...' : '保存联网配置'}
                  </button>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="text-xs text-text-secondary">首选搜索引擎</label>
                    <select
                      data-testid="web-search-provider-select"
                      value={webSearchProviderInput}
                      onChange={(e) => setWebSearchProviderInput(e.target.value as WebSearchProviderId)}
                      className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    >
                      <option value="auto">自动优选（已配 Key 优先 → 免 Key 公开摘要）</option>
                      <option value="tavily">Tavily Search</option>
                      <option value="bocha">博查 Bocha AI</option>
                      <option value="serper">Serper (Google)</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-xs text-text-secondary">
                      Tavily API Key {webSearchSummary?.hasTavilyKey ? '（已加密保存）' : '（可选）'}
                    </label>
                    <input
                      type="password"
                      value={tavilyKeyInput}
                      onChange={(e) => setTavilyKeyInput(e.target.value)}
                      placeholder={webSearchSummary?.hasTavilyKey ? '已配置（留空保持不变）' : 'tvly-...'}
                      className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-text-secondary">
                      博查 Bocha API Key {webSearchSummary?.hasBochaKey ? '（已加密保存）' : '（可选）'}
                    </label>
                    <input
                      type="password"
                      value={bochaKeyInput}
                      onChange={(e) => setBochaKeyInput(e.target.value)}
                      placeholder={webSearchSummary?.hasBochaKey ? '已配置（留空保持不变）' : 'sk-...'}
                      className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="text-xs text-text-secondary">
                      Serper API Key {webSearchSummary?.hasSerperKey ? '（已加密保存）' : '（可选）'}
                    </label>
                    <input
                      type="password"
                      value={serperKeyInput}
                      onChange={(e) => setSerperKeyInput(e.target.value)}
                      placeholder={webSearchSummary?.hasSerperKey ? '已配置（留空保持不变）' : '...'}
                      className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                    />
                  </div>
                </div>
              </div>

              {editingApi &&
                createPortal(
                  <div
                    onClick={() => setEditingApi(null)}
                    className="no-drag fixed inset-0 z-[85] flex items-center justify-center bg-black/45 p-4 backdrop-blur-xs"
                  >
                    <div
                      data-testid="api-config-modal"
                      role="dialog"
                      aria-label={`配置 ${editingApi.name}`}
                      onClick={(e) => e.stopPropagation()}
                      className="w-full max-w-xl overflow-hidden rounded-2xl border border-border bg-surface-raised text-text-primary shadow-2xl"
                    >
                      <div className="flex items-center justify-between border-b border-border/80 bg-surface px-5 py-3.5">
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-semibold text-text-primary">配置 {editingApi.name}</h3>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[0.72rem] font-medium ${
                              editingApi.enabled && editingApi.hasApiKey
                                ? 'bg-success-soft text-success'
                                : 'border border-border bg-surface text-text-muted'
                            }`}
                          >
                            {editingApi.enabled && editingApi.hasApiKey ? '已启用' : '未配置密钥'}
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={() => setEditingApi(null)}
                          className="rounded-lg p-1 text-text-muted hover:bg-surface-raised hover:text-text-primary"
                        >
                          <X className="h-4 w-4" />
                        </button>
                      </div>

                      {(editingApi.docHint || editingApi.docUrl) && (
                        <div className="mx-5 mt-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface px-3 py-2 text-xs text-text-secondary">
                          <span>{editingApi.docHint}</span>
                          {editingApi.docUrl && (
                            <button
                              type="button"
                              onClick={() => void window.inknexus.app.openExternal(editingApi.docUrl!)}
                              className="inline-flex shrink-0 items-center gap-1 font-medium text-accent hover:underline"
                            >
                              <ExternalLink className="h-3 w-3" />
                              <span>查看官网接入文档</span>
                            </button>
                          )}
                        </div>
                      )}

                      <div className="max-h-[70vh] overflow-y-auto grid grid-cols-1 gap-3 p-5 sm:grid-cols-2">
                        <div>
                          <label className="text-xs text-text-secondary">API Key</label>
                          <input
                            type="password"
                            value={apiKeyInput}
                            onChange={(e) => setApiKeyInput(e.target.value)}
                            placeholder={editingApi.hasApiKey ? '已配置密钥（留空保持不变）' : 'sk-...'}
                            className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-text-secondary">接入点 Base URL</label>
                          <input
                            type="text"
                            value={baseUrlInput}
                            onChange={(e) => setBaseUrlInput(e.target.value)}
                            className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                          />
                        </div>
                        <div>
                          <label className="text-xs text-text-secondary">接入点 Endpoint ID（豆包/方舟可选）</label>
                          <input
                            type="text"
                            value={endpointInput}
                            onChange={(e) => setEndpointInput(e.target.value)}
                            placeholder="ep-..."
                            className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                          />
                        </div>
                        <div className="sm:col-span-2 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="text-xs text-text-secondary">
                              默认主选与已配置模型（下拉切换或自动拉取 / 手动添加）
                            </label>
                            <div className="flex items-center gap-1.5">
                              {editingApi.defaultModels && editingApi.defaultModels.length > 0 && (
                                <button
                                  type="button"
                                  data-testid="api-reset-default-models-btn"
                                  onClick={() => {
                                    const next = [...(editingApi.defaultModels ?? [])]
                                    setModelsList(next)
                                    setSelectedPrimaryModel(next[0] ?? '')
                                    setCustomReasoningMode('auto')
                                    toast.info('已重置为最新官方推荐模型列表')
                                  }}
                                  className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[0.72rem] font-medium text-text-secondary hover:border-accent hover:text-accent"
                                >
                                  重置为最新官方推荐
                                </button>
                              )}
                              <button
                                type="button"
                                disabled={(!apiKeyInput.trim() && !editingApi.hasApiKey) || fetchingModels}
                                onClick={() => void handleFetchModelsInModal()}
                                className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface px-2.5 py-1 text-[0.72rem] font-medium text-text-primary hover:border-accent hover:text-accent disabled:opacity-45"
                              >
                                <RefreshCw className={`h-3 w-3 ${fetchingModels ? 'animate-spin' : ''}`} />
                                <span>{fetchingModels ? '拉取中...' : '拉取可用模型'}</span>
                              </button>
                            </div>
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              data-testid="api-config-model-select"
                              value={selectedPrimaryModel || modelsList[0] || ''}
                              onChange={(e) => setSelectedPrimaryModel(e.target.value)}
                              className="h-9 min-w-[200px] flex-1 rounded-xl border border-border bg-surface px-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
                            >
                              {modelsList.length === 0 ? (
                                <option value="">暂无模型，请拉取或下方手动添加</option>
                              ) : (
                                modelsList.map((mId) => {
                                  const meta = discoveredModels.find((d) => d.id === mId)
                                  return (
                                    <option key={mId} value={mId}>
                                      {meta?.label && meta.label !== mId ? `${mId}（${meta.label}）` : mId}
                                    </option>
                                  )
                                })
                              )}
                            </select>

                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                data-testid="api-config-manual-model-input"
                                value={manualModelInput}
                                onChange={(e) => setManualModelInput(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    handleAddManualModelInModal()
                                  }
                                }}
                                placeholder="手动添加模型 ID..."
                                className="h-9 w-40 rounded-xl border border-border bg-surface px-2.5 font-mono text-xs outline-none focus:border-accent"
                              />
                              <button
                                type="button"
                                onClick={handleAddManualModelInModal}
                                disabled={!manualModelInput.trim()}
                                className="h-9 rounded-xl border border-border bg-surface px-2.5 text-xs font-medium text-text-primary hover:border-accent disabled:opacity-45"
                              >
                                + 添加
                              </button>
                            </div>
                          </div>

                          {modelsList.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                              {modelsList.map((mId) => (
                                <span
                                  key={mId}
                                  className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[0.72rem] ${
                                    selectedPrimaryModel === mId
                                      ? 'border-accent/50 bg-accent-soft text-accent'
                                      : 'border-border bg-surface text-text-secondary'
                                  }`}
                                >
                                  <button
                                    type="button"
                                    onClick={() => setSelectedPrimaryModel(mId)}
                                    title="设为首选默认模型"
                                    className="hover:underline"
                                  >
                                    {mId}
                                  </button>
                                  {modelsList.length > 1 && (
                                    <button
                                      type="button"
                                      title="移除该模型"
                                      onClick={() => {
                                        const next = modelsList.filter((x) => x !== mId)
                                        setModelsList(next)
                                        if (selectedPrimaryModel === mId) {
                                          setSelectedPrimaryModel(next[0] ?? '')
                                        }
                                      }}
                                      className="rounded-full px-0.5 text-text-muted hover:text-danger"
                                    >
                                      ×
                                    </button>
                                  )}
                                </span>
                              ))}
                            </div>
                          )}
                        </div>
                        <div className="sm:col-span-2 space-y-2 rounded-xl border border-border/70 bg-surface/65 p-3">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <label className="text-xs font-medium text-text-primary">
                              思考强度档位（按实际模型能力适配或手动校准）
                            </label>
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                onClick={() => setCustomReasoningMode('auto')}
                                className={`rounded-lg px-2 py-0.5 text-[0.72rem] font-medium transition ${
                                  customReasoningMode === 'auto'
                                    ? 'bg-accent text-on-accent'
                                    : 'border border-border bg-surface text-text-secondary hover:border-accent/50'
                                }`}
                              >
                                自动识别
                              </button>
                              <button
                                type="button"
                                onClick={() => setCustomReasoningMode('custom')}
                                className={`rounded-lg px-2 py-0.5 text-[0.72rem] font-medium transition ${
                                  customReasoningMode === 'custom'
                                    ? 'bg-accent text-on-accent'
                                    : 'border border-border bg-surface text-text-secondary hover:border-accent/50'
                                }`}
                              >
                                手动指定
                              </button>
                            </div>
                          </div>

                          {customReasoningMode === 'auto' ? (
                            <p className="text-[0.72rem] text-text-muted">
                              将根据所选具体模型自动匹配档位（如 Gemini 4 Carbon 为 3 档、Neon 为 4 档、GLM-5.4 为 3 档、GPT-6 为 6 档）；若使用中转站或小众模型，可切至「手动指定」。
                            </p>
                          ) : (
                            <div className="space-y-2">
                              <div className="flex flex-wrap gap-1.5">
                                {(
                                  [
                                    { label: '不支持 (Off)', levels: ['off'] as ReasoningLevel[] },
                                    { label: '2档 (Off/High)', levels: ['off', 'high'] as ReasoningLevel[] },
                                    { label: '3档 (Low-High)', levels: ['low', 'medium', 'high'] as ReasoningLevel[] },
                                    { label: '4档 (Off-High)', levels: ['off', 'low', 'medium', 'high'] as ReasoningLevel[] },
                                    { label: '5档 (Off-XHigh)', levels: ['off', 'low', 'medium', 'high', 'xhigh'] as ReasoningLevel[] },
                                    { label: '6档 (全档位)', levels: [...REASONING_ORDER] }
                                  ] as const
                                ).map((preset) => (
                                  <button
                                    key={preset.label}
                                    type="button"
                                    onClick={() => setCustomReasoningLevels([...preset.levels])}
                                    className="rounded-lg border border-border bg-surface px-2 py-0.5 text-[0.7rem] text-text-secondary hover:border-accent hover:text-accent"
                                  >
                                    {preset.label}
                                  </button>
                                ))}
                              </div>
                              <div className="flex flex-wrap gap-1.5">
                                {REASONING_ORDER.map((lvl) => {
                                  const checked = customReasoningLevels.includes(lvl)
                                  return (
                                    <button
                                      key={lvl}
                                      type="button"
                                      onClick={() => {
                                        if (checked) {
                                          if (customReasoningLevels.length <= 1) return
                                          setCustomReasoningLevels(customReasoningLevels.filter((x) => x !== lvl))
                                        } else {
                                          setCustomReasoningLevels(sortReasoningLevels([...customReasoningLevels, lvl]))
                                        }
                                      }}
                                      className={`rounded-lg border px-2.5 py-1 text-[0.72rem] font-medium transition ${
                                        checked
                                          ? 'border-accent bg-accent-soft text-accent'
                                          : 'border-border bg-surface text-text-muted hover:border-accent/40'
                                      }`}
                                    >
                                      {REASONING_SHORT_LABELS[lvl]} · {REASONING_LABELS[lvl]}
                                    </button>
                                  )
                                })}
                              </div>
                            </div>
                          )}
                        </div>
                        <div className="sm:col-span-2">
                          <label className="text-xs text-text-secondary">
                            上下文容量（Tokens，可选；留空使用系统默认值）
                          </label>
                          <input
                            type="number"
                            min={1024}
                            step={1024}
                            data-testid="api-context-window-input"
                            value={contextWindowInput}
                            onChange={(e) => setContextWindowInput(e.target.value)}
                            placeholder="留空为默认（如 128000 / 200000 / 1000000）"
                            className="mt-1 h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs outline-none focus:border-accent"
                          />
                        </div>
                      </div>

                      <div className="flex items-center justify-between border-t border-border/80 bg-surface px-5 py-3">
                        <button
                          type="button"
                          disabled={(!editingApi.hasApiKey && !apiKeyInput.trim()) || testingApiId === editingApi.presetId}
                          onClick={() => void handleTestApi(editingApi.presetId)}
                          className="rounded-xl border border-border px-3 py-1.5 text-xs text-text-secondary hover:border-accent disabled:opacity-45"
                        >
                          {testingApiId === editingApi.presetId ? '测试中...' : '测试连通'}
                        </button>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => setEditingApi(null)}
                            className="rounded-xl border border-border px-4 py-1.5 text-xs text-text-secondary hover:bg-surface-raised"
                          >
                            取消
                          </button>
                          <button
                            type="button"
                            data-testid="api-config-save-btn"
                            onClick={() => void handleSaveApi()}
                            className="rounded-xl bg-accent px-4 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                          >
                            保存并启用
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>,
                  document.body
                )}
            </div>
          )}

          {tab === 'skills' && (
            <div className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-bold text-text-primary">Skill 规范扩展库</h1>
                  <p className="mt-0.5 text-xs text-text-secondary">
                    默认内置 6 大创作 Skill（含商业连载长篇网文创作室），支持本地导入、GitHub 添加与自定义扩展
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    data-testid="skills-sync-builtin-btn"
                    disabled={syncingBuiltinSkills}
                    onClick={() => void handleSyncBuiltinSkills()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-accent/40 bg-accent-soft/50 px-3 py-1.5 text-xs font-medium text-accent hover:bg-accent-soft disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${syncingBuiltinSkills ? 'animate-spin' : ''}`} />
                    {syncingBuiltinSkills ? t('settings.skills.syncing') : t('settings.skills.syncBuiltin')}
                  </button>
                  <button
                    type="button"
                    disabled={importingLocalSkill}
                    onClick={() => void handleImportLocalSkill()}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs font-medium text-text-primary hover:border-accent hover:text-accent disabled:opacity-50"
                  >
                    <Upload className="h-3.5 w-3.5 text-accent" />
                    {importingLocalSkill ? '导入中...' : '导入本地 Skill（文件夹 / .zip）'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowGithubSkillInput((v) => !v)}
                    className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-medium transition ${
                      showGithubSkillInput
                        ? 'border-accent bg-accent-soft text-accent'
                        : 'border-border bg-surface-raised text-text-primary hover:border-accent hover:text-accent'
                    }`}
                  >
                    <Github className="h-3.5 w-3.5" />
                    从 GitHub 添加 Skill
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowCreateSkillModal(true)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-3 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    手动新建 Skill
                  </button>
                </div>
              </div>

              {showGithubSkillInput && (
                <div className="glass-card flex flex-wrap items-center gap-2 border-accent/40 bg-accent-soft/20 p-3.5">
                  <Github className="h-4 w-4 shrink-0 text-accent" />
                  <input
                    type="text"
                    value={githubSkillRepo}
                    onChange={(e) => setGithubSkillRepo(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void handleInstallGithubSkill()
                    }}
                    placeholder="输入 owner/repo 或 https://github.com/owner/repo"
                    className="h-9 min-w-[240px] flex-1 rounded-xl border border-border bg-surface px-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    disabled={installingGithubSkill}
                    onClick={() => void handleInstallGithubSkill()}
                    className="h-9 rounded-xl bg-accent px-4 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                  >
                    {installingGithubSkill ? '安装中...' : '下载并安装'}
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowGithubSkillInput(false)}
                    className="h-9 rounded-xl border border-border px-3 text-xs text-text-secondary hover:bg-surface"
                  >
                    取消
                  </button>
                </div>
              )}

              <div className="space-y-3">
                {skillRegistry.map((skill: SkillRegistryItem) => {
                  const isBuiltin = Boolean(skill.isBuiltin || skill.source === 'builtin')
                  const enabled = skill.enabled !== false
                  const sourceLabel =
                    skill.source === 'local-import'
                      ? '本地导入'
                      : skill.source === 'github'
                        ? 'GitHub 安装'
                        : skill.source === 'custom'
                          ? '手动创建'
                          : '内置默认'
                  const sourceClass =
                    skill.source === 'local-import'
                      ? 'bg-surface text-text-secondary border border-border'
                      : skill.source === 'github'
                        ? 'bg-accent-soft text-accent'
                        : skill.source === 'custom'
                          ? 'bg-success-soft text-success'
                          : 'bg-accent-soft/80 text-accent'
                  const hasGithubRepo = Boolean(skill.repoUrl && skill.repoUrl.startsWith('http'))

                  return (
                    <div
                      key={skill.id}
                      className={`glass-card flex flex-wrap items-center justify-between gap-4 p-4 transition ${
                        enabled ? '' : 'opacity-70'
                      }`}
                    >
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-sm font-semibold text-text-primary">{skill.name}</span>
                          <span className="rounded bg-surface px-1.5 py-0.5 font-mono text-[0.75rem] text-text-muted">
                            {skill.id}
                          </span>
                          <span className={`rounded-full px-2 py-0.5 text-[0.75rem] font-medium ${sourceClass}`}>
                            {sourceLabel}
                          </span>
                          <span className="rounded bg-accent-soft px-2 py-0.5 text-[0.75rem] text-accent">
                            {skill.localVersion || 'MIT'}
                          </span>
                          {skill.hasUpdate && (
                            <span className="rounded bg-warning-soft px-2 py-0.5 text-[0.75rem] text-warning">
                              有新版 {skill.remoteVersion}
                            </span>
                          )}
                        </div>
                        {hasGithubRepo && (
                          <button
                            type="button"
                            onClick={() => void window.inknexus.app.openExternal(skill.repoUrl)}
                            className="inline-flex items-center gap-1 text-xs text-accent hover:underline"
                          >
                            <Github className="h-3 w-3" />
                            <span>{skill.repoUrl}</span>
                            <ExternalLink className="h-2.5 w-2.5" />
                          </button>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          role="switch"
                          aria-checked={enabled}
                          disabled={skillBusyId === skill.id}
                          onClick={() => void handleToggleSkillEnabled(skill)}
                          className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition ${
                            enabled
                              ? 'border-accent/40 bg-accent-soft text-accent'
                              : 'border-border bg-surface text-text-muted'
                          }`}
                          title={enabled ? '点击停用该 Skill' : '点击启用该 Skill'}
                        >
                          <span
                            className={`h-2 w-2 rounded-full ${enabled ? 'bg-accent' : 'bg-text-muted/60'}`}
                          />
                          {enabled ? '已启用' : '已停用'}
                        </button>

                        {hasGithubRepo && (
                          <>
                            <button
                              type="button"
                              disabled={skillBusyId === skill.id}
                              onClick={() => void handleCheckSkill(skill.id)}
                              className="rounded-xl border border-border px-3 py-1.5 text-xs text-text-secondary hover:border-accent disabled:opacity-45"
                            >
                              检查更新
                            </button>
                            <button
                              type="button"
                              disabled={skillBusyId === skill.id}
                              onClick={() => void handlePullSkill(skill.id)}
                              className="rounded-xl bg-accent px-3 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-45"
                            >
                              同步规范
                            </button>
                          </>
                        )}

                        {!isBuiltin && (
                          <button
                            type="button"
                            disabled={skillBusyId === skill.id}
                            onClick={() => void handleDeleteCustomSkill(skill)}
                            className="inline-flex items-center gap-1 rounded-xl border border-danger/40 bg-danger-soft/40 px-2.5 py-1.5 text-xs font-medium text-danger hover:bg-danger hover:text-white disabled:opacity-45"
                            title="删除该自定义/导入 Skill"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                            删除
                          </button>
                        )}
                      </div>
                    </div>
                  )
                })}
              </div>
            </div>
          )}

          {tab === 'storage' && (
            <div className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h1 className="text-xl font-bold text-text-primary">AppData 缓存与作品管理</h1>
                  <p className="mt-1 text-xs text-text-secondary">仅清理缓存，不影响正文</p>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void window.inknexus.storage.openAppData()}
                    className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 py-1.5 text-xs text-text-secondary hover:border-accent"
                  >
                    <FolderOpen className="h-3.5 w-3.5" />
                    打开 AppData
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearTempCachesOnly()}
                    className="inline-flex items-center gap-1 rounded-xl bg-accent px-3.5 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                  >
                    <Sparkles className="h-3.5 w-3.5" />
                    清理临时缓存
                  </button>
                </div>
              </div>

              {storageReport && (
                <div className="glass-card grid grid-cols-1 gap-4 p-4 sm:grid-cols-3">
                  <div>
                    <div className="text-xs text-text-muted">临时缓存占用（可安全清理）</div>
                    <div className="mt-1 text-lg font-bold text-accent">{formatBytes(storageReport.tempCacheBytes)}</div>
                  </div>
                  <div>
                    <div className="text-xs text-text-muted">AppData 总占用（含对话/批注/审查/快照）</div>
                    <div className="mt-1 text-lg font-bold text-text-primary">
                      {formatBytes(storageReport.totalBytes)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-text-muted">已关联作品数据目录</div>
                    <div className="mt-1 text-lg font-bold text-text-primary">{storageReport.projects.length} 个</div>
                  </div>
                </div>
              )}

              {/* 当前作品列表（支持人工确认删除整部作品目录） */}
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-text-primary">当前作品列表（{projects.length} 部）</h2>
                </div>

                {projects.length === 0 ? (
                  <div className="glass-card p-6 text-center text-xs text-text-muted">当前工作区暂无作品文件夹</div>
                ) : (
                  <div className="space-y-2">
                    {projects.map((p) => {
                      const catLabel =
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
                          className="glass-card flex flex-wrap items-center justify-between gap-3 px-4 py-3"
                        >
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-2">
                              <span className="truncate text-sm font-semibold text-text-primary">{p.title}</span>
                              <span className="rounded bg-accent-soft px-2 py-0.5 text-[0.75rem] font-medium text-accent">
                                {catLabel}
                              </span>
                              <span className="text-xs text-text-muted">
                                {p.chapterCount} 篇 · {p.wordCount.toLocaleString()} 字
                              </span>
                            </div>
                            <div className="mt-0.5 truncate font-mono text-xs text-text-muted">{p.rootPath}</div>
                          </div>

                          <div className="flex shrink-0 items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void window.inknexus.projects.openFolder(p.rootPath)}
                              className="inline-flex items-center gap-1 rounded-lg border border-border px-2.5 py-1.5 text-xs text-text-secondary hover:border-accent"
                            >
                              <FolderOpen className="h-3.5 w-3.5" />
                              打开目录
                            </button>
                            <button
                              type="button"
                              onClick={() => setDeleteTargetProject(p)}
                              className="inline-flex items-center gap-1 rounded-lg border border-danger/45 bg-danger-soft/40 px-2.5 py-1.5 text-xs font-medium text-danger hover:bg-danger hover:text-white"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                              删除
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>
          )}

          {tab === 'updater' && (
            <div className="space-y-5">
              <h1 className="text-xl font-bold text-text-primary">检查软件更新</h1>
              <div className="glass-card space-y-4 p-5">
                <div className="flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="text-sm font-semibold text-text-primary">
                      墨枢 InkNexus Studio v{appInfo.version === '1.0.2' ? '2.0.0' : appInfo.version || '2.0.0'}
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-xs text-text-secondary">
                      <span>开源作者：</span>
                      <button
                        type="button"
                        onClick={() =>
                          void window.inknexus.app.openExternal(appInfo.authorUrl || 'https://github.com/LilHaopeng')
                        }
                        className="inline-flex items-center gap-1 font-medium text-accent hover:underline"
                      >
                        <Github className="h-3.5 w-3.5" />
                        <span>{appInfo.author}</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                      <span className="text-text-muted">·</span>
                      <button
                        type="button"
                        onClick={() => void window.inknexus.app.openExternal(appInfo.repoUrl)}
                        className="inline-flex items-center gap-1 text-text-secondary hover:text-accent hover:underline"
                      >
                        <span>项目开源仓库</span>
                        <ExternalLink className="h-3 w-3" />
                      </button>
                    </div>
                    <div className="pt-1 text-xs font-medium text-text-primary">
                      小红书 / 抖音 / B站：昊鹏同学
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={checkingUpdate}
                    onClick={() => void handleCheckAppUpdate()}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-2 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                  >
                    <RefreshCw className={`h-3.5 w-3.5 ${checkingUpdate ? 'animate-spin' : ''}`} />
                    {checkingUpdate ? '检查中...' : '检查 GitHub 更新'}
                  </button>
                </div>

                {/* 开启自动更新开关 */}
                <div className="flex items-center justify-between gap-3 rounded-xl border border-border/75 bg-surface/80 px-4 py-3">
                  <div>
                    <div className="text-xs font-semibold text-text-primary">开启自动更新</div>
                    <div className="mt-0.5 text-xs text-text-muted">
                      开启后启动检测到新版本会在后台静默下载；您可随时点击左侧栏「重启并安装」，不重启则下次打开应用时自动安装。
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-label="开启自动更新"
                    aria-checked={Boolean(config?.autoUpdate)}
                    data-testid="settings-auto-update-toggle"
                    onClick={() => void handleSaveConfig({ autoUpdate: !config?.autoUpdate })}
                    className={`relative inline-flex h-[22px] w-10 shrink-0 cursor-pointer items-center rounded-full transition-colors ${
                      config?.autoUpdate ? 'bg-accent' : 'bg-border'
                    }`}
                  >
                    <span
                      className={`inline-block h-[18px] w-[18px] rounded-full bg-white shadow-sm transition-transform ${
                        config?.autoUpdate ? 'translate-x-5' : 'translate-x-0.5'
                      }`}
                    />
                  </button>
                </div>

                {(() => {
                  const shownUpdate = updateInfo ?? startupAppUpdate
                  if (!shownUpdate) return null
                  const isReadyPending =
                    Boolean(pendingAppUpdate) &&
                    (!shownUpdate.hasUpdate || pendingAppUpdate?.version === shownUpdate.latestVersion)
                  const isDownloading = appUpdateDownloadStatus === 'downloading'
                  return (
                    <div className="rounded-xl border border-border bg-surface p-4 text-xs space-y-3">
                      <div className="flex items-center justify-between gap-2 font-semibold text-text-primary">
                        <div className="flex items-center gap-2">
                          <CheckCircle2 className="h-4 w-4 text-accent" />
                          <span>
                            当前版本 v{shownUpdate.currentVersion} · 最新 Release v{shownUpdate.latestVersion}
                          </span>
                        </div>
                        <span
                          className={`rounded-full px-2 py-0.5 text-[0.75rem] font-medium ${
                            shownUpdate.hasUpdate
                              ? 'bg-accent-soft text-accent'
                              : 'bg-success-soft text-success'
                          }`}
                        >
                          {shownUpdate.hasUpdate ? '发现可更新版本' : '已是最新版本'}
                        </span>
                      </div>

                      {shownUpdate.releaseNotes && (
                        <div className="space-y-1.5 rounded-xl border border-border/70 bg-surface-raised/60 p-3">
                          <div className="text-xs font-semibold text-text-primary">更新日志</div>
                          <CleanLicenseDocument raw={shownUpdate.releaseNotes} />
                        </div>
                      )}

                      {isReadyPending && pendingAppUpdate ? (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-3">
                            <button
                              type="button"
                              onClick={() => void window.inknexus.updater.installPendingAndRelaunch()}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 py-1.5 text-xs font-semibold text-white shadow-xs hover:opacity-95"
                            >
                              <RefreshCw className="h-3.5 w-3.5" />
                              <span>点击重启并覆盖更新 v{pendingAppUpdate.version}</span>
                            </button>
                            <span className="text-xs text-text-muted">
                              暂不重启时，已下载的安装包将在下次启动应用时自动覆盖安装
                            </span>
                          </div>
                          <div className="text-[0.72rem] text-text-muted">
                            覆盖更新会自动清理旧版本程序文件与安装包，完整保留你的全部作品（Contents）、自定义技能（skills）与用户配置。
                          </div>
                        </div>
                      ) : shownUpdate.hasUpdate && shownUpdate.downloadUrl && shownUpdate.assetName ? (
                        <div className="space-y-2">
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={isDownloading}
                              onClick={async () => {
                                setAppUpdateDownloadState('downloading', {
                                  percent: 5,
                                  label: '正在下载并准备覆盖更新...'
                                })
                                try {
                                  await window.inknexus.updater.downloadAndInstall(
                                    shownUpdate.downloadUrl!,
                                    shownUpdate.assetName!,
                                    shownUpdate.latestVersion
                                  )
                                  toast.success(
                                    `v${shownUpdate.latestVersion} 下载完成，正在自动重启并覆盖安装，旧版本文件将自动清理`
                                  )
                                } catch (err) {
                                  setAppUpdateDownloadState('error', null)
                                  toast.error(`下载失败：${err instanceof Error ? err.message : String(err)}`)
                                }
                              }}
                              className="inline-flex items-center gap-1.5 rounded-xl bg-accent px-4 py-1.5 text-xs font-medium text-on-accent hover:bg-accent-hover disabled:opacity-50"
                            >
                              <Download className="h-3.5 w-3.5" />
                              <span>
                                {isDownloading ? '正在下载覆盖包...' : `立即覆盖更新 v${shownUpdate.latestVersion}`}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void window.inknexus.app.openExternal(
                                  shownUpdate.downloadUrl || shownUpdate.releaseUrl
                                )
                              }
                              className="inline-flex items-center gap-1.5 rounded-xl border border-border bg-surface-raised px-3.5 py-1.5 text-xs font-medium text-text-secondary hover:border-accent/50 hover:text-accent"
                            >
                              <ExternalLink className="h-3.5 w-3.5" />
                              <span>浏览器手动下载</span>
                            </button>
                          </div>
                          <div className="text-[0.72rem] text-text-muted">
                            覆盖更新会自动清理旧版本程序文件与安装包，完整保留你的全部作品（Contents）、自定义技能（skills）与用户配置。
                          </div>
                          {appUpdateDownloadStatus === 'error' && (
                            <div className="text-xs text-danger">
                              上次自动下载失败，可点击重试或改用「浏览器手动下载」。
                            </div>
                          )}
                        </div>
                      ) : null}

                      {isDownloading && appUpdateProgress && (
                        <div className="space-y-1 text-xs">
                          <div className="flex justify-between text-text-secondary">
                            <span>{appUpdateProgress.label}</span>
                            <span>{appUpdateProgress.percent}%</span>
                          </div>
                          <div className="h-2 overflow-hidden rounded-full bg-surface-raised">
                            <div
                              className="h-full bg-accent transition-all"
                              style={{ width: `${appUpdateProgress.percent}%` }}
                            />
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })()}

                {appUpdateDownloadStatus === 'downloading' &&
                  appUpdateProgress &&
                  !updateInfo &&
                  !startupAppUpdate && (
                    <div className="space-y-1 text-xs">
                      <div className="flex justify-between text-text-secondary">
                        <span>{appUpdateProgress.label}</span>
                        <span>{appUpdateProgress.percent}%</span>
                      </div>
                      <div className="h-2 overflow-hidden rounded-full bg-surface">
                        <div
                          className="h-full bg-accent transition-all"
                          style={{ width: `${appUpdateProgress.percent}%` }}
                        />
                      </div>
                    </div>
                  )}
              </div>
            </div>
          )}

          {tab === 'licenses' && (
            <div className="space-y-4">
              <h1 className="text-xl font-bold text-text-primary">开源许可声明</h1>
              <div className="glass-card border-accent/30 bg-accent-soft/20 p-4 text-xs leading-relaxed text-text-secondary">
                <div className="font-semibold text-text-primary">
                  InkNexus v{appInfo.version === '1.0.2' ? '2.0.0' : appInfo.version || '2.0.0'} · 开源组件致谢
                </div>
                <p className="mt-1">
                  墨枢 InkNexus Studio 多 Agent 创作内核与工作区守护借鉴并集成了{' '}
                  <strong className="text-text-primary">DeepSeek Harness (MIT License)</strong>{' '}
                  （<span className="font-mono">@deepseek-ai/cordis</span> 与{' '}
                  <span className="font-mono">@deepseek-ai/dsh-sdk-client</span>），在此谨致谢意并遵循 MIT 开源协议保留版权与许可声明。
                </p>
              </div>
              <div className="glass-card p-6">
                {licenseText ? (
                  <CleanLicenseDocument raw={licenseText} />
                ) : (
                  <div className="text-xs text-text-muted">正在加载开源许可声明...</div>
                )}
              </div>
            </div>
          )}

          <footer className="border-t border-border/60 pt-4 text-center text-xs text-text-muted">
            InkNexus v{appInfo.version === '1.0.2' ? '2.0.0' : appInfo.version || '2.0.0'} · Powered by DeepSeek Harness (MIT License)
          </footer>
        </div>
      </div>

      {/* 手动新建 Skill 弹窗 */}
      {showCreateSkillModal &&
        createPortal(
          <div
            onClick={() => setShowCreateSkillModal(false)}
            className="no-drag fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6 backdrop-blur-xs"
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="glass-panel w-full max-w-lg space-y-4 border border-border p-6 shadow-2xl"
            >
              <div className="flex items-center justify-between">
                <div>
                  <h3 className="text-base font-bold text-text-primary">手动新建自定义 Skill</h3>
                  <p className="mt-0.5 text-xs text-text-muted">
                    保存为本地 SKILL.md 规范文件，立即可被主控 Agent 与工作流装配调用
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setShowCreateSkillModal(false)}
                  className="rounded-lg p-1 text-text-muted hover:bg-surface-raised hover:text-text-primary"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>

              <div className="space-y-3 text-xs">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block font-medium text-text-secondary">Skill ID（唯一英文标识）</label>
                    <input
                      type="text"
                      value={customSkillId}
                      onChange={(e) => setCustomSkillId(e.target.value)}
                      placeholder="例如：mystery-suspense-studio"
                      className="h-9 w-full rounded-xl border border-border bg-surface px-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block font-medium text-text-secondary">显示名称</label>
                    <input
                      type="text"
                      value={customSkillName}
                      onChange={(e) => setCustomSkillName(e.target.value)}
                      placeholder="例如：硬核推理悬疑创作规范"
                      className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                    />
                  </div>
                </div>

                <div>
                  <label className="mb-1 block font-medium text-text-secondary">一句话简介</label>
                  <input
                    type="text"
                    value={customSkillDesc}
                    onChange={(e) => setCustomSkillDesc(e.target.value)}
                    placeholder="用于列表展示与主控 Agent 触发路由判断"
                    className="h-9 w-full rounded-xl border border-border bg-surface px-3 text-xs text-text-primary outline-none focus:border-accent"
                  />
                </div>

                <div>
                  <label className="mb-1 block font-medium text-text-secondary">Markdown 规范正文 (SKILL.md)</label>
                  <textarea
                    rows={7}
                    value={customSkillContent}
                    onChange={(e) => setCustomSkillContent(e.target.value)}
                    placeholder={'# 创作规则\n- 严格遵循公平推理线索前置原则\n- 每章结尾留足悬念钩子'}
                    className="w-full rounded-xl border border-border bg-surface p-3 font-mono text-xs leading-relaxed text-text-primary outline-none focus:border-accent"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={creatingCustomSkill}
                  onClick={() => setShowCreateSkillModal(false)}
                  className="h-9 rounded-xl border border-border px-4 text-xs font-medium text-text-secondary hover:text-text-primary"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={creatingCustomSkill}
                  onClick={() => void handleCreateCustomSkill()}
                  className="h-9 rounded-xl bg-accent px-4 text-xs font-semibold text-on-accent hover:bg-accent-hover disabled:opacity-50"
                >
                  {creatingCustomSkill ? '正在保存...' : '创建并启用'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}

      {/* 删除作品二次确认弹窗 */}
      {deleteTargetProject &&
        createPortal(
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-6 backdrop-blur-xs">
            <div className="glass-panel w-full max-w-md space-y-4 border border-danger/35 p-6 shadow-2xl">
              <div className="flex items-start gap-3">
                <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-danger-soft text-danger">
                  <AlertTriangle className="h-5 w-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-text-primary">确认永久删除作品文件夹？</h3>
                  <p className="mt-1 text-xs leading-relaxed text-text-secondary">
                    您正在准备删除《<strong className="text-text-primary">{deleteTargetProject.title}</strong>》。
                    <span className="mt-1 block font-semibold text-danger">
                      该操作将彻底删除磁盘上的作品目录及全部世界观、大纲与章节正文文件，删除后不可恢复！
                    </span>
                  </p>
                  <div className="mt-2 truncate rounded-lg border border-border bg-surface px-2.5 py-1 font-mono text-xs text-text-muted">
                    {deleteTargetProject.rootPath}
                  </div>
                </div>
              </div>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={deletingProject}
                  onClick={() => setDeleteTargetProject(null)}
                  className="h-9 rounded-xl border border-border px-4 text-xs font-medium text-text-secondary hover:text-text-primary"
                >
                  取消
                </button>
                <button
                  type="button"
                  disabled={deletingProject}
                  onClick={() => void handleConfirmDeleteProject()}
                  className="h-9 rounded-xl bg-danger px-4 text-xs font-semibold text-white shadow-sm hover:opacity-90 disabled:opacity-50"
                >
                  {deletingProject ? '正在删除...' : '确认永久删除（不可恢复）'}
                </button>
              </div>
            </div>
          </div>,
          document.body
        )}
    </div>
  )
}
