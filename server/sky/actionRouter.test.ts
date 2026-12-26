import test from 'node:test';
import assert from 'node:assert/strict';
import {
  checkConnectorAvailability,
  resolveConnectorForActionType,
  routeNaturalSkyCommand,
} from './actionRouter.ts';
import { sanitizeSkySettingsPatch, defaultSkySettings, validateActionStep } from './skySecurity.ts';

const ALL_CONNECTED = {
  chromeExtension: 'connected' as const,
  windowsAgent: 'connected' as const,
  androidAgent: 'connected' as const,
  aiBackend: 'connected' as const,
};

const ALL_DISCONNECTED = {
  chromeExtension: 'disconnected' as const,
  windowsAgent: 'disconnected' as const,
  androidAgent: 'disconnected' as const,
  aiBackend: 'connected' as const,
};

test('routeNaturalSkyCommand handles Telugu and English acceptance test commands accurately', () => {
  // TEST 3: "Chrome ఓపెన్ చేయి" -> Windows Companion open_app chrome
  const chromeTe = routeNaturalSkyCommand('Chrome ఓపెన్ చేయి', ALL_CONNECTED);
  assert.equal(chromeTe?.target, 'desktop_companion');
  assert.equal(chromeTe?.steps[0].type, 'open_app');
  assert.equal(chromeTe?.steps[0].app, 'chrome');
  assert.equal(chromeTe?.detectedLanguage, 'te-IN');

  // TEST 4: "YouTube ఓపెన్ చేయి" -> Chrome Extension navigate_url youtube
  const ytTe = routeNaturalSkyCommand('YouTube ఓపెన్ చేయి', ALL_CONNECTED);
  assert.equal(ytTe?.target, 'chrome_extension');
  assert.equal(ytTe?.steps[0].type, 'navigate_url');
  assert.equal(ytTe?.steps[0].url, 'https://www.youtube.com');

  // TEST 5: "కొత్త ట్యాబ్ ఓపెన్ చేసి Google AI Studioకి వెళ్ళు" -> Chrome Extension new_tab aistudio.google.com
  const newTabTe = routeNaturalSkyCommand('కొత్త ట్యాబ్ ఓపెన్ చేసి Google AI Studioకి వెళ్ళు', ALL_CONNECTED);
  assert.equal(newTabTe?.target, 'chrome_extension');
  assert.equal(newTabTe?.steps[0].type, 'new_tab');
  assert.equal(newTabTe?.steps[0].url, 'https://aistudio.google.com');

  // TEST 6: "Scroll down"
  const scroll = routeNaturalSkyCommand('Scroll down', ALL_CONNECTED);
  assert.equal(scroll?.steps[0].type, 'scroll');
  assert.equal((scroll?.steps[0].deltaY || 0) > 0, true);

  // TEST 7: "Open Notepad" -> Windows Companion open_app notepad
  const notepad = routeNaturalSkyCommand('Open Notepad', ALL_CONNECTED);
  assert.equal(notepad?.target, 'desktop_companion');
  assert.equal(notepad?.steps[0].type, 'open_app');
  assert.equal(notepad?.steps[0].app, 'notepad');

  // Android explicit target
  const androidApp = routeNaturalSkyCommand('Open Instagram on Android', ALL_CONNECTED);
  assert.equal(androidApp?.target, 'android_companion');
  assert.equal(androidApp?.steps[0].app, 'instagram');
});

test('router honestly reports disconnected connectors and never fakes completion', () => {
  const plan = routeNaturalSkyCommand('Open Notepad', ALL_DISCONNECTED);
  assert.equal(Boolean(plan?.missingConnectorMessage?.includes('Windows Desktop Companion is disconnected')), true);

  const tabPlan = routeNaturalSkyCommand('Create a new tab and open Google AI Studio', ALL_DISCONNECTED);
  assert.equal(Boolean(tabPlan?.missingConnectorMessage?.includes('Chrome Extension')), true);

  assert.equal(checkConnectorAvailability('android_companion', ALL_DISCONNECTED).available, false);
});

test('action routing and settings enforce cursorMode, close_tab confirmation, and allowlist', () => {
  assert.equal(resolveConnectorForActionType('new_tab'), 'chrome_extension');
  assert.equal(resolveConnectorForActionType('create_folder'), 'desktop_companion');
  assert.equal(resolveConnectorForActionType('open_app', { preferAndroid: true }), 'android_companion');
  assert.equal(resolveConnectorForActionType('explain_screen'), 'backend_ai');

  const closeTab = validateActionStep({
    id: 's1',
    type: 'close_tab',
    label: 'Close tab',
    sensitive: false,
    status: 'pending',
  });
  assert.equal(closeTab.ok, true);
  assert.equal(closeTab.normalized.sensitive, true);

  const settings = sanitizeSkySettingsPatch(defaultSkySettings(), {
    cursorMode: 'ai',
    liveMouseCursor: true,
    chromeConnectorEnabled: false,
    retainScreenFrames: true,
  });
  assert.equal(settings.cursorMode, 'ai');
  assert.equal(settings.chromeConnectorEnabled, false);
  assert.equal(settings.retainScreenFrames, false);
});
