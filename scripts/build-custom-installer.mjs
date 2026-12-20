import { execFileSync } from 'child_process'
import fs from 'fs'
import os from 'os'
import path from 'path'
import { fileURLToPath } from 'url'
import { verifySanitizedBuild } from './verify-sanitized-build.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const NSI_PATH = path.join(ROOT, 'build', 'custom-installer.nsi')
const UNINST_NSI_PATH = path.join(ROOT, 'build', 'custom-uninstaller.nsi')
const UNPACKED_EXE = path.join(ROOT, 'dist', 'win-unpacked', '墨枢 InkNexus Studio.exe')
const UNINST_OUT_EXE = path.join(ROOT, 'dist', 'win-unpacked', 'uninstall.exe')
const OUT_EXE = path.join(ROOT, 'dist', `墨枢 InkNexus Studio Setup ${PKG.version}.exe`)

function findMakensis() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')
  const cacheBase = path.join(localAppData, 'electron-builder', 'Cache', 'nsis')
  if (fs.existsSync(cacheBase)) {
    for (const sub of fs.readdirSync(cacheBase)) {
      const candidate = path.join(cacheBase, sub, 'Bin', 'makensis.exe')
      if (fs.existsSync(candidate)) return candidate
      const rootCandidate = path.join(cacheBase, sub, 'makensis.exe')
      if (fs.existsSync(rootCandidate)) return rootCandidate
    }
  }
  const nsisBase = path.join(localAppData, 'electron-builder', 'Cache')
  if (fs.existsSync(nsisBase)) {
    for (const entry of fs.readdirSync(nsisBase)) {
      if (!entry.startsWith('nsis-')) continue
      const innerDir = path.join(nsisBase, entry)
      for (const sub of fs.readdirSync(innerDir)) {
        const candidate = path.join(innerDir, sub, 'Bin', 'makensis.exe')
        if (fs.existsSync(candidate)) return candidate
        const rootCandidate = path.join(innerDir, sub, 'makensis.exe')
        if (fs.existsSync(rootCandidate)) return rootCandidate
      }
    }
  }
  return 'makensis.exe'
}

if (!fs.existsSync(UNPACKED_EXE)) {
  console.error(`Missing unpacked build at: ${UNPACKED_EXE}`)
  process.exit(1)
}

verifySanitizedBuild()

// Ensure UTF-8 BOM on .nsi files for NSIS 3 Unicode parser
for (const nsi of [UNINST_NSI_PATH, NSI_PATH]) {
  const rawBuf = fs.readFileSync(nsi)
  if (!(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf)) {
    const bom = Buffer.from([0xef, 0xbb, 0xbf])
    fs.writeFileSync(nsi, Buffer.concat([bom, rawBuf]))
  }
}

const makensis = findMakensis()
if (!/^\d+\.\d+\.\d+$/.test(PKG.version)) {
  throw new Error(`Windows installer requires a numeric major.minor.patch version, received ${PKG.version}`)
}
const versionDefine = `/DAPP_VERSION=${PKG.version}`
console.log(`Building root uninstaller (uninstall.exe) using: ${makensis}`)
execFileSync(makensis, ['/V2', versionDefine, UNINST_NSI_PATH], { cwd: path.dirname(UNINST_NSI_PATH), stdio: 'inherit' })
if (!fs.existsSync(UNINST_OUT_EXE)) {
  console.error(`Expected root uninstaller not found: ${UNINST_OUT_EXE}`)
  process.exit(1)
}

console.log(`Building custom Aurora installer using: ${makensis}`)
execFileSync(makensis, ['/V2', versionDefine, NSI_PATH], { cwd: path.dirname(NSI_PATH), stdio: 'inherit' })

if (!fs.existsSync(OUT_EXE)) {
  console.error(`Expected installer output not found: ${OUT_EXE}`)
  process.exit(1)
}

const sizeMb = (fs.statSync(OUT_EXE).size / (1024 * 1024)).toFixed(2)
console.log(`Custom installer built successfully: ${OUT_EXE} (${sizeMb} MB)`)
