import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildWakeGreeting,
  isDuplicateJarvisCommand,
  isMasterStopCommand,
  orchestrateJarvisTurn,
  redactSecretsFromText,
  stripWakePhraseForBackend,
} from './jarvisOrchestrator.ts';

const DISCONNECTED = {
  chromeExtension: 'disconnected' as const,
  windowsAgent: 'disconnected' as const,
  androidAgent: 'disconnected' as const,
};

test('stripWakePhraseForBackend and buildWakeGreeting work for English, Telugu, and Hindi', () => {
  assert.deepEqual(stripWakePhraseForBackend('Hey NEXORA'), { hadWake: true, remainder: '' });
  assert.deepEqual(stripWakePhraseForBackend('Hey NEXORA, open YouTube'), {
    hadWake: true,
    remainder: 'open YouTube',
  });
  assert.deepEqual(stripWakePhraseForBackend('హే నెక్సోరా'), { hadWake: true, remainder: '' });
  assert.equal(buildWakeGreeting('en-IN'), "Yes, I'm listening.");
  assert.ok(buildWakeGreeting('te-IN').includes('వింటున్నాను'));

  const wakeTurn = orchestrateJarvisTurn({ rawCommand: 'Hey NEXORA', connectors: DISCONNECTED });
  assert.equal(wakeTurn.kind, 'wake_greeting');
  assert.equal(wakeTurn.islandState, 'listening');
  assert.equal(wakeTurn.spokenText, "Yes, I'm listening.");
});

test('isMasterStopCommand handles English, Telugu, and Hindi stop commands', () => {
  assert.equal(isMasterStopCommand('Stop everything'), true);
  assert.equal(isMasterStopCommand('stop all'), true);
  assert.equal(isMasterStopCommand('అన్నీ ఆపేయ్'), true);
  assert.equal(isMasterStopCommand('Open YouTube'), false);

  const turn = orchestrateJarvisTurn({ rawCommand: 'Hey NEXORA, stop everything', connectors: DISCONNECTED });
  assert.equal(turn.kind, 'stop_all');
  assert.equal(turn.spokenText, 'Stopping active tasks.');
});

test('multi-turn email follow-up asks what the email should say and drafts on reply', () => {
  const step1 = orchestrateJarvisTurn({
    rawCommand: 'Send an email to my business partner',
    connectors: DISCONNECTED,
  });
  assert.equal(step1.kind, 'ask_followup');
  assert.equal(step1.spokenText, 'Sure. What would you like the email to say?');
  assert.equal(step1.pendingSlot?.kind, 'email_body');

  const step2 = orchestrateJarvisTurn({
    rawCommand: 'Let us meet tomorrow at 11am',
    connectors: DISCONNECTED,
    pendingSlot: step1.pendingSlot,
  });
  assert.equal(step2.kind, 'task_plan');
  assert.equal(step2.openGmail, true);
  assert.equal(step2.steps.some((s) => s.kind === 'gmail_draft'), true);
  assert.equal(step2.steps.some((s) => s.kind === 'gmail_send' && s.requiresConfirmation), true);
  assert.equal(step2.pendingSlot, null);
});

test('compound WhatsApp + Gmail command plans parallel safe waves and confirmation gates', () => {
  const turn = orchestrateJarvisTurn({
    rawCommand: 'Hey NEXORA, open WhatsApp, prepare a message to Rahul, check my Gmail, and tell me my important emails',
    connectors: DISCONNECTED,
  });
  assert.equal(turn.kind, 'task_plan');
  assert.equal(turn.openGmail, true);
  const waPrep = turn.steps.find((s) => s.kind === 'whatsapp_prepare');
  const gmailCheck = turn.steps.find((s) => s.kind === 'gmail_read');
  const gmailSum = turn.steps.find((s) => s.kind === 'gmail_summarize');
  assert.ok(waPrep);
  assert.ok(gmailCheck);
  assert.ok(gmailSum);
  assert.equal(gmailCheck.parallelGroup, 0);
  assert.equal(gmailCheck.capability, 'requires_permission');
});

test('Open YouTube and search for AI technology produces verified search URL', () => {
  const turn = orchestrateJarvisTurn({
    rawCommand: 'Open YouTube and search for AI technology',
    connectors: DISCONNECTED,
  });
  assert.equal(turn.kind, 'task_plan');
  assert.equal(turn.openUrl, 'https://www.youtube.com/results?search_query=AI%20technology');
  assert.equal(turn.steps[0].kind, 'search_website');
  assert.equal(turn.steps[0].capability, 'implemented');
  assert.equal(turn.steps[0].deviceLabel, 'Web');
});

test('read_page, tab switch, close_tab, downloads, and compound Chrome+email commands route honestly with deviceLabel', () => {
  const pageTurn = orchestrateJarvisTurn({
    rawCommand: 'Read this webpage and explain it',
    connectors: DISCONNECTED,
  });
  assert.equal(pageTurn.steps[0].kind, 'read_page');
  assert.equal(pageTurn.steps[0].deviceLabel, 'Chrome');
  assert.equal(pageTurn.steps[0].capability, 'requires_companion');

  const closeTurn = orchestrateJarvisTurn({
    rawCommand: 'Close this tab',
    connectors: { ...DISCONNECTED, chromeExtension: 'connected' },
  });
  assert.equal(closeTurn.steps[0].kind, 'close_tab');
  assert.equal(closeTurn.steps[0].requiresConfirmation, true);

  const winTurn = orchestrateJarvisTurn({
    rawCommand: 'Open my downloads',
    connectors: { ...DISCONNECTED, windowsAgent: 'connected' },
  });
  assert.equal(winTurn.steps[0].kind, 'open_downloads');
  assert.equal(winTurn.steps[0].deviceLabel, 'Windows');
  assert.equal(winTurn.steps[0].capability, 'implemented');

  const compound = orchestrateJarvisTurn({
    rawCommand: "Open Chrome, search for today's AI news, summarize the top results, and prepare an email with the summary",
    connectors: DISCONNECTED,
  });
  assert.equal(compound.steps.some((s) => s.kind === 'open_app' && s.appId === 'chrome'), true);
  assert.equal(compound.steps.some((s) => s.kind === 'search_website'), true);
  assert.equal(compound.steps.some((s) => s.kind === 'gmail_draft'), true);
});

test('redactSecretsFromText and isDuplicateJarvisCommand protect memory and prevent double runs', () => {
  assert.equal(
    redactSecretsFromText('My password is SuperSecret123 and otp: 448811'),
    'My [REDACTED_SECRET] and [REDACTED_SECRET]',
  );
  assert.equal(isDuplicateJarvisCommand('Open YouTube', 'open   youtube', 1000, 2500), true);
  assert.equal(isDuplicateJarvisCommand('Open YouTube', 'open youtube', 1000, 5000), false);
});

test('Telugu and Tanglish open and open+search commands parse into exact verified URLs', () => {
  const teOpen = orchestrateJarvisTurn({
    rawCommand: 'యూట్యూబ్ ఓపెన్ చేయి',
    connectors: DISCONNECTED,
  });
  assert.equal(teOpen.openUrl, 'https://www.youtube.com');
  assert.equal(teOpen.language, 'te-IN');

  const teSearch = orchestrateJarvisTurn({
    rawCommand: 'యూట్యూబ్ ఓపెన్ చేసి తెలుగు సాంగ్స్ సెర్చ్ చేయి',
    connectors: DISCONNECTED,
  });
  assert.equal(
    teSearch.openUrl,
    `https://www.youtube.com/results?search_query=${encodeURIComponent('తెలుగు సాంగ్స్')}`,
  );
  assert.equal(teSearch.steps[0].kind, 'search_website');

  const tanglishSearch = orchestrateJarvisTurn({
    rawCommand: 'youtube open chesi telugu songs search cheyi',
    connectors: DISCONNECTED,
  });
  assert.equal(
    tanglishSearch.openUrl,
    'https://www.youtube.com/results?search_query=telugu%20songs',
  );

  const teGoogle = orchestrateJarvisTurn({
    rawCommand: 'AI గురించి వెతుకు',
    connectors: DISCONNECTED,
  });
  assert.equal(teGoogle.openUrl, 'https://www.google.com/search?q=AI');
});

test('scroll, go back, next reel, type text, and Instagram DM/post actions plan honestly with confirmation gates', () => {
  const scrollTurn = orchestrateJarvisTurn({ rawCommand: 'Scroll down', connectors: DISCONNECTED });
  assert.equal(scrollTurn.steps[0].kind, 'scroll');
  assert.equal(scrollTurn.steps[0].capability, 'requires_companion');

  const scrollConnected = orchestrateJarvisTurn({
    rawCommand: 'Scroll down',
    connectors: { ...DISCONNECTED, chromeExtension: 'connected' },
  });
  assert.equal(scrollConnected.steps[0].capability, 'implemented');
  assert.equal(scrollConnected.steps[0].deviceLabel, 'Chrome');

  const backTurn = orchestrateJarvisTurn({ rawCommand: 'Go back', connectors: DISCONNECTED });
  assert.equal(backTurn.steps[0].kind, 'go_back');

  const reelTurn = orchestrateJarvisTurn({ rawCommand: 'Go to the next reel', connectors: DISCONNECTED });
  assert.equal(reelTurn.steps[0].kind, 'reel_nav');
  assert.equal(reelTurn.steps[0].query, 'next');

  const typeTurn = orchestrateJarvisTurn({ rawCommand: 'Type this message hello team', connectors: DISCONNECTED });
  assert.equal(typeTurn.steps[0].kind, 'type_text');
  assert.equal(typeTurn.steps[0].messageBody, 'hello team');

  const igSend = orchestrateJarvisTurn({
    rawCommand: 'Send an Instagram DM to Alex',
    connectors: { ...DISCONNECTED, androidAgent: 'connected' },
  });
  const igStep = igSend.steps.find((s) => s.kind === 'instagram_action');
  assert.ok(igStep);
  assert.equal(igStep.requiresConfirmation, true);
  assert.equal(igStep.status, 'awaiting_confirmation');
});

test('continuous context routes follow-up search to YouTube, plays 2nd result, adjusts volume, and switches back', () => {
  const t1 = orchestrateJarvisTurn({ rawCommand: 'Open YouTube', connectors: DISCONNECTED });
  assert.equal(t1.sessionContext?.activeApp, 'youtube');
  assert.equal(t1.openUrl, 'https://www.youtube.com');

  const t2 = orchestrateJarvisTurn({
    rawCommand: 'Search for Telugu songs',
    connectors: DISCONNECTED,
    sessionContext: t1.sessionContext,
  });
  assert.ok(t2.openUrl?.startsWith('https://www.youtube.com/results?search_query='));
  assert.ok(t2.openUrl?.toLowerCase().includes('telugu'));
  assert.equal(t2.steps[0].appId, 'youtube');
  assert.equal(t2.steps[0].preferTelugu, true);
  assert.ok(t2.sessionContext?.lastSearchQuery?.toLowerCase().includes('telugu'));

  const t3 = orchestrateJarvisTurn({
    rawCommand: 'Play the second result',
    connectors: { ...DISCONNECTED, chromeExtension: 'connected' },
    sessionContext: t2.sessionContext,
  });
  assert.equal(t3.steps[0].kind, 'media_control');
  assert.equal(t3.steps[0].query, 'play_result');
  assert.equal(t3.steps[0].resultIndex, 1);
  assert.equal(t3.steps[0].capability, 'implemented');

  const tVol = orchestrateJarvisTurn({
    rawCommand: 'Increase volume',
    connectors: { ...DISCONNECTED, windowsAgent: 'connected' },
    sessionContext: t2.sessionContext,
  });
  assert.equal(tVol.steps[0].kind, 'media_control');
  assert.equal(tVol.steps[0].query, 'volume_up');

  const tVolDown = orchestrateJarvisTurn({
    rawCommand: 'Decrease volume',
    connectors: DISCONNECTED,
    sessionContext: t2.sessionContext,
  });
  assert.equal(tVolDown.steps[0].query, 'volume_down');
  assert.equal(tVolDown.steps[0].capability, 'requires_companion');

  const tStop = orchestrateJarvisTurn({
    rawCommand: 'Stop music',
    connectors: DISCONNECTED,
    sessionContext: t2.sessionContext,
  });
  assert.equal(tStop.steps[0].query, 'stop');

  const tChrome = orchestrateJarvisTurn({
    rawCommand: 'Open Chrome',
    connectors: DISCONNECTED,
    sessionContext: t2.sessionContext,
  });
  assert.equal(tChrome.sessionContext?.activeApp, 'chrome');
  assert.equal(tChrome.sessionContext?.previousApp, 'youtube');

  const tBack = orchestrateJarvisTurn({
    rawCommand: 'Switch back',
    connectors: DISCONNECTED,
    sessionContext: tChrome.sessionContext,
  });
  assert.equal(tBack.steps[0].kind, 'switch_app');
  assert.equal(tBack.steps[0].appId, 'youtube');
  assert.equal(tBack.sessionContext?.activeApp, 'youtube');

  const tClose = orchestrateJarvisTurn({
    rawCommand: 'Close Chrome',
    connectors: { ...DISCONNECTED, windowsAgent: 'connected' },
    sessionContext: tBack.sessionContext,
  });
  assert.equal(tClose.steps[0].kind, 'close_app');
  assert.equal(tClose.steps[0].requiresConfirmation, true);
});

test('multi-turn WhatsApp dictation asks for message body and reads back before confirming', () => {
  const s1 = orchestrateJarvisTurn({
    rawCommand: 'Open WhatsApp',
    connectors: DISCONNECTED,
  });
  assert.equal(s1.sessionContext?.activeApp, 'whatsapp');

  const s2 = orchestrateJarvisTurn({
    rawCommand: 'Send a message to my friend Rahul',
    connectors: DISCONNECTED,
    sessionContext: s1.sessionContext,
  });
  assert.equal(s2.kind, 'ask_followup');
  assert.equal(s2.pendingSlot?.kind, 'whatsapp_body');
  assert.equal(s2.pendingSlot?.recipient, 'Rahul');

  const s3 = orchestrateJarvisTurn({
    rawCommand: 'Reach out by 7 PM today',
    connectors: DISCONNECTED,
    pendingSlot: s2.pendingSlot,
    sessionContext: s2.sessionContext,
  });
  assert.equal(s3.kind, 'task_plan');
  assert.ok(s3.spokenText.includes('Reach out by 7 PM today'));
  assert.equal(s3.steps.some((s) => s.kind === 'whatsapp_send' && s.requiresConfirmation), true);
  assert.equal(s3.pendingSlot, null);
});

test('play named song searches YouTube and queues verified play_result step', () => {
  const t = orchestrateJarvisTurn({
    rawCommand: 'Play Naa Songs Telugu',
    connectors: DISCONNECTED,
  });
  assert.equal(t.steps.some((s) => s.kind === 'search_website' && s.appId === 'youtube'), true);
  const playStep = t.steps.find((s) => s.kind === 'media_control' && s.query === 'play_result');
  assert.ok(playStep);
  assert.equal(playStep.resultIndex, 0);
  assert.equal(playStep.capability, 'requires_companion');
});

test('in-app navigation commands route directly to NEXORA AI and NEXORA Sky without confirmation loops', () => {
  const openAi = orchestrateJarvisTurn({ rawCommand: 'Open NEXORA AI', connectors: DISCONNECTED });
  assert.equal(openAi.clientAction, 'open_nexora_ai');
  assert.equal(openAi.steps[0].requiresConfirmation, false);

  const switchAi = orchestrateJarvisTurn({ rawCommand: 'Switch to NEXORA AI', connectors: DISCONNECTED });
  assert.equal(switchAi.clientAction, 'open_nexora_ai');

  const openSky = orchestrateJarvisTurn({ rawCommand: 'Open NEXORA Sky', connectors: DISCONNECTED });
  assert.equal(openSky.clientAction, 'open_nexora_sky');
  assert.equal(openSky.steps[0].requiresConfirmation, false);

  const backSky = orchestrateJarvisTurn({ rawCommand: 'Go back to NEXORA Sky', connectors: DISCONNECTED });
  assert.equal(backSky.clientAction, 'open_nexora_sky');
});

test('fuzzy Chrome alias and Telugu/Tanglish music commands route cleanly', () => {
  const fuzzyChrome = orchestrateJarvisTurn({ rawCommand: 'Open crome', connectors: DISCONNECTED });
  assert.equal(fuzzyChrome.steps.some((s) => s.kind === 'open_app' && s.appId === 'chrome'), true);
  assert.equal(fuzzyChrome.steps[0].requiresConfirmation, false);

  const tanglishSongs = orchestrateJarvisTurn({
    rawCommand: 'Hey Nexora, Telugu songs play chey',
    connectors: DISCONNECTED,
  });
  assert.ok(tanglishSongs.openUrl?.includes('youtube.com/results'));
  assert.ok(tanglishSongs.openUrl?.toLowerCase().includes('telugu'));
  assert.equal(tanglishSongs.steps.some((s) => s.preferTelugu === true), true);

  const teSong = orchestrateJarvisTurn({
    rawCommand: 'తెలుగులో సామజవరగమన పాట ప్లే చేయి',
    connectors: DISCONNECTED,
  });
  assert.ok(teSong.openUrl?.includes('youtube.com/results'));
  assert.equal(teSong.steps.some((s) => s.preferTelugu === true), true);

  const volUp = orchestrateJarvisTurn({
    rawCommand: 'Volume increase chey',
    connectors: { ...DISCONNECTED, windowsAgent: 'connected' },
  });
  assert.equal(volUp.steps[0].kind, 'media_control');
  assert.equal(volUp.steps[0].query, 'volume_up');

  const naaRoja = orchestrateJarvisTurn({
    rawCommand: 'Play Naa Roja Nuvve',
    connectors: DISCONNECTED,
  });
  assert.ok(naaRoja.openUrl?.includes('youtube.com/results'));
  assert.ok(naaRoja.openUrl?.toLowerCase().includes('telugu'));
  assert.equal(naaRoja.steps.some((s) => s.preferTelugu === true), true);
});

