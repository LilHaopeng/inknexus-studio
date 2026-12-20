import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron'
import { execFile, spawn } from 'child_process'
import nodeFs from 'fs'
import iconv from 'iconv-lite'
import { createRequire } from 'module'
import os from 'os'
import path from 'path'
import { prepareWindowsEnvironment } from './windows-env-setup'
import { APP_VERSION } from '@shared/app-version'

function getRawFs(): typeof nodeFs {
  const modName = 'original-fs'
  try {
    // In packaged Electron main process, 'original-fs' bypasses ASAR virtual-fs interception so .asar files copy as normal binary files
    if (typeof require === 'function') {
      return require(modName) as typeof nodeFs
    }
  } catch {
    // fall through
  }
  try {
    const base = typeof __filename === 'string' ? __filename : import.meta.url
    return createRequire(base)(modName) as typeof nodeFs
  } catch {
    return nodeFs
  }
}

const fs = getRawFs()

export interface InstallFileEntry {
  src: string
  rel: string
  size: number
}

export interface InstallProgressEvent {
  step: 'prepare' | 'copy' | 'configure' | 'done' | 'error'
  percent: number
  label: string
}

export interface PerformInstallOptions {
  payloadDir: string
  installDir: string
  previousInstallDir?: string
  createDesktopShortcut: boolean
  createStartMenuShortcut: boolean
  launchOnStartup: boolean
  skipSystemRegistration?: boolean
  appVersion?: string
  onProgress?: (ev: InstallProgressEvent) => void
}

const REG_UNINSTALL_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\InkNexusStudio'
const REG_HKLM_UNINSTALL_KEY = 'HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\InkNexusStudio'
const REG_RUN_KEY = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
const APP_EXE_NAME = '墨枢 InkNexus Studio.exe'
const UNINSTALL_EXE_NAME = 'uninstall.exe'
const DESKTOP_SHORTCUT_NAME = 'Ink Nexus.lnk'
const LEGACY_DESKTOP_SHORTCUT_NAME = '墨枢 InkNexus Studio.lnk'

export interface ExistingInstallInfo {
  found: boolean
  installDir: string
  installedVersion?: string
  relation: 'fresh' | 'upgrade' | 'same' | 'downgrade'
}

export function compareSemver(a: string, b: string): number {
  const pa = (a || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  const pb = (b || '0.0.0').replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i++) {
    const va = pa[i] ?? 0
    const vb = pb[i] ?? 0
    if (va !== vb) return va > vb ? 1 : -1
  }
  return 0
}

export function classifyVersionRelation(
  installerVersion: string,
  installedVersion?: string
): 'upgrade' | 'same' | 'downgrade' {
  if (!installedVersion) return 'upgrade'
  const cmp = compareSemver(installerVersion, installedVersion)
  if (cmp > 0) return 'upgrade'
  if (cmp === 0) return 'same'
  return 'downgrade'
}

export function getAppDataInstallRoot(): string {
  return path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'InkNexusStudio')
}

export function inspectInstallDir(
  targetDir: string,
  installerVersion: string,
  hintVersion?: string
): ExistingInstallInfo {
  const resolved = path.resolve(targetDir)
  const exePath = path.join(resolved, APP_EXE_NAME)
  const asarPath = path.join(resolved, 'resources', 'app.asar')
  const verFilePath = path.join(resolved, 'resources', 'install-version.json')

  if (!fs.existsSync(resolved) || (!fs.existsSync(exePath) && !fs.existsSync(asarPath))) {
    return {
      found: false,
      installDir: resolved,
      relation: 'fresh'
    }
  }

  let installedVersion = hintVersion?.trim() || undefined
  if (fs.existsSync(verFilePath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(verFilePath, 'utf8')) as { version?: string }
      if (parsed.version?.trim()) installedVersion = parsed.version.trim()
    } catch {
      // fallback to hintVersion
    }
  }

  return {
    found: true,
    installDir: resolved,
    installedVersion,
    relation: classifyVersionRelation(installerVersion, installedVersion)
  }
}

function runRegCommand(args: string[]): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    execFile('reg.exe', args, { windowsHide: true, encoding: 'buffer' }, (err, stdoutBuf) => {
      const buf = Buffer.isBuffer(stdoutBuf) ? stdoutBuf : Buffer.from(stdoutBuf ?? '')
      let stdout = buf.toString('utf8')
      if (process.platform === 'win32' && stdout.includes('\uFFFD')) {
        stdout = iconv.decode(buf, 'cp936')
      }
      resolve({ code: err ? 1 : 0, stdout })
    })
  })
}

async function queryWindowsRegValue(regKey: string, valueName: string): Promise<string | undefined> {
  if (process.platform === 'win32') {
    const psKey = regKey
      .replace(/^HKCU\\/i, 'Registry::HKEY_CURRENT_USER\\')
      .replace(/^HKLM\\/i, 'Registry::HKEY_LOCAL_MACHINE\\')
    const ps = `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; $OutputEncoding = [System.Text.Encoding]::UTF8; if (Test-Path -LiteralPath '${psKey.replace(/'/g, "''")}') { (Get-ItemProperty -LiteralPath '${psKey.replace(/'/g, "''")}' -Name '${valueName.replace(/'/g, "''")}' -ErrorAction SilentlyContinue).'${valueName.replace(/'/g, "''")}' }`
    const psVal = await new Promise<string | undefined>((resolve) => {
      execFile(
        'powershell.exe',
        ['-NoProfile', '-Command', ps],
        { windowsHide: true, timeout: 4000, encoding: 'utf8' },
        (err, stdout) => {
          if (err) {
            resolve(undefined)
            return
          }
          const cleaned = (stdout || '').trim()
          resolve(cleaned || undefined)
        }
      )
    })
    if (psVal) return psVal
  }
  const res = await runRegCommand(['query', regKey, '/v', valueName])
  if (res.code !== 0) return undefined
  const re = new RegExp(`${valueName}\\s+REG_\\w+\\s+(.+)`)
  const match = res.stdout.match(re)
  return match?.[1]?.trim() || undefined
}

function copyDirSync(src: string, dest: string): void {
  fs.mkdirSync(dest, { recursive: true })
  for (const entry of fs.readdirSync(src, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === '__MACOSX') continue
    const s = path.join(src, entry.name)
    const d = path.join(dest, entry.name)
    if (entry.isDirectory()) {
      copyDirSync(s, d)
    } else if (entry.isFile()) {
      fs.copyFileSync(s, d)
    }
  }
}

export function getArgValue(argv: string[], flag: string): string | undefined {
  const prefix = `${flag}=`
  const exactIdx = argv.indexOf(flag)
  if (exactIdx >= 0 && argv[exactIdx + 1]) return argv[exactIdx + 1]
  const found = argv.find((a) => a.startsWith(prefix))
  return found ? found.slice(prefix.length) : undefined
}

export function resolvePayloadDir(argv: string[]): string {
  const explicit = getArgValue(argv, '--payload-dir')
  if (explicit && fs.existsSync(explicit)) return explicit
  // Fallback: running directly from win-unpacked directory
  const exeDir = path.dirname(process.execPath)
  if (fs.existsSync(path.join(exeDir, APP_EXE_NAME))) return exeDir
  return process.cwd()
}

export async function detectExistingInstall(
  installerVersion = APP_VERSION,
  appDataRoot: string = getAppDataInstallRoot()
): Promise<ExistingInstallInfo> {
  const candidates: Array<{ dir: string; hintVersion?: string }> = []
  const isCustomAppDataRoot =
    path.resolve(appDataRoot).toLowerCase() !== path.resolve(getAppDataInstallRoot()).toLowerCase()

  // 1. HKCU / HKLM Windows Uninstall registry (skipped when testing with an isolated appDataRoot)
  if (!isCustomAppDataRoot) {
    for (const regKey of [REG_UNINSTALL_KEY, REG_HKLM_UNINSTALL_KEY]) {
      const regDir = await queryWindowsRegValue(regKey, 'InstallLocation')
      if (regDir) {
        const regVer = await queryWindowsRegValue(regKey, 'DisplayVersion')
        candidates.push({ dir: regDir, hintVersion: regVer })
      }
    }
  }

  // 2. AppData install-meta.json (persists even if registry keys were cleared or portable upgrade)
  const metaPath = path.join(appDataRoot, 'install-meta.json')
  if (fs.existsSync(metaPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8')) as { installDir?: string; version?: string }
      if (meta.installDir?.trim()) {
        candidates.push({ dir: meta.installDir.trim(), hintVersion: meta.version?.trim() })
      }
    } catch {
      // ignore invalid meta
    }
  }

  // 3. AppData config.json workspaceRoot parent (<installDir>/Contents)
  const cfgPath = path.join(appDataRoot, 'config.json')
  if (fs.existsSync(cfgPath)) {
    try {
      const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as { workspaceRoot?: string }
      if (cfg.workspaceRoot && path.basename(cfg.workspaceRoot).toLowerCase() === 'contents') {
        candidates.push({ dir: path.dirname(cfg.workspaceRoot) })
      }
    } catch {
      // ignore invalid config
    }
  }

  // 4. Known default user-level folders
  const localApp = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const defaultDir = path.join(localApp, 'Programs', 'InkNexusStudio')
  candidates.push({ dir: defaultDir })
  candidates.push({ dir: path.join(localApp, 'Programs', 'InkNexus') })

  for (const cand of candidates) {
    const info = inspectInstallDir(cand.dir, installerVersion, cand.hintVersion)
    if (info.found) return info
  }

  return {
    found: false,
    installDir: defaultDir,
    relation: 'fresh'
  }
}

export async function getDefaultInstallDir(): Promise<string> {
  const existing = await detectExistingInstall()
  return existing.installDir
}

export function getDiskFreeBytes(targetDir: string): number {
  let probe = path.resolve(targetDir)
  while (!fs.existsSync(probe)) {
    const parent = path.dirname(probe)
    if (parent === probe) break
    probe = parent
  }
  try {
    const stats = fs.statfsSync(probe)
    return Number(stats.bavail) * Number(stats.bsize)
  } catch {
    return 0
  }
}

export function computePayloadStats(payloadDir: string): { files: InstallFileEntry[]; totalBytes: number } {
  const files: InstallFileEntry[] = []
  let totalBytes = 0

  const walk = (dir: string) => {
    let entries: nodeFs.Dirent[] = []
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name)
      const rel = path.relative(payloadDir, full)
      if (ent.isDirectory()) {
        walk(full)
      } else if (ent.isFile()) {
        try {
          const st = fs.statSync(full)
          files.push({ src: full, rel, size: st.size })
          totalBytes += st.size
        } catch {
          // ignore unreadable file
        }
      }
    }
  }

  if (fs.existsSync(payloadDir)) walk(payloadDir)
  return { files, totalBytes }
}

function resolveInstallerIconPath(payloadDir: string): string {
  const candidates = [
    path.join(payloadDir, 'resources', 'icon.ico'),
    path.join(payloadDir, 'resources', 'icon.png'),
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.resolve(process.cwd(), 'build', 'icon.ico')
  ]
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p
  }
  return ''
}

function killRunningInstanceInDir(installDir: string): Promise<void> {
  return new Promise((resolve) => {
    const normalized = path.resolve(installDir).toLowerCase()
    const currentExe = path.resolve(process.execPath).toLowerCase()
    // Never terminate ourselves if payloadDir == installDir
    if (currentExe.startsWith(normalized + path.sep)) {
      resolve()
      return
    }
    const targetExe = path.join(installDir, APP_EXE_NAME)
    if (!fs.existsSync(targetExe)) {
      resolve()
      return
    }
    const escapedExe = targetExe.replace(/'/g, "''")
    const ps = [
      `Get-Process | Where-Object { $_.Path -eq '${escapedExe}' } | Stop-Process -Force -ErrorAction SilentlyContinue;`,
      `for ($i = 0; $i -lt 20; $i++) {`,
      `  if (-not (Get-Process | Where-Object { $_.Path -eq '${escapedExe}' })) { break }`,
      `  Start-Sleep -Milliseconds 200`,
      `}`
    ].join(' ')
    execFile('powershell.exe', ['-NoProfile', '-Command', ps], { windowsHide: true, timeout: 7000 }, () => {
      setTimeout(resolve, 250)
    })
  })
}

export async function launchInstalledExecutable(
  installDir: string,
  deps?: {
    spawnFn?: typeof spawn
    openPathFn?: (target: string) => Promise<string>
  }
): Promise<boolean> {
  const resolvedDir = path.resolve(installDir)
  const installedExe = path.join(resolvedDir, APP_EXE_NAME)
  if (!fs.existsSync(installedExe)) return false

  const cleanEnv = { ...process.env }
  delete cleanEnv.ELECTRON_RUN_AS_NODE

  try {
    const child = (deps?.spawnFn ?? spawn)(installedExe, [], {
      cwd: resolvedDir,
      env: cleanEnv,
      detached: true,
      stdio: 'ignore',
      windowsHide: false
    })
    child.unref?.()
    return true
  } catch {
    try {
      const msg = await (deps?.openPathFn ?? ((target) => shell.openPath(target)))(installedExe)
      return !msg
    } catch {
      return false
    }
  }
}

function normalizeRelPath(relPath: string): string {
  return relPath
    .replace(/\\/g, '/')
    .replace(/^\.?\//, '')
    .replace(/\/+$/, '')
    .toLowerCase()
}

export function isProtectedUserRelativePath(relPath: string): boolean {
  const norm = normalizeRelPath(relPath)
  if (!norm) return true
  const protectedPrefixes = [
    'contents',
    'skills',
    'custom-agents.json',
    'api-auto-config.json',
    'resources/py-deps',
    'resources/python'
  ]
  return protectedPrefixes.some((p) => norm === p || norm.startsWith(`${p}/`))
}

const KNOWN_APP_ROOT_CLEANUP_FILES = new Set([
  'license.electron.txt',
  'licenses.chromium.html',
  'vk_swiftshader_icd.json',
  'agent_bridge_readme.md',
  'agent_auto_config.md',
  'third_party_licenses.md',
  'uninstall.cmd',
  'version'
])

function isKnownOldInstallRootAppFile(baseLower: string): boolean {
  if (KNOWN_APP_ROOT_CLEANUP_FILES.has(baseLower)) return true
  if (/\.(dll|pak|bin|dat|bak)$/i.test(baseLower)) return true
  if (/^(inknexus|墨枢.*|uninstall.*)\.exe$/i.test(baseLower)) return true
  return false
}

function tryUnlinkFileSafe(absPath: string): boolean {
  if (!fs.existsSync(absPath)) return false
  try {
    fs.chmodSync(absPath, 0o666)
  } catch {
    // ignore permission reset error
  }
  try {
    fs.unlinkSync(absPath)
    return true
  } catch {
    return false
  }
}

function pruneEmptySubdirs(rootSubdir: string, installDir: string, removedDirs: string[]): void {
  if (!fs.existsSync(rootSubdir)) return
  let entries: nodeFs.Dirent[] = []
  try {
    entries = fs.readdirSync(rootSubdir, { withFileTypes: true })
  } catch {
    return
  }
  for (const ent of entries) {
    if (!ent.isDirectory()) continue
    const full = path.join(rootSubdir, ent.name)
    const rel = path.relative(installDir, full)
    if (isProtectedUserRelativePath(rel)) continue
    pruneEmptySubdirs(full, installDir, removedDirs)
    try {
      if (fs.readdirSync(full).length === 0) {
        fs.rmdirSync(full)
        removedDirs.push(normalizeRelPath(rel))
      }
    } catch {
      // ignore non-empty or locked dir
    }
  }
  const topRel = path.relative(installDir, rootSubdir)
  if (topRel && !isProtectedUserRelativePath(topRel)) {
    try {
      if (fs.readdirSync(rootSubdir).length === 0) {
        fs.rmdirSync(rootSubdir)
        removedDirs.push(normalizeRelPath(topRel))
      }
    } catch {
      // ignore
    }
  }
}

export function cleanupPreviousVersionArtifacts(params: {
  installDir: string
  newPayloadRelPaths: string[]
  previousManifestRelPaths?: string[]
  previousInstallDirs?: string[]
}): { removedFiles: string[]; removedDirs: string[] } {
  const cleanInstallDir = path.resolve(params.installDir)
  const removedFiles: string[] = []
  const removedDirs: string[] = []
  const keepSet = new Set<string>(
    [
      ...params.newPayloadRelPaths,
      'resources/install-version.json',
      'resources/install-manifest.json',
      'agent_bridge_readme.md',
      'agent_auto_config.md'
    ].map((p) => normalizeRelPath(p))
  )

  const recordRemovedFile = (absPath: string, labelPath?: string) => {
    if (tryUnlinkFileSafe(absPath)) {
      removedFiles.push(labelPath ?? normalizeRelPath(path.relative(cleanInstallDir, absPath)))
    }
  }

  // 1. Delete files listed in the prior version's install-manifest that no longer exist in the new payload
  for (const prevRel of params.previousManifestRelPaths ?? []) {
    const norm = normalizeRelPath(prevRel)
    if (!norm || keepSet.has(norm) || isProtectedUserRelativePath(norm)) continue
    recordRemovedFile(path.join(cleanInstallDir, ...norm.split('/')), norm)
  }

  // 2. Clean leftover old runtime binaries, .bak backups, and obsolete resources inside installDir
  const isObsoleteAppRuntimeFile = (relNorm: string, baseLower: string): boolean => {
    if (!relNorm || keepSet.has(relNorm) || isProtectedUserRelativePath(relNorm)) return false
    if (baseLower.endsWith('.bak') || baseLower === 'uninstall.cmd') return true
    if (/\.(dll|pak|bin|dat|asar)$/i.test(baseLower)) return true
    if (/^(inknexus|墨枢.*|uninstall.*)\.exe$/i.test(baseLower)) return true
    return false
  }

  for (const relSub of ['', 'resources', 'locales', 'swiftshader']) {
    const scanDir = relSub ? path.join(cleanInstallDir, relSub) : cleanInstallDir
    if (!fs.existsSync(scanDir)) continue
    let entries: nodeFs.Dirent[] = []
    try {
      entries = fs.readdirSync(scanDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of entries) {
      const full = path.join(scanDir, ent.name)
      const relNorm = normalizeRelPath(path.relative(cleanInstallDir, full))
      if (isProtectedUserRelativePath(relNorm)) continue
      if (ent.isFile()) {
        if (isObsoleteAppRuntimeFile(relNorm, ent.name.toLowerCase())) {
          recordRemovedFile(full, relNorm)
        }
      } else if (ent.isDirectory() && relNorm === 'resources/app.asar.unpacked' && !keepSet.has(relNorm)) {
        try {
          fs.rmSync(full, { recursive: true, force: true })
          removedDirs.push(relNorm)
        } catch {
          // ignore locked dir
        }
      }
    }
  }

  // Delete obsolete runtime files nested inside non-protected manifest subdirectories (e.g. swiftshader/*)
  for (const relSub of ['resources', 'locales', 'swiftshader']) {
    pruneEmptySubdirs(path.join(cleanInstallDir, relSub), cleanInstallDir, removedDirs)
  }

  // 3. Clean previous distinct install directory app binaries while preserving Contents/, skills/, and user files
  const seenPrev = new Set<string>([cleanInstallDir.toLowerCase()])
  for (const rawOldDir of params.previousInstallDirs ?? []) {
    if (!rawOldDir?.trim()) continue
    const oldDir = path.resolve(rawOldDir)
    const oldKey = oldDir.toLowerCase()
    if (seenPrev.has(oldKey) || !fs.existsSync(oldDir)) continue
    seenPrev.add(oldKey)

    const looksLikeInkNexusDir =
      fs.existsSync(path.join(oldDir, APP_EXE_NAME)) ||
      fs.existsSync(path.join(oldDir, 'resources', 'app.asar')) ||
      fs.existsSync(path.join(oldDir, 'resources', 'install-manifest.json'))
    if (!looksLikeInkNexusDir) continue

    // First remove files explicitly recorded in the old directory's own install-manifest.json
    const oldManifestPath = path.join(oldDir, 'resources', 'install-manifest.json')
    if (fs.existsSync(oldManifestPath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(oldManifestPath, 'utf8')) as { files?: string[] }
        for (const rel of parsed.files ?? []) {
          const norm = normalizeRelPath(rel)
          if (!norm || isProtectedUserRelativePath(norm)) continue
          const targetAbs = path.resolve(oldDir, ...norm.split('/'))
          if (targetAbs.toLowerCase().startsWith(oldDir.toLowerCase() + path.sep)) {
            recordRemovedFile(targetAbs, targetAbs)
          }
        }
      } catch {
        // ignore malformed old manifest
      }
    }

    let oldEntries: nodeFs.Dirent[] = []
    try {
      oldEntries = fs.readdirSync(oldDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const ent of oldEntries) {
      const full = path.join(oldDir, ent.name)
      const relNorm = normalizeRelPath(ent.name)
      if (isProtectedUserRelativePath(relNorm)) continue
      const lower = ent.name.toLowerCase()
      if (ent.isFile()) {
        if (isKnownOldInstallRootAppFile(lower)) {
          recordRemovedFile(full, full)
        }
      } else if (ent.isDirectory()) {
        if (lower === 'locales' || lower === 'swiftshader') {
          try {
            fs.rmSync(full, { recursive: true, force: true })
            removedDirs.push(full)
          } catch {
            // ignore
          }
        } else if (lower === 'resources') {
          let resEntries: nodeFs.Dirent[] = []
          try {
            resEntries = fs.readdirSync(full, { withFileTypes: true })
          } catch {
            resEntries = []
          }
          for (const re of resEntries) {
            const resFull = path.join(full, re.name)
            const resRelNorm = normalizeRelPath(path.join('resources', re.name))
            if (isProtectedUserRelativePath(resRelNorm)) continue
            if (re.isFile()) {
              recordRemovedFile(resFull, resFull)
            } else if (re.isDirectory() && ['skills', 'app.asar.unpacked'].includes(re.name.toLowerCase())) {
              try {
                fs.rmSync(resFull, { recursive: true, force: true })
                removedDirs.push(resFull)
              } catch {
                // ignore
              }
            }
          }
          try {
            if (fs.readdirSync(full).length === 0) {
              fs.rmdirSync(full)
              removedDirs.push(full)
            }
          } catch {
            // ignore non-empty (e.g. py-deps preserved)
          }
        }
      }
    }
    try {
      if (fs.readdirSync(oldDir).length === 0) {
        fs.rmdirSync(oldDir)
        removedDirs.push(oldDir)
      }
    } catch {
      // keep non-empty dir containing user Contents / skills / notes
    }
  }

  return { removedFiles, removedDirs }
}

export async function performInstall(opts: PerformInstallOptions): Promise<{ installDir: string; installedExe: string }> {
  const emit = opts.onProgress ?? (() => {})
  const version = opts.appVersion || APP_VERSION
  const cleanInstallDir = path.resolve(opts.installDir)

  const prevDirsToClean: string[] = []
  if (opts.previousInstallDir?.trim()) {
    prevDirsToClean.push(path.resolve(opts.previousInstallDir))
  }
  if (!opts.skipSystemRegistration) {
    try {
      const detected = await detectExistingInstall(version)
      if (detected.found && path.resolve(detected.installDir).toLowerCase() !== cleanInstallDir.toLowerCase()) {
        prevDirsToClean.push(path.resolve(detected.installDir))
      }
    } catch {
      // ignore detection fallback
    }
  }

  emit({ step: 'prepare', percent: 4, label: '正在准备安装环境与检查目标目录...' })
  await killRunningInstanceInDir(cleanInstallDir)
  for (const oldDir of prevDirsToClean) {
    await killRunningInstanceInDir(oldDir)
  }
  fs.mkdirSync(cleanInstallDir, { recursive: true })

  let previousManifestRelPaths: string[] = []
  const prevManifestPath = path.join(cleanInstallDir, 'resources', 'install-manifest.json')
  if (fs.existsSync(prevManifestPath)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(prevManifestPath, 'utf8')) as { files?: string[] }
      if (Array.isArray(parsed.files)) {
        previousManifestRelPaths = parsed.files
      }
    } catch {
      // ignore malformed prior manifest
    }
  }

  const { files, totalBytes } = computePayloadStats(opts.payloadDir)
  if (files.length === 0) {
    throw new Error(`安装载荷目录为空：${opts.payloadDir}`)
  }

  emit({ step: 'copy', percent: 10, label: `正在复制核心组件与创作模板（共 ${files.length} 个文件）...` })
  let copiedBytes = 0
  let lastPercent = 10

  for (let i = 0; i < files.length; i++) {
    const f = files[i]
    const dest = path.join(cleanInstallDir, f.rel)
    fs.mkdirSync(path.dirname(dest), { recursive: true })
    if (path.resolve(f.src).toLowerCase() !== path.resolve(dest).toLowerCase()) {
      if (fs.existsSync(dest)) {
        try {
          fs.chmodSync(dest, 0o666)
        } catch {
          // ignore permission reset error before overwrite attempt
        }
      }
      fs.copyFileSync(f.src, dest)
    }
    copiedBytes += f.size
    const ratio = totalBytes > 0 ? copiedBytes / totalBytes : (i + 1) / files.length
    const pct = Math.min(84, Math.round(10 + ratio * 74))
    if (pct > lastPercent || i % 25 === 0) {
      lastPercent = pct
      emit({
        step: 'copy',
        percent: pct,
        label: `正在复制文件 (${i + 1}/${files.length})：${path.basename(f.rel)}`
      })
      await new Promise((r) => setImmediate(r))
    }
  }

  const installedExe = path.join(cleanInstallDir, APP_EXE_NAME)
  const uninstallExePath = path.join(cleanInstallDir, UNINSTALL_EXE_NAME)

  // Write resources/install-version.json so subsequent updates always identify installed version
  try {
    fs.mkdirSync(path.join(cleanInstallDir, 'resources'), { recursive: true })
    fs.writeFileSync(
      path.join(cleanInstallDir, 'resources', 'install-version.json'),
      JSON.stringify({ version, updatedAt: Date.now() }, null, 2),
      'utf8'
    )
  } catch {
    // ignore metadata write issue if directory is constrained
  }

  emit({ step: 'configure', percent: 86, label: '正在清理旧版本程序文件（保留用户配置与作品）...' })
  try {
    cleanupPreviousVersionArtifacts({
      installDir: cleanInstallDir,
      newPayloadRelPaths: files.map((f) => f.rel),
      previousManifestRelPaths,
      previousInstallDirs: prevDirsToClean
    })
  } catch {
    // non-fatal cleanup error
  }

  try {
    fs.mkdirSync(path.join(cleanInstallDir, 'resources'), { recursive: true })
    fs.writeFileSync(
      path.join(cleanInstallDir, 'resources', 'install-manifest.json'),
      JSON.stringify(
        {
          version,
          updatedAt: Date.now(),
          files: files.map((f) => f.rel.replace(/\\/g, '/'))
        },
        null,
        2
      ),
      'utf8'
    )
  } catch {
    // ignore manifest write issue if directory is constrained
  }

  if (!opts.skipSystemRegistration) {
    emit({ step: 'configure', percent: 88, label: '正在创建快捷方式与注册应用组件...' })
    const legacyUninstallCmdPath = path.join(cleanInstallDir, 'uninstall.cmd')
    const desktopDir = path.join(os.homedir(), 'Desktop')
    const desktopLnk = path.join(desktopDir, DESKTOP_SHORTCUT_NAME)
    const legacyDesktopLnk = path.join(desktopDir, LEGACY_DESKTOP_SHORTCUT_NAME)
    const programsMenuDir = path.join(
      process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'),
      'Microsoft',
      'Windows',
      'Start Menu',
      'Programs'
    )
    const startMenuDir = path.join(programsMenuDir, 'Ink Nexus')
    const legacyStartMenuDir = path.join(programsMenuDir, '墨枢 InkNexus Studio')

    const iconLocation = fs.existsSync(path.join(cleanInstallDir, 'resources', 'icon.ico'))
      ? path.join(cleanInstallDir, 'resources', 'icon.ico')
      : installedExe

    if (fs.existsSync(legacyDesktopLnk)) {
      try {
        fs.unlinkSync(legacyDesktopLnk)
      } catch {
        // ignore cleanup error
      }
    }
    if (fs.existsSync(legacyUninstallCmdPath)) {
      try {
        fs.unlinkSync(legacyUninstallCmdPath)
      } catch {
        // ignore cleanup error
      }
    }
    if (fs.existsSync(legacyStartMenuDir)) {
      try {
        fs.rmSync(legacyStartMenuDir, { recursive: true, force: true })
      } catch {
        // ignore cleanup error
      }
    }

    if (opts.createDesktopShortcut) {
      try {
        shell.writeShortcutLink(desktopLnk, 'create', {
          target: installedExe,
          cwd: cleanInstallDir,
          icon: iconLocation,
          iconIndex: 0,
          description: 'Ink Nexus（墨枢 InkNexus Studio）— AI 赋能的小说创作工作台'
        })
      } catch {
        // non-fatal shortcut failure
      }
    }

    if (opts.createStartMenuShortcut) {
      try {
        fs.mkdirSync(startMenuDir, { recursive: true })
        shell.writeShortcutLink(path.join(startMenuDir, 'Ink Nexus.lnk'), 'create', {
          target: installedExe,
          cwd: cleanInstallDir,
          icon: iconLocation,
          iconIndex: 0,
          description: 'Ink Nexus（墨枢 InkNexus Studio）— AI 赋能的小说创作工作台'
        })
        if (fs.existsSync(uninstallExePath)) {
          shell.writeShortcutLink(path.join(startMenuDir, '卸载 Ink Nexus.lnk'), 'create', {
            target: uninstallExePath,
            cwd: cleanInstallDir,
            icon: iconLocation,
            iconIndex: 0,
            description: '卸载 Ink Nexus'
          })
        }
      } catch {
        // non-fatal
      }
    }

    if (opts.launchOnStartup) {
      await runRegCommand(['add', REG_RUN_KEY, '/v', 'InkNexusStudio', '/t', 'REG_SZ', '/d', `"${installedExe}"`, '/f'])
    } else {
      await runRegCommand(['delete', REG_RUN_KEY, '/v', 'InkNexusStudio', '/f'])
    }

    // Ensure external-agent bridge & auto-config guides sit in installation root and AppData
    const appDataRoot = getAppDataInstallRoot()
    for (const docName of ['AGENT_BRIDGE_README.md', 'AGENT_AUTO_CONFIG.md']) {
      const docSrc = path.join(opts.payloadDir, 'resources', docName)
      const docDest = path.join(cleanInstallDir, docName)
      if (fs.existsSync(docSrc)) {
        try {
          fs.copyFileSync(docSrc, docDest)
        } catch {
          // ignore non-fatal doc copy issue
        }
        try {
          fs.mkdirSync(appDataRoot, { recursive: true })
          fs.copyFileSync(docSrc, path.join(appDataRoot, docName))
        } catch {
          // ignore non-fatal AppData doc copy issue
        }
      }
    }
    const contentsRoot = path.join(cleanInstallDir, 'Contents')
    for (const sub of ['长文小说', '短篇网文', 'AI剧本', '未分类']) {
      try {
        fs.mkdirSync(path.join(contentsRoot, sub), { recursive: true })
      } catch {
        // ignore if read-only target
      }
    }
    // Seed standalone <InstallRoot>\skills with built-in novel skills (never overwrite user-modified/custom skills)
    const bundledSkillsSrc = path.join(opts.payloadDir, 'resources', 'skills')
    const standaloneSkillsDest = path.join(cleanInstallDir, 'skills')
    if (fs.existsSync(bundledSkillsSrc)) {
      try {
        fs.mkdirSync(standaloneSkillsDest, { recursive: true })
        const legacyRadarSkillDir = path.join(standaloneSkillsDest, 'webnovel-market-radar')
        if (fs.existsSync(legacyRadarSkillDir)) {
          fs.rmSync(legacyRadarSkillDir, { recursive: true, force: true })
        }
        for (const entry of fs.readdirSync(bundledSkillsSrc, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const destSkillDir = path.join(standaloneSkillsDest, entry.name)
          if (!fs.existsSync(path.join(destSkillDir, 'SKILL.md'))) {
            copyDirSync(path.join(bundledSkillsSrc, entry.name), destSkillDir)
          }
        }
      } catch {
        // ignore if read-only target
      }
    }

    // Persist install-meta.json in AppData so future installers locate custom directories reliably
    try {
      const appDataRoot = getAppDataInstallRoot()
      fs.mkdirSync(appDataRoot, { recursive: true })
      fs.writeFileSync(
        path.join(appDataRoot, 'install-meta.json'),
        JSON.stringify({ installDir: cleanInstallDir, version, updatedAt: Date.now() }, null, 2),
        'utf8'
      )
    } catch {
      // ignore meta write error
    }

    const estimatedKb = Math.max(1024, Math.round(totalBytes / 1024))
    const uninstallCommand = fs.existsSync(uninstallExePath)
      ? `"${uninstallExePath}"`
      : `cmd.exe /c echo 未找到 ${UNINSTALL_EXE_NAME}`
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'DisplayName', '/t', 'REG_SZ', '/d', 'Ink Nexus（墨枢 InkNexus Studio）', '/f'])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'DisplayVersion', '/t', 'REG_SZ', '/d', version, '/f'])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'Publisher', '/t', 'REG_SZ', '/d', 'LilHaopeng', '/f'])
    await runRegCommand([
      'add',
      REG_UNINSTALL_KEY,
      '/v',
      'URLInfoAbout',
      '/t',
      'REG_SZ',
      '/d',
      'https://github.com/LilHaopeng/inknexus-studio',
      '/f'
    ])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'InstallLocation', '/t', 'REG_SZ', '/d', cleanInstallDir, '/f'])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'DisplayIcon', '/t', 'REG_SZ', '/d', iconLocation, '/f'])
    await runRegCommand([
      'add',
      REG_UNINSTALL_KEY,
      '/v',
      'UninstallString',
      '/t',
      'REG_SZ',
      '/d',
      uninstallCommand,
      '/f'
    ])
    await runRegCommand([
      'add',
      REG_UNINSTALL_KEY,
      '/v',
      'QuietUninstallString',
      '/t',
      'REG_SZ',
      '/d',
      fs.existsSync(uninstallExePath) ? `"${uninstallExePath}" /S` : uninstallCommand,
      '/f'
    ])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'EstimatedSize', '/t', 'REG_DWORD', '/d', String(estimatedKb), '/f'])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'NoModify', '/t', 'REG_DWORD', '/d', '1', '/f'])
    await runRegCommand(['add', REG_UNINSTALL_KEY, '/v', 'NoRepair', '/t', 'REG_DWORD', '/d', '1', '/f'])

    // Probe Windows runtime dependencies & install Python helper packages when available (offline safe)
    emit({ step: 'configure', percent: 93, label: '正在检测并配置 Windows 运行依赖与自检环境...' })
    try {
      await prepareWindowsEnvironment({
        installDir: cleanInstallDir,
        appDataRoot: getAppDataInstallRoot(),
        skipNetworkInstall: false,
        onProgress: (label) => emit({ step: 'configure', percent: 95, label })
      })
    } catch {
      // Never block installer completion if Windows env setup encounters restricted permissions
    }
  } else {
    // Also prepare bridge & auto-config docs + Contents workspace in skipSystemRegistration mode for installer E2E checks
    for (const docName of ['AGENT_BRIDGE_README.md', 'AGENT_AUTO_CONFIG.md']) {
      const docSrc = path.join(opts.payloadDir, 'resources', docName)
      const docDest = path.join(cleanInstallDir, docName)
      if (fs.existsSync(docSrc)) {
        try {
          fs.copyFileSync(docSrc, docDest)
        } catch {
          // ignore
        }
      }
    }
    const contentsRoot = path.join(cleanInstallDir, 'Contents')
    for (const sub of ['长文小说', '短篇网文', 'AI剧本', '未分类']) {
      try {
        fs.mkdirSync(path.join(contentsRoot, sub), { recursive: true })
      } catch {
        // ignore
      }
    }
    const bundledSkillsSrc = path.join(opts.payloadDir, 'resources', 'skills')
    const standaloneSkillsDest = path.join(cleanInstallDir, 'skills')
    if (fs.existsSync(bundledSkillsSrc)) {
      try {
        fs.mkdirSync(standaloneSkillsDest, { recursive: true })
        const legacyRadarSkillDir = path.join(standaloneSkillsDest, 'webnovel-market-radar')
        if (fs.existsSync(legacyRadarSkillDir)) {
          fs.rmSync(legacyRadarSkillDir, { recursive: true, force: true })
        }
        for (const entry of fs.readdirSync(bundledSkillsSrc, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue
          const destSkillDir = path.join(standaloneSkillsDest, entry.name)
          if (!fs.existsSync(path.join(destSkillDir, 'SKILL.md'))) {
            copyDirSync(path.join(bundledSkillsSrc, entry.name), destSkillDir)
          }
        }
      } catch {
        // ignore
      }
    }
  }

  emit({ step: 'done', percent: 100, label: '安装完成！' })
  return { installDir: cleanInstallDir, installedExe }
}

export async function runInstallerMode(): Promise<void> {
  const argv = process.argv
  const payloadDir = resolvePayloadDir(argv)
  const installerVersion = app.getVersion() || APP_VERSION
  const silent = argv.includes('--silent')
  const skipSystemRegistration = argv.includes('--skip-system-registration')
  const explicitDir = getArgValue(argv, '--install-dir')
  const detectedExisting = explicitDir
    ? inspectInstallDir(explicitDir, installerVersion)
    : await detectExistingInstall(installerVersion)
  const defaultDir = explicitDir || detectedExisting.installDir

  // Isolate Electron runtime cache into temp so installer never touches AppData\Roaming\InkNexusStudio
  try {
    app.setPath('userData', path.join(os.tmpdir(), 'InkNexusInstallerRuntime'))
  } catch {
    // ignore if locked
  }

  if (silent) {
    try {
      await performInstall({
        payloadDir,
        installDir: defaultDir,
        createDesktopShortcut: !skipSystemRegistration,
        createStartMenuShortcut: !skipSystemRegistration,
        launchOnStartup: false,
        skipSystemRegistration,
        appVersion: installerVersion
      })
      app.exit(0)
    } catch (err) {
      process.stderr.write(`Silent install failed: ${err instanceof Error ? err.stack || err.message : String(err)}\n`)
      app.exit(1)
    }
    return
  }

  const stats = computePayloadStats(payloadDir)
  const requiredBytes = Math.max(stats.totalBytes, 150 * 1024 * 1024)
  const iconPath = resolveInstallerIconPath(payloadDir)

  const win = new BrowserWindow({
    width: 820,
    height: 530,
    frame: false,
    transparent: true,
    resizable: false,
    maximizable: false,
    center: true,
    backgroundColor: '#00000000',
    icon: iconPath || undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  ipcMain.handle('installer:getDefaults', () => ({
    version: installerVersion,
    installDir: defaultDir,
    requiredBytes,
    freeBytes: getDiskFreeBytes(defaultDir),
    author: '@LilHaopeng',
    repoUrl: 'https://github.com/LilHaopeng/inknexus-studio',
    existingInstall: detectedExisting
  }))

  ipcMain.handle('installer:pickDir', async () => {
    const res = await dialog.showOpenDialog(win, {
      title: '选择 Ink Nexus 安装目录',
      defaultPath: defaultDir,
      properties: ['openDirectory', 'createDirectory']
    })
    if (res.canceled || !res.filePaths[0]) return null
    let picked = res.filePaths[0]
    if (!/ink\s*nexus/i.test(path.basename(picked))) {
      picked = path.join(picked, 'InkNexusStudio')
    }
    return {
      installDir: picked,
      freeBytes: getDiskFreeBytes(picked),
      existingInstall: inspectInstallDir(picked, installerVersion)
    }
  })

  ipcMain.handle('installer:checkSpace', (_, targetDir: string) => ({
    freeBytes: getDiskFreeBytes(targetDir),
    requiredBytes,
    existingInstall: inspectInstallDir(targetDir, installerVersion)
  }))

  ipcMain.handle(
    'installer:start',
    async (
      _,
      opts: {
        installDir: string
        createDesktopShortcut: boolean
        createStartMenuShortcut: boolean
        launchOnStartup: boolean
      }
    ) => {
      try {
        const result = await performInstall({
          payloadDir,
          installDir: opts.installDir,
          createDesktopShortcut: opts.createDesktopShortcut,
          createStartMenuShortcut: opts.createStartMenuShortcut,
          launchOnStartup: opts.launchOnStartup,
          appVersion: installerVersion,
          onProgress: (ev) => {
            if (!win.isDestroyed()) {
              win.webContents.send('installer:progress', ev)
            }
          }
        })
        return { ok: true, ...result }
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        if (!win.isDestroyed()) {
          win.webContents.send('installer:progress', { step: 'error', percent: 0, label: msg })
        }
        return { ok: false, error: msg }
      }
    }
  )

  ipcMain.handle('installer:launchApp', async (_, installDir: string) => {
    const launched = await launchInstalledExecutable(installDir)
    setTimeout(() => {
      app.exit(0)
    }, 350)
    return launched
  })

  ipcMain.handle('installer:minimize', () => {
    win.minimize()
  })

  ipcMain.handle('installer:close', () => {
    app.exit(0)
  })

  ipcMain.handle('installer:openExternal', (_, url: string) => shell.openExternal(url))

  if (process.env.ELECTRON_RENDERER_URL) {
    const base = process.env.ELECTRON_RENDERER_URL.replace(/\/$/, '')
    void win.loadURL(`${base}/?installer=1`)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'), { query: { installer: '1' } })
  }

  const smokeDir = getArgValue(argv, '--smoke-installer-screenshots')
  if (smokeDir) {
    fs.mkdirSync(smokeDir, { recursive: true })
    win.webContents.once('did-finish-load', async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const snap = async (name: string) => {
        if (win.isDestroyed()) return
        const img = await win.webContents.capturePage()
        fs.writeFileSync(path.join(smokeDir, `${name}.png`), img.toPNG())
      }
      await wait(900)
      await snap('installer_01_welcome')
      await win.webContents.executeJavaScript(`window.__installerSmoke?.('agreement')`)
      await wait(400)
      await snap('installer_02_agreement')
      await win.webContents.executeJavaScript(`window.__installerSmoke?.('options')`)
      await wait(400)
      await snap('installer_03_options')
      await win.webContents.executeJavaScript(`window.__installerSmoke?.('installing')`)
      await wait(400)
      await snap('installer_04_installing')
      await win.webContents.executeJavaScript(`window.__installerSmoke?.('complete')`)
      await wait(400)
      await snap('installer_05_complete')
      app.exit(0)
    })
  }
}
