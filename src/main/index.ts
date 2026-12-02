import { app, BrowserWindow, Menu, nativeImage, shell, Tray } from 'electron'
import path from 'path'
import fs from 'fs'
import { StudioRuntime } from './ipc'
import { runInstallerMode } from './installer/installer-main'
import { AppUpdaterService } from './updater/app-updater'

let mainWindow: BrowserWindow | null = null
let runtime: StudioRuntime | null = null
let tray: Tray | null = null
let isQuitting = false

// On Windows, Electron's app.getPath('appData') uses Win32 KnownFolders and ignores $env:APPDATA.
// Honor an overridden APPDATA (e.g. isolated QA / smoke runs) before app.whenReady().
if (process.platform === 'win32' && process.env.APPDATA) {
  const envAppData = path.resolve(process.env.APPDATA)
  try {
    const currentAppData = path.resolve(app.getPath('appData'))
    if (envAppData.toLowerCase() !== currentAppData.toLowerCase()) {
      app.setPath('appData', envAppData)
      app.setPath('userData', path.join(envAppData, app.getName()))
    }
  } catch {
    // ignore if path resolution is unavailable
  }
}

function resolveIconPath(): string {
  const candidates = [
    path.join(process.resourcesPath || '', 'icon.ico'),
    path.join(process.resourcesPath || '', 'icon.png'),
    path.join(process.resourcesPath || '', '..', 'build', 'icon.ico'),
    path.resolve(process.cwd(), 'build', 'icon.png'),
    path.resolve(process.cwd(), 'build', 'icon.ico')
  ]
  for (const p of candidates) {
    if (p && fs.existsSync(p)) return p
  }
  return ''
}

function createTray(win: BrowserWindow): void {
  if (tray) return
  const iconPath = resolveIconPath()
  const img = iconPath ? nativeImage.createFromPath(iconPath) : nativeImage.createEmpty()
  tray = new Tray(img.resize({ width: 16, height: 16 }))
  tray.setToolTip('墨枢 · InkNexus Studio')

  const showWindow = () => {
    if (!win.isVisible()) win.show()
    if (win.isMinimized()) win.restore()
    win.focus()
  }

  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '打开 墨枢 InkNexus Studio', click: showWindow },
      { type: 'separator' },
      {
        label: '彻底退出',
        click: () => {
          isQuitting = true
          app.quit()
        }
      }
    ])
  )
  tray.on('click', showWindow)
  tray.on('double-click', showWindow)
}

function createMainWindow(): BrowserWindow {
  const iconPath = resolveIconPath()
  const initialTheme = runtime?.store.getConfig().theme ?? 'aurora-light'
  const initialBg = initialTheme === 'aurora-dark' ? '#11121E' : '#F1F2FA'

  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 960,
    minHeight: 620,
    frame: false,
    titleBarStyle: 'hidden',
    backgroundColor: initialBg,
    icon: iconPath || undefined,
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  })

  win.on('maximize', () => win.webContents.send('window:maximized-changed', true))
  win.on('unmaximize', () => win.webContents.send('window:maximized-changed', false))

  win.on('close', (e) => {
    if (isQuitting) return
    const rawBehavior = runtime?.store.getConfig().closeBehavior
    const behavior =
      rawBehavior === 'minimize-to-tray' || rawBehavior === 'exit' ? rawBehavior : 'ask'
    if (behavior === 'minimize-to-tray') {
      e.preventDefault()
      win.hide()
    } else if (behavior === 'ask') {
      e.preventDefault()
      win.webContents.send('window:close-requested')
    } else {
      isQuitting = true
    }
  })

  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url)
    return { action: 'deny' }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    void win.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    void win.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  return win
}

app.whenReady().then(async () => {
  if (process.argv.includes('--installer-mode')) {
    await runInstallerMode()
    return
  }
  const hasSmokeArg = process.argv.some((a) => a.startsWith('--smoke-'))
  if (!hasSmokeArg) {
    try {
      const bootUpdater = new AppUpdaterService()
      if (bootUpdater.applyPendingUpdateOnLaunchIfNeeded()) {
        isQuitting = true
        app.exit(0)
        return
      }
      bootUpdater.cleanupStaleUpdateInstallers()
    } catch {
      // Never block normal startup if pending update check fails
    }
  }
  runtime = new StudioRuntime(
    () => mainWindow,
    (action, remember) => {
      if (remember && runtime) {
        runtime.store.saveConfig({ closeBehavior: action })
      }
      if (action === 'minimize-to-tray') {
        mainWindow?.hide()
      } else {
        isQuitting = true
        app.quit()
      }
    }
  )
  runtime.registerIpc()
  mainWindow = createMainWindow()

  const smokeDirArg = process.argv.find((a) => a.startsWith('--smoke-screenshots='))
  if (!smokeDirArg) {
    createTray(mainWindow)
  }

  const smokeV5DirArg = process.argv.find((a) => a.startsWith('--smoke-v5='))
  const smokeV6DirArg = process.argv.find((a) => a.startsWith('--smoke-v6='))
  if (smokeV6DirArg && mainWindow) {
    const win = mainWindow
    const outDir = smokeV6DirArg.slice('--smoke-v6='.length)
    fs.mkdirSync(outDir, { recursive: true })
    win.webContents.on('dom-ready', () => {
      void win.webContents.executeJavaScript('window.__INKNEXUS_SMOKE__ = true').catch(() => {})
    })
    win.webContents.once('did-finish-load', async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const snap = async (name: string, targetWin: BrowserWindow = win) => {
        if (targetWin.isDestroyed()) return
        const img = await targetWin.webContents.capturePage()
        fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG())
      }
      await wait(3200)

      // 0. Default empty Home screen (right sidebar collapsed by default, 4 clean starter buttons, collapsed 写作设置, centered logo + greeting)
      await snap('v6_00_default_home')

      const measureGreeting = () =>
        win.webContents.executeJavaScript(`(() => {
          const el = document.querySelector('[data-testid="welcome-greeting-text"]');
          const cards = Array.from(document.querySelectorAll('[data-testid^="starter-card-"]'));
          const vw = window.innerWidth;
          const vh = window.innerHeight;
          const rect = el ? el.getBoundingClientRect() : null;
          const cardsInView = cards.length === 4 && cards.every((c) => {
            const r = c.getBoundingClientRect();
            return r.top >= 0 && r.bottom <= vh && r.left >= 0 && r.right <= vw;
          });
          const greetingClipped = el ? (el.scrollWidth > el.clientWidth + 2 || !rect || rect.bottom > vh) : true;
          return {
            viewportWidth: vw,
            viewportHeight: vh,
            welcomeGreetingFontSizePx: el ? parseFloat(getComputedStyle(el).fontSize) : 0,
            cardsInView,
            greetingClipped
          };
        })()`)

      const normalGreetingMetrics = await measureGreeting()
      win.setSize(1920, 1080)
      await wait(250)
      const fullscreenGreetingMetrics = await measureGreeting()
      win.setSize(1440, 900)
      win.center()
      await wait(200)

      // 0b. Open 写作设置 panel on empty Home screen
      const writingSettingsRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-writing-settings-open')`
      )
      await wait(300)
      await snap('v6_00b_writing_settings_open')

      // 1. Default Home = Agent Workbench + Crew Swarm + Q-version avatars + Right-click session menu
      const crewLoaded = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-home-crew')`)
      await wait(600)
      await snap('v6_01_agent_home_crew')
      const homeChecks = await win.webContents.executeJavaScript(`(async () => {
        const waitMs = (ms) => new Promise((r) => setTimeout(r, ms));
        const bar = document.querySelector('[data-testid="creation-spec-summary-bar"]');
        const unlockBtn = document.querySelector('[data-testid="unlock-spec-edit-btn"]');
        const hasExpandedTargetLabel = document.body.innerText.includes('目标体量：1万字');
        const bottomArea = document.querySelector('[data-testid="composer-bottom-area"]');
        const noSplitBorder = Boolean(bottomArea && !bottomArea.className.includes('border-t'));
        const sidebarHandle = Boolean(document.querySelector('[data-testid="sidebar-resize-handle"]'));
        const sendBtnText = document.querySelector('[data-testid="composer-send-btn"]')?.textContent?.trim() || '';
        const noGoBackProjectBtn = !Array.from(document.querySelectorAll('aside button')).some((b) =>
          b.textContent?.includes('回到：')
        );
        const hasUnifiedAttachmentBtn = Boolean(
          document.querySelector('[data-testid="composer-upload-attachment-btn"]')
        );
        const noBusyModePill = !document.querySelector('[data-testid="composer-busy-mode-pill"]');
        const hasMsgActions =
          Boolean(document.querySelector('[data-testid="msg-reply-btn"]')) &&
          Boolean(document.querySelector('[data-testid="msg-edit-btn"]')) &&
          Boolean(document.querySelector('[data-testid="msg-regenerate-btn"]')) &&
          Boolean(document.querySelector('[data-testid="msg-copy-btn"]')) &&
          Boolean(document.querySelector('[data-testid="msg-fork-btn"]'));
        const firstReplyBtn = document.querySelector('[data-testid="msg-reply-btn"]');
        if (firstReplyBtn) {
          firstReplyBtn.click();
          await waitMs(80);
        }
        const quoteBannerShownAfterReply = Boolean(document.querySelector('[data-testid="composer-quote-banner"]'));
        const quoteDismiss = document.querySelector('[data-testid="composer-quote-banner"] button');
        if (quoteDismiss) {
          quoteDismiss.click();
          await waitMs(50);
        }
        const firstEditBtn = document.querySelector('[data-testid="msg-edit-btn"]');
        if (firstEditBtn) {
          firstEditBtn.click();
          await waitMs(80);
        }
        const inlineEditorShownAfterEdit = Boolean(document.querySelector('[data-testid="msg-inline-editor"]'));
        const cancelEditBtn = Array.from(document.querySelectorAll('[data-testid="msg-inline-editor"] button')).find(
          (b) => b.textContent?.trim() === '取消'
        );
        if (cancelEditBtn) {
          cancelEditBtn.click();
          await waitMs(50);
        }
        const selectableEls = Array.from(document.querySelectorAll('[data-msg-selectable="true"]'));
        const userSelectable = selectableEls.find((el) => el.getAttribute('data-msg-role') === 'user');
        const assistantSelectable = selectableEls.find((el) => el.getAttribute('data-msg-role') === 'assistant');
        const bothBubblesSelectable = Boolean(
          userSelectable &&
            assistantSelectable &&
            getComputedStyle(userSelectable).userSelect === 'text' &&
            getComputedStyle(assistantSelectable).userSelect === 'text'
        );
        const hasRenderedMarkdown = Boolean(
          document.querySelector('[data-testid="chat-markdown-body"] strong') &&
            document.querySelector('[data-testid="chat-markdown-body"] ol li')
        );
        let selectionToolbarVisible = false;
        let followupPopulatedQuoteBanner = false;
        if (assistantSelectable) {
          const walker = document.createTreeWalker(assistantSelectable, NodeFilter.SHOW_TEXT);
          let targetTextNode = null;
          let curNode = walker.nextNode();
          while (curNode) {
            if ((curNode.textContent || '').trim().length >= 4) {
              targetTextNode = curNode;
              break;
            }
            curNode = walker.nextNode();
          }
          if (targetTextNode) {
            const range = document.createRange();
            range.setStart(targetTextNode, 0);
            range.setEnd(targetTextNode, Math.min(8, targetTextNode.textContent.length));
            const sel = window.getSelection();
            sel?.removeAllRanges();
            sel?.addRange(range);
            const scrollEl = document.querySelector('[data-testid="chat-transcript-scroll"]');
            scrollEl?.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
            await waitMs(100);
            selectionToolbarVisible = Boolean(document.querySelector('[data-testid="chat-selection-toolbar"]'));
            const followupBtn = document.querySelector('[data-testid="selection-followup-btn"]');
            if (followupBtn) {
              followupBtn.click();
              await waitMs(100);
              const quoteText = document.querySelector('[data-testid="composer-quote-banner"]')?.textContent || '';
              followupPopulatedQuoteBanner = quoteText.includes((targetTextNode.textContent || '').trim().slice(0, 4));
              const dismissAfter = document.querySelector('[data-testid="composer-quote-banner"] button');
              if (dismissAfter) {
                dismissAfter.click();
                await waitMs(50);
              }
            }
          }
        }
        const hasProcessPanelSaved = Boolean(document.querySelector('[data-testid="process-panel-saved"]'));
        const hasCrewWorkingCard = Boolean(document.querySelector('[data-testid="crew-working-banner"]'));
        const hasWebSearchToggle = Boolean(document.querySelector('[data-testid="composer-web-search-toggle"]'));
        const paperDollAvatars = document.querySelectorAll('[data-testid="paper-doll-avatar"]').length;
        const hasCreationRoomSvg = Boolean(document.querySelector('[data-testid="creation-room-svg"]'));
        const navRenamedToProjects =
          Array.from(document.querySelectorAll('nav button, aside button')).some((b) =>
            b.textContent?.includes('项目')
          ) && !document.body.innerText.includes('Agent 工作台');
        const noSteerStrip = !document.querySelector('[data-testid="composer-steer-strip"]');
        return {
          crewAvatars: paperDollAvatars,
          paperDollAvatars,
          hasCreationRoomSvg,
          navRenamedToProjects,
          noSteerStrip,
          hasSessionTitles: document.body.innerText.includes('的创作') && document.body.innerText.includes('一共 2 部作品的创作'),
          hasTelemetryBar: document.body.innerText.includes('tok/s') || document.body.innerText.includes('缓存命中'),
          hasContextRing: Boolean(document.querySelector('[data-testid="context-ring-trigger"]')),
          hasPermissionMenu: Boolean(document.querySelector('[data-testid="permission-menu-trigger"]')),
          noSplitBorder,
          sidebarHandle,
          hasUnifiedAttachmentBtn,
          noBusyModePill,
          hasWebSearchToggle,
          hasProcessPanelSaved,
          hasCrewWorkingCard,
          hasMsgActions,
          quoteBannerShownAfterReply,
          inlineEditorShownAfterEdit,
          bothBubblesSelectable,
          hasRenderedMarkdown,
          selectionToolbarVisible,
          followupPopulatedQuoteBanner,
          sendBtnText,
          noGoBackProjectBtn,
          creationSpecSummaryBarOk: Boolean(
            bar &&
              bar.textContent?.includes('长文小说') &&
              bar.textContent?.includes('商业连载长篇网文') &&
              bar.textContent?.includes('12万字') &&
              unlockBtn &&
              !hasExpandedTargetLabel
          )
        };
      })()`)

      // 1b. Right-click session context menu + Duplicate (2) + Confirm Delete Modal
      const sessionMenuRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-session-context-menu')`
      )
      await wait(300)
      await snap('v6_13_session_context_menu')

      const deleteModalRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-session-delete-modal')`
      )
      await wait(250)
      await snap('v6_14_session_delete_modal')

      // 2. Open DSH Starry Effort Slider Popover on Agent Home (with 上下文长度 row)
      const effortPopoverRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-effort-popover')`
      )
      await wait(450)
      await snap('v6_08_effort_slider_popover')

      // 2b. Open Manual Unlock Creation Spec Edit Modal & verify auto-composed prompt
      const specModalRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-spec-unlock-modal')`
      )
      await wait(350)
      await snap('v6_09_spec_unlock_modal')

      // 3. Click project card -> right-side embedded editor alongside main chat (with resizable 目录/编辑器 handle & no 补全)
      const rightEditorVisible = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-home-editor')`)
      await wait(600)
      await snap('v6_02_agent_home_right_editor')
      const embeddedEditorChecks = await win.webContents.executeJavaScript(`(() => ({
        hasEmbeddedResizeHandle: Boolean(document.querySelector('[data-testid="embedded-editor-resize-handle"]')),
        hasCompleteButton: Array.from(document.querySelectorAll('button')).some((b) => b.textContent?.trim() === '补全')
      }))()`)

      // 3. Dedicated Focused Workbench (NO chatbox!)
      const workbenchFocusedOk = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-workbench-focused')`
      )
      await wait(600)
      await snap('v6_03_workbench_focused')

      // 4. Projects shelf (Blue "批量导入与归档" button + "导出" + ExportModal)
      const exportModalOk = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-shelf-export')`)
      await wait(500)
      await snap('v6_04_shelf_export_modal')

      // 5. Import Wizard (Multi-file loose + Full .zip package)
      const importModalOk = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-import-wizard')`)
      await wait(500)
      await snap('v6_05_import_wizard')

      // 6. Settings -> 6 Standalone Skills + Builtin Sync Button + Locale Selector
      const skillsCount = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-settings-6skills')`)
      await wait(600)
      await snap('v6_06_settings_6skills')
      const hasSkillsSyncBtn = await win.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="skills-sync-builtin-btn"]'))`
      )

      // 6b2. Workspace Queue (active-only works, no legacy batch queue)
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('workspace-queue')`)
      await wait(400)
      await snap('v6_06b_workspace_active_only')
      const workspaceSimplifiedOk = await win.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="workspace-active-list"]') && !document.body.innerText.includes('后台批量生成与审查队列'))`
      )

      // 6a. Settings -> APIs popup modal
      const apiModalOk = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-api-modal')`)
      await wait(450)
      await snap('v6_07_api_config_modal')

      // 6b. Extended UX checks + Settings CLI wrapping screenshot
      const uxChecks = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-ux-checks')`)
      await wait(450)
      await snap('v6_12_settings_agents_wrap')

      // 6c. Settings -> Updater Auto-Update Switch & Staged Card
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('settings-updater')`)
      await wait(450)
      await snap('v6_11_settings_auto_update')
      const autoUpdateToggleOk = await win.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="settings-auto-update-toggle"]'))`
      )
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-ux-checks')`)
      await wait(200)
      const localeSelectorOk = await win.webContents.executeJavaScript(`(async () => {
        const btns = Array.from(document.querySelectorAll('aside button'));
        const appearBtn = btns.find((b) => b.textContent?.includes('外观'));
        appearBtn?.click();
        await new Promise((r) => setTimeout(r, 180));
        return Boolean(document.querySelector('[data-testid="settings-locale-selector"]'));
      })()`)
      await snap('v6_06c_settings_appearance_locale')

      // 6d. Left-Sidebar On-Demand Update Card (Restart to Install + One-click Skill Update)
      const sidebarUpdateRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-sidebar-updates')`
      )
      await wait(400)
      await snap('v6_10_sidebar_update_card')

      // 6e. New Machine 2-Step Onboarding Modal & Close Confirmation Modal
      const closeModalRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-close-modal')`
      )
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('v6-onboarding-step1')`)
      await wait(250)
      await snap('v6_15a_onboarding_step1')
      const onboardingRes = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('v6-onboarding-modal')`
      )
      await wait(350)
      await snap('v6_15_onboarding_modal')

      const report = {
        normalGreetingMetrics,
        fullscreenGreetingMetrics,
        writingSettingsRes,
        crewLoaded: Boolean(crewLoaded),
        ...homeChecks,
        sessionMenuRes,
        deleteModalRes,
        effortPopoverOk: Boolean(
          effortPopoverRes?.popoverOpen &&
            effortPopoverRes?.hasEffortLabel &&
            effortPopoverRes?.hasStarTrack &&
            effortPopoverRes?.hasContextRow &&
            !effortPopoverRes?.hasTeamToggle &&
            !effortPopoverRes?.hasTeamText &&
            effortPopoverRes?.contextRingUpdatedTo400k
        ),
        effortPopoverMeta: effortPopoverRes,
        specUnlockModalOk: Boolean(
          specModalRes?.modalOpen &&
            specModalRes?.hasChangeNotice &&
            specModalRes?.hasModeTransition
        ),
        specModalMeta: specModalRes,
        rightEditorVisible: Boolean(rightEditorVisible),
        embeddedEditorChecks,
        workbenchFocusedOk: Boolean(workbenchFocusedOk),
        exportModalOk,
        importModalOk,
        skillsCount: Number(skillsCount || 0),
        hasSkillsSyncBtn: Boolean(hasSkillsSyncBtn),
        workspaceSimplifiedOk: Boolean(workspaceSimplifiedOk),
        localeSelectorOk: Boolean(localeSelectorOk),
        apiModalOk: Boolean(apiModalOk),
        uxChecks,
        sidebarUpdateCardOk: Boolean(
          sidebarUpdateRes?.hasSidebarCard &&
            sidebarUpdateRes?.hasRestartBtn &&
            sidebarUpdateRes?.hasSkillBtn
        ),
        autoUpdateToggleOk: Boolean(autoUpdateToggleOk),
        closeModalOk: Boolean(closeModalRes?.opened),
        onboardingModalOk: Boolean(
          onboardingRes?.opened &&
            onboardingRes?.hasStep1 &&
            onboardingRes?.hasPickFolderBtn &&
            onboardingRes?.hasStep2 &&
            onboardingRes?.hasApiTab &&
            onboardingRes?.hasCliTab &&
            onboardingRes?.hasApiKeyInput &&
            onboardingRes?.hasSparkPreset &&
            onboardingRes?.hasModelSelect &&
            onboardingRes?.hasTestApiBtn &&
            onboardingRes?.backtrackStep1Ok &&
            onboardingRes?.hasSkipBtn
        ),
        onboardingMeta: onboardingRes
      }
      fs.writeFileSync(path.join(outDir, 'v6_sim_report.json'), JSON.stringify(report, null, 2), 'utf8')
      isQuitting = true
      app.quit()
    })
  }
  if (smokeV5DirArg && mainWindow) {
    const win = mainWindow
    const outDir = smokeV5DirArg.slice('--smoke-v5='.length)
    fs.mkdirSync(outDir, { recursive: true })
    win.webContents.once('did-finish-load', async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const snap = async (name: string) => {
        if (win.isDestroyed()) return
        const img = await win.webContents.capturePage()
        fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG())
      }
      await wait(3200)

      // 1. Zero-CLI Top Bar check (must NOT show agy)
      const connText = await win.webContents.executeJavaScript(
        `window.__inknexusSmoke?.('simulate-no-cli')`
      )
      await wait(500)
      await snap('v5_01_no_cli_home')

      // 2. Open Workbench & real mouse drag test on left resize handle (+80px right must increase left width)
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('workbench-split')`)
      await wait(900)
      const handleRect = await win.webContents.executeJavaScript(`(() => {
        const h = document.querySelector('[data-testid="wb-left-resize-handle"]');
        const left = document.querySelector('[data-panel-id="wb-left"]');
        if (!h || !left) return null;
        const r = h.getBoundingClientRect();
        const lr = left.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), leftWidth: lr.width };
      })()`)

      let leftWidthAfter = 0
      if (handleRect) {
        win.focus()
        win.webContents.sendInputEvent({ type: 'mouseMove', x: handleRect.x, y: handleRect.y })
        await wait(60)
        win.webContents.sendInputEvent({
          type: 'mouseDown',
          x: handleRect.x,
          y: handleRect.y,
          button: 'left',
          clickCount: 1,
          modifiers: ['leftButtonDown']
        })
        await wait(80)
        for (let step = 1; step <= 8; step++) {
          win.webContents.sendInputEvent({
            type: 'mouseMove',
            x: handleRect.x + step * 10,
            y: handleRect.y,
            modifiers: ['leftButtonDown']
          })
          await wait(25)
        }
        win.webContents.sendInputEvent({
          type: 'mouseUp',
          x: handleRect.x + 80,
          y: handleRect.y,
          button: 'left',
          clickCount: 1
        })
        await wait(250)
        leftWidthAfter = await win.webContents.executeJavaScript(
          `document.querySelector('[data-panel-id="wb-left"]')?.getBoundingClientRect().width || 0`
        )
      }

      // 3. Open VersionDrawer, verify close button clickable & closes cleanly
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('open-version-drawer')`)
      await wait(450)
      await snap('v5_02_version_drawer')
      const closeBtnRect = await win.webContents.executeJavaScript(`(() => {
        const b = document.querySelector('[data-testid="version-drawer-close"]');
        if (!b) return null;
        const r = b.getBoundingClientRect();
        return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2), top: r.top };
      })()`)
      if (closeBtnRect) {
        win.webContents.sendInputEvent({ type: 'mouseDown', x: closeBtnRect.x, y: closeBtnRect.y, button: 'left', clickCount: 1 })
        win.webContents.sendInputEvent({ type: 'mouseUp', x: closeBtnRect.x, y: closeBtnRect.y, button: 'left', clickCount: 1 })
      }
      await wait(350)
      const drawerClosedAfterClick = await win.webContents.executeJavaScript(
        `!document.querySelector('[data-testid="version-drawer-backdrop"]')`
      )

      // 4. Right-click 世界观 -> 基于世界观创建大纲
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('open-world-context')`)
      await wait(400)
      await snap('v5_03_world_context_menu')
      const ctxMenuVisible = await win.webContents.executeJavaScript(
        `Boolean(document.querySelector('[data-testid="asset-context-menu"]')?.textContent?.includes('基于世界观创建大纲'))`
      )
      await win.webContents.executeJavaScript(`document.body.click()`)

      // 5. Startup silent update banner (bottom-right)
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('simulate-update-banner')`)
      await wait(450)
      await snap('v5_04_update_toast')

      // 6. Settings -> Local Agent CLI top repair prompt card
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('settings-agents')`)
      await wait(700)
      await snap('v5_05_settings_cli_repair')

      // 7. Market Radar -> Built-in Browser capture buttons
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('radar')`)
      await wait(600)
      await snap('v5_06_radar_builtin_browser')

      // 8. World Doc in Editor -> green-zone "生成大纲" button left of 书籍
      const worldBtnVisible = await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('open-world-doc')`)
      await wait(500)
      await snap('v5_07_editor_world_btn')

      // 9. Settings -> Updater Changelog display
      await win.webContents.executeJavaScript(`window.__inknexusSmoke?.('settings-updater')`)
      await wait(500)
      await snap('v5_08_settings_updater_changelog')

      const report = {
        noCliPillText: connText,
        leftPanelWidthBefore: handleRect?.leftWidth ?? 0,
        leftPanelWidthAfter: leftWidthAfter,
        dragDirectionCorrect: Boolean(handleRect && leftWidthAfter > handleRect.leftWidth + 20),
        versionCloseBtnTop: closeBtnRect?.top ?? -1,
        drawerClosedAfterClick,
        worldContextMenuVisible: ctxMenuVisible,
        editorWorldActionBtnVisible: Boolean(worldBtnVisible)
      }
      fs.writeFileSync(path.join(outDir, 'v5_sim_report.json'), JSON.stringify(report, null, 2), 'utf8')
      isQuitting = true
      app.quit()
    })
  }

  if (smokeDirArg && mainWindow) {
    const outDir = smokeDirArg.slice('--smoke-screenshots='.length)
    fs.mkdirSync(outDir, { recursive: true })
    mainWindow.webContents.once('did-finish-load', async () => {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
      const snap = async (name: string) => {
        if (!mainWindow) return
        const img = await mainWindow.webContents.capturePage()
        fs.writeFileSync(path.join(outDir, `${name}.png`), img.toPNG())
      }
      await wait(3200)
      await snap('v4_01_home_light')
      await mainWindow?.webContents.executeJavaScript(`window.__inknexusSmoke?.('workbench-split')`)
      await wait(900)
      await snap('v4_02_workbench_split')
      await mainWindow?.webContents.executeJavaScript(`window.__inknexusSmoke?.('projects-shelf')`)
      await wait(700)
      await snap('v4_03_projects_shelf')
      await mainWindow?.webContents.executeJavaScript(`window.__inknexusSmoke?.('workspace-queue')`)
      await wait(700)
      await snap('v4_04_workspace_queue')
      await mainWindow?.webContents.executeJavaScript(`window.__inknexusSmoke?.('settings-storage')`)
      await wait(800)
      await snap('v4_05_settings_storage')
      await mainWindow?.webContents.executeJavaScript(`window.__inknexusSmoke?.('settings-updater')`)
      await wait(600)
      await snap('v4_06_settings_updater')
      await mainWindow?.webContents.executeJavaScript(`window.__inknexusSmoke?.('settings-licenses')`)
      await wait(700)
      await snap('v4_07_settings_licenses')
      isQuitting = true
      app.quit()
    })
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      mainWindow = createMainWindow()
    } else {
      mainWindow?.show()
    }
  })
})

app.on('before-quit', () => {
  isQuitting = true
  void runtime?.dispose()
})

app.on('window-all-closed', () => {
  runtime?.projectManager.stopWatching()
  if (process.platform !== 'darwin') app.quit()
})
