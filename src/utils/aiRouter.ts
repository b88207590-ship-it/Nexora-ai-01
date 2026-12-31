import type { ImageAspectRatio, ImageStylePreset } from '../types';

export type RoutedTask = 'chat' | 'vision' | 'image_generate' | 'image_edit';

export interface RouteDecision {
  task: RoutedTask;
  style: ImageStylePreset;
  aspectRatio: ImageAspectRatio;
  enhancedPrompt: string;
}

const IMAGE_EDIT_PATTERNS = [
  /\b(change|replace|remove|erase|delete|swap)\s+(the\s+)?(background|bg|sky|clothes|clothing|outfit|dress|shirt|hair|color|colour|lighting|light|face|object|person)\b/i,
  /\b(make\s+(it|this|the\s+(photo|image|pic|picture|portrait))\s+(more\s+)?(cinematic|realistic|brighter|darker|sharp|sharper|hd|4k|professional|vintage|retro|cartoon|anime|3d|black\s+and\s+white|portrait))\b/i,
  /\b(edit|retouch|enhance|upscale|restore|relight|restyle|transform|convert|turn\s+(this|it|me|him|her)\s+into)\b/i,
  /\b(add\s+.+\s+(to|into|in|next\s+to|behind)\s+(the\s+)?(photo|image|picture|pic|this))\b/i,
  /\b(improve\s+(the\s+)?(quality|lighting|clarity|resolution|sharpness))\b/i,
  /(బ్యాక్‌గ్రౌండ్\s*మార్చు|బ్యాక్\s*గ్రౌండ్\s*మార్చు|బట్టలు\s*మార్చు|లైటింగ్\s*మార్చు|ఎడిట్\s*చేయి|ఎడిట్\s*చెయ్|ఫోటో\s*మార్చు|క్వాలిటీ\s*పెంచు)/,
];

const IMAGE_GENERATE_PATTERNS = [
  /\b(generate|create|make|draw|paint|sketch|render|design|produce|visualize|illustrate|craft|show\s+me)\s+(a|an|me\s+a|me\s+an|the|some)?\s*(?:[\w'-]+\s+){0,10}(image|photo|photograph|picture|pic|portrait|selfie|wallpaper|poster|logo|avatar|icon|artwork|art|illustration|painting|drawing|sketch|render|scene|banner|thumbnail|flyer|card|mockup|3d\s+model|sticker)\b/i,
  /\b(create\s+any\s+photo|make\s+a\s+photo|generate\s+an?\s+image|draw\s+me|draw\s+a|imagine\s+a|photorealistic\s+photo\s+of|realistic\s+photo\s+of|photo\s+of\s+a|picture\s+of\s+a)\b/i,
  /\b(bomma|photo|image|picture|pic|wallpaper|logo|poster|chithram|chitram)\s+(create|generate|chey|cheyi|chesi|cheyyi|ivvu|chupinchu|chupinchey|kavali|geey|geeyi|vesey|tayar|tayaru)\b/i,
  /^(imagine|draw|paint|sketch|render)\s+\S+/i,
  /(ఫోటో|ఇమేజ్|పిక్చర్|బొమ్మ|చిత్రం|వాల్‌పేపర్|వాల్\s*పేపర్|లోగో|పోస్టర్|డ్రాయింగ్)\s*(ఒకటి\s*)?(తయారు|క్రియేట్|జనరేట్|జెనరేట్|చేయి|చేసి|చెయ్|చెయ్యి|ఇవ్వు|ఇయ్యి|చూపించు|చూపి|కావాలి|గీయి|గీయు|గీసి|వేయి|వెయ్|వేసి|రూపొందించు|పంపించు|పంపు)/,
  /(క్రియేట్|జనరేట్|జెనరేట్|తయారు|గీయి|గీయు|రూపొందించు).{0,30}(ఫోటో|ఇమేజ్|పిక్చర్|బొమ్మ|చిత్రం|వాల్‌పేపర్|లోగో|పోస్టర్)/,
];

// Short noun-phrase image requests typed directly in chat without an explicit verb
// (e.g., "cute dog photo", "forest sunrise wallpaper", "కుక్కపిల్ల బొమ్మ", "అందమైన అడవిలో సూర్యోదయం ఫోటో").
const SHORT_IMAGE_REQUEST_PATTERNS = [
  /\b(photo|photograph|image|picture|pic|wallpaper|portrait|poster|logo|avatar|icon|painting|drawing|sketch|illustration|artwork|3d\s+render)\s*$/i,
  /^(a|an|cute|beautiful|realistic|hd|4k|cinematic|anime|3d|minimal|modern)?\s*[\w'-]+(\s+[\w'-]+){0,6}\s+(photo|photograph|image|picture|pic|wallpaper|poster|logo|portrait|drawing|painting|sketch)$/i,
  /(ఫోటో|ఇమేజ్|పిక్చర్|బొమ్మ|చిత్రం|వాల్‌పేపర్|వాల్\s*పేపర్|లోగో|పోస్టర్|డ్రాయింగ్)\s*[.!]*$/,
];

const NON_IMAGE_QUESTION_PATTERNS = [
  /^(what|who|where|when|why|how|which|can\s+you\s+explain|explain|describe|define|tell\s+me\s+about|meaning\s+of|history\s+of|difference\s+between|is\s+|are\s+|does\s+|do\s+)\b/i,
  /(ఏమిటి|ఎలా|ఎందుకు|ఎక్కడ|ఎప్పుడు|ఎవరు|అంటే\s*ఏమిటి|గురించి\s*చెప్పు|వివరించు)/,
  /\?\s*$/,
];

const VISION_QUESTION_PATTERNS = [
  /^(what|who|where|when|why|how|describe|explain|read|transcribe|summarize|identify|count|translate|check|analyze|analyse)\b/i,
  /\?\s*$/,
];

const STRUCTURED_DIAGRAM_PATTERN =
  /\b(flowchart|flow\s*chart|diagram|sequence\s+diagram|architecture\s+flow|data\s+flow|workflow|pipeline|org\s*chart|mind\s*map|state\s+diagram|er\s+diagram|డయాగ్రామ్|ఫ్లోచార్ట్)\b/i;

const EXPLICIT_RASTER_ART_PATTERN =
  /\b(photorealistic|realistic\s+photo|poster|logo|wallpaper|3d\s+render|watercolor|oil\s+painting|anime|cinematic\s+photo)\b/i;

export function detectImageStyle(text: string): ImageStylePreset {
  const lower = text.toLowerCase();
  if (/\b(anime|manga|ghibli|chibi)\b/.test(lower) || /యానిమే/.test(text)) return 'anime';
  if (/\b(3d|pixar|blender|cgi|unreal\s*engine|isometric\s*3d|clay\s*render)\b/.test(lower)) return '3d';
  if (/\b(logo|brand\s*mark|emblem|monogram|app\s*icon|vector\s*icon)\b/.test(lower) || /లోగో/.test(text)) return 'logo';
  if (/\b(poster|flyer|movie\s*poster|magazine\s*cover|typography\s*poster|banner)\b/.test(lower) || /పోస్టర్/.test(text)) return 'poster';
  if (/\b(watercolor|watercolour|oil\s*painting|pastel|gouache)\b/.test(lower)) return 'watercolor';
  if (/\b(cartoon|comic|sketch|illustration|drawing|digital\s*art|fantasy\s*art|concept\s*art)\b/.test(lower)) return 'illustration';
  if (/\b(cinematic|film\s*still|anamorphic|dramatic\s*lighting|movie\s*scene)\b/.test(lower)) return 'cinematic';
  return 'photorealistic';
}

export function detectAspectRatio(text: string): ImageAspectRatio {
  const lower = text.toLowerCase();
  if (/\b(wallpaper|phone\s*background|story|reel|vertical|portrait\s*orientation|9:16|tall)\b/.test(lower)) {
    return '9:16';
  }
  if (/\b(landscape|wide|widescreen|desktop\s*wallpaper|youtube|thumbnail|banner|16:9|panoramic|cinematic\s*wide)\b/.test(lower)) {
    return '16:9';
  }
  if (/\b(portrait|headshot|selfie|3:4|vertical\s*photo)\b/.test(lower)) {
    return '3:4';
  }
  if (/\b(4:3|classic\s*photo)\b/.test(lower)) {
    return '4:3';
  }
  return '1:1';
}

export function buildEnhancedImagePrompt(
  rawPrompt: string,
  style: ImageStylePreset,
  mode: 'generate' | 'edit',
): string {
  const trimmed = rawPrompt.trim();
  if (mode === 'edit') {
    return `${trimmed}. Preserve the subject's identity, natural facial features, realistic skin texture, and seamless lighting unless specifically asked to change them. Output crisp, high-resolution, natural results.`;
  }

  const styleSuffix: Record<ImageStylePreset, string> = {
    photorealistic:
      'Ultra-detailed photorealistic photograph, natural skin textures, authentic lighting, accurate shadows, rich natural colors, professional camera depth of field, razor-sharp focus, candid lifelike realism.',
    cinematic:
      'Cinematic film still photography, atmospheric lighting, subtle depth of field, rich color grading, natural textures, dramatic composition, high dynamic range.',
    anime:
      'High-craft anime artwork, expressive clean linework, rich layered cel shading, luminous atmospheric lighting, refined color harmony.',
    '3d':
      'High-detail 3D render, physically based materials, global illumination, realistic soft shadows, studio-grade surface finish, crisp depth.',
    portrait:
      'Editorial studio portrait photography, flattering soft key lighting, natural skin textures, authentic catchlights, crisp facial focus, pleasing background bokeh.',
    product:
      'Commercial luxury product photography, pristine studio backdrop, controlled specular highlights, crisp material reflections, balanced minimal composition.',
    illustration:
      'Refined digital illustration, expressive artistic composition, rich textures, cohesive color palette, crisp visual storytelling.',
    logo:
      'Clean iconic professional logo design, balanced geometric composition, sharp crisp edges, high-contrast presentation, refined visual identity.',
    watercolor:
      'Expressive fine-art watercolor painting, delicate translucent washes, organic paper texture, subtle pigment bleeds, harmonious palette.',
    poster:
      'Striking editorial poster design, balanced focal hierarchy, rich atmospheric lighting, polished print-ready visual composition.',
  };

  return `${trimmed}\n\nStyle direction: ${styleSuffix[style]}`;
}

export function routeUserRequest(options: {
  text: string;
  hasImageAttachment: boolean;
  hasRecentGeneratedImage?: boolean;
}): RouteDecision {
  const trimmed = options.text.trim();
  const style = detectImageStyle(trimmed);
  const aspectRatio = detectAspectRatio(trimmed);

  // Explicit image edit when user provides an image (or refers to a recent generated image)
  const isEditIntent = IMAGE_EDIT_PATTERNS.some((re) => re.test(trimmed));
  const isVisionQuestion = VISION_QUESTION_PATTERNS.some((re) => re.test(trimmed));
  const isGeneralQuestion = NON_IMAGE_QUESTION_PATTERNS.some((re) => re.test(trimmed));
  const wordCount = trimmed.split(/\s+/).filter(Boolean).length;
  const isShortImagePhrase =
    !isGeneralQuestion &&
    !isVisionQuestion &&
    wordCount >= 2 &&
    wordCount <= 9 &&
    SHORT_IMAGE_REQUEST_PATTERNS.some((re) => re.test(trimmed));
  const isStructuredDiagramRequest =
    STRUCTURED_DIAGRAM_PATTERN.test(trimmed) && !EXPLICIT_RASTER_ART_PATTERN.test(trimmed);
  const isGenerateIntent =
    !isStructuredDiagramRequest &&
    (IMAGE_GENERATE_PATTERNS.some((re) => re.test(trimmed)) || isShortImagePhrase);

  if (options.hasImageAttachment) {
    if (isEditIntent || (isGenerateIntent && !isVisionQuestion)) {
      return {
        task: 'image_edit',
        style,
        aspectRatio,
        enhancedPrompt: buildEnhancedImagePrompt(trimmed, style, 'edit'),
      };
    }
    return {
      task: 'vision',
      style,
      aspectRatio,
      enhancedPrompt: trimmed,
    };
  }

  // Follow-up edit on the immediately preceding generated image
  if (options.hasRecentGeneratedImage && isEditIntent && !isVisionQuestion) {
    return {
      task: 'image_edit',
      style,
      aspectRatio,
      enhancedPrompt: buildEnhancedImagePrompt(trimmed, style, 'edit'),
    };
  }

  if (isGenerateIntent) {
    return {
      task: 'image_generate',
      style,
      aspectRatio,
      enhancedPrompt: buildEnhancedImagePrompt(trimmed, style, 'generate'),
    };
  }

  return {
    task: 'chat',
    style,
    aspectRatio,
    enhancedPrompt: trimmed,
  };
}
