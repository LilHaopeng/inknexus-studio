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
  cleanupPreviousVersionArtifacts,
  compareSemver,
  computePayloadStats,
  detectExistingInstall,
  getArgValue,
  getDiskFreeBytes,
  inspectInstallDir,
  isProtectedUserRelativePath,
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

  it('cleans obsolete prior-version app binaries and cross-dir installs during overwrite while strictly preserving user data and unknown root files', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'inknexus-overwrite-'))
    const payloadDir = path.join(tmpRoot, 'payload')
    const installDir = path.join(tmpRoot, 'InkNexusStudio')
    const oldPrevDir = path.join(tmpRoot, 'OldVersionDir')

    try {
      // Prepare new payload
      fs.mkdirSync(path.join(payloadDir, 'resources'), { recursive: true })
      fs.writeFileSync(path.join(payloadDir, '墨枢 InkNexus Studio.exe'), 'new-exe', 'utf8')
      fs.writeFileSync(path.join(payloadDir, 'uninstall.exe'), 'new-uninst', 'utf8')
      fs.writeFileSync(path.join(payloadDir, 'resources', 'app.asar'), 'new-asar', 'utf8')
      fs.writeFileSync(path.join(payloadDir, 'resources', 'AGENT_AUTO_CONFIG.md'), '# Auto', 'utf8')

      // Populate installDir with obsolete previous-version files + user-protected data
      fs.mkdirSync(path.join(installDir, 'resources', 'py-deps'), { recursive: true })
      fs.mkdirSync(path.join(installDir, 'Contents', '长文小说', '我的书', '正文'), { recursive: true })
      fs.mkdirSync(path.join(installDir, 'skills', 'my-custom-skill'), { recursive: true })
      fs.mkdirSync(path.join(installDir, '个人笔记'), { recursive: true })

      fs.writeFileSync(
        path.join(installDir, 'resources', 'install-manifest.json'),
        JSON.stringify({ version: '2.1.9', files: ['resources/old-obsolete.dat'] }),
        'utf8'
      )
      fs.writeFileSync(path.join(installDir, 'resources', 'old-obsolete.dat'), 'old-data', 'utf8')
      fs.writeFileSync(path.join(installDir, '墨枢 InkNexus Studio.exe.bak'), 'old-bak', 'utf8')
      fs.writeFileSync(path.join(installDir, 'resources', 'app.asar.bak'), 'old-asar-bak', 'utf8')
      fs.writeFileSync(path.join(installDir, 'old-electron-v1.dll'), 'old-dll', 'utf8')
      fs.writeFileSync(path.join(installDir, 'uninstall.cmd'), 'legacy', 'utf8')

      const userChapter = path.join(installDir, 'Contents', '长文小说', '我的书', '正文', '第001章.md')
      const userSkill = path.join(installDir, 'skills', 'my-custom-skill', 'SKILL.md')
      const userAgents = path.join(installDir, 'custom-agents.json')
      const pyDepFile = path.join(installDir, 'resources', 'py-deps', 'docx.py')
      const customNote = path.join(installDir, '个人笔记', 'note.txt')
      fs.writeFileSync(userChapter, '# 第一章', 'utf8')
      fs.writeFileSync(userSkill, '# My Skill', 'utf8')
      fs.writeFileSync(userAgents, '{"agents":[]}', 'utf8')
      fs.writeFileSync(pyDepFile, '# docx', 'utf8')
      fs.writeFileSync(customNote, 'keep-me', 'utf8')

      // Populate a distinct old installation directory with app binaries, Electron licenses, and loose user files
      fs.mkdirSync(path.join(oldPrevDir, 'resources'), { recursive: true })
      fs.mkdirSync(path.join(oldPrevDir, 'Contents', '长文小说'), { recursive: true })
      fs.mkdirSync(path.join(oldPrevDir, 'skills', 'user-skill'), { recursive: true })
      fs.writeFileSync(path.join(oldPrevDir, '墨枢 InkNexus Studio.exe'), 'old-dir-exe', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, 'resources', 'app.asar'), 'old-dir-asar', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, 'old.dll'), 'old-dir-dll', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, 'LICENSE.electron.txt'), 'MIT', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, 'LICENSES.chromium.html'), '<html></html>', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, '个人草稿.txt'), 'user-loose-txt', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, '参考页.html'), '<html>user</html>', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, 'Contents', '长文小说', 'old-draft.md'), 'draft', 'utf8')
      fs.writeFileSync(path.join(oldPrevDir, 'skills', 'user-skill', 'SKILL.md'), '# Skill', 'utf8')

      await performInstall({
        payloadDir,
        installDir,
        previousInstallDir: oldPrevDir,
        createDesktopShortcut: false,
        createStartMenuShortcut: false,
        launchOnStartup: false,
        skipSystemRegistration: true,
        appVersion: '2.1.10'
      })

      // Old binaries, manifest-orphans, .bak, and legacy uninstall.cmd were deleted
      expect(fs.existsSync(path.join(installDir, 'resources', 'old-obsolete.dat'))).toBe(false)
      expect(fs.existsSync(path.join(installDir, '墨枢 InkNexus Studio.exe.bak'))).toBe(false)
      expect(fs.existsSync(path.join(installDir, 'resources', 'app.asar.bak'))).toBe(false)
      expect(fs.existsSync(path.join(installDir, 'old-electron-v1.dll'))).toBe(false)
      expect(fs.existsSync(path.join(installDir, 'uninstall.cmd'))).toBe(false)

      // New manifest & version marker were written
      expect(fs.existsSync(path.join(installDir, 'resources', 'install-manifest.json'))).toBe(true)
      const manifest = JSON.parse(
        fs.readFileSync(path.join(installDir, 'resources', 'install-manifest.json'), 'utf8')
      ) as { version: string; files: string[] }
      expect(manifest.version).toBe('2.1.10')
      expect(manifest.files).toContain('resources/app.asar')

      // All user assets inside installDir are preserved
      expect(fs.readFileSync(userChapter, 'utf8')).toBe('# 第一章')
      expect(fs.readFileSync(userSkill, 'utf8')).toBe('# My Skill')
      expect(fs.readFileSync(userAgents, 'utf8')).toBe('{"agents":[]}')
      expect(fs.readFileSync(pyDepFile, 'utf8')).toBe('# docx')
      expect(fs.readFileSync(customNote, 'utf8')).toBe('keep-me')

      // Cross-dir old app binaries & known Electron licenses removed while Contents/, skills/, and user loose .txt/.html preserved
      expect(fs.existsSync(path.join(oldPrevDir, '墨枢 InkNexus Studio.exe'))).toBe(false)
      expect(fs.existsSync(path.join(oldPrevDir, 'resources', 'app.asar'))).toBe(false)
      expect(fs.existsSync(path.join(oldPrevDir, 'old.dll'))).toBe(false)
      expect(fs.existsSync(path.join(oldPrevDir, 'LICENSE.electron.txt'))).toBe(false)
      expect(fs.existsSync(path.join(oldPrevDir, 'LICENSES.chromium.html'))).toBe(false)
      expect(fs.existsSync(path.join(oldPrevDir, '个人草稿.txt'))).toBe(true)
      expect(fs.existsSync(path.join(oldPrevDir, '参考页.html'))).toBe(true)
      expect(fs.existsSync(path.join(oldPrevDir, 'Contents', '长文小说', 'old-draft.md'))).toBe(true)
      expect(fs.existsSync(path.join(oldPrevDir, 'skills', 'user-skill', 'SKILL.md'))).toBe(true)

      expect(isProtectedUserRelativePath('Contents/a.md')).toBe(true)
      expect(isProtectedUserRelativePath('resources/py-deps/pypdf/__init__.py')).toBe(true)
      expect(isProtectedUserRelativePath('resources/app.asar')).toBe(false)
      expect(typeof cleanupPreviousVersionArtifacts).toBe('function')
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true })
    }
  }, 15_000)
})
