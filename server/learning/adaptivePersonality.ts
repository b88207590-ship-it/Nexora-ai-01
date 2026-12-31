import type { AdaptiveToneMode, TonePreferenceRecord } from './learningTypes.ts';

export interface AdaptiveToneDetection {
  mode: Exclude<AdaptiveToneMode, 'auto'>;
  possibleToneLabel: string;
  confidence: 'low' | 'medium';
  overriddenByUser: boolean;
}

const MODE_LABELS: Record<Exclude<AdaptiveToneMode, 'auto'>, string> = {
  happy: 'Happy Mode',
  friendly: 'Friendly Mode',
  professional: 'Professional Mode',
  serious: 'Serious Mode',
  supportive: 'Supportive Mode',
  calm: 'Calm Mode',
  excited: 'Excited Mode',
  educational: 'Educational Mode',
  technical: 'Technical Mode',
};

export function detectAdaptiveTone(
  text: string,
  overrideMode: AdaptiveToneMode = 'auto',
): AdaptiveToneDetection {
  if (overrideMode !== 'auto') {
    return {
      mode: overrideMode,
      possibleToneLabel: MODE_LABELS[overrideMode],
      confidence: 'medium',
      overriddenByUser: true,
    };
  }

  const lower = (text || '').toLowerCase();

  if (/\b(urgent|critical|emergency|production down|security breach|legal|contract|serious|severe)\b/.test(lower)) {
    return { mode: 'serious', possibleToneLabel: MODE_LABELS.serious, confidence: 'medium', overriddenByUser: false };
  }
  if (/\b(sad|stressed|anxious|tired|overwhelmed|worried|lonely|depressed|upset|frustrated|hurting)\b|టెన్షన్|బాధ|అలసిపోయా/.test(lower)) {
    return { mode: 'supportive', possibleToneLabel: MODE_LABELS.supportive, confidence: 'low', overriddenByUser: false };
  }
  if (/\b(relax|breathe|slow down|calm|peaceful|confused|overthinking)\b|శాంతంగా/.test(lower)) {
    return { mode: 'calm', possibleToneLabel: MODE_LABELS.calm, confidence: 'low', overriddenByUser: false };
  }
  if (/\b(amazing|awesome|yay|woohoo|can't wait|so excited|incredible|let's go|super excited)\b|సూపర్|చాలా బాగుంది/.test(lower)) {
    return { mode: 'excited', possibleToneLabel: MODE_LABELS.excited, confidence: 'low', overriddenByUser: false };
  }
  if (/\b(happy|glad|great day|thank you|thanks|grateful|smile|celebrate|promoted|won)\b|సంతోషం|ధన్యవాదాలు/.test(lower)) {
    return { mode: 'happy', possibleToneLabel: MODE_LABELS.happy, confidence: 'low', overriddenByUser: false };
  }
  if (/\b(explain|teach|learn|how does|what is|tutorial|lesson|example|step by step|beginner|understand)\b|అర్థం|నేర్చుకో/.test(lower)) {
    return { mode: 'educational', possibleToneLabel: MODE_LABELS.educational, confidence: 'medium', overriddenByUser: false };
  }
  if (/\b(code|bug|error|api|sql|typescript|python|react|server|docker|algorithm|architecture|endpoint|regex|robotics|compiler|debug)\b/.test(lower)) {
    return { mode: 'technical', possibleToneLabel: MODE_LABELS.technical, confidence: 'medium', overriddenByUser: false };
  }
  if (/\b(report|proposal|executive|email|resume|linkedin|meeting|agenda|formal|stakeholder|business plan)\b/.test(lower)) {
    return { mode: 'professional', possibleToneLabel: MODE_LABELS.professional, confidence: 'medium', overriddenByUser: false };
  }
  return { mode: 'friendly', possibleToneLabel: MODE_LABELS.friendly, confidence: 'low', overriddenByUser: false };
}

const MODE_INSTRUCTIONS: Record<Exclude<AdaptiveToneMode, 'auto'>, string> = {
  happy: 'Keep a warm, upbeat, and appreciative tone without exaggerating.',
  friendly: 'Be approachable, conversational, clear, and helpful.',
  professional: 'Use structured, crisp, respectful, business-ready phrasing.',
  serious: 'Be direct, careful, grounded, and focused on facts and practical next steps.',
  supportive: 'Respond with gentle empathy and steadiness. Never claim to know the user’s feelings with certainty, never manipulate, and never imitate personal emotional distress.',
  calm: 'Use a steady, unhurried, reassuring pace with clear, simple steps.',
  excited: 'Match constructive enthusiasm cleanly while remaining accurate and grounded.',
  educational: 'Explain concepts clearly from first principles with concrete examples and logical progression.',
  technical: 'Provide precise, accurate technical reasoning, trade-offs, and clean code or architecture steps.',
};

export function buildAdaptiveTonePromptBlock(
  detection: AdaptiveToneDetection,
  preference?: TonePreferenceRecord | null,
): string {
  const lines = [
    `ADAPTIVE COMMUNICATION MODE (${detection.possibleToneLabel}${detection.overriddenByUser ? ', user selected' : ', inferred cautiously from wording'}):`,
    MODE_INSTRUCTIONS[detection.mode],
    'Treat inferred tone only as a soft conversational cue—never assume the user’s emotional state is certain, never manipulate emotions, and never imitate emotional distress.',
  ];
  if (preference?.allowPreferenceLearning && preference.learnedNotes.length > 0) {
    lines.push(
      `Consented communication preferences: ${preference.learnedNotes.slice(0, 5).join(' | ')}`,
    );
  }
  return lines.join('\n');
}
