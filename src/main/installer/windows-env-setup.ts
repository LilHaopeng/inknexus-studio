import { execFile, execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'

export interface RealPythonInfo {
  cmd: string
  prefixArgs: string[]
  resolvedExe?: string
  version?: string
}

export interface WindowsEnvReport {
  platform: string
  arch: string
  osRelease: string
  checkedAt: number
  powershellAvailable: boolean
  embeddedNodeAvailable: boolean
  vcRedistDetected: boolean | null
  pythonDetected: boolean
  pythonCmd?: string
  pythonVersion?: string
  pyDepsDir: string
  installedPackages: string[]
  missingPackages: string[]
  pipInstallAttempted: boolean
  pipInstallNote: string
}

const PYTHON_CACHE_TTL_MS = 5 * 60_000
const pythonProbeCache = new Map<string, { fetchedAt: number; info: RealPythonInfo | null }>()
const inflightPythonProbes = new Map<string, Promise<RealPythonInfo | null>>()

export function clearPythonDetectionCache(): void {
  pythonProbeCache.clear()
  inflightPythonProbes.clear()
}

function makePythonCacheKey(extraDirs: string[]): string {
  return extraDirs
    .map((d) => d.trim().toLowerCase())
    .filter(Boolean)
    .sort()
    .join('|')
}

export function isWindowsStorePythonStub(exePath: string): boolean {
  if (!exePath) return false
  const normalized = exePath.replace(/\//g, '\\').toLowerCase()
  if (normalized.includes('\\microsoft\\windowsapps\\')) return true
  if (process.platform === 'win32' && path.isAbsolute(exePath)) {
    try {
      const st = fs.statSync(exePath)
      // WindowsApps reparse point stubs typically report 0 bytes
      if (st.size === 0) return true
    } catch {
      // ignore stat failure
    }
  }
  return false
}

export function getBundledPyDepsDirs(installDir?: string, appDataRoot?: string): string[] {
  const dirs: string[] = []
  const seen = new Set<string>()
  const pushDir = (candidate?: string) => {
    if (!candidate) return
    const resolved = path.resolve(candidate)
    const key = resolved.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    dirs.push(resolved)
  }

  if (installDir) {
    pushDir(path.join(installDir, 'resources', 'py-deps'))
  }
  const resPath = (process as unknown as { resourcesPath?: string }).resourcesPath
  if (resPath) {
    pushDir(path.join(resPath, 'py-deps'))
  }
  const execDir = process.execPath ? path.dirname(process.execPath) : ''
  if (execDir) {
    pushDir(path.join(execDir, 'resources', 'py-deps'))
  }
  if (appDataRoot) {
    pushDir(path.join(appDataRoot, 'py-deps'))
  } else {
    const appData = process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming')
    pushDir(path.join(appData, 'InkNexusStudio', 'py-deps'))
  }
  return dirs
}

export function buildPythonEnvWithDeps(
  baseEnv: NodeJS.ProcessEnv = process.env,
  extraDirs: string[] = []
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  env.PYTHONIOENCODING = 'utf-8'
  env.PYTHONUTF8 = '1'

  const seen = new Set<string>()
  const mergedDirs: string[] = []
  const addDir = (d: string) => {
    const clean = d.trim()
    if (!clean) return
    const key = clean.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    mergedDirs.push(clean)
  }

  for (const d of [...extraDirs, ...getBundledPyDepsDirs()]) {
    try {
      if (fs.existsSync(d)) addDir(d)
    } catch {
      // ignore inaccessible path
    }
  }

  if (env.PYTHONPATH) {
    for (const existing of env.PYTHONPATH.split(path.delimiter)) {
      addDir(existing)
    }
  }

  if (mergedDirs.length > 0) {
    env.PYTHONPATH = mergedDirs.join(path.delimiter)
  }
  return env
}

const REGISTRY_PYTHON_PS = [
  '[Console]::OutputEncoding = [System.Text.Encoding]::UTF8;',
  '$OutputEncoding = [System.Text.Encoding]::UTF8;',
  "$roots = @('Registry::HKEY_CURRENT_USER\\Software\\Python\\PythonCore','Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Python\\PythonCore','Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Python\\PythonCore');",
  'foreach ($r in $roots) {',
  '  if (Test-Path $r) {',
  '    Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object {',
  "      $ip = Join-Path $_.PSPath 'InstallPath';",
  '      if (Test-Path $ip) {',
  '        $p = (Get-ItemProperty $ip -ErrorAction SilentlyContinue); ',
  '        if ($p.ExecutablePath) { Write-Output $p.ExecutablePath }',
  "        elseif ($p.'(default)') { Write-Output (Join-Path $p.'(default)' 'python.exe') }",
  '      }',
  '    }',
  '  }',
  '}'
].join(' ')

function runCommandAsync(
  cmd: string,
  args: string[],
  env: NodeJS.ProcessEnv,
  timeoutMs: number
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      {
        windowsHide: true,
        timeout: timeoutMs,
        maxBuffer: 8 * 1024 * 1024,
        env
      },
      (err, stdout, stderr) => {
        const exitCode =
          err && typeof (err as NodeJS.ErrnoException).code === 'number'
            ? Number((err as NodeJS.ErrnoException).code)
            : err
              ? 1
              : 0
        resolve({
          code: exitCode,
          stdout: stdout?.toString() ?? '',
          stderr: stderr?.toString() ?? ''
        })
      }
    )
  })
}

async function queryRegistryPythonDirsAsync(): Promise<string[]> {
  if (process.platform !== 'win32') return []
  const res = await runCommandAsync('powershell.exe', ['-NoProfile', '-Command', REGISTRY_PYTHON_PS], process.env, 3500)
  if (res.code !== 0 || !res.stdout.trim()) return []
  return res.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean)
}

function queryRegistryPythonDirsSync(): string[] {
  if (process.platform !== 'win32') return []
  try {
    const raw = execFileSync('powershell.exe', ['-NoProfile', '-Command', REGISTRY_PYTHON_PS], {
      windowsHide: true,
      timeout: 3500,
      encoding: 'utf8'
    })
    return raw
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

function buildStaticPythonProbes(extraDirs: string[]): Array<{ cmd: string; prefixArgs: string[] }> {
  const home = os.homedir()
  const localApp = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
  const probes: Array<{ cmd: string; prefixArgs: string[] }> = []

  for (const dir of extraDirs) {
    if (!dir) continue
    probes.push({ cmd: path.join(dir, 'python.exe'), prefixArgs: [] })
    probes.push({ cmd: path.join(dir, 'resources', 'python', 'python.exe'), prefixArgs: [] })
  }

  probes.push(
    { cmd: 'py', prefixArgs: ['-3'] },
    { cmd: 'python', prefixArgs: [] },
    { cmd: 'python3', prefixArgs: [] }
  )

  const pyVersions = ['Python314', 'Python313', 'Python312', 'Python311', 'Python310']
  for (const ver of pyVersions) {
    probes.push({ cmd: path.join(localApp, 'Programs', 'Python', ver, 'python.exe'), prefixArgs: [] })
    probes.push({ cmd: `C:\\${ver}\\python.exe`, prefixArgs: [] })
    probes.push({ cmd: path.join('C:\\Program Files', ver, 'python.exe'), prefixArgs: [] })
  }

  probes.push(
    { cmd: path.join(home, 'miniconda3', 'python.exe'), prefixArgs: [] },
    { cmd: path.join(home, 'anaconda3', 'python.exe'), prefixArgs: [] },
    { cmd: path.join(localApp, 'miniconda3', 'python.exe'), prefixArgs: [] },
    { cmd: path.join(home, 'scoop', 'apps', 'python', 'current', 'python.exe'), prefixArgs: [] }
  )

  return probes
}

const PYTHON_PROBE_SCRIPT = 'import sys; print(sys.executable); print(sys.version.split()[0])'

function parsePythonProbeOutput(
  probe: { cmd: string; prefixArgs: string[] },
  stdout: string
): RealPythonInfo | null {
  const lines = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
  const resolvedExe = lines[0] || probe.cmd
  const version = lines[1] || ''
  if (isWindowsStorePythonStub(resolvedExe)) return null
  return {
    cmd: probe.cmd,
    prefixArgs: probe.prefixArgs,
    resolvedExe,
    version
  }
}

export async function findRealPythonAsync(
  extraDirs: string[] = [],
  forceRefresh = false
): Promise<RealPythonInfo | null> {
  const cacheKey = makePythonCacheKey(extraDirs)
  const cached = pythonProbeCache.get(cacheKey)
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < PYTHON_CACHE_TTL_MS) {
    return cached.info
  }
  const inflight = inflightPythonProbes.get(cacheKey)
  if (!forceRefresh && inflight) {
    return inflight
  }

  const run = (async (): Promise<RealPythonInfo | null> => {
    const probeEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
    const seen = new Set<string>()
    const tryProbes = async (list: Array<{ cmd: string; prefixArgs: string[] }>): Promise<RealPythonInfo | null> => {
      for (const probe of list) {
        const dedupeKey = `${probe.cmd.toLowerCase()}::${probe.prefixArgs.join(' ')}`
        if (seen.has(dedupeKey)) continue
        seen.add(dedupeKey)
        if (path.isAbsolute(probe.cmd)) {
          if (!fs.existsSync(probe.cmd) || isWindowsStorePythonStub(probe.cmd)) continue
        }
        const res = await runCommandAsync(
          probe.cmd,
          [...probe.prefixArgs, '-c', PYTHON_PROBE_SCRIPT],
          probeEnv,
          3000
        )
        if (res.code === 0 && res.stdout.trim()) {
          const parsed = parsePythonProbeOutput(probe, res.stdout)
          if (parsed) return parsed
        }
      }
      return null
    }

    const staticHit = await tryProbes(buildStaticPythonProbes(extraDirs))
    if (staticHit) {
      pythonProbeCache.set(cacheKey, { fetchedAt: Date.now(), info: staticHit })
      return staticHit
    }

    const regProbes = (await queryRegistryPythonDirsAsync()).map((cmd) => ({ cmd, prefixArgs: [] }))
    const regHit = await tryProbes(regProbes)
    pythonProbeCache.set(cacheKey, { fetchedAt: Date.now(), info: regHit })
    return regHit
  })()

  inflightPythonProbes.set(cacheKey, run)
  try {
    return await run
  } finally {
    if (inflightPythonProbes.get(cacheKey) === run) {
      inflightPythonProbes.delete(cacheKey)
    }
  }
}

export function findRealPython(extraDirs: string[] = [], forceRefresh = false): RealPythonInfo | null {
  const cacheKey = makePythonCacheKey(extraDirs)
  const cached = pythonProbeCache.get(cacheKey)
  if (!forceRefresh && cached && Date.now() - cached.fetchedAt < PYTHON_CACHE_TTL_MS) {
    return cached.info
  }

  const probeEnv: NodeJS.ProcessEnv = { ...process.env, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8' }
  const seen = new Set<string>()
  const tryProbesSync = (list: Array<{ cmd: string; prefixArgs: string[] }>): RealPythonInfo | null => {
    for (const probe of list) {
      const dedupeKey = `${probe.cmd.toLowerCase()}::${probe.prefixArgs.join(' ')}`
      if (seen.has(dedupeKey)) continue
      seen.add(dedupeKey)

      if (path.isAbsolute(probe.cmd)) {
        if (!fs.existsSync(probe.cmd) || isWindowsStorePythonStub(probe.cmd)) continue
      }

      try {
        const out = execFileSync(probe.cmd, [...probe.prefixArgs, '-c', PYTHON_PROBE_SCRIPT], {
          windowsHide: true,
          timeout: 3000,
          encoding: 'utf8',
          env: probeEnv
        })
        const parsed = parsePythonProbeOutput(probe, out)
        if (parsed) return parsed
      } catch {
        // ignore failing probe / Windows Store stub error 9009
      }
    }
    return null
  }

  const staticHit = tryProbesSync(buildStaticPythonProbes(extraDirs))
  if (staticHit) {
    pythonProbeCache.set(cacheKey, { fetchedAt: Date.now(), info: staticHit })
    return staticHit
  }

  const regProbes = queryRegistryPythonDirsSync().map((cmd) => ({ cmd, prefixArgs: [] }))
  const regHit = tryProbesSync(regProbes)
  pythonProbeCache.set(cacheKey, { fetchedAt: Date.now(), info: regHit })
  return regHit
}

async function detectVcRedistInstalled(): Promise<boolean | null> {
  if (process.platform !== 'win32') return null
  const ps = [
    "$p = @('Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64','Registry::HKEY_LOCAL_MACHINE\\SOFTWARE\\WOW6432Node\\Microsoft\\VisualStudio\\14.0\\VC\\Runtimes\\x64');",
    "$hit = $p | Where-Object { Test-Path $_ } | ForEach-Object { (Get-ItemProperty $_ -ErrorAction SilentlyContinue).Installed } | Where-Object { $_ -eq 1 };",
    "if ($hit) { '1' } else { '0' }"
  ].join(' ')
  const res = await runCommandAsync('powershell.exe', ['-NoProfile', '-Command', ps], process.env, 3000)
  if (res.code !== 0) return null
  return res.stdout.trim() === '1'
}

async function checkPythonPackages(
  py: RealPythonInfo,
  pyDepsDirs: string[]
): Promise<{ installed: string[]; missing: string[] }> {
  const env = buildPythonEnvWithDeps(process.env, pyDepsDirs)
  const script =
    'import importlib.util, json; mods={"docx":"python-docx","pypdf":"pypdf"}; print(json.dumps({m:(importlib.util.find_spec(m) is not None) for m in mods}))'
  const res = await runCommandAsync(py.cmd, [...py.prefixArgs, '-c', script], env, 5000)
  if (res.code !== 0 || !res.stdout.trim()) {
    return { installed: [], missing: ['python-docx', 'pypdf'] }
  }
  try {
    const parsed = JSON.parse(res.stdout.trim()) as Record<string, boolean>
    const installed: string[] = []
    const missing: string[] = []
    if (parsed.docx) installed.push('python-docx')
    else missing.push('python-docx')
    if (parsed.pypdf) installed.push('pypdf')
    else missing.push('pypdf')
    return { installed, missing }
  } catch {
    return { installed: [], missing: ['python-docx', 'pypdf'] }
  }
}

export async function prepareWindowsEnvironment(opts: {
  installDir: string
  appDataRoot: string
  skipNetworkInstall?: boolean
  onProgress?: (label: string) => void
}): Promise<WindowsEnvReport> {
  const onProgress = opts.onProgress ?? (() => {})
  const pyDepsDir = path.join(opts.installDir, 'resources', 'py-deps')
  const pyDepsDirs = getBundledPyDepsDirs(opts.installDir, opts.appDataRoot)

  onProgress('正在检测 Windows 运行环境与系统组件...')
  const psCheck =
    process.platform === 'win32'
      ? await runCommandAsync(
          'powershell.exe',
          ['-NoProfile', '-Command', '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8; "OK"'],
          process.env,
          4000
        )
      : { code: 1, stdout: '', stderr: '' }
  const vcRedist = await detectVcRedistInstalled()
  const py = await findRealPythonAsync([opts.installDir])

  let installedPackages: string[] = []
  let missingPackages: string[] = ['python-docx', 'pypdf']
  let pipInstallAttempted = false
  let pipInstallNote = ''

  if (py) {
    onProgress(`检测到 Python ${py.version || ''}，正在核验文档导出与解析依赖...`.trim())
    const initial = await checkPythonPackages(py, pyDepsDirs)
    installedPackages = initial.installed
    missingPackages = initial.missing

    if (missingPackages.length > 0 && !opts.skipNetworkInstall) {
      pipInstallAttempted = true
      try {
        fs.mkdirSync(pyDepsDir, { recursive: true })
        onProgress(`正在补齐文档依赖（${missingPackages.join(', ')}）...`)
        const pipEnv = buildPythonEnvWithDeps(process.env, pyDepsDirs)
        const baseArgs = [
          ...py.prefixArgs,
          '-m',
          'pip',
          'install',
          '--disable-pip-version-check',
          '--no-warn-script-location',
          '--target',
          pyDepsDir,
          ...missingPackages
        ]
        let pipRes = await runCommandAsync(py.cmd, baseArgs, pipEnv, 45_000)
        if (pipRes.code !== 0) {
          onProgress('正在通过国内镜像源重试安装文档依赖...')
          pipRes = await runCommandAsync(
            py.cmd,
            [
              ...baseArgs,
              '-i',
              'https://pypi.tuna.tsinghua.edu.cn/simple',
              '--trusted-host',
              'pypi.tuna.tsinghua.edu.cn'
            ],
            pipEnv,
            45_000
          )
        }
        const recheck = await checkPythonPackages(py, pyDepsDirs)
        installedPackages = recheck.installed
        missingPackages = recheck.missing
        if (missingPackages.length === 0) {
          pipInstallNote = `已将 ${installedPackages.join(', ')} 安装到 resources\\py-deps`
        } else {
          pipInstallNote = `部分依赖未能在线安装（${pipRes.stderr.trim().slice(0, 140) || '离线或 pip 受限'}），软件将继续使用内置零依赖 DOCX/PDF 引擎兜底`
        }
      } catch (err) {
        pipInstallNote = `依赖补充已安全跳过（${err instanceof Error ? err.message : String(err)}），内置引擎可用`
      }
    } else if (missingPackages.length === 0) {
      pipInstallNote = 'Python 扩展依赖已就绪'
    } else {
      pipInstallNote = '已跳过在线安装，使用内置纯净 DOCX/PDF 引擎兜底'
    }
  } else {
    pipInstallNote = '本机未安装 Python，软件将自动使用内置纯净 TypeScript DOCX/PDF 引擎，不影响全部创作与导出功能'
  }

  const report: WindowsEnvReport = {
    platform: process.platform,
    arch: process.arch,
    osRelease: os.release(),
    checkedAt: Date.now(),
    powershellAvailable: psCheck.code === 0 && psCheck.stdout.includes('OK'),
    embeddedNodeAvailable: Boolean(process.execPath),
    vcRedistDetected: vcRedist,
    pythonDetected: Boolean(py),
    pythonCmd: py?.resolvedExe || py?.cmd,
    pythonVersion: py?.version,
    pyDepsDir,
    installedPackages,
    missingPackages,
    pipInstallAttempted,
    pipInstallNote
  }

  try {
    fs.mkdirSync(opts.appDataRoot, { recursive: true })
    fs.writeFileSync(path.join(opts.appDataRoot, 'env-report.json'), JSON.stringify(report, null, 2), 'utf8')
  } catch {
    // non-fatal report persistence
  }

  return report
}
