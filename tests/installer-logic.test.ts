import fs from 'fs'
import os from 'os'
import path from 'path'
import { describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({
  app: {
    getVersion: () => '2.0.0',
    getPath: () => os.tmpdir(),
    setPath: vi.fn(),
    exit: vi.fn()
  },
  BrowserWindow: vi.fn(),
  dialog: {},
  ipcMain: { handle: vi.fn() },
  shell: {
    writeShortcutLink: vi.fn(() => true),
    openExternal: vi.fn()
  }
}))

import {
  classifyVersionRelation,
  compareSemver,
  computePayloadStats,
  detectExistingInstall,
  getArgValue,
  getDiskFreeBytes,
  inspectInstallDir,
  launchInstalledExecutable,
  performInstall
} from '../src/main/installer/installer-main'
import { formatUserAgreementPlainText, USER_AGREEMENT_SECTIONS } from '../src/shared/user-agreement'

describe('Custom Aurora installer helpers, upgrade detection & root uninstall.exe', () => {
  it('parses installer CLI flags accurately', () => {
    const argv = ['app.exe', '--installer-mode', '--payload-dir=C:\\Temp\\payload', '--silent']
    expect(getArgValue(argv, '--payload-dir')).toBe('C:\\Temp\\payload')
    expect(getArgValue(argv, '--install-dir')).toBeUndefined()
  })

  it('computes payload file stats and free disk space on a temporary directory', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-inst-test-'))
    try {
      fs.mkdirSync(path.join(tmp, 'resources'), { recursive: true })
      fs.writeFileSync(path.join(tmp, '墨枢 InkNexus Studio.exe'), 'dummy', 'utf8')
      fs.writeFileSync(path.join(tmp, 'resources', 'icon.ico'), 'ico', 'utf8')
      const stats = computePayloadStats(tmp)
      expect(stats.files).toHaveLength(2)
      expect(stats.totalBytes).toBe(8)
      expect(getDiskFreeBytes(path.join(tmp, 'nonexistent-subdir'))).toBeGreaterThan(0)
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  })

  it('includes MIT license, @LilHaopeng attribution, content disclaimer, and local privacy guarantee in User Agreement', () => {
    const text = formatUserAgreementPlainText()
    expect(USER_AGREEMENT_SECTIONS.length).toBeGreaterThanOrEqual(4)
    expect(text).toContain('@LilHaopeng')
    expect(text).toContain('MIT')
    expect(text).toContain('所有权')
    expect(text).toContain('不收集')
  })

  it('places main exe and uninstall.exe directly in first-level install root and writes version marker', async () => {
    const payloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-payload-'))
    const installParent = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-dest-'))
    const installDir = path.join(installParent, 'inkNexus')
    try {
      fs.mkdirSync(path.join(payloadDir, 'resources'), { recursive: true })
      const asarContent = Buffer.from('ASAR_BINARY_HEADER_PAYLOAD_TEST_BYTES_123456')
      fs.writeFileSync(path.join(payloadDir, '墨枢 InkNexus Studio.exe'), 'exe-bytes', 'utf8')
      fs.writeFileSync(path.join(payloadDir, 'uninstall.exe'), 'uninst-exe-bytes', 'utf8')
      fs.writeFileSync(path.join(payloadDir, 'resources', 'app.asar'), asarContent)
      fs.writeFileSync(path.join(payloadDir, 'resources', 'AGENT_BRIDGE_README.md'), '# Bridge Guide', 'utf8')

      const res = await performInstall({
        payloadDir,
        installDir,
        createDesktopShortcut: false,
        createStartMenuShortcut: false,
        launchOnStartup: false,
        skipSystemRegistration: true,
        appVersion: '2.0.0'
      })

      expect(res.installDir).toBe(path.resolve(installDir))
      expect(fs.existsSync(path.join(installDir, '墨枢 InkNexus Studio.exe'))).toBe(true)
      expect(fs.existsSync(path.join(installDir, 'uninstall.exe'))).toBe(true)
      expect(fs.existsSync(path.join(installDir, 'resources', 'app.asar'))).toBe(true)
      expect(fs.readFileSync(path.join(installDir, 'resources', 'app.asar')).equals(asarContent)).toBe(true)
      expect(fs.existsSync(path.join(installDir, 'resources', 'install-version.json'))).toBe(true)
      expect(fs.existsSync(path.join(installDir, 'AGENT_BRIDGE_README.md'))).toBe(true)
      expect(fs.existsSync(path.join(installDir, 'Contents', '未分类'))).toBe(true)
    } finally {
      fs.rmSync(payloadDir, { recursive: true, force: true })
      fs.rmSync(installParent, { recursive: true, force: true })
    }
  })

  it('detects existing install directories and semver upgrade relation without mutating host registry', async () => {
    expect(compareSemver('2.0.0', '1.0.2')).toBe(1)
    expect(compareSemver('2.0.0', '2.0.0')).toBe(0)
    expect(compareSemver('1.9.9', '2.0.0')).toBe(-1)
    expect(classifyVersionRelation('2.0.0', '1.0.2')).toBe('upgrade')
    expect(classifyVersionRelation('2.0.0', '2.0.0')).toBe('same')
    expect(classifyVersionRelation('2.0.0', '2.1.0')).toBe('downgrade')

    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-upgrade-detect-'))
    const fakeInstallDir = path.join(tmpRoot, 'Sample_Install_Dir')
    const fakeAppData = path.join(tmpRoot, 'AppData')
    try {
      expect(inspectInstallDir(fakeInstallDir, '2.0.0').found).toBe(false)

      fs.mkdirSync(path.join(fakeInstallDir, 'resources'), { recursive: true })
      fs.writeFileSync(path.join(fakeInstallDir, '墨枢 InkNexus Studio.exe'), 'old-exe', 'utf8')
      fs.writeFileSync(
        path.join(fakeInstallDir, 'resources', 'install-version.json'),
        JSON.stringify({ version: '1.0.2' }),
        'utf8'
      )

      const inspected = inspectInstallDir(fakeInstallDir, '2.0.0')
      expect(inspected).toEqual({
        found: true,
        installDir: path.resolve(fakeInstallDir),
        installedVersion: '1.0.2',
        relation: 'upgrade'
      })

      fs.mkdirSync(fakeAppData, { recursive: true })
      fs.writeFileSync(
        path.join(fakeAppData, 'install-meta.json'),
        JSON.stringify({ installDir: fakeInstallDir, version: '1.0.2' }),
        'utf8'
      )
      const detected = await detectExistingInstall('2.0.0', fakeAppData)
      expect(detected.found).toBe(true)
      expect(detected.installDir).toBe(path.resolve(fakeInstallDir))
      expect(detected.relation).toBe('upgrade')
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  })

  it('ships native NSIS custom-uninstaller.nsi that outputs uninstall.exe, removes Ink Nexus.lnk, and preserves Contents', () => {
    const nsi = fs.readFileSync(path.resolve(__dirname, '../build/custom-uninstaller.nsi'), 'utf8')
    expect(nsi).toContain('OutFile "..\\dist\\win-unpacked\\uninstall.exe"')
    expect(nsi).toContain('Delete "$DESKTOP\\Ink Nexus.lnk"')
    expect(nsi).toContain('Contents')
    expect(nsi).not.toContain('RMDir /r "$EXEDIR"')
  })

  it('launches installed executable cleanly with detached stdio=ignore and sanitized ELECTRON_RUN_AS_NODE', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-launch-'))
    try {
      const exePath = path.join(tmpDir, '墨枢 InkNexus Studio.exe')
      fs.writeFileSync(exePath, 'exe', 'utf8')
      const unrefMock = vi.fn()
      const spawnCalls: Array<{
        cmd: string
        args: readonly string[]
        opts: { detached?: boolean; stdio?: unknown; env?: NodeJS.ProcessEnv }
      }> = []
      const spawnMock = ((
        cmd: string,
        args: readonly string[],
        opts: { detached?: boolean; stdio?: unknown; env?: NodeJS.ProcessEnv }
      ) => {
        spawnCalls.push({ cmd, args, opts })
        return { unref: unrefMock }
      }) as unknown as typeof import('child_process').spawn

      process.env.ELECTRON_RUN_AS_NODE = '1'
      const ok = await launchInstalledExecutable(tmpDir, {
        spawnFn: spawnMock
      })
      delete process.env.ELECTRON_RUN_AS_NODE

      expect(ok).toBe(true)
      expect(spawnCalls).toHaveLength(1)
      const { cmd, args, opts } = spawnCalls[0]
      expect(cmd).toBe(exePath)
      expect(args).toEqual([])
      expect(opts.detached).toBe(true)
      expect(opts.stdio).toBe('ignore')
      expect(opts.env?.ELECTRON_RUN_AS_NODE).toBeUndefined()
      expect(unrefMock).toHaveBeenCalledTimes(1)
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true })
    }
  })
})
