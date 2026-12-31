import type { IncomingAttachment, ProviderId, UnifiedChatMessage } from '../ai/types.ts';

export const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
]);

export const MAX_IMAGE_BASE64_LENGTH = 7_000_000;
export const DEFAULT_MAX_IMAGE_TURNS = 2;

export type UploadedImageIntent =
  | 'screenshot_debug'
  | 'product_photo'
  | 'document_chart'
  | 'ui_design'
  | 'general_image'
  | 'followup_image'
  | 'none';

export type VisualExplanationKind = 'none' | 'diagram' | 'comparison' | 'steps';

export interface VisualExplanationDecision {
  recommendVisual: boolean;
  kind: VisualExplanationKind;
  reason: string;
}

/**
 * Normalizes a MIME type (e.g. image/jpg -> image/jpeg) and strips any data URL prefix
 * from base64 image payloads without ever logging raw image bytes.
 */
export function normalizeImageAttachment(raw: IncomingAttachment): IncomingAttachment | null {
  if (!raw || typeof raw.mimeType !== 'string' || typeof raw.data !== 'string') {
    return null;
  }
  let mimeType = raw.mimeType.trim().toLowerCase();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';

  let data = raw.data.trim();
  const dataUrlMatch = data.match(/^data:([^;]+);base64,([\s\S]+)$/i);
  if (dataUrlMatch) {
    const inferredMime = dataUrlMatch[1].trim().toLowerCase();
    if (!mimeType || mimeType === 'application/octet-stream') {
      mimeType = inferredMime === 'image/jpg' ? 'image/jpeg' : inferredMime;
    }
    data = dataUrlMatch[2].replace(/\s+/g, '');
  } else if (ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
    data = data.replace(/\s+/g, '');
  }

  if (!data || data.length > MAX_IMAGE_BASE64_LENGTH) {
    return null;
  }

  return {
    name: typeof raw.name === 'string' && raw.name.trim() ? raw.name.trim().slice(0, 140) : 'attachment',
    mimeType,
    data,
  };
}

export function isImageMimeType(mimeType: string | undefined | null): boolean {
  if (!mimeType) return false;
  const normalized = mimeType.trim().toLowerCase();
  return ALLOWED_IMAGE_MIME_TYPES.has(normalized === 'image/jpg' ? 'image/jpeg' : normalized);
}

/**
 * Returns true if any message in the request contains a valid non-empty image attachment.
 */
export function hasImageAttachments(messages: UnifiedChatMessage[]): boolean {
  return messages.some(
    (msg) =>
      msg.role === 'user' &&
      Array.isArray(msg.attachments) &&
      msg.attachments.some((att) => isImageMimeType(att.mimeType) && Boolean(att.data?.trim())),
  );
}

export function hasImageInLastUserTurn(messages: UnifiedChatMessage[]): boolean {
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user') {
      return Boolean(
        messages[i].attachments?.some(
          (att) => isImageMimeType(att.mimeType) && Boolean(att.data?.trim()),
        ),
      );
    }
  }
  return false;
}

export function hasImageInPriorTurns(messages: UnifiedChatMessage[]): boolean {
  let skippedLastUser = false;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role !== 'user') continue;
    if (!skippedLastUser) {
      skippedLastUser = true;
      continue;
    }
    if (
      messages[i].attachments?.some(
        (att) => isImageMimeType(att.mimeType) && Boolean(att.data?.trim()),
      )
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Retains full image bytes for the most recent `maxImageTurns` image-bearing user messages
 * so follow-up questions continue to inspect the actual uploaded image while bounding memory.
 * Older image payloads are replaced with a transparent text marker.
 */
export function pruneMessagesForVisionContext(
  messages: UnifiedChatMessage[],
  maxImageTurns = DEFAULT_MAX_IMAGE_TURNS,
): UnifiedChatMessage[] {
  const safeLimit = Math.max(1, maxImageTurns);
  let keptImageTurns = 0;

  const reversed = [...messages].reverse().map((msg) => {
    if (msg.role !== 'user' || !Array.isArray(msg.attachments) || msg.attachments.length === 0) {
      return msg;
    }
    const normalizedAtts = msg.attachments
      .slice(0, 4)
      .map((a) => normalizeImageAttachment(a))
      .filter((a): a is IncomingAttachment => a !== null);

    const containsImage = normalizedAtts.some((a) => isImageMimeType(a.mimeType));
    if (!containsImage) {
      return { ...msg, attachments: normalizedAtts.length > 0 ? normalizedAtts : undefined };
    }

    if (keptImageTurns < safeLimit) {
      keptImageTurns += 1;
      return { ...msg, attachments: normalizedAtts };
    }

    // Older image turn beyond retention limit: keep non-image attachments and note honestly
    const nonImageAtts = normalizedAtts.filter((a) => !isImageMimeType(a.mimeType));
    const droppedCount = normalizedAtts.length - nonImageAtts.length;
    const note =
      droppedCount === 1
        ? '[An earlier uploaded image is outside the active visual context window. Ask the user to re-attach it if detailed inspection is needed.]'
        : `[${droppedCount} earlier uploaded images are outside the active visual context window. Ask the user to re-attach them if detailed inspection is needed.]`;

    return {
      ...msg,
      content: msg.content.trim() ? `${msg.content}\n\n${note}` : note,
      attachments: nonImageAtts.length > 0 ? nonImageAtts : undefined,
    };
  });

  return reversed.reverse();
}

/**
 * Classifies what kind of image-understanding task the user is asking for.
 */
export function classifyUploadedImageIntent(
  userText: string,
  hasCurrentImage: boolean,
  hasPriorImage: boolean,
): UploadedImageIntent {
  if (!hasCurrentImage && !hasPriorImage) return 'none';
  const text = (userText || '').trim().toLowerCase();

  if (
    /\b(error|bug|crash|exception|screenshot|setting|settings|toggle|button|menu|app screen|dialog|popup|stack trace|warning)\b/.test(
      text,
    )
  ) {
    return 'screenshot_debug';
  }
  if (
    /\b(ui|ux|design|layout|wireframe|mockup|spacing|typography|contrast|website|landing page|interface|redesign)\b/.test(
      text,
    )
  ) {
    return 'ui_design';
  }
  if (
    /\b(chart|graph|table|document|invoice|receipt|bill|contract|pdf|form|diagram|flowchart|slide|note|handwriting|read|extract|ocr|text in)\b/.test(
      text,
    )
  ) {
    return 'document_chart';
  }
  if (
    /\b(product|brand|bottle|phone|laptop|shoe|watch|camera|price|spec|specs|ingredient|ingredients|label|model|item|gadget)\b/.test(
      text,
    )
  ) {
    return 'product_photo';
  }
  if (!hasCurrentImage && hasPriorImage) {
    return 'followup_image';
  }
  return 'general_image';
}

const SIMPLE_CHAT_PATTERN =
  /^(?:hi|hello|hey|yo|sup|good\s+(?:morning|afternoon|evening|night)|thanks|thank\s+you|ok|okay|cool|great|bye|goodbye|yes|no|sure|nice|నమస్కారం|హాయ్|హలో|ధన్యవాదాలు|సరే)[!.?\s]*$/i;

const SIMPLE_CALC_PATTERN = /^[\d\s+\-*/().,%x×÷=^]+(?:\?)?$/i;

const SIMPLE_DEFINITION_PATTERN =
  /^(?:what\s+is|define|meaning\s+of|who\s+is|when\s+was|capital\s+of)\s+[^?]{1,42}\??$/i;

/**
 * GOLDEN RULE:
 * Do NOT add images/diagrams/cards to greetings, simple definitions, calculations, or ordinary chat.
 * Recommend structured visuals ONLY when they genuinely improve clarity.
 */
export function shouldIncludeVisualExplanation(
  userText: string,
  hasUploadedImage: boolean,
): VisualExplanationDecision {
  const trimmed = (userText || '').trim();
  if (!trimmed) {
    if (hasUploadedImage) {
      return {
        recommendVisual: false,
        kind: 'none',
        reason: 'Uploaded image without text prompt gets clear direct visual analysis.',
      };
    }
    return { recommendVisual: false, kind: 'none', reason: 'Empty query.' };
  }

  // Always keep simple greetings, calculations, and short definitions as clean text
  if (
    SIMPLE_CHAT_PATTERN.test(trimmed) ||
    SIMPLE_CALC_PATTERN.test(trimmed) ||
    (SIMPLE_DEFINITION_PATTERN.test(trimmed) && !/\b(architecture|lifecycle|process|pipeline|vs|compare|workflow|difference)\b/i.test(trimmed))
  ) {
    return {
      recommendVisual: false,
      kind: 'none',
      reason: 'Simple conversational message, calculation, or brief definition stays text-only.',
    };
  }

  const lower = trimmed.toLowerCase();

  // Comparison tables / side-by-side diffs
  if (
    /\b(vs\.?|versus|compare|comparison|difference\s+between|pros\s+and\s+cons|better\s+than|side[\s-]by[\s-]side|trade[\s-]?offs)\b/.test(
      lower,
    )
  ) {
    return {
      recommendVisual: true,
      kind: 'comparison',
      reason: 'Comparison requests are clearest with a labeled table or comparison card.',
    };
  }

  // Diagrams / flowcharts / architectures / how-it-works systems
  if (
    /\b(diagram|flowchart|flow\s+chart|architecture|pipeline|lifecycle|workflow|how\s+.{2,40}\s+works?|system\s+design|data\s+flow|sequence|visualize|visual\s+explanation|draw\s+a\s+flow|map\s+out|cycle|డయాగ్రామ్|ఫ్లోచార్ట్)\b/.test(
      lower,
    )
  ) {
    return {
      recommendVisual: true,
      kind: 'diagram',
      reason: 'Process, architecture, or flow explanation benefits from a structured diagram.',
    };
  }

  // Step-by-step tutorials, setup guides, troubleshooting
  if (
    /\b(step[\s-]by[\s-]step|how\s+to|tutorial|guide\s+me|walk\s+me\s+through|fix\s+this|troubleshoot|set\s*up|install|configure|recipe|instructions|how\s+do\s+i|స్టెప్\s+బై\s+స్టెప్|ఎలా\s+చేయాలి)\b/.test(
      lower,
    ) ||
    (hasUploadedImage && /\b(fix|solve|why|help|explain|change|update|enable|disable|what\s+should)\b/.test(lower))
  ) {
    return {
      recommendVisual: true,
      kind: 'steps',
      reason: 'Procedural or troubleshooting requests benefit from expandable numbered steps.',
    };
  }

  return {
    recommendVisual: false,
    kind: 'none',
    reason: 'Ordinary question is best answered with crisp, readable text.',
  };
}

/**
 * Checks whether the active model for a provider supports vision.
 * Explicitly rejects models marked `supportsVision: false`.
 */
export function isModelVisionCapable(
  _providerId: ProviderId,
  _modelId: string,
  metaSupportsVision: boolean | undefined,
): boolean {
  if (metaSupportsVision === false) return false;
  return true;
}

/**
 * Builds crisp, context-aware system guidance for multimodal image analysis and
 * selective structured visual explanations. Returns an empty string for ordinary text chat.
 */
export function buildMultimodalGuidanceBlock(
  messages: UnifiedChatMessage[],
  userText: string,
): string {
  const hasCurrentImage = hasImageInLastUserTurn(messages);
  const hasPriorImage = hasImageInPriorTurns(messages);
  const hasAnyImage = hasCurrentImage || hasPriorImage;
  const intent = classifyUploadedImageIntent(userText, hasCurrentImage, hasPriorImage);
  const visualDecision = shouldIncludeVisualExplanation(userText, hasAnyImage);

  const sections: string[] = [];

  if (hasAnyImage) {
    sections.push(
      [
        'MULTIMODAL IMAGE ANALYSIS RULES (STRICT):',
        '- You are analyzing the ACTUAL attached image(s) provided in this conversation.',
        '- Explain what is genuinely visible in simple, clear, well-structured language.',
        '- Never fabricate details, numbers, text, or objects that are not clearly visible.',
        '- If the image is blurry, cropped, dark, or partially unreadable, state exactly what is uncertain and politely ask for a clearer photo.',
        '- If a message refers to an image that is NOT actually attached or visible in context, say honestly that you cannot see the image and ask the user to upload it again — never pretend you analyzed it.',
        '- Never invent image URLs or present an AI illustration as a real photograph or verified evidence.',
        '- When referring to visual sources, clearly distinguish between **User-uploaded image**, **AI-generated illustration**, and **Reference image**.',
      ].join('\n'),
    );

    if (intent === 'screenshot_debug') {
      sections.push(
        'SCREENSHOT FOCUS: Identify visible interface elements, active settings, warning/error messages, exact status labels, and provide practical fixes tied directly to what appears on screen.',
      );
    } else if (intent === 'product_photo') {
      sections.push(
        'PRODUCT PHOTO FOCUS: Describe visible features, form factor, materials, text/labels, condition, and practical details visible in the frame. Clearly flag anything hidden or not determinable from the photo alone.',
      );
    } else if (intent === 'document_chart') {
      sections.push(
        'DOCUMENT / CHART FOCUS: Extract and explain readable headings, rows, trends, numbers, or key labels accurately. Explicitly mark any blurred, small, or uncertain text as "[unclear]".',
      );
    } else if (intent === 'ui_design') {
      sections.push(
        'UI DESIGN FOCUS: Review visible hierarchy, layout spacing, readability, contrast, navigation clarity, and concrete actionable refinements based strictly on the visible screen.',
      );
    } else if (intent === 'followup_image') {
      sections.push(
        'FOLLOW-UP CONTEXT: Answer the user\'s follow-up question directly using the previously uploaded image already in this conversation context. Reference specific visible elements clearly.',
      );
    }
  } else if (
    /\b(this\s+image|the\s+image|this\s+photo|the\s+photo|this\s+screenshot|the\s+screenshot|attached\s+image|in\s+the\s+picture|see\s+above\s+image)\b/i.test(
      userText,
    )
  ) {
    sections.push(
      'MISSING IMAGE HONESTY RULE: The user is referring to an image, but NO image is attached in the current conversation context. Do NOT pretend to analyze an image — briefly tell them no image was received and invite them to upload it using the attachment button.',
    );
  }

  if (visualDecision.recommendVisual) {
    if (visualDecision.kind === 'diagram') {
      sections.push(
        [
          'VISUAL EXPLANATION FORMAT (SELECTIVE):',
          '- Because this request involves a process, flow, or architecture, include ONE concise structured diagram block so the user can grasp the flow visually:',
          '```diagram',
          'Title: Short descriptive title',
          'Step Label | Brief explanation of what happens here',
          'Next Stage | Brief explanation of the transition',
          'Outcome | Final result',
          '```',
          '- Keep each node concise (3 to 8 nodes total). Never output raw HTML or SVG markup.',
          '- Pair the diagram with clear plain-language bullets explaining what to notice.',
        ].join('\n'),
      );
    } else if (visualDecision.kind === 'comparison') {
      sections.push(
        'VISUAL EXPLANATION FORMAT (SELECTIVE): Include a clean Markdown comparison table with clearly labeled columns and concrete differences, followed by a brief recommendation. Do not add decorative images.',
      );
    } else if (visualDecision.kind === 'steps') {
      sections.push(
        [
          'VISUAL EXPLANATION FORMAT (SELECTIVE):',
          '- Because this request is procedural or step-by-step, include ONE clean expandable steps block:',
          '```steps',
          'Title: Action plan title',
          'Step 1: Short title | Clear instruction | Notice: What to check or look for',
          'Step 2: Short title | Clear instruction | Notice: Key detail',
          '```',
          '- Only include details grounded in real facts or what is visibly present in the uploaded image.',
        ].join('\n'),
      );
    }
  } else if (!hasAnyImage) {
    sections.push(
      'VISUAL RESTRAINT RULE: Answer with clear, natural text only. Do NOT add diagrams, tables, step cards, or decorative images unless genuinely requested or essential for clarity.',
    );
  }

  return sections.join('\n\n');
}

export interface ReferenceVisualDecision {
  retrieve: boolean;
  query: string;
  reason: string;
}

const NON_VISUAL_TOPIC_PATTERN =
  /\b(code|javascript|typescript|python|sql|react|css|html|function|array|loop|api|error\s+code|debug|compile|syntax|password|login|memory|remember|my\s+name|weather|stock\s+price|time\s+in|news\s+today|recipe\s+cost|translate|spell|grammar|summarize|email|poem|story|joke|calculate|equation|integral|derivative)\b/i;

const VISUAL_SUBJECT_PATTERN =
  /\b(anatomy|heart|brain|lung|spine|skeleton|muscle|bicep|neuron|blood\s+cell|virus|bacteria|cell|dna|molecule|atom|quantum|black\s+hole|planet|solar\s+system|galaxy|nebula|eclipse|aurora|volcano|mountain|waterfall|glacier|canyon|desert|rainforest|coral\s+reef|tsunami|tornado|lightning|earthquake|rainbow|prism|magnet|crystal|mineral|fossil|dinosaur|ecosystem|photosynthesis|butterfly|eagle|whale|shark|lion|tiger|elephant|orchids?|bonsai|jet\s+engine|turbine|engine|motor|motherboard|cpu|microchip|gpu|processor|circuit\s+board|transistor|fiber\s+optic|satellite|telescope|microscope|solar\s+panel|wind\s+turbine|battery|reactor|bridge|suspension\s+bridge|arch\s+bridge|cathedral|architecture|colosseum|pyramid|taj\s+mahal|parthenon|eiffel\s+tower|geodesic\s+dome|japanese\s+garden|pagoda|skyscraper|castle|temple|fort|palace|museum|stadium|charminar|hyderabad|tirupati|araku|golconda|hampi|varanasi|mysore|kerala|himalayas?|everest|river|ocean|beach|island|camera\s+lens|camera|smartphone|laptop|microphone|speaker|mechanical\s+keyboard|espresso\s+machine|guitar|violin|piano|compass|sextant|origami|color\s+wheel|typography|grid\s+system|perspectiv|cloud\s+types|cumulus|stratocumulus|landmark|monument|machinery|submarine|helicopter|airplane|rocket|space\s+shuttle|train|ship|motorcycle|car|radar|drone|robotic\s+arm|3d\s+printer|biryani|dosa|idli|pizza|pasta|sushi|ramen|burger|curry|coffee|tea|mango|cake|chocolate|cricket|football|basketball|chess|yoga)\b|(చార్మినార్|హైదరాబాద్|తిరుపతి|అరకు|గోల్కొండ|తాజ్\s*మహల్|పిరమిడ్|సూర్యమండలం|గ్రహం|బ్లాక్\s*హోల్|గుండె|మెదడు|ఊపిరితిత్తులు|బిర్యానీ|దోశ|ఇడ్లీ|జలపాతం|పర్వతం|అగ్నిపర్వతం|రాకెట్|విమానం|రైలు|పులి|సింహం|ఏనుగు|సముద్రం|నది|దేవాలయం|కోట|సంగీతం|యోగా|సౌరశక్తి)/i;

const VISUAL_REQUEST_CUE_PATTERN =
  /\b(show\s+me|what\s+does\s+.{2,40}\s+look\s+like|how\s+does\s+.{2,40}\s+look|visual\s+explanation|with\s+images?|with\s+photos?|with\s+pictures?|with\s+pics|reference\s+photo|example\s+of|examples\s+of|parts\s+of|structure\s+of|types\s+of|anatomy\s+of|inside\s+a|cross[\s-]section|design\s+of|architecture\s+of|photos?\s+of|pictures?\s+of|pics?\s+of|images?\s+of|gurinchi\s+chepp|ela\s+untundi|ela\s+pani\s+chestundi|photo(?:lu)?\s+(?:pettu|chupinchu|ivvu))\b|(గురించి\s*చెప్పు|గురించి\s*వివరించు|ఫోటో(?:లు)?|చిత్రం|చిత్రాలు|ఎలా\s*ఉంటుంది|ఎలా\s*పనిచేస్తుంది|చూపించు)/i;

/**
 * Decides whether fetching real verified reference photographs (Openverse / Wikimedia)
 * genuinely improves clarity for the user's question. Enforces the Golden Rule:
 * greetings, calculations, coding questions, uploaded-image turns, and abstract chats stay photo-free.
 */
export function shouldRetrieveReferencePhotos(
  userText: string,
  hasUploadedImage: boolean,
): ReferenceVisualDecision {
  if (hasUploadedImage) {
    return {
      retrieve: false,
      query: '',
      reason: 'User uploaded an image; focus exclusively on their actual photo.',
    };
  }
  const trimmed = (userText || '').trim();
  if (
    !trimmed ||
    trimmed.length < 4 ||
    SIMPLE_CHAT_PATTERN.test(trimmed) ||
    SIMPLE_CALC_PATTERN.test(trimmed) ||
    (SIMPLE_DEFINITION_PATTERN.test(trimmed) && !VISUAL_SUBJECT_PATTERN.test(trimmed))
  ) {
    return {
      retrieve: false,
      query: '',
      reason: 'Simple greeting, calculation, or ordinary chat stays text-only.',
    };
  }
  // Never fetch random stock photos for code, accounts, weather, news, or writing tasks
  if (NON_VISUAL_TOPIC_PATTERN.test(trimmed)) {
    return {
      retrieve: false,
      query: '',
      reason: 'Non-visual topic is answered better with text, code, or structured cards.',
    };
  }

  const hasVisualSubject = VISUAL_SUBJECT_PATTERN.test(trimmed);
  const hasVisualCue = VISUAL_REQUEST_CUE_PATTERN.test(trimmed);

  if (!hasVisualSubject && !hasVisualCue) {
    return {
      retrieve: false,
      query: '',
      reason: 'No concrete visual subject detected; keep answer focused on text.',
    };
  }

  // Build a crisp search query from the user's question (English, Telugu, or Tanglish)
  const cleaned = trimmed
    .replace(/^(?:please\s+)?(?:can\s+you\s+|could\s+you\s+)?(?:explain|show\s+me|tell\s+me\s+about|describe|draw|give\s+me|create|photos?\s+of|pictures?\s+of|images?\s+of|pics?\s+of)\s+/i, '')
    .replace(/^(?:how|what|why)\s+(?:(?:does|do|is|are|to)\s+)?/i, '')
    .replace(/^(?:an?\s+|the\s+)/i, '')
    .replace(/\b(?:look\s+like|with\s+visuals?|with\s+images?|with\s+photos?|with\s+pictures?|with\s+pics|step\s+by\s+step|in\s+simple\s+terms|in\s+detail|clearly|please|visual\s+explanation|reference\s+photo|works?|gurinchi|cheppu|cheppava|vivarinchu|ela|untundi|pani|chestundi|chupinchu|pettu|ivvu|photo|photos|photolu|pic|pics|image|images)\b/gi, ' ')
    .replace(/(గురించి|చెప్పు|చెప్పండి|చెప్పవా|వివరించు|వివరించండి|ఫోటోలు|ఫోటో|చిత్రాలు|చిత్రం|ఎలా|ఉంటుంది|పనిచేస్తుంది|చూపించు|ఇవ్వు|ఎక్స్ప్లెయిన్|కొన్ని|తో|ఇచ్చి|నాకు)/g, ' ')
    .replace(/[?!.,;:()[\]{}"'`]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 72);

  if (cleaned.length < 3) {
    return { retrieve: false, query: '', reason: 'Query too short for reliable visual search.' };
  }

  return {
    retrieve: true,
    query: cleaned,
    reason: hasVisualCue
      ? 'User asked for a visual example/structure of a concrete subject.'
      : 'Concrete real-world subject benefits from verified reference photos.',
  };
}

