import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')

const EXCLUDED_DIRS = new Set(['node_modules', '.git', 'dist', 'out'])
const ALLOWED_AUTHOR_LITERAL = 'LilHaopeng'

function buildForbiddenMatchers() {
  const username = (process.env.USERNAME || '').trim()
  const computerName = (process.env.COMPUTERNAME || '').trim()

  const strictRules = [
    { label: 'dev-drive-Dbackup', re: /Dbackup/gi },
    { label: 'dev-dir-keyword', re: /AI小说/g },
    { label: 'windows-users-path', re: /C:[\\\/]{1,2}Users[\\\/]{1,2}[A-Za-z0-9._-]+/gi },
    { label: 'personal-title-1', re: /扬州金谷录/g },
    { label: 'personal-title-2', re: /屏射/g },
    { label: 'personal-title-3', re: /守心录/g },
    { label: 'personal-title-4', re: /这栋楼没有302/g },
    { label: 'personal-title-5', re: /待价/g },
    { label: 'live-api-key', re: /\bsk-[A-Za-z0-9]{20,}\b/g }
  ]

  const sourceOnlyRules = [...strictRules]
  if (username && username.length >= 3 && !ALLOWED_AUTHOR_LITERAL.toLowerCase().startsWith(username.toLowerCase())) {
    sourceOnlyRules.push({
      label: 'host-username',
      re: new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(username)}(?![A-Za-z0-9])`, 'gi')
    })
  } else if (username && username.length >= 3) {
    // Exclude intentional public MIT author literal `LilHaopeng`, catch standalone username / paths
    sourceOnlyRules.push({
      label: 'host-username',
      re: new RegExp(`(?<!Lil)${escapeRegExp(username)}(?!ng)`, 'gi')
    })
  }
  if (computerName && computerName.length >= 3) {
    sourceOnlyRules.push({
      label: 'host-computername',
      re: new RegExp(`(?<![A-Za-z0-9])${escapeRegExp(computerName)}(?![A-Za-z0-9])`, 'g')
    })
  }

  return { strictRules, sourceOnlyRules }
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function collectTextFiles(dirPath, out = []) {
  if (!fs.existsSync(dirPath)) return out
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    if (EXCLUDED_DIRS.has(entry.name)) continue
    const full = path.join(dirPath, entry.name)
    if (entry.isDirectory()) {
      collectTextFiles(full, out)
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase()
      if (['.ts', '.tsx', '.js', '.mjs', '.cjs', '.json', '.md', '.nsi', '.yml', '.yaml', '.py', '.css', '.html', '.txt'].includes(ext)) {
        out.push(full)
      }
    }
  }
  return out
}

export function cleanBuildArtifacts() {
  for (const rel of ['out', path.join('dist', 'win-unpacked')]) {
    const target = path.join(ROOT, rel)
    if (fs.existsSync(target)) {
      try {
        fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      } catch {
        // Retry via Windows rmdir if fs.rmSync hits a transient directory lock
      }
      if (fs.existsSync(target) && process.platform === 'win32') {
        try {
          execFileSync('cmd.exe', ['/c', 'rmdir', '/s', '/q', target], { stdio: 'ignore' })
        } catch {
          // Ignore and check existence below
        }
      }
      if (fs.existsSync(target)) {
        throw new Error(`[sanitize] Failed to remove build directory: ${rel}`)
      }
      console.log(`[sanitize] Cleaned build directory: ${rel}`)
    }
  }
}

export function verifySanitizedBuild() {
  const { strictRules, sourceOnlyRules } = buildForbiddenMatchers()
  const violations = []

  // 1. Check source tree + out/ bundle files
  const scanRoots = ['src', 'build', 'scripts', 'resources', 'tests', 'out']
  const filesToScan = []
  for (const rel of scanRoots) {
    collectTextFiles(path.join(ROOT, rel), filesToScan)
  }
  for (const topDoc of ['package.json', 'README.md', 'THIRD_PARTY_LICENSES.md', 'AGENT_BRIDGE_README.md', 'AGENT_AUTO_CONFIG.md', 'electron-builder.yml', 'electron.vite.config.ts']) {
    const abs = path.join(ROOT, topDoc)
    if (fs.existsSync(abs)) filesToScan.push(abs)
  }

  for (const filePath of filesToScan) {
    // Skip this verifier file itself because it intentionally lists forbidden pattern literals
    if (path.resolve(filePath) === path.resolve(__dirname, 'verify-sanitized-build.mjs')) continue
    const content = fs.readFileSync(filePath, 'utf8')
    const rel = path.relative(ROOT, filePath)
    for (const rule of sourceOnlyRules) {
      rule.re.lastIndex = 0
      if (rule.re.test(content)) {
        violations.push(`${rel} matched forbidden rule [${rule.label}]`)
      }
    }
  }

  // 2. Check packaged win-unpacked directory & app.asar
  const unpackedDir = path.join(ROOT, 'dist', 'win-unpacked')
  if (fs.existsSync(unpackedDir)) {
    const forbiddenUnpackedPaths = [
      path.join(unpackedDir, 'Contents'),
      path.join(unpackedDir, 'resources', 'Contents'),
      path.join(unpackedDir, 'config.json'),
      path.join(unpackedDir, 'secrets.vault'),
      path.join(unpackedDir, 'custom-agents.json'),
      path.join(unpackedDir, '.env'),
      path.join(unpackedDir, 'tests')
    ]
    for (const p of forbiddenUnpackedPaths) {
      if (fs.existsSync(p)) {
        violations.push(`Forbidden file/directory inside dist/win-unpacked: ${path.relative(ROOT, p)}`)
      }
    }

    // Disallow sourcemap files or leftover .log files inside win-unpacked
    const walkUnpacked = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walkUnpacked(full)
        } else if (/\.(map|log|vault)$/i.test(entry.name)) {
          violations.push(`Forbidden artifact file in dist/win-unpacked: ${path.relative(ROOT, full)}`)
        }
      }
    }
    walkUnpacked(unpackedDir)

    // Scan app.asar payload bytes/text for any leaked personal/host patterns
    const asarPath = path.join(unpackedDir, 'resources', 'app.asar')
    if (fs.existsSync(asarPath)) {
      const asarText = fs.readFileSync(asarPath).toString('utf8')
      for (const rule of strictRules) {
        rule.re.lastIndex = 0
        if (rule.re.test(asarText)) {
          violations.push(`dist/win-unpacked/resources/app.asar matched forbidden rule [${rule.label}]`)
        }
      }
    }
  }

  if (violations.length > 0) {
    console.error('[sanitize] PRIVACY / SANITIZATION AUDIT FAILED:')
    for (const v of violations) {
      console.error(`  - ${v}`)
    }
    process.exit(1)
  }

  console.log(
    `[sanitize] Passed: scanned ${filesToScan.length} files + unpacked artifacts (0 local paths, PII, or credential leaks).`
  )
}

const args = new Set(process.argv.slice(2))
if (args.has('--clean')) {
  cleanBuildArtifacts()
}
if (args.has('--verify')) {
  verifySanitizedBuild()
}
