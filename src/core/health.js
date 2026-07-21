/**
 * Core health/discovery/launch logic.
 */
import { getClient, getTargetInfo, evaluate, findChartTarget } from '../connection.js';
import { existsSync } from 'fs';
import { execSync, execFileSync, spawn } from 'child_process';

export async function healthCheck() {
  await getClient();
  const target = await getTargetInfo();

  const state = await evaluate(`
    (function() {
      var result = { url: window.location.href, title: document.title };
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        result.symbol = chart.symbol();
        result.resolution = chart.resolution();
        result.chartType = chart.chartType();
        result.apiAvailable = true;
      } catch(e) {
        result.symbol = 'unknown';
        result.resolution = 'unknown';
        result.chartType = null;
        result.apiAvailable = false;
        result.apiError = e.message;
      }
      return result;
    })()
  `);

  return {
    success: true,
    cdp_connected: true,
    target_id: target.id,
    target_url: target.url,
    target_title: target.title,
    chart_symbol: state?.symbol || 'unknown',
    chart_resolution: state?.resolution || 'unknown',
    chart_type: state?.chartType ?? null,
    api_available: state?.apiAvailable ?? false,
  };
}

export async function discover() {
  const paths = await evaluate(`
    (function() {
      var results = {};
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        var methods = [];
        for (var k in chart) { if (typeof chart[k] === 'function') methods.push(k); }
        results.chartApi = { available: true, path: 'window.TradingViewApi._activeChartWidgetWV.value()', methodCount: methods.length, methods: methods.slice(0, 50) };
      } catch(e) { results.chartApi = { available: false, error: e.message }; }
      try {
        var col = window.TradingViewApi._chartWidgetCollection;
        var colMethods = [];
        for (var k in col) { if (typeof col[k] === 'function') colMethods.push(k); }
        results.chartWidgetCollection = { available: !!col, path: 'window.TradingViewApi._chartWidgetCollection', methodCount: colMethods.length, methods: colMethods.slice(0, 30) };
      } catch(e) { results.chartWidgetCollection = { available: false, error: e.message }; }
      try {
        var ws = window.ChartApiInstance;
        var wsMethods = [];
        for (var k in ws) { if (typeof ws[k] === 'function') wsMethods.push(k); }
        results.chartApiInstance = { available: !!ws, path: 'window.ChartApiInstance', methodCount: wsMethods.length, methods: wsMethods.slice(0, 30) };
      } catch(e) { results.chartApiInstance = { available: false, error: e.message }; }
      try {
        var bwb = window.TradingView && window.TradingView.bottomWidgetBar;
        var bwbMethods = [];
        if (bwb) { for (var k in bwb) { if (typeof bwb[k] === 'function') bwbMethods.push(k); } }
        results.bottomWidgetBar = { available: !!bwb, path: 'window.TradingView.bottomWidgetBar', methodCount: bwbMethods.length, methods: bwbMethods.slice(0, 20) };
      } catch(e) { results.bottomWidgetBar = { available: false, error: e.message }; }
      try {
        var replay = window.TradingViewApi._replayApi;
        results.replayApi = { available: !!replay, path: 'window.TradingViewApi._replayApi' };
      } catch(e) { results.replayApi = { available: false, error: e.message }; }
      try {
        var alerts = window.TradingViewApi._alertService;
        results.alertService = { available: !!alerts, path: 'window.TradingViewApi._alertService' };
      } catch(e) { results.alertService = { available: false, error: e.message }; }
      return results;
    })()
  `);

  const available = Object.values(paths).filter(v => v.available).length;
  const total = Object.keys(paths).length;

  return { success: true, apis_available: available, apis_total: total, apis: paths };
}

export async function uiState() {
  const state = await evaluate(`
    (function() {
      var ui = {};
      var bottom = document.querySelector('[class*="layout__area--bottom"]');
      ui.bottom_panel = { open: !!(bottom && bottom.offsetHeight > 50), height: bottom ? bottom.offsetHeight : 0 };
      var right = document.querySelector('[class*="layout__area--right"]');
      ui.right_panel = { open: !!(right && right.offsetWidth > 50), width: right ? right.offsetWidth : 0 };
      var monacoEl = document.querySelector('.monaco-editor.pine-editor-monaco');
      ui.pine_editor = { open: !!monacoEl, width: monacoEl ? monacoEl.offsetWidth : 0, height: monacoEl ? monacoEl.offsetHeight : 0 };
      var stratPanel = document.querySelector('[data-name="backtesting"]') || document.querySelector('[class*="strategyReport"]');
      ui.strategy_tester = { open: !!(stratPanel && stratPanel.offsetParent) };
      var widgetbar = document.querySelector('[data-name="widgetbar-wrap"]');
      ui.widgetbar = { open: !!(widgetbar && widgetbar.offsetWidth > 50) };
      ui.buttons = {};
      var btns = document.querySelectorAll('button');
      var seen = {};
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.offsetParent === null || b.offsetWidth < 15) continue;
        var text = b.textContent.trim();
        var aria = b.getAttribute('aria-label') || '';
        var dn = b.getAttribute('data-name') || '';
        var label = text || aria || dn;
        if (!label || label.length > 60) continue;
        var key = label.replace(/[^a-zA-Z0-9 ]/g, '').substring(0, 40);
        if (seen[key]) continue;
        seen[key] = true;
        var rect = b.getBoundingClientRect();
        var region = 'other';
        if (rect.y < 50) region = 'top_bar';
        else if (rect.y < 90 && rect.x < 650) region = 'toolbar';
        else if (rect.x < 45) region = 'left_sidebar';
        else if (rect.x > 650 && rect.y < 100) region = 'pine_header';
        else if (rect.y > 750) region = 'bottom_bar';
        if (!ui.buttons[region]) ui.buttons[region] = [];
        ui.buttons[region].push({ label: label.substring(0, 40), disabled: b.disabled, x: Math.round(rect.x), y: Math.round(rect.y) });
      }
      ui.key_buttons = {};
      var keyLabels = {
        'add_to_chart': /add to chart/i, 'save_and_add': /save and add/i,
        'update_on_chart': /update on chart/i, 'save': /^Save(Save)?$/,
        'saved': /^Saved/, 'publish_script': /publish script/i,
        'compile_errors': /error/i, 'unsaved_version': /unsaved version/i,
      };
      for (var i = 0; i < btns.length; i++) {
        var b = btns[i];
        if (b.offsetParent === null) continue;
        var text = b.textContent.trim();
        for (var k in keyLabels) {
          if (keyLabels[k].test(text)) {
            ui.key_buttons[k] = { text: text.substring(0, 40), disabled: b.disabled, visible: b.offsetWidth > 0 };
          }
        }
      }
      try {
        var chart = window.TradingViewApi._activeChartWidgetWV.value();
        ui.chart = { symbol: chart.symbol(), resolution: chart.resolution(), chartType: chart.chartType(), study_count: chart.getAllStudies().length };
      } catch(e) { ui.chart = { error: e.message }; }
      try {
        var replay = window.TradingViewApi._replayApi;
        function unwrap(v) { return (v && typeof v === 'object' && typeof v.value === 'function') ? v.value() : v; }
        ui.replay = { available: unwrap(replay.isReplayAvailable()), started: unwrap(replay.isReplayStarted()) };
      } catch(e) { ui.replay = { error: e.message }; }
      return ui;
    })()
  `);

  return { success: true, ...state };
}

export async function launch({ port, kill_existing } = {}) {
  const cdpPort = port || 9222;
  const killFirst = kill_existing !== false;
  const platform = process.platform;

  const pathMap = {
    darwin: [
      '/Applications/TradingView.app/Contents/MacOS/TradingView',
      `${process.env.HOME}/Applications/TradingView.app/Contents/MacOS/TradingView`,
    ],
    win32: [
      `${process.env.LOCALAPPDATA}\\TradingView\\TradingView.exe`,
      `${process.env.PROGRAMFILES}\\TradingView\\TradingView.exe`,
      `${process.env['PROGRAMFILES(X86)']}\\TradingView\\TradingView.exe`,
    ],
    linux: [
      '/opt/TradingView/tradingview',
      '/opt/TradingView/TradingView',
      `${process.env.HOME}/.local/share/TradingView/TradingView`,
      '/usr/bin/tradingview',
      '/snap/tradingview/current/tradingview',
    ],
  };

  let tvPath = null;
  const candidates = pathMap[platform] || pathMap.linux;
  for (const p of candidates) {
    if (p && existsSync(p)) { tvPath = p; break; }
  }

  if (!tvPath) {
    try {
      const cmd = platform === 'win32' ? 'where TradingView.exe' : 'which tradingview';
      tvPath = execSync(cmd, { timeout: 3000 }).toString().trim().split('\n')[0];
      if (tvPath && !existsSync(tvPath)) tvPath = null;
    } catch { /* ignore */ }
  }

  if (!tvPath && platform === 'darwin') {
    try {
      const found = execSync('mdfind "kMDItemFSName == TradingView.app" | head -1', { timeout: 5000 }).toString().trim();
      if (found) {
        const candidate = `${found}/Contents/MacOS/TradingView`;
        if (existsSync(candidate)) tvPath = candidate;
      }
    } catch { /* ignore */ }
  }

  if (!tvPath && platform === 'win32') {
    // Microsoft Store (MSIX) installs are ACL-locked to the App Model — they cannot be
    // launched with custom argv (e.g. --remote-debugging-port) from an unpackaged process.
    // ShellExecute, scheduled tasks, and Invoke-CommandInDesktopPackage were all tried and
    // either hang or fail with "operation was canceled by the user" (MSIX activation requires
    // interactive consent that no automated caller can satisfy). Copying the package out of
    // WindowsApps and launching the copy directly was also tried — the exe crashes immediately
    // because it depends on running under its package identity. As of 2026 TradingView no
    // longer ships a standalone Windows installer at all (tradingview.com/desktop serves only
    // the .msix), so there is no way to get CDP into the Desktop app on Windows.
    //
    // Fall back to driving the TradingView *web app* in a real browser instead — it's the same
    // Electron/Chromium shell and exposes the identical window.TradingViewApi, and a normal
    // browser accepts --remote-debugging-port just fine.
    try {
      // execFileSync bypasses cmd.exe's shell parsing — nesting this -Command string through
      // execSync (which shells out via cmd.exe on Windows) mangles the inner quotes and makes
      // the lookup silently return nothing.
      const psOut = execFileSync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command', "(Get-AppxPackage -Name '*TradingView*' | Select-Object -First 1).PackageFullName"],
        { timeout: 8000 }
      ).toString().trim();
      if (psOut) {
        return launchBrowserFallback({ cdpPort, killFirst, platform, packageId: psOut });
      }
    } catch { /* Get-AppxPackage lookup failed — fall through to not-found error below */ }
  }

  if (!tvPath) {
    throw new Error(`TradingView not found on ${platform}. Searched: ${candidates.join(', ')}. Launch manually with: /path/to/TradingView --remote-debugging-port=${cdpPort}`);
  }

  if (killFirst) {
    try {
      if (platform === 'win32') execSync('taskkill /F /IM TradingView.exe', { timeout: 5000 });
      else execSync('pkill -f TradingView', { timeout: 5000 });
      await new Promise(r => setTimeout(r, 1500));
    } catch { /* may not be running */ }
  }

  const child = spawn(tvPath, [`--remote-debugging-port=${cdpPort}`], { detached: true, stdio: 'ignore' });
  child.unref();
  const childPid = child.pid;

  const ready = await waitForCdp(cdpPort);
  if (ready) {
    return {
      success: true, platform, binary: tvPath, pid: childPid,
      cdp_port: cdpPort, cdp_url: `http://localhost:${cdpPort}`,
      browser: ready.Browser, user_agent: ready['User-Agent'],
    };
  }

  return {
    success: true, platform, binary: tvPath, pid: childPid, cdp_port: cdpPort, cdp_ready: false,
    warning: 'TradingView launched but CDP not responding yet. It may still be loading. Try tv_health_check in a few seconds.',
  };
}

// Full readiness gate for automated callers (e.g. /brief): unlike healthCheck()/launch(),
// which just report or spawn, this blocks until TradingView is actually usable — launching
// it if needed, then waiting for a real tradingview.com tab to attach to CDP (launch()'s own
// waitForCdp only confirms the browser's debug endpoint responds, not that the tab exists),
// and finally confirming the chart JS has initialized and isn't sitting on a signed-out shell.
// Throws a specific, human-readable error at whichever stage times out rather than returning
// a soft { success: false } that a caller could accidentally treat as "good enough".
export async function ensureReady({ port = 9222, timeoutMs = 90000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let method = 'already_running';

  let target = await findChartTarget();

  if (!target) {
    method = 'launched';
    const launchResult = await launch({ port });

    while (!target && Date.now() < deadline) {
      target = await findChartTarget();
      if (target) break;
      await new Promise(r => setTimeout(r, 1500));
    }

    if (!target) {
      const secs = Math.round(timeoutMs / 1000);
      throw new Error(
        `TradingView launched (${launchResult.method || 'desktop'}, pid ${launchResult.pid}) but no tradingview.com ` +
        `tab attached to CDP within ${secs}s — check the browser window didn't fail to navigate, or that port ${port} isn't blocked.`
      );
    }
  }

  const CHART_CHECK_ATTEMPTS = 5;
  const CHART_CHECK_DELAY_MS = 2000;
  let lastState = null;

  for (let i = 0; i < CHART_CHECK_ATTEMPTS; i++) {
    try {
      const state = await evaluate(`
        (function() {
          var result = { symbol: null, resolution: null, apiAvailable: false, signInVisible: false };
          try {
            var chart = window.TradingViewApi._activeChartWidgetWV.value();
            result.symbol = chart.symbol();
            result.resolution = chart.resolution();
            result.apiAvailable = !!result.symbol;
          } catch(e) { result.apiError = e.message; }
          try {
            var signIn = document.querySelector('[data-name="header-user-menu-sign-in"]')
              || Array.from(document.querySelectorAll('button, [role="button"]')).find(function(b) {
                   return b.offsetParent !== null && /sign in|log in/i.test(b.textContent.trim());
                 });
            result.signInVisible = !!signIn;
          } catch(e) { /* DOM scan best-effort */ }
          return result;
        })()
      `);
      lastState = state;
      if (state && state.apiAvailable && state.symbol && !state.signInVisible) {
        return { ready: true, method, symbol: state.symbol, resolution: state.resolution, port };
      }
    } catch (e) {
      lastState = { error: e.message };
    }
    if (i < CHART_CHECK_ATTEMPTS - 1) await new Promise(r => setTimeout(r, CHART_CHECK_DELAY_MS));
  }

  const reason = lastState?.signInVisible
    ? 'a sign-in prompt is visible — the browser profile is signed out'
    : lastState?.apiAvailable === false
      ? `the TradingView chart API never became available (${lastState.apiError || lastState.error || 'chart may not have finished loading'})`
      : `unexpected state: ${JSON.stringify(lastState)}`;
  throw new Error(`TradingView loaded but isn't ready — ${reason}. Log into the browser window if needed, then retry.`);
}

async function waitForCdp(cdpPort, attempts = 15) {
  for (let i = 0; i < attempts; i++) {
    await new Promise(r => setTimeout(r, 1000));
    try {
      const http = await import('http');
      const body = await new Promise((resolve) => {
        http.get(`http://localhost:${cdpPort}/json/version`, (res) => {
          let data = '';
          res.on('data', (chunk) => data += chunk);
          res.on('end', () => resolve(data));
        }).on('error', () => resolve(null));
      });
      if (body) return JSON.parse(body);
    } catch { /* retry */ }
  }
  return null;
}

async function launchBrowserFallback({ cdpPort, killFirst, platform, packageId }) {
  const browserCandidates = [
    `${process.env.PROGRAMFILES}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env['PROGRAMFILES(X86)']}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.LOCALAPPDATA}\\Google\\Chrome\\Application\\chrome.exe`,
    `${process.env.PROGRAMFILES}\\Microsoft\\Edge\\Application\\msedge.exe`,
    `${process.env['PROGRAMFILES(X86)']}\\Microsoft\\Edge\\Application\\msedge.exe`,
  ];
  const browserPath = browserCandidates.find(p => p && existsSync(p));

  if (!browserPath) {
    throw new Error(
      `TradingView is installed from the Microsoft Store (${packageId}), which cannot be launched with ` +
      `--remote-debugging-port programmatically — Windows requires interactive consent to activate packaged ` +
      `apps, and TradingView no longer ships a standalone Windows installer. No Chrome or Edge install was ` +
      `found either to fall back to the web app. Install Chrome or Edge, or launch a browser manually with ` +
      `--remote-debugging-port=${cdpPort} pointed at https://www.tradingview.com/chart/.`
    );
  }

  const profileDir = `${process.env.LOCALAPPDATA}\\tradingview-mcp\\browser-profile`;

  if (killFirst) {
    try {
      execFileSync(
        'powershell',
        ['-NoProfile', '-NonInteractive', '-Command',
          `Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*${profileDir.replace(/\\/g, '\\\\')}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
        { timeout: 8000 }
      );
      await new Promise(r => setTimeout(r, 1000));
    } catch { /* none running */ }
  }

  const child = spawn(browserPath, [
    `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profileDir}`,
    '--no-first-run',
    '--no-default-browser-check',
    'https://www.tradingview.com/chart/',
  ], { detached: true, stdio: 'ignore' });
  child.unref();
  const childPid = child.pid;

  const ready = await waitForCdp(cdpPort);
  const base = {
    success: true, platform, method: 'browser_fallback', binary: browserPath, pid: childPid,
    cdp_port: cdpPort, cdp_url: `http://localhost:${cdpPort}`,
    note: `TradingView Desktop (${packageId}) is Microsoft Store-only and can't accept --remote-debugging-port, ` +
      `so this launched the TradingView web app in a browser instead — it exposes the same window.TradingViewApi. ` +
      `If this is the first launch, log into TradingView in that browser window to get your real charts, ` +
      `watchlists, and layouts; the profile at ${profileDir} persists your session for next time.`,
  };

  if (ready) {
    return { ...base, browser: ready.Browser, user_agent: ready['User-Agent'] };
  }
  return {
    ...base, cdp_ready: false,
    warning: 'Browser launched but CDP not responding yet. It may still be loading. Try tv_health_check in a few seconds.',
  };
}
