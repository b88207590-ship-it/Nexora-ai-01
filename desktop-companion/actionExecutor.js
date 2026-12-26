const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { shell, screen } = require('electron');

// Optional native mouse/keyboard engine (installed via optionalDependencies)
let nut = null;
try {
  nut = require('@nut-tree-fork/nut-js');
} catch {
  nut = null;
}

// Strict allowlist of desktop apps — zero arbitrary AI-generated shell execution.
const WINDOWS_APP_PATHS = {
  chrome: ['chrome.exe', 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'],
  edge: ['msedge.exe', 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'],
  firefox: ['firefox.exe', 'C:\\Program Files\\Mozilla Firefox\\firefox.exe'],
  vscode: ['code.cmd', path.join(os.homedir(), 'AppData', 'Local', 'Programs', 'Microsoft VS Code', 'Code.exe')],
  explorer: ['explorer.exe'],
  notepad: ['notepad.exe'],
  calculator: ['calc.exe'],
  settings: ['ms-settings:'],
  paint: ['mspaint.exe'],
};

// Fixed process-name allowlist ONLY for foreground focus on Windows.
const WINDOWS_PROCESS_NAMES = {
  chrome: 'chrome',
  edge: 'msedge',
  firefox: 'firefox',
  vscode: 'Code',
  notepad: 'notepad',
  calculator: 'CalculatorApp',
  paint: 'mspaint',
  explorer: 'explorer',
};

function getDisplayMetrics() {
  try {
    const primary = screen.getPrimaryDisplay();
    return {
      width: primary.size.width,
      height: primary.size.height,
      scaleFactor: primary.scaleFactor || 1,
      monitorIndex: 0,
    };
  } catch {
    return { width: 1920, height: 1080, scaleFactor: 1, monitorIndex: 0 };
  }
}

function focusRunningWindowsApp(appId) {
  if (process.platform !== 'win32') return Promise.resolve(false);
  const procName = WINDOWS_PROCESS_NAMES[appId];
  if (!procName) return Promise.resolve(false);
  // Safe static PowerShell snippet using ONLY a hardcoded allowlisted process name.
  const script = `$p = Get-Process -Name '${procName}' -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne 0 } | Select-Object -First 1; if ($p) { (New-Object -ComObject WScript.Shell).AppActivate($p.Id) | Out-Null; Write-Output 'FOCUSED' }`;
  return new Promise((resolve) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      { timeout: 3500, windowsHide: true },
      (err, stdout) => {
        if (err) return resolve(false);
        resolve(String(stdout || '').includes('FOCUSED'));
      },
    );
  });
}

function resolveSafeUserPath(relativeOrAbs) {
  const home = path.resolve(os.homedir());
  const raw = String(relativeOrAbs || '').trim();
  if (!raw || raw.includes('\0') || raw.includes('..')) {
    throw new Error('Blocked unsafe file path.');
  }
  const normalized = path.isAbsolute(raw) ? path.resolve(raw) : path.resolve(home, raw);
  if (!normalized.startsWith(home + path.sep) && normalized !== home) {
    throw new Error('File operations are restricted to your user home folders (Desktop, Documents, Downloads).');
  }
  return normalized;
}

async function launchAllowlistedApp(appId) {
  const id = String(appId || '').toLowerCase();
  const candidates = WINDOWS_APP_PATHS[id];
  if (!candidates) {
    throw new Error(`App "${appId}" is not in the approved allowlist.`);
  }
  if (candidates[0] === 'ms-settings:') {
    await shell.openExternal('ms-settings:');
    return { message: 'Opened Windows Settings', activeApp: 'Settings' };
  }
  // If already running on Windows, bring its window straight to the foreground.
  const focused = await focusRunningWindowsApp(id);
  if (focused) {
    return { message: `Brought ${id} window to foreground`, activeApp: id };
  }
  for (const exe of candidates) {
    if (path.isAbsolute(exe) && !fs.existsSync(exe)) continue;
    const child = spawn(exe, [], { detached: true, stdio: 'ignore', shell: false });
    child.unref();
    return { message: `Launched ${id}`, activeApp: id };
  }
  throw new Error(`Could not locate ${id} on this computer.`);
}

async function searchFilesSafe(queryPath) {
  const home = os.homedir();
  const q = String(queryPath || '').toLowerCase().trim();
  const dirs = [
    path.join(home, 'Desktop'),
    path.join(home, 'Documents'),
    path.join(home, 'Downloads'),
  ];
  const matches = [];
  for (const dir of dirs) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      if (!q || entry.toLowerCase().includes(q)) {
        matches.push(path.join(dir, entry));
      }
      if (matches.length >= 20) break;
    }
  }
  return {
    message: matches.length > 0 ? `Found ${matches.length} matching file(s).` : 'No matching files found.',
  };
}

async function executeValidatedStep(step, onCursor) {
  const metrics = getDisplayMetrics();

  switch (step.type) {
    case 'open_app':
      return await launchAllowlistedApp(step.app);

    case 'navigate_url': {
      const parsed = new URL(step.url || '');
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        throw new Error('Only http:// and https:// URLs are permitted.');
      }
      await shell.openExternal(parsed.toString());
      return {
        message: `Opened ${parsed.hostname}`,
        activeApp: 'Browser',
        activeUrl: parsed.toString(),
      };
    }

    case 'search_files':
      return await searchFilesSafe(step.path || step.text || '');

    case 'create_folder': {
      const target = resolveSafeUserPath(step.path);
      fs.mkdirSync(target, { recursive: true });
      const exists = fs.existsSync(target);
      if (!exists) throw new Error('Folder creation verification failed.');
      return { message: `Created folder ${path.basename(target)}` };
    }

    case 'rename_file':
    case 'move_file': {
      const src = resolveSafeUserPath(step.path);
      const dest = resolveSafeUserPath(step.targetPath);
      fs.renameSync(src, dest);
      return { message: `Moved to ${path.basename(dest)}` };
    }

    case 'copy_file': {
      const src = resolveSafeUserPath(step.path);
      const dest = resolveSafeUserPath(step.targetPath);
      fs.copyFileSync(src, dest);
      return { message: `Copied to ${path.basename(dest)}` };
    }

    case 'open_document': {
      const target = resolveSafeUserPath(step.path);
      const err = await shell.openPath(target);
      if (err) throw new Error(err);
      return { message: `Opened ${path.basename(target)}` };
    }

    case 'move_mouse':
    case 'click':
    case 'double_click':
    case 'right_click': {
      if (!nut) {
        throw new Error('Install optional dependency @nut-tree-fork/nut-js for native mouse control.');
      }
      const screenW = await nut.screen.width();
      const screenH = await nut.screen.height();
      const normX = typeof step.x === 'number' ? Math.max(0, Math.min(1, step.x)) : 0.5;
      const normY = typeof step.y === 'number' ? Math.max(0, Math.min(1, step.y)) : 0.5;
      const targetPoint = new nut.Point(Math.round(normX * screenW), Math.round(normY * screenH));
      const eventKind =
        step.type === 'move_mouse'
          ? 'move'
          : step.type === 'double_click'
            ? 'double_click'
            : step.type === 'right_click'
              ? 'right_click'
              : 'click';
      onCursor?.({
        x: normX,
        y: normY,
        active: true,
        event: eventKind,
        label: step.label || step.type.replace('_', ' '),
        monitorIndex: metrics.monitorIndex,
        scaleFactor: metrics.scaleFactor,
      });
      await nut.mouse.setPosition(targetPoint);
      if (step.type === 'click') await nut.mouse.leftClick();
      if (step.type === 'double_click') await nut.mouse.doubleClick(nut.Button.LEFT);
      if (step.type === 'right_click') await nut.mouse.rightClick();
      return { message: `Performed ${step.type.replace('_', ' ')} at (${Math.round(normX * 100)}%, ${Math.round(normY * 100)}%)` };
    }

    case 'scroll': {
      if (!nut) throw new Error('Install @nut-tree-fork/nut-js for scroll control.');
      const dy = typeof step.deltaY === 'number' ? step.deltaY : 400;
      const pos = await nut.mouse.getPosition();
      const screenW = await nut.screen.width();
      const screenH = await nut.screen.height();
      onCursor?.({
        x: Math.max(0, Math.min(1, pos.x / Math.max(1, screenW))),
        y: Math.max(0, Math.min(1, pos.y / Math.max(1, screenH))),
        active: true,
        event: 'scroll',
        label: dy >= 0 ? 'Scrolling down' : 'Scrolling up',
        monitorIndex: metrics.monitorIndex,
        scaleFactor: metrics.scaleFactor,
      });
      if (dy >= 0) await nut.mouse.scrollDown(Math.min(1000, Math.abs(dy)));
      else await nut.mouse.scrollUp(Math.min(1000, Math.abs(dy)));
      return { message: dy >= 0 ? 'Scrolled down.' : 'Scrolled up.' };
    }

    case 'type_text': {
      if (!nut) throw new Error('Install @nut-tree-fork/nut-js for keyboard input.');
      const pos = await nut.mouse.getPosition();
      const screenW = await nut.screen.width();
      const screenH = await nut.screen.height();
      onCursor?.({
        x: Math.max(0, Math.min(1, pos.x / Math.max(1, screenW))),
        y: Math.max(0, Math.min(1, pos.y / Math.max(1, screenH))),
        active: true,
        event: 'type',
        label: 'Typing text',
        monitorIndex: metrics.monitorIndex,
        scaleFactor: metrics.scaleFactor,
      });
      await nut.keyboard.type(String(step.text || '').slice(0, 500));
      return { message: 'Typed text.' };
    }

    default:
      throw new Error(`Action "${step.type}" is not supported on this companion build yet.`);
  }
}

module.exports = { executeValidatedStep, getDisplayMetrics };
