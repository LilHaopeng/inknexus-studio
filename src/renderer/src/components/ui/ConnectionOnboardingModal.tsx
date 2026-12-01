import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import { toast } from 'sonner'
import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Copy,
  Cpu,
  ExternalLink,
  FileText,
  FolderOpen,
  FolderSearch,
  KeyRound,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Terminal,
  X
} from 'lucide-react'
import {
  buildAgentBridgeRepairPrompt,
  getAuthStateBadgeMeta,
  groupLocalAgentsForOnboarding,
  hasReadyEngine
} from '@shared/agent-connect'
import { parseModelEffortVariant } from '@shared/model-families'
import type {
  AgentBackendInfo,
  AgentBridgePaths,
  ApiProviderConfig,
  DiscoveredApiModel
} from '@shared/types'
import { useStudioStore } from '../../store/useStudioStore'

interface ConnectionOnboardingModalProps {
  open: boolean
  onClose: (markCompleted?: boolean) => void
}

const POPULAR_API_IDS = [
  'api-deepseek',
  'api-doubao',
  'api-qwen',
  'api-kimi',
  'api-zhipu',
  'api-minimax',
  'api-spark',
  'api-openai',
  'api-anthropic'
]

const CATEGORY_SUBFOLDERS = [
  { name: '长文小说', hint: '长篇连载、出版长篇工程' },
  { name: '短篇网文', hint: '高概念脑洞短篇、微短剧网文' },
  { name: 'AI剧本', hint: 'AI 短剧 / 漫剧 / 沙雕剧本' },
  { name: '未分类', hint: '批量导入与待归类零散素材' }
]

export const ConnectionOnboardingModal: React.FC<ConnectionOnboardingModalProps> = ({
  open,
  onClose
}) => {
  const {
    config,
    setConfig,
    setProjects,
    localAgents,
    setLocalAgents,
    apiConfigs,
    setApiConfigs,
    agentSelection,
    setAgentSelection
  } = useStudioStore(
    useShallow((s) => ({
      config: s.config,
      setConfig: s.setConfig,
      setProjects: s.setProjects,
      localAgents: s.localAgents,
      setLocalAgents: s.setLocalAgents,
      apiConfigs: s.apiConfigs,
      setApiConfigs: s.setApiConfigs,
      agentSelection: s.agentSelection,
      setAgentSelection: s.setAgentSelection
    }))
  )

  const [step, setStep] = useState<1 | 2>(1)
  const [tab, setTab] = useState<'cli' | 'api'>('cli')
  const [workspaceInput, setWorkspaceInput] = useState('')
  const [defaultWorkspaceRoot, setDefaultWorkspaceRoot] = useState('')
  const [selectedCliId, setSelectedCliId] = useState('')
  const [selectedPresetId, setSelectedPresetId] = useState('api-deepseek')
  const [apiKeyInput, setApiKeyInput] = useState('')
  const [endpointInput, setEndpointInput] = useState('')
  const [baseUrlInput, setBaseUrlInput] = useState('')
  const [modelInput, setModelInput] = useState('')
  const [manualModelInput, setManualModelInput] = useState('')
  const [customAddedModels, setCustomAddedModels] = useState<string[]>([])
  const [discoveredModels, setDiscoveredModels] = useState<DiscoveredApiModel[]>([])
  const [apiVerified, setApiVerified] = useState(false)
  const [showAllApis, setShowAllApis] = useState(false)
  const [bridgeOpen, setBridgeOpen] = useState(false)
  const [bridgePaths, setBridgePaths] = useState<AgentBridgePaths | null>(null)
  const [connectingApi, setConnectingApi] = useState(false)
  const [finishing, setFinishing] = useState(false)
  const [testingCliId, setTestingCliId] = useState<string | null>(null)
  const [rediscovering, setRediscovering] = useState(false)
  const [statusMessage, setStatusMessage] = useState<{ ok: boolean; text: string } | null>(null)

  const prevOpenRef = useRef(false)
  const hasAutoScannedRef = useRef(false)

  const sortedApis = useMemo(() => {
    const map = new Map(apiConfigs.map((a) => [a.presetId, a]))
    const ordered: ApiProviderConfig[] = []
    for (const id of POPULAR_API_IDS) {
      const hit = map.get(id)
      if (hit) ordered.push(hit)
    }
    for (const rest of apiConfigs) {
      if (!POPULAR_API_IDS.includes(rest.presetId)) ordered.push(rest)
    }
    return ordered
  }, [apiConfigs])

  const selectedPreset = useMemo(
    () => sortedApis.find((a) => a.presetId === selectedPresetId) ?? sortedApis[0],
    [sortedApis, selectedPresetId]
  )

  const apiModelOptions = useMemo(() => {
    const out: Array<{ id: string; label: string }> = []
    const seen = new Set<string>()
    const addOpt = (id: string, name?: string) => {
      const clean = id.trim()
      if (!clean || seen.has(clean)) return
      seen.add(clean)
      out.push({
        id: clean,
        label: name && name !== clean ? `${clean}（${name}）` : clean
      })
    }
    for (const dm of discoveredModels) addOpt(dm.id, dm.label)
    for (const m of selectedPreset?.models ?? []) addOpt(m)
    for (const cm of customAddedModels) addOpt(cm)
    if (modelInput.trim()) addOpt(modelInput)
    return out
  }, [discoveredModels, selectedPreset?.models, customAddedModels, modelInput])

  const groupedLocals = useMemo(() => groupLocalAgentsForOnboarding(localAgents), [localAgents])
  const availableLocalsCount =
    groupedLocals.authenticated.length + groupedLocals.needsLogin.length + groupedLocals.unknown.length

  const handleRediscover = useCallback(
    async (silent = false) => {
      setRediscovering(true)
      try {
        const list = await window.inknexus.agents.discover()
        setLocalAgents(list)
        const readyCount = list.filter((a) => a.status === 'available' && a.authState === 'authenticated').length
        const availCount = list.filter((a) => a.status === 'available').length
        setSelectedCliId((prev) => {
          if (prev && list.some((a) => a.id === prev && a.status === 'available')) return prev
          const authed = list.find((a) => a.status === 'available' && a.authState === 'authenticated')
          return authed?.id ?? ''
        })
        if (!silent || availCount > 0) {
          setStatusMessage({
            ok: readyCount > 0,
            text: `已扫描本机：发现 ${availCount} 个 ACP / CLI 引擎，其中 ${readyCount} 个已登录立即可用`
          })
        }
      } catch (err) {
        setStatusMessage({
          ok: false,
          text: `扫描失败：${err instanceof Error ? err.message : String(err)}`
        })
      } finally {
        setRediscovering(false)
      }
    },
    [setLocalAgents]
  )

  // Initialize wizard state strictly when modal transitions from closed to open
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setStep(1)
      setTab('cli')
      setStatusMessage(null)
      setApiVerified(false)
      setDiscoveredModels([])
      setCustomAddedModels([])
      setManualModelInput('')
      setBridgeOpen(false)
      setShowAllApis(false)
      hasAutoScannedRef.current = false

      const curWs = config?.workspaceRoot ?? ''
      setWorkspaceInput(curWs)
      setEndpointInput(selectedPreset?.endpointId ?? '')
      setModelInput(selectedPreset?.models?.[0] ?? '')

      const savedLocal =
        config?.defaultAgentId &&
        localAgents.find(
          (a) => a.id === config.defaultAgentId && a.status === 'available' && a.authState === 'authenticated'
        )
      const firstAuthed = localAgents.find((a) => a.status === 'available' && a.authState === 'authenticated')
      setSelectedCliId((savedLocal || firstAuthed)?.id ?? '')

      void window.inknexus.config
        .getDefaultWorkspaceRoot?.()
        .then((defRoot) => {
          if (defRoot) {
            setDefaultWorkspaceRoot(defRoot)
            setWorkspaceInput((prev) => (prev.trim() ? prev : defRoot))
          }
        })
        .catch(() => {})
    }
    prevOpenRef.current = open
  }, [open, config?.workspaceRoot, config?.defaultAgentId, localAgents, selectedPreset])

  // Auto-trigger ACP/CLI discovery & bridge path resolution on entering Step 2 -> CLI tab
  useEffect(() => {
    if (!open || step !== 2 || tab !== 'cli') return
    if (!bridgePaths) {
      void window.inknexus.agents.getBridgePaths().then(setBridgePaths).catch(() => {})
    }
    if (!hasAutoScannedRef.current) {
      hasAutoScannedRef.current = true
      void handleRediscover(true)
    }
  }, [open, step, tab, bridgePaths, handleRediscover])

  if (!open) return null

  const applySelectedPreset = (item: ApiProviderConfig) => {
    setSelectedPresetId(item.presetId)
    setBaseUrlInput('')
    setEndpointInput(item.endpointId ?? '')
    setModelInput(item.models[0] ?? '')
    setDiscoveredModels([])
    setCustomAddedModels([])
    setManualModelInput('')
    setApiVerified(false)
    setStatusMessage(null)
  }

  const handlePickWorkspaceFolder = async () => {
    try {
      const picked = await window.inknexus.importer.pickFolder(workspaceInput.trim() || undefined)
      if (picked) {
        setWorkspaceInput(picked)
        setStatusMessage(null)
      }
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: `打开文件夹选择器失败：${err instanceof Error ? err.message : String(err)}`
      })
    }
  }

  const finishWithSelection = async (backendId?: string, model?: string) => {
    const finalWorkspaceRoot = workspaceInput.trim() || config?.workspaceRoot || defaultWorkspaceRoot
    const normalizedModel = parseModelEffortVariant(model || '').baseId
    setFinishing(true)
    try {
      const patch: Parameters<typeof window.inknexus.config.save>[0] = {
        onboardingCompleted: true,
        ...(finalWorkspaceRoot ? { workspaceRoot: finalWorkspaceRoot } : {}),
        ...(backendId ? { defaultAgentId: backendId, defaultModel: normalizedModel } : {})
      }
      const nextCfg = await window.inknexus.config.save(patch)
      setConfig(nextCfg)
      if (backendId) {
        setAgentSelection({
          backendId,
          model: normalizedModel,
          reasoning: agentSelection.reasoning || nextCfg.defaultReasoning || 'high',
          contextWindowOverride: nextCfg.cliContextWindows?.[backendId]
        })
      }
      const scanned = await window.inknexus.projects.scan(nextCfg.workspaceRoot).catch(() => [])
      setProjects(scanned)
      onClose(true)
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: `保存引导设置失败：${err instanceof Error ? err.message : String(err)}`
      })
    } finally {
      setFinishing(false)
    }
  }

  const handleConnectApi = async () => {
    if (!selectedPreset) return
    if (!apiKeyInput.trim() && !selectedPreset.hasApiKey && selectedPreset.presetId !== 'api-ollama') {
      setStatusMessage({ ok: false, text: `请先输入 ${selectedPreset.name} 的 API Key` })
      return
    }
    const targetModel =
      modelInput.trim() || apiModelOptions[0]?.id || selectedPreset.models[0] || ''
    const mergedModels = targetModel
      ? [targetModel, ...selectedPreset.models.filter((m) => m !== targetModel)]
      : selectedPreset.models

    setConnectingApi(true)
    setApiVerified(false)
    setStatusMessage(null)
    try {
      const updatedApis = await window.inknexus.agents.saveApi(selectedPreset.presetId, {
        ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
        ...(baseUrlInput.trim() ? { baseUrl: baseUrlInput.trim() } : {}),
        ...(endpointInput.trim() ? { endpointId: endpointInput.trim() } : {}),
        ...(mergedModels.length > 0 ? { models: mergedModels } : {}),
        enabled: true
      })
      setApiConfigs(updatedApis)

      const res = await window.inknexus.agents.testApi(selectedPreset.presetId, targetModel)
      if (!res.ok) {
        setStatusMessage({ ok: false, text: `密钥已保存，但连通测试未通过：${res.message}` })
        return
      }

      const fetched = res.discoveredModels ?? []
      if (fetched.length > 0) {
        setDiscoveredModels(fetched)
        const allIds = Array.from(
          new Set([
            ...(targetModel ? [targetModel] : []),
            ...fetched.map((m) => m.id),
            ...mergedModels
          ])
        )
        const nextPrimary = targetModel || fetched[0].id
        setModelInput(nextPrimary)
        const syncedApis = await window.inknexus.agents.saveApi(selectedPreset.presetId, {
          models: allIds,
          enabled: true
        })
        setApiConfigs(syncedApis)
      }

      setApiVerified(true)
      const countText =
        fetched.length > 0 ? `，并自动读取到 ${fetched.length} 个可用模型` : ''
      setStatusMessage({
        ok: true,
        text: `✓ 已成功连通 ${selectedPreset.name}${countText}！确认无误后，请点击右下角「完成设置，开始创作」结束引导。`
      })
      toast.success(`已连通 ${selectedPreset.name}，请点击「完成设置，开始创作」保存生效`)
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: err instanceof Error ? err.message : String(err)
      })
    } finally {
      setConnectingApi(false)
    }
  }

  const handleAddManualModel = () => {
    const clean = manualModelInput.trim()
    if (!clean) return
    setCustomAddedModels((prev) => (prev.includes(clean) ? prev : [...prev, clean]))
    setModelInput(clean)
    setManualModelInput('')
    setApiVerified(false)
  }

  const handleTestCli = async (agent: AgentBackendInfo) => {
    setTestingCliId(agent.id)
    setStatusMessage(null)
    try {
      const res = await window.inknexus.agents.testLocal(agent)
      const nextAuth: AgentBackendInfo['authState'] =
        res.authState === 'authenticated'
          ? 'authenticated'
          : res.authState === 'needs-login'
            ? 'needs-login'
            : 'unknown'
      if (res.ok && agent.models.length === 0) {
        const refreshed = await window.inknexus.agents.discover().catch(() => null)
        if (refreshed && refreshed.length > 0) {
          setLocalAgents(
            refreshed.map((a) =>
              a.id === agent.id ? { ...a, authState: 'authenticated', authHint: res.message } : a
            )
          )
        } else {
          setLocalAgents(
            localAgents.map((a) =>
              a.id === agent.id ? { ...a, authState: nextAuth, authHint: res.message } : a
            )
          )
        }
      } else {
        setLocalAgents(
          localAgents.map((a) =>
            a.id === agent.id ? { ...a, authState: nextAuth, authHint: res.message } : a
          )
        )
      }
      setStatusMessage({ ok: res.ok, text: `${agent.name}：${res.message}` })
      if (res.ok) {
        setSelectedCliId(agent.id)
        toast.success(`${agent.name} 真实对话连通成功，已为您选中！`)
      }
    } catch (err) {
      setStatusMessage({
        ok: false,
        text: `${agent.name}：${err instanceof Error ? err.message : String(err)}`
      })
    } finally {
      setTestingCliId(null)
    }
  }

  const handleLaunchLogin = async (agent: AgentBackendInfo) => {
    try {
      const res = await window.inknexus.agents.launchLogin(agent)
      setStatusMessage({ ok: res.ok, text: res.message })
      if (res.ok) toast.info(res.message)
      else toast.error(res.message)
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      setStatusMessage({ ok: false, text: msg })
      toast.error(msg)
    }
  }

  const handleFinishStep2 = async () => {
    if (tab === 'api' && selectedPreset && (apiVerified || apiKeyInput.trim() || selectedPreset.hasApiKey || selectedPreset.presetId === 'api-ollama')) {
      const targetModel =
        modelInput.trim() || apiModelOptions[0]?.id || selectedPreset.models[0] || ''
      const mergedModels = Array.from(
        new Set([
          ...(targetModel ? [targetModel] : []),
          ...apiModelOptions.map((o) => o.id)
        ])
      )
      if (!apiVerified && (apiKeyInput.trim() || mergedModels.length > 0)) {
        try {
          const updatedApis = await window.inknexus.agents.saveApi(selectedPreset.presetId, {
            ...(apiKeyInput.trim() ? { apiKey: apiKeyInput.trim() } : {}),
            ...(baseUrlInput.trim() ? { baseUrl: baseUrlInput.trim() } : {}),
            ...(endpointInput.trim() ? { endpointId: endpointInput.trim() } : {}),
            ...(mergedModels.length > 0 ? { models: mergedModels } : {}),
            enabled: Boolean(apiKeyInput.trim() || selectedPreset.hasApiKey)
          })
          setApiConfigs(updatedApis)
        } catch {
          // fallback to finishing selection
        }
      }
      await finishWithSelection(selectedPreset.presetId, targetModel)
      toast.success(`已完成初始设置，默认引擎：${selectedPreset.name}${targetModel ? ` (${targetModel})` : ''}`)
      return
    }
    const pickedCli =
      (selectedCliId
        ? localAgents.find((a) => a.id === selectedCliId && a.status === 'available')
        : undefined) ??
      groupedLocals.authenticated[0]
    if (tab === 'cli' && pickedCli) {
      await finishWithSelection(pickedCli.id, pickedCli.models[0] || '')
      toast.success(`已完成初始设置，默认引擎：${pickedCli.name}`)
      return
    }
    const readyApi =
      (selectedPreset?.enabled && selectedPreset?.hasApiKey ? selectedPreset : undefined) ??
      apiConfigs.find((a) => a.enabled && a.hasApiKey)
    if (readyApi) {
      await finishWithSelection(readyApi.presetId, readyApi.models[0] || '')
      toast.success(`已完成初始设置，默认引擎：${readyApi.name}`)
      return
    }
    if (pickedCli) {
      await finishWithSelection(pickedCli.id, pickedCli.models[0] || '')
      return
    }
    await finishWithSelection()
    toast.success('已保存本地小说工作目录，随时可在设置内连接 AI 引擎')
  }

  const handleSkipOnboarding = async () => {
    try {
      const saved = await window.inknexus.config.save({ onboardingCompleted: true })
      setConfig(saved)
    } catch {
      // ignore offline preview failure
    }
    onClose(true)
  }

  const renderCliGroup = (
    title: string,
    items: AgentBackendInfo[],
    muted = false
  ): React.ReactNode => {
    if (items.length === 0) return null
    return (
      <div className="space-y-1.5">
        <div className="flex items-center justify-between text-[0.72rem] font-semibold text-text-secondary">
          <span>
            {title}（{items.length}）
          </span>
        </div>
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          {items.map((agent) => {
            const badge = getAuthStateBadgeMeta(agent)
            const isSelected = selectedCliId === agent.id
            const badgeCls =
              badge.tone === 'success'
                ? 'bg-success-soft text-success'
                : badge.tone === 'warning'
                  ? 'bg-warning-soft text-warning'
                  : badge.tone === 'info'
                    ? 'bg-accent-soft text-accent'
                    : 'border border-border bg-surface text-text-muted'
            const sourceTag =
              agent.source === 'custom-override'
                ? '外部桥接 · custom-agents.json'
                : agent.kind === 'acp'
                  ? 'ACP 协议'
                  : '内置 CLI'
            return (
              <div
                key={agent.id}
                className={`flex flex-col justify-between gap-2 rounded-xl border p-3 text-xs transition ${
                  isSelected
                    ? 'border-accent bg-accent-soft/35 shadow-xs'
                    : muted
                      ? 'border-border/65 bg-surface/55 opacity-80'
                      : 'border-border bg-surface'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-semibold text-text-primary">{agent.name}</span>
                    <span className={`shrink-0 rounded-full px-2 py-0.5 text-[0.68rem] font-medium ${badgeCls}`}>
                      {badge.label}
                    </span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[0.68rem] text-text-muted">
                    <span className="rounded bg-surface-raised px-1.5 py-0.5">{sourceTag}</span>
                    {agent.models.length > 0 && <span>{agent.models.length} 个模型</span>}
                  </div>
                  <p className="mt-1 line-clamp-2 text-[0.72rem] leading-relaxed text-text-secondary">
                    {agent.authHint || agent.description}
                  </p>
                </div>

                {agent.status === 'available' ? (
                  <div className="flex flex-wrap items-center justify-end gap-1.5 border-t border-border/60 pt-2">
                    {agent.loginCommand && (
                      <button
                        type="button"
                        onClick={() => void handleLaunchLogin(agent)}
                        className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 py-1 text-[0.72rem] text-text-secondary hover:border-accent hover:text-accent"
                      >
                        <Terminal className="h-3 w-3" />
                        <span>一键登录</span>
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={testingCliId === agent.id}
                      onClick={() => void handleTestCli(agent)}
                      className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2 py-1 text-[0.72rem] text-text-primary hover:border-accent hover:text-accent disabled:opacity-45"
                    >
                      <span>{testingCliId === agent.id ? '实测中...' : '实测连通'}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSelectedCliId(agent.id)
                        toast.success(`已选定默认引擎：${agent.name}`)
                      }}
                      className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[0.72rem] font-semibold transition ${
                        isSelected
                          ? 'bg-accent text-on-accent'
                          : 'border border-accent/45 bg-accent-soft/60 text-accent hover:bg-accent hover:text-on-accent'
                      }`}
                    >
                      {isSelected && <Check className="h-3 w-3" />}
                      <span>{isSelected ? '已选为默认' : '选为默认引擎'}</span>
                    </button>
                  </div>
                ) : (
                  <div className="border-t border-border/60 pt-1.5 text-[0.68rem] text-text-muted">
                    本机未检测到可执行文件，可通过下方 Bridge 说明接入。
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </div>
    )
  }

  const isAlreadyReady = hasReadyEngine(localAgents, apiConfigs)
  const visibleApis = showAllApis ? sortedApis : sortedApis.slice(0, 9)
  const repairPrompt = buildAgentBridgeRepairPrompt(bridgePaths)

  return createPortal(
    <div
      className="no-drag fixed inset-0 z-[95] flex items-center justify-center bg-black/50 p-4 backdrop-blur-xs"
      onClick={() => void handleSkipOnboarding()}
    >
      <div
        data-testid="connection-onboarding-modal"
        role="dialog"
        aria-label="首次启动设置向导"
        onClick={(e) => e.stopPropagation()}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-2xl border border-border bg-surface-raised text-text-primary shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-border/70 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-accent-soft text-accent">
              <Sparkles className="h-5 w-5" />
            </span>
            <div>
              <h2 className="text-base font-bold text-text-primary">
                欢迎使用墨枢 · 两步完成初始工作区与引擎配置
              </h2>
              <p className="mt-0.5 text-xs text-text-secondary">
                {isAlreadyReady
                  ? '确定小说文件存放目录，并确认或切换你的默认 AI 创作引擎。'
                  : '先选好作品存放目录，再扫描本机 ACP / CLI 或填写主流模型 API，一次配置即可开写。'}
              </p>
            </div>
          </div>
          <button
            type="button"
            aria-label="关闭引导窗口"
            onClick={() => void handleSkipOnboarding()}
            className="rounded-lg p-1 text-text-muted hover:bg-surface hover:text-text-primary"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Clickable Two-Step Navigation */}
        <div className="grid grid-cols-2 gap-2 border-b border-border/60 bg-surface/65 px-5 py-2.5 text-xs">
          <button
            type="button"
            data-testid="onboarding-step-1-btn"
            onClick={() => {
              setStep(1)
              setStatusMessage(null)
            }}
            className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition ${
              step === 1
                ? 'border-accent bg-accent-soft/80 text-accent shadow-xs'
                : 'border-border bg-surface-raised text-text-secondary hover:border-accent/40 hover:text-text-primary'
            }`}
          >
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.7rem] font-bold ${
                step === 1 ? 'bg-accent text-on-accent' : 'bg-success-soft text-success'
              }`}
            >
              {step === 2 ? '✓' : '1'}
            </span>
            <div className="min-w-0">
              <div className="truncate font-semibold">第 1 步 · 设置本地小说工作目录</div>
              <div className="truncate text-[0.68rem] opacity-80">
                {workspaceInput.trim() || '选择大纲、正文与资产存储路径'}
              </div>
            </div>
          </button>

          <button
            type="button"
            data-testid="onboarding-step-2-btn"
            onClick={() => {
              setStep(2)
              setStatusMessage(null)
            }}
            className={`flex items-center gap-2 rounded-xl border px-3 py-2 text-left transition ${
              step === 2
                ? 'border-accent bg-accent-soft/80 text-accent shadow-xs'
                : 'border-border bg-surface-raised text-text-secondary hover:border-accent/40 hover:text-text-primary'
            }`}
          >
            <span
              className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full text-[0.7rem] font-bold ${
                step === 2 ? 'bg-accent text-on-accent' : 'bg-surface text-text-muted'
              }`}
            >
              2
            </span>
            <div className="min-w-0">
              <div className="truncate font-semibold">第 2 步 · 连接 AI 创作引擎（二选一）</div>
              <div className="truncate text-[0.68rem] opacity-80">
                本机 ACP / CLI 扫描或填写模型 API
              </div>
            </div>
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-5 py-4">
          {step === 1 && (
            <div data-testid="onboarding-step-1" className="space-y-4 text-xs">
              <div className="rounded-2xl border border-border bg-surface/75 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-text-primary">选择本地小说工作总目录（workspaceRoot）</h3>
                    <p className="mt-1 leading-relaxed text-text-secondary">
                      你的所有小说设定、卷纲、章节正文、版本快照与创作资产都会安全保存在该目录下，可随时迁移或备份。
                    </p>
                  </div>
                </div>

                <div className="mt-3 flex flex-wrap gap-2">
                  <input
                    type="text"
                    data-testid="onboarding-workspace-input"
                    value={workspaceInput}
                    onChange={(e) => setWorkspaceInput(e.target.value)}
                    placeholder={defaultWorkspaceRoot || '例如：D:\\Novels\\InkNexus\\Contents'}
                    className="h-9 min-w-[240px] flex-1 rounded-xl border border-border bg-surface-raised px-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
                  />
                  <button
                    type="button"
                    data-testid="onboarding-pick-folder-btn"
                    onClick={() => void handlePickWorkspaceFolder()}
                    className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-accent px-3.5 text-xs font-medium text-on-accent hover:bg-accent-hover"
                  >
                    <FolderSearch className="h-3.5 w-3.5" />
                    <span>浏览文件夹</span>
                  </button>
                  {defaultWorkspaceRoot && (
                    <button
                      type="button"
                      data-testid="onboarding-reset-folder-btn"
                      onClick={() => {
                        setWorkspaceInput(defaultWorkspaceRoot)
                        setStatusMessage(null)
                      }}
                      className="inline-flex h-9 items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 text-xs text-text-secondary hover:border-accent hover:text-accent"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      <span>恢复默认目录</span>
                    </button>
                  )}
                </div>

                {defaultWorkspaceRoot && (
                  <div className="mt-2 truncate font-mono text-[0.7rem] text-text-muted">
                    默认推荐路径：{defaultWorkspaceRoot}
                  </div>
                )}
              </div>

              <div className="rounded-2xl border border-border/80 bg-surface/55 p-4">
                <div className="font-semibold text-text-primary">完成设置后将自动校验并创建标准创作分类目录：</div>
                <div className="mt-2.5 grid grid-cols-2 gap-2 sm:grid-cols-4">
                  {CATEGORY_SUBFOLDERS.map((sub) => (
                    <div
                      key={sub.name}
                      className="rounded-xl border border-border/80 bg-surface-raised px-3 py-2"
                    >
                      <div className="flex items-center gap-1.5 font-semibold text-text-primary">
                        <FolderOpen className="h-3.5 w-3.5 text-accent" />
                        <span>{sub.name}</span>
                      </div>
                      <div className="mt-0.5 text-[0.68rem] text-text-muted">{sub.hint}</div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {step === 2 && (
            <div data-testid="onboarding-step-2" className="space-y-3.5">
              {/* Step 2 Engine Mode Tabs */}
              <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border/70 bg-surface/65 p-1.5 text-xs">
                <button
                  type="button"
                  data-testid="onboarding-tab-cli"
                  onClick={() => {
                    setTab('cli')
                    setStatusMessage(null)
                  }}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                    tab === 'cli'
                      ? 'bg-accent text-on-accent shadow-xs'
                      : 'text-text-secondary hover:bg-surface-raised hover:text-text-primary'
                  }`}
                >
                  <Cpu className="h-3.5 w-3.5" />
                  <span>本机 ACP / CLI 扫描（{availableLocalsCount} 个可用）</span>
                </button>
                <button
                  type="button"
                  data-testid="onboarding-tab-api"
                  onClick={() => {
                    setTab('api')
                    setStatusMessage(null)
                  }}
                  className={`inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 font-medium transition ${
                    tab === 'api'
                      ? 'bg-accent text-on-accent shadow-xs'
                      : 'text-text-secondary hover:bg-surface-raised hover:text-text-primary'
                  }`}
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  <span>填写模型 API（二选一）</span>
                </button>
              </div>

              {tab === 'cli' && (
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <span className="text-text-secondary">
                      {rediscovering
                        ? '正在扫描本机内置 CLI 与 custom-agents.json 外部 ACP 代理…'
                        : '按「一键登录 → 实测连通 → 选为默认引擎」确认本地创作后端。'}
                    </span>
                    <button
                      type="button"
                      disabled={rediscovering}
                      onClick={() => void handleRediscover(false)}
                      className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-border bg-surface px-2.5 py-1.5 text-xs font-medium text-text-primary hover:border-accent hover:text-accent disabled:opacity-45"
                    >
                      <RefreshCw className={`h-3 w-3 ${rediscovering ? 'animate-spin' : ''}`} />
                      <span>{rediscovering ? '扫描中...' : '重新扫描本机 CLI'}</span>
                    </button>
                  </div>

                  {renderCliGroup('已登录可用', groupedLocals.authenticated)}
                  {renderCliGroup('需先登录', groupedLocals.needsLogin)}
                  {renderCliGroup('待验证', groupedLocals.unknown)}
                  {renderCliGroup('未检测到', groupedLocals.notInstalled, true)}

                  {/* Collapsible External Agent / ACP Bridge Panel */}
                  <div className="rounded-2xl border border-border/80 bg-surface/60 p-3 text-xs">
                    <button
                      type="button"
                      data-testid="onboarding-bridge-toggle"
                      onClick={() => setBridgeOpen((o) => !o)}
                      className="flex w-full items-center justify-between text-left font-semibold text-text-primary"
                    >
                      <span className="inline-flex items-center gap-1.5">
                        {bridgeOpen ? <ChevronDown className="h-3.5 w-3.5 text-accent" /> : <ChevronRight className="h-3.5 w-3.5 text-accent" />}
                        <span>如何把 Qoder / WorkBuddy / 其他 ACP Agent 桥接进来？（custom-agents.json）</span>
                      </span>
                      <span className="text-[0.7rem] font-normal text-accent">
                        {bridgeOpen ? '收起' : '展开说明与提示词'}
                      </span>
                    </button>

                    {bridgeOpen && (
                      <div className="mt-3 space-y-2.5 border-t border-border/60 pt-3">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              if (bridgePaths?.installDir) {
                                void window.inknexus.projects.openFolder(bridgePaths.installDir)
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
                          >
                            <FileText className="h-3 w-3" />
                            <span>打开 Bridge 说明目录</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (bridgePaths?.configDir) {
                                void window.inknexus.projects.openFolder(bridgePaths.configDir)
                              }
                            }}
                            className="inline-flex items-center gap-1 rounded-lg border border-border bg-surface-raised px-2.5 py-1 text-xs text-text-secondary hover:border-accent hover:text-accent"
                          >
                            <FolderOpen className="h-3 w-3" />
                            <span>打开 custom-agents.json 目录</span>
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
                            <span>一键复制 Agent 对接提示词</span>
                          </button>
                        </div>
                        <pre className="whitespace-pre-wrap rounded-xl border border-border/70 bg-surface-raised p-3 font-mono text-[0.72rem] leading-relaxed text-text-secondary select-all">
                          {repairPrompt}
                        </pre>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {tab === 'api' && (
                <div className="space-y-3.5">
                  <div>
                    <div className="mb-1.5 flex items-center justify-between text-xs font-medium text-text-secondary">
                      <span>1. 选择要接入的模型服务商</span>
                      {sortedApis.length > 9 && (
                        <button
                          type="button"
                          onClick={() => setShowAllApis((v) => !v)}
                          className="text-[0.72rem] text-accent hover:underline"
                        >
                          {showAllApis ? '收起其余服务商' : `展开全部 (${sortedApis.length})`}
                        </button>
                      )}
                    </div>
                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                      {visibleApis.map((item) => {
                        const active = selectedPreset?.presetId === item.presetId
                        return (
                          <button
                            key={item.presetId}
                            type="button"
                            data-testid={`onboarding-api-card-${item.presetId}`}
                            onClick={() => applySelectedPreset(item)}
                            className={`flex flex-col items-start rounded-xl border px-2.5 py-2 text-left transition ${
                              active
                                ? 'border-accent bg-accent-soft/80 text-accent shadow-xs'
                                : 'border-border bg-surface text-text-primary hover:border-accent/40'
                            }`}
                          >
                            <span className="w-full truncate text-xs font-semibold">{item.name}</span>
                            <span className="mt-0.5 text-[0.7rem] text-text-muted">
                              {item.hasApiKey ? '已填 Key' : item.models[0] || '兼容协议'}
                            </span>
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  {selectedPreset && (
                    <div className="space-y-3 rounded-2xl border border-border bg-surface/75 p-4 text-xs">
                      {(selectedPreset.docHint || selectedPreset.docUrl) && (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-surface-raised/80 px-3 py-2 text-[0.72rem] text-text-secondary">
                          <span>{selectedPreset.docHint}</span>
                          {selectedPreset.docUrl && (
                            <button
                              type="button"
                              onClick={() => void window.inknexus.app.openExternal(selectedPreset.docUrl!)}
                              className="inline-flex shrink-0 items-center gap-1 font-medium text-accent hover:underline"
                            >
                              <ExternalLink className="h-3 w-3" />
                              <span>查看官网接入文档</span>
                            </button>
                          )}
                        </div>
                      )}

                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div>
                          <label className="text-xs font-medium text-text-secondary">API Key</label>
                          <input
                            type="password"
                            data-testid="onboarding-api-key-input"
                            value={apiKeyInput}
                            onChange={(e) => {
                              setApiKeyInput(e.target.value)
                              setApiVerified(false)
                            }}
                            placeholder={
                              selectedPreset.hasApiKey
                                ? '已保存密钥（留空沿用）'
                                : selectedPreset.presetId === 'api-spark'
                                  ? 'ak-...'
                                  : 'sk-...'
                            }
                            className="mt-1 h-9 w-full rounded-xl border border-border bg-surface-raised px-3 font-mono text-xs outline-none focus:border-accent"
                          />
                        </div>
                        <div>
                          <label className="text-xs font-medium text-text-secondary">接入地址 Base URL（默认可用）</label>
                          <input
                            type="text"
                            value={baseUrlInput}
                            onChange={(e) => {
                              setBaseUrlInput(e.target.value)
                              setApiVerified(false)
                            }}
                            placeholder={selectedPreset.baseUrl || 'https://...'}
                            className="mt-1 h-9 w-full rounded-xl border border-border bg-surface-raised px-3 font-mono text-xs outline-none focus:border-accent"
                          />
                        </div>
                        <div className="sm:col-span-2 space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-xs font-medium text-text-secondary">
                              选择可用模型（测试连通后自动拉取列表，或手动添加）
                            </label>
                            {discoveredModels.length > 0 && (
                              <span className="text-[0.72rem] font-medium text-success">
                                已获取 {discoveredModels.length} 个模型
                              </span>
                            )}
                          </div>
                          <div className="flex flex-wrap items-center gap-2">
                            <select
                              data-testid="onboarding-api-model-select"
                              value={modelInput || apiModelOptions[0]?.id || ''}
                              onChange={(e) => setModelInput(e.target.value)}
                              className="h-9 min-w-[200px] flex-1 rounded-xl border border-border bg-surface-raised px-3 font-mono text-xs text-text-primary outline-none focus:border-accent"
                            >
                              {apiModelOptions.length === 0 ? (
                                <option value="">请先测试连通或手动添加模型</option>
                              ) : (
                                apiModelOptions.map((opt) => (
                                  <option key={opt.id} value={opt.id}>
                                    {opt.label}
                                  </option>
                                ))
                              )}
                            </select>
                            <div className="flex items-center gap-1">
                              <input
                                type="text"
                                value={manualModelInput}
                                onChange={(e) => setManualModelInput(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === 'Enter') {
                                    e.preventDefault()
                                    handleAddManualModel()
                                  }
                                }}
                                placeholder="手动添加模型 ID..."
                                className="h-9 w-40 rounded-xl border border-border bg-surface-raised px-2.5 font-mono text-xs outline-none focus:border-accent"
                              />
                              <button
                                type="button"
                                onClick={handleAddManualModel}
                                disabled={!manualModelInput.trim()}
                                className="h-9 rounded-xl border border-border bg-surface-raised px-2.5 text-xs font-medium text-text-primary hover:border-accent disabled:opacity-45"
                              >
                                + 添加
                              </button>
                            </div>
                          </div>
                        </div>
                        {selectedPreset.presetId === 'api-doubao' && (
                          <div className="sm:col-span-2">
                            <label className="text-xs font-medium text-text-secondary">推理接入点 Endpoint ID（豆包必填）</label>
                            <input
                              type="text"
                              value={endpointInput}
                              onChange={(e) => {
                                setEndpointInput(e.target.value)
                                setApiVerified(false)
                              }}
                              placeholder="ep-..."
                              className="mt-1 h-9 w-full rounded-xl border border-border bg-surface-raised px-3 font-mono text-xs outline-none focus:border-accent"
                            />
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <span className="text-[0.72rem] text-text-muted">
                          {apiVerified
                            ? '✓ 已连通验证，可切换下拉模型后点击右下角「完成设置，开始创作」'
                            : '密钥仅通过系统加密保险库保存于本机，绝不上传第三方。'}
                        </span>
                        <button
                          type="button"
                          data-testid="onboarding-test-api-btn"
                          disabled={connectingApi || finishing}
                          onClick={() => void handleConnectApi()}
                          className={`inline-flex h-9 items-center gap-1.5 rounded-xl px-4 text-xs font-semibold shadow-sm transition disabled:opacity-45 ${
                            apiVerified
                              ? 'border border-success/50 bg-success-soft text-success hover:opacity-90'
                              : 'bg-accent text-on-accent hover:bg-accent-hover'
                          }`}
                        >
                          <CheckCircle2 className="h-3.5 w-3.5" />
                          <span>
                            {connectingApi ? '正在连通测试...' : apiVerified ? '✓ 已连通（重新测试）' : '测试连通'}
                          </span>
                        </button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {statusMessage && (
            <div
              className={`mt-3 rounded-xl border px-3 py-2 text-xs leading-relaxed ${
                statusMessage.ok
                  ? 'border-success/40 bg-success-soft/70 text-success'
                  : 'border-warning/45 bg-warning-soft/75 text-warning'
              }`}
            >
              {statusMessage.text}
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 bg-surface/65 px-5 py-3 text-xs">
          <button
            type="button"
            data-testid="onboarding-skip-btn"
            onClick={() => void handleSkipOnboarding()}
            className="rounded-xl border border-border bg-surface-raised px-3.5 py-1.5 font-medium text-text-secondary hover:border-accent/50 hover:text-text-primary"
          >
            {config?.onboardingCompleted ? '关闭' : '跳过 / 稍后再说'}
          </button>

          <div className="flex items-center gap-2">
            {step === 1 ? (
              <button
                type="button"
                data-testid="onboarding-next-btn"
                onClick={() => {
                  setStep(2)
                  setStatusMessage(null)
                }}
                className="inline-flex items-center gap-1 rounded-xl bg-accent px-4 py-1.5 font-semibold text-on-accent hover:bg-accent-hover"
              >
                <span>下一步：连接 AI 引擎</span>
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            ) : (
              <>
                <button
                  type="button"
                  data-testid="onboarding-prev-btn"
                  onClick={() => {
                    setStep(1)
                    setStatusMessage(null)
                  }}
                  className="inline-flex items-center gap-1 rounded-xl border border-border bg-surface-raised px-3 py-1.5 font-medium text-text-secondary hover:border-accent/50 hover:text-text-primary"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  <span>上一步：目录设置</span>
                </button>
                <button
                  type="button"
                  data-testid="onboarding-finish-btn"
                  disabled={finishing || connectingApi}
                  onClick={() => void handleFinishStep2()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-gradient-to-r from-[#7855DA] to-[#684BD2] px-4 py-1.5 font-semibold text-white shadow-sm hover:opacity-95 disabled:opacity-45"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  <span>{finishing ? '正在保存...' : '完成设置，开始创作'}</span>
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </div>,
    document.body
  )
}
