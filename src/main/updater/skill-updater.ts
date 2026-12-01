import fs from 'fs'
import path from 'path'
import { createRequire } from 'module'
import JSZip from 'jszip'
import type { SkillId, SkillRegistryItem } from '@shared/types'
import { AppDataStore } from '../storage/appdata-store'
import {
  SkillLoader,
  parseSkillFrontmatter,
  parseSkillVersion,
  type SkillRegistryMeta
} from '../orchestrator/skill-loader'

const require = createRequire(import.meta.url)

function resolveDefaultFetch(): typeof fetch {
  try {
    const electronMod = require('electron') as { net?: { fetch?: typeof fetch } } | undefined
    if (electronMod?.net && typeof electronMod.net.fetch === 'function') {
      return electronMod.net.fetch.bind(electronMod.net)
    }
  } catch {
    // Fallback to global fetch outside Electron runtime (e.g. Vitest)
  }
  return globalThis.fetch.bind(globalThis)
}

export interface SkillRepoSpec {
  id: SkillId
  name: string
  repoOwner: string
  repoName: string
  repoUrl: string
}

export const SKILL_GITHUB_REGISTRY: SkillRepoSpec[] = [
  {
    id: 'story-world-architect',
    name: '小说世界观架构师',
    repoOwner: 'LilHaopeng',
    repoName: 'story-world-architect',
    repoUrl: 'https://github.com/LilHaopeng/story-world-architect'
  },
  {
    id: 'story-outline-architect',
    name: '小说大纲架构师',
    repoOwner: 'LilHaopeng',
    repoName: 'story-outline-architect',
    repoUrl: 'https://github.com/LilHaopeng/story-outline-architect'
  },
  {
    id: 'story-prose-writer',
    name: '小说正文写作',
    repoOwner: 'LilHaopeng',
    repoName: 'story-prose-writer',
    repoUrl: 'https://github.com/LilHaopeng/story-prose-writer'
  },
  {
    id: 'webnovel-short-studio',
    name: '短篇网文与微短剧创作室',
    repoOwner: 'LilHaopeng',
    repoName: 'webnovel-short-studio',
    repoUrl: 'https://github.com/LilHaopeng/webnovel-short-studio'
  },
  {
    id: 'webnovel-long-studio',
    name: '商业连载长篇网文创作室',
    repoOwner: 'LilHaopeng',
    repoName: 'webnovel-long-studio',
    repoUrl: 'https://github.com/LilHaopeng/webnovel-long-studio'
  },
  {
    id: 'ai-drama-script-studio',
    name: 'AI 短剧与漫剧编剧工作室',
    repoOwner: 'LilHaopeng',
    repoName: 'ai-drama-script-studio',
    repoUrl: 'https://github.com/LilHaopeng/ai-drama-script-studio'
  }
]

function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = b.replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const va = pa[i] ?? 0
    const vb = pb[i] ?? 0
    if (va !== vb) return va - vb
  }
  return 0
}

export function parseGithubRepoInput(repoUrlOrSlug: string): { owner: string; repo: string; repoUrl: string } {
  const raw = repoUrlOrSlug.trim().replace(/\.git$/i, '').replace(/\/+$/, '')
  if (!raw) throw new Error('请输入 GitHub 仓库地址或 owner/repo')

  let owner = ''
  let repo = ''
  const urlMatch = raw.match(/^https?:\/\/github\.com\/([^/]+)\/([^/]+)(?:\/.*)?$/i)
  if (urlMatch) {
    owner = urlMatch[1]
    repo = urlMatch[2]
  } else {
    const slugMatch = raw.match(/^([^/\s]+)\/([^/\s]+)$/)
    if (slugMatch) {
      owner = slugMatch[1]
      repo = slugMatch[2]
    }
  }

  if (!owner || !repo || !/^[a-zA-Z0-9._-]+$/.test(owner) || !/^[a-zA-Z0-9._-]+$/.test(repo)) {
    throw new Error('无效的 GitHub 仓库格式，请使用 owner/repo 或 https://github.com/owner/repo')
  }

  return {
    owner,
    repo,
    repoUrl: `https://github.com/${owner}/${repo}`
  }
}

async function extractGithubZipArchive(zipBuffer: Buffer, targetDir: string): Promise<{ skillMdText: string }> {
  const zip = await JSZip.loadAsync(zipBuffer)
  const skillMdEntries = Object.keys(zip.files)
    .filter((k) => !zip.files[k].dir && !k.startsWith('__MACOSX/') && (k === 'SKILL.md' || k.endsWith('/SKILL.md')))
    .sort((a, b) => a.split('/').length - b.split('/').length)

  if (skillMdEntries.length === 0) {
    throw new Error('该 GitHub 仓库未找到 SKILL.md 文件')
  }

  const mainMdKey = skillMdEntries[0]
  const prefix = mainMdKey.includes('/') ? mainMdKey.slice(0, mainMdKey.lastIndexOf('/') + 1) : ''
  const skillMdText = await zip.files[mainMdKey].async('string')

  const resolvedTarget = path.resolve(targetDir)
  if (fs.existsSync(resolvedTarget)) {
    fs.rmSync(resolvedTarget, { recursive: true, force: true })
  }
  fs.mkdirSync(resolvedTarget, { recursive: true })

  for (const [entryKey, zipObj] of Object.entries(zip.files)) {
    if (zipObj.dir || entryKey.startsWith('__MACOSX/')) continue
    if (prefix && !entryKey.startsWith(prefix)) continue
    const rel = (prefix ? entryKey.slice(prefix.length) : entryKey).replace(/\\/g, '/')
    if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) continue
    const dest = path.resolve(resolvedTarget, rel)
    if (!dest.startsWith(resolvedTarget + path.sep)) continue
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    fs.writeFileSync(dest, await zipObj.async('nodebuffer'))
  }

  return { skillMdText }
}

export class SkillUpdaterService {
  private readonly fetchImpl: typeof fetch

  constructor(
    private readonly skillLoader: SkillLoader,
    private readonly store: AppDataStore,
    fetchImpl?: typeof fetch
  ) {
    this.fetchImpl = fetchImpl ?? resolveDefaultFetch()
  }

  private async smartFetch(url: string, init?: RequestInit): Promise<Response> {
    return this.fetchImpl(url, init)
  }

  private async fetchCommitSha(owner: string, repo: string): Promise<{ sha?: string; branch: string }> {
    const apiHeaders: Record<string, string> = {
      'User-Agent': 'InkNexus-Studio-Updater',
      Accept: 'application/vnd.github+json'
    }
    const ghToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
    if (ghToken) apiHeaders.Authorization = `Bearer ${ghToken}`

    for (const branch of ['main', 'master']) {
      // 1. Rate-limit-free GitHub Atom feed first (avoids burning 60/hr unauthenticated REST quota)
      try {
        const atomRes = await this.smartFetch(
          `https://github.com/${owner}/${repo}/commits/${branch}.atom`,
          { headers: { 'User-Agent': 'InkNexus-Studio-Updater', Accept: 'application/atom+xml' } }
        )
        if (atomRes.ok) {
          const xml = await atomRes.text()
          const shaMatch = xml.match(/Commit\/([0-9a-f]{7,40})/i)
          if (shaMatch?.[1]) {
            return { sha: shaMatch[1].slice(0, 8), branch }
          }
        }
      } catch {
        // Fall through to REST API fallback
      }

      // 2. Fallback: GitHub REST commits API
      try {
        const res = await this.smartFetch(
          `https://api.github.com/repos/${owner}/${repo}/commits/${branch}`,
          { headers: apiHeaders }
        )
        if (res.ok) {
          const json = (await res.json()) as { sha?: string }
          return { sha: json.sha?.slice(0, 8), branch }
        }
      } catch {
        // Try next branch
      }
    }
    return { branch: 'main' }
  }

  private async fetchRemoteSkillMd(owner: string, repo: string, preferredBranch = 'main'): Promise<string | null> {
    const branches = preferredBranch === 'master' ? ['master', 'main'] : ['main', 'master']
    const apiHeaders: Record<string, string> = {
      'User-Agent': 'InkNexus-Studio-Updater',
      Accept: 'application/vnd.github+json'
    }
    const ghToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
    if (ghToken) apiHeaders.Authorization = `Bearer ${ghToken}`

    for (const branch of branches) {
      // 1. Primary (rate-limit-free): raw.githubusercontent.com
      try {
        const rawRes = await this.smartFetch(
          `https://raw.githubusercontent.com/${owner}/${repo}/${branch}/SKILL.md`,
          { headers: { 'User-Agent': 'InkNexus-Studio-Updater' } }
        )
        if (rawRes.ok) {
          return await rawRes.text()
        }
      } catch {
        // Fall through to github.com raw & REST API
      }

      // 2. Secondary (rate-limit-free): github.com raw redirect
      try {
        const webRawRes = await this.smartFetch(
          `https://github.com/${owner}/${repo}/raw/${branch}/SKILL.md`,
          { headers: { 'User-Agent': 'InkNexus-Studio-Updater' }, redirect: 'follow' }
        )
        if (webRawRes.ok) {
          const text = await webRawRes.text()
          if (text && !text.trimStart().startsWith('<!DOCTYPE html')) {
            return text
          }
        }
      } catch {
        // Fall through to REST API
      }

      // 3. Tertiary: GitHub REST contents API (helpful where raw.githubusercontent.com resets)
      try {
        const apiRes = await this.smartFetch(
          `https://api.github.com/repos/${owner}/${repo}/contents/SKILL.md?ref=${branch}`,
          { headers: apiHeaders }
        )
        if (apiRes.ok) {
          const contentType = apiRes.headers.get('content-type') || ''
          if (contentType.includes('application/json')) {
            const payload = (await apiRes.json()) as { content?: string; encoding?: string }
            if (payload.content) {
              if (payload.encoding === 'base64' || !payload.encoding) {
                return Buffer.from(payload.content.replace(/\s+/g, ''), 'base64').toString('utf8')
              }
              return payload.content
            }
          } else {
            return await apiRes.text()
          }
        }
      } catch {
        // Try next branch
      }
    }
    return null
  }

  private async fetchRepoZipBuffer(owner: string, repo: string): Promise<{ buffer: Buffer | null; lastStatus?: number }> {
    const headers: Record<string, string> = {
      'User-Agent': 'InkNexus-Studio-Updater',
      Accept: 'application/vnd.github+json'
    }
    const ghToken = (process.env.GITHUB_TOKEN || process.env.GH_TOKEN || '').trim()
    if (ghToken) headers.Authorization = `Bearer ${ghToken}`

    let lastStatus: number | undefined
    for (const branch of ['main', 'master']) {
      // Rate-limit-free archive download first, REST zipball second
      const candidates = [
        `https://github.com/${owner}/${repo}/archive/refs/heads/${branch}.zip`,
        `https://api.github.com/repos/${owner}/${repo}/zipball/${branch}`
      ]
      for (const url of candidates) {
        try {
          const res = await this.smartFetch(url, { headers })
          if (res.ok) {
            return { buffer: Buffer.from(await res.arrayBuffer()) }
          }
          lastStatus = res.status
        } catch {
          // Try next mirror URL
        }
      }
    }
    return { buffer: null, lastStatus }
  }

  private toRegistryItem(meta: SkillRegistryMeta): SkillRegistryItem {
    const builtinSpec = SKILL_GITHUB_REGISTRY.find((s) => s.id === meta.id)
    const storedMeta = this.store.getSkillMeta()[meta.id]
    return {
      id: meta.id,
      name: builtinSpec?.name || meta.name,
      repoOwner: builtinSpec?.repoOwner ?? meta.repoOwner ?? '',
      repoName: builtinSpec?.repoName ?? meta.repoName ?? '',
      repoUrl: builtinSpec?.repoUrl ?? meta.repoUrl ?? '',
      localVersion: meta.version,
      localSha: storedMeta?.sha,
      checkedAt: storedMeta?.checkedAt,
      summary: meta.summary,
      scripts: meta.scripts,
      isBuiltin: meta.isBuiltin,
      enabled: meta.enabled,
      source: meta.source,
      localPath: meta.localPath
    }
  }

  listRegistry(): SkillRegistryItem[] {
    return this.skillLoader.listRegistryMeta().map((m) => this.toRegistryItem(m))
  }

  async checkSkillUpdate(skillId: SkillId): Promise<SkillRegistryItem> {
    const registry = this.listRegistry()
    const item = registry.find((s) => s.id === skillId)
    if (!item) throw new Error(`未知 Skill：${skillId}`)

    if (!item.repoOwner || !item.repoName) {
      return {
        ...item,
        hasUpdate: false,
        checkedAt: Date.now()
      }
    }

    const loaded = this.skillLoader.loadSkill(skillId)
    const localVersion = loaded?.version ?? item.localVersion ?? '1.0.0'
    const meta = this.store.getSkillMeta()[skillId]

    const [commitResult, mdResult] = await Promise.allSettled([
      this.fetchCommitSha(item.repoOwner, item.repoName),
      this.fetchRemoteSkillMd(item.repoOwner, item.repoName)
    ])

    const remoteSha = commitResult.status === 'fulfilled' ? commitResult.value.sha : undefined
    const mdText = mdResult.status === 'fulfilled' ? mdResult.value : null
    const remoteVersion = mdText ? parseSkillVersion(mdText) : undefined

    if (!remoteSha && !mdText) {
      throw new Error(`连接 GitHub 检查「${item.name}」更新失败，请检查网络或代理设置后重试。`)
    }

    const versionNewer = Boolean(remoteVersion && compareVersions(remoteVersion, localVersion) > 0)
    const shaChanged = Boolean(meta?.sha && remoteSha && meta.sha !== remoteSha)
    const hasUpdate = versionNewer || shaChanged
    const checkedAt = Date.now()
    this.store.saveSkillMeta(skillId, { checkedAt, version: localVersion })

    return {
      ...item,
      localVersion,
      remoteVersion,
      localSha: meta?.sha,
      remoteSha,
      hasUpdate,
      checkedAt,
      summary: loaded?.skillSummary.slice(0, 320) ?? item.summary,
      scripts: loaded ? Object.keys(loaded.scripts) : item.scripts
    }
  }

  async pullSkillUpdate(skillId: SkillId): Promise<SkillRegistryItem> {
    const item = this.listRegistry().find((s) => s.id === skillId)
    if (!item) throw new Error(`未知 Skill：${skillId}`)
    if (!item.repoOwner || !item.repoName) {
      throw new Error(`Skill「${item.name}」为本地自定义技能，未绑定 GitHub 仓库`)
    }

    this.skillLoader.snapshotBeforeUpdate(skillId)

    const { buffer: buf, lastStatus } = await this.fetchRepoZipBuffer(item.repoOwner, item.repoName)
    if (!buf) {
      throw new Error(
        `下载 ${item.repoName} 失败${lastStatus ? `（HTTP ${lastStatus}）` : '（网络连接异常）'}`
      )
    }

    const targetRoot = path.join(this.skillLoader.getWritableInstallRoot(), skillId)
    await extractGithubZipArchive(buf, targetRoot)

    const checked = await this.checkSkillUpdate(skillId)
    if (checked.remoteSha) {
      this.store.saveSkillMeta(skillId, { sha: checked.remoteSha, version: checked.localVersion, checkedAt: Date.now() })
    }
    return { ...checked, localSha: checked.remoteSha, hasUpdate: false }
  }

  async pullAllUpdatableSkills(candidateIds?: SkillId[]): Promise<{
    updatedIds: SkillId[]
    failed: Array<{ id: SkillId; error: string }>
    registry: SkillRegistryItem[]
    pendingRestartForExistingSessions: boolean
  }> {
    const registry = this.listRegistry()
    const targets: SkillRegistryItem[] = []
    if (candidateIds && candidateIds.length > 0) {
      const wanted = new Set(candidateIds)
      for (const s of registry) {
        if (wanted.has(s.id) && s.repoOwner && s.repoName) targets.push(s)
      }
    } else {
      for (const s of registry) {
        if (!s.repoOwner || !s.repoName) continue
        try {
          const checked = await this.checkSkillUpdate(s.id)
          if (checked.hasUpdate) targets.push(checked)
        } catch {
          // skip offline individual check error
        }
      }
    }

    const updatedIds: SkillId[] = []
    const failed: Array<{ id: SkillId; error: string }> = []
    for (const item of targets) {
      try {
        await this.pullSkillUpdate(item.id)
        updatedIds.push(item.id)
      } catch (err) {
        failed.push({ id: item.id, error: err instanceof Error ? err.message : String(err) })
      }
    }

    return {
      updatedIds,
      failed,
      registry: this.listRegistry(),
      pendingRestartForExistingSessions: this.skillLoader.hasUpdatedSkillsPendingRestart()
    }
  }

  async installSkillFromGithub(repoUrlOrSlug: string): Promise<SkillRegistryItem[]> {
    const { owner, repo, repoUrl } = parseGithubRepoInput(repoUrlOrSlug)

    const { buffer: zipBuffer } = await this.fetchRepoZipBuffer(owner, repo)

    let skillId = repo.toLowerCase().replace(/[^a-z0-9-_]/g, '-')
    if (this.skillLoader.isBuiltinSkill(skillId)) {
      skillId = `${skillId}-gh`
    }

    const installRoot = this.skillLoader.getWritableInstallRoot()
    const targetDir = path.join(installRoot, skillId)
    let skillMdText = ''

    if (zipBuffer) {
      const extracted = await extractGithubZipArchive(zipBuffer, targetDir)
      skillMdText = extracted.skillMdText
    } else {
      const fetchedMd = await this.fetchRemoteSkillMd(owner, repo)
      if (!fetchedMd) {
        throw new Error(`无法从 GitHub 下载 ${owner}/${repo}（未找到 main/master 分支或 SKILL.md）`)
      }
      skillMdText = fetchedMd
      fs.mkdirSync(targetDir, { recursive: true })
      fs.writeFileSync(path.join(targetDir, 'SKILL.md'), skillMdText, 'utf8')
    }

    const fm = parseSkillFrontmatter(skillMdText)
    const finalName = fm.name || repo
    const finalDesc = fm.description || `来自 GitHub (${owner}/${repo})`

    this.skillLoader.registerLibrarySkill({
      id: skillId,
      name: finalName,
      description: finalDesc,
      enabled: true,
      source: 'github',
      repoOwner: owner,
      repoName: repo,
      repoUrl,
      localPath: targetDir
    })

    // Best-effort commit SHA capture
    try {
      const { sha } = await this.fetchCommitSha(owner, repo)
      if (sha) {
        this.store.saveSkillMeta(skillId, {
          sha,
          version: fm.version,
          checkedAt: Date.now()
        })
      }
    } catch {
      // ignore optional sha check
    }

    return this.listRegistry()
  }

  async importLocalSkill(sourcePath: string): Promise<SkillRegistryItem[]> {
    await this.skillLoader.importLocalSkill(sourcePath)
    return this.listRegistry()
  }

  createCustomSkill(params: { id: string; name: string; description: string; content: string }): SkillRegistryItem[] {
    this.skillLoader.createCustomSkill(params)
    return this.listRegistry()
  }

  toggleSkillEnabled(id: SkillId, enabled: boolean): SkillRegistryItem[] {
    this.skillLoader.toggleSkillEnabled(id, enabled)
    return this.listRegistry()
  }

  deleteCustomSkill(id: SkillId): SkillRegistryItem[] {
    this.skillLoader.deleteCustomSkill(id)
    return this.listRegistry()
  }
}
