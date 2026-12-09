export type RgbTuple = readonly [number, number, number]

export type BrandSpan = {
  text: string
  rgb: RgbTuple
  bold?: boolean
}

export type BrandSpec = {
  id: string
  kind: 'harness' | 'model'
  label: string
  shortLabel: string
  magpieIcon: string
  glyph: string
  fgRgb: RgbTuple
  accentRgb: RgbTuple
  badgeSpans: readonly BrandSpan[]
}

export type BrandRef = {
  id: string
  label: string
  magpieIcon: string
}

export function rgbFg(rgb: RgbTuple): string {
  return `\x1b[38;2;${rgb[0]};${rgb[1]};${rgb[2]}m`
}

export function rgbBg(rgb: RgbTuple): string {
  return `\x1b[48;2;${rgb[0]};${rgb[1]};${rgb[2]}m`
}

export function lerpRgb(from: RgbTuple, to: RgbTuple, t: number): RgbTuple {
  const clamped = Math.max(0, Math.min(1, t))
  return [
    Math.round(from[0] + (to[0] - from[0]) * clamped),
    Math.round(from[1] + (to[1] - from[1]) * clamped),
    Math.round(from[2] + (to[2] - from[2]) * clamped),
  ]
}

export function toBrandRef(spec: BrandSpec): BrandRef {
  return {
    id: spec.id,
    label: spec.label,
    magpieIcon: spec.magpieIcon,
  }
}

export const HARNESS_BRANDS: Record<string, BrandSpec> = {
  'kimi-code': {
    id: 'kimi-code',
    kind: 'harness',
    label: 'Kimi Code',
    shortLabel: 'Kimi',
    magpieIcon: 'kimi',
    glyph: 'K/',
    fgRgb: [103, 232, 249],
    accentRgb: [240, 244, 255],
    badgeSpans: [
      { text: 'K/', rgb: [103, 232, 249], bold: true },
      { text: 'Kimi', rgb: [232, 240, 255], bold: true },
    ],
  },
  antigravity: {
    id: 'antigravity',
    kind: 'harness',
    label: 'Antigravity',
    shortLabel: 'AGY',
    magpieIcon: 'antigravity-color',
    glyph: '^',
    fgRgb: [49, 134, 255],
    accentRgb: [0, 185, 92],
    badgeSpans: [
      { text: 'G', rgb: [49, 134, 255], bold: true },
      { text: 'o', rgb: [252, 65, 61], bold: true },
      { text: 'o', rgb: [251, 188, 4], bold: true },
      { text: 'g', rgb: [49, 134, 255], bold: true },
      { text: 'l', rgb: [0, 185, 92], bold: true },
      { text: 'e', rgb: [252, 65, 61], bold: true },
      { text: ' ^ ', rgb: [140, 190, 255], bold: true },
      { text: 'AGY', rgb: [232, 240, 255], bold: true },
    ],
  },
  'claude-code': {
    id: 'claude-code',
    kind: 'harness',
    label: 'Claude Code',
    shortLabel: 'Claude',
    magpieIcon: 'claudecode-color',
    glyph: '*',
    fgRgb: [217, 119, 87],
    accentRgb: [245, 169, 136],
    badgeSpans: [
      { text: '*', rgb: [217, 119, 87], bold: true },
      { text: 'Claude', rgb: [245, 200, 180], bold: true },
    ],
  },
  codex: {
    id: 'codex',
    kind: 'harness',
    label: 'Codex',
    shortLabel: 'Codex',
    magpieIcon: 'codex-color',
    glyph: '>_',
    fgRgb: [122, 157, 255],
    accentRgb: [177, 167, 255],
    badgeSpans: [
      { text: '>_', rgb: [122, 157, 255], bold: true },
      { text: 'Codex', rgb: [177, 167, 255], bold: true },
    ],
  },
  dsh: {
    id: 'dsh',
    kind: 'harness',
    label: 'DeepSeek Harness',
    shortLabel: 'DSH',
    magpieIcon: 'deepseek-color',
    glyph: '~>',
    fgRgb: [77, 107, 254],
    accentRgb: [130, 165, 255],
    badgeSpans: [
      { text: '~>', rgb: [77, 107, 254], bold: true },
      { text: 'DSH', rgb: [160, 188, 255], bold: true },
    ],
  },
  cursor: {
    id: 'cursor',
    kind: 'harness',
    label: 'Cursor',
    shortLabel: 'Cursor',
    magpieIcon: 'cursor',
    glyph: '>>',
    fgRgb: [230, 237, 243],
    accentRgb: [148, 163, 184],
    badgeSpans: [
      { text: '>>', rgb: [230, 237, 243], bold: true },
      { text: 'Cursor', rgb: [190, 202, 218], bold: true },
    ],
  },
  pi: {
    id: 'pi',
    kind: 'harness',
    label: 'Pi',
    shortLabel: 'Pi',
    magpieIcon: 'pi',
    glyph: 'pi',
    fgRgb: [192, 132, 252],
    accentRgb: [232, 180, 255],
    badgeSpans: [
      { text: 'pi', rgb: [192, 132, 252], bold: true },
      { text: ' ', rgb: [232, 180, 255] },
      { text: 'Pi', rgb: [232, 210, 255], bold: true },
    ],
  },
  opencode: {
    id: 'opencode',
    kind: 'harness',
    label: 'OpenCode',
    shortLabel: 'OpenCode',
    magpieIcon: 'opencode',
    glyph: '<>',
    fgRgb: [148, 163, 184],
    accentRgb: [226, 232, 240],
    badgeSpans: [
      { text: '<>', rgb: [148, 163, 184], bold: true },
      { text: 'OpenCode', rgb: [226, 232, 240], bold: true },
    ],
  },
  qwenpaw: {
    id: 'qwenpaw',
    kind: 'harness',
    label: 'QwenPaw',
    shortLabel: 'QwenPaw',
    magpieIcon: 'qwenpaw',
    glyph: 'Q*',
    fgRgb: [111, 105, 247],
    accentRgb: [158, 146, 255],
    badgeSpans: [
      { text: 'Q*', rgb: [111, 105, 247], bold: true },
      { text: 'Qwen', rgb: [188, 178, 255], bold: true },
    ],
  },
  rsi: {
    id: 'rsi',
    kind: 'harness',
    label: 'RSI',
    shortLabel: 'RSI',
    magpieIcon: 'terminal',
    glyph: '^',
    fgRgb: [114, 176, 255],
    accentRgb: [186, 142, 255],
    badgeSpans: [
      { text: '^', rgb: [186, 142, 255], bold: true },
      { text: 'RSI', rgb: [114, 176, 255], bold: true },
    ],
  },
}

export const MODEL_BRANDS: Record<string, BrandSpec> = {
  codex: {
    id: 'codex',
    kind: 'model',
    label: 'Codex',
    shortLabel: 'Codex',
    magpieIcon: 'codex-color',
    glyph: '>_',
    fgRgb: [122, 157, 255],
    accentRgb: [177, 167, 255],
    badgeSpans: [{ text: '>_', rgb: [122, 157, 255], bold: true }],
  },
  openai: {
    id: 'openai',
    kind: 'model',
    label: 'OpenAI',
    shortLabel: 'OpenAI',
    magpieIcon: 'openai',
    glyph: 'O*',
    fgRgb: [16, 163, 127],
    accentRgb: [130, 230, 195],
    badgeSpans: [{ text: 'O*', rgb: [16, 163, 127], bold: true }],
  },
  claude: {
    id: 'claude',
    kind: 'model',
    label: 'Claude',
    shortLabel: 'Claude',
    magpieIcon: 'claude-color',
    glyph: '*',
    fgRgb: [217, 119, 87],
    accentRgb: [245, 169, 136],
    badgeSpans: [{ text: '*', rgb: [217, 119, 87], bold: true }],
  },
  gemini: {
    id: 'gemini',
    kind: 'model',
    label: 'Gemini',
    shortLabel: 'Gemini',
    magpieIcon: 'gemini-color',
    glyph: '+',
    fgRgb: [49, 134, 255],
    accentRgb: [8, 185, 98],
    badgeSpans: [{ text: '+', rgb: [49, 134, 255], bold: true }],
  },
  deepseek: {
    id: 'deepseek',
    kind: 'model',
    label: 'DeepSeek',
    shortLabel: 'DeepSeek',
    magpieIcon: 'deepseek-color',
    glyph: '~>',
    fgRgb: [77, 107, 254],
    accentRgb: [130, 165, 255],
    badgeSpans: [{ text: '~>', rgb: [77, 107, 254], bold: true }],
  },
  hunyuan: {
    id: 'hunyuan',
    kind: 'model',
    label: 'Hunyuan',
    shortLabel: 'Hunyuan',
    magpieIcon: 'hunyuan-color',
    glyph: 'H^',
    fgRgb: [0, 188, 255],
    accentRgb: [0, 85, 233],
    badgeSpans: [{ text: 'H^', rgb: [0, 188, 255], bold: true }],
  },
  kimi: {
    id: 'kimi',
    kind: 'model',
    label: 'Kimi',
    shortLabel: 'Kimi',
    magpieIcon: 'kimi',
    glyph: 'K/',
    fgRgb: [103, 232, 249],
    accentRgb: [240, 244, 255],
    badgeSpans: [{ text: 'K/', rgb: [103, 232, 249], bold: true }],
  },
  qwen: {
    id: 'qwen',
    kind: 'model',
    label: 'Qwen',
    shortLabel: 'Qwen',
    magpieIcon: 'qwen-color',
    glyph: 'Q*',
    fgRgb: [111, 105, 247],
    accentRgb: [99, 54, 231],
    badgeSpans: [{ text: 'Q*', rgb: [111, 105, 247], bold: true }],
  },
  zhipu: {
    id: 'zhipu',
    kind: 'model',
    label: 'Zhipu GLM',
    shortLabel: 'GLM',
    magpieIcon: 'zhipu-color',
    glyph: 'Z#',
    fgRgb: [56, 89, 255],
    accentRgb: [120, 148, 255],
    badgeSpans: [{ text: 'Z#', rgb: [56, 89, 255], bold: true }],
  },
  minimax: {
    id: 'minimax',
    kind: 'model',
    label: 'MiniMax',
    shortLabel: 'MiniMax',
    magpieIcon: 'minimax-color',
    glyph: 'M~',
    fgRgb: [254, 96, 60],
    accentRgb: [226, 22, 126],
    badgeSpans: [{ text: 'M~', rgb: [254, 96, 60], bold: true }],
  },
  spark: {
    id: 'spark',
    kind: 'model',
    label: 'iFlytek Spark',
    shortLabel: 'Spark',
    magpieIcon: 'spark-color',
    glyph: 'S*',
    fgRgb: [61, 200, 249],
    accentRgb: [22, 82, 216],
    badgeSpans: [{ text: 'S*', rgb: [61, 200, 249], bold: true }],
  },
  xai: {
    id: 'xai',
    kind: 'model',
    label: 'xAI Grok',
    shortLabel: 'Grok',
    magpieIcon: 'xai',
    glyph: 'X/',
    fgRgb: [232, 238, 245],
    accentRgb: [160, 174, 192],
    badgeSpans: [{ text: 'X/', rgb: [232, 238, 245], bold: true }],
  },
  mistral: {
    id: 'mistral',
    kind: 'model',
    label: 'Mistral',
    shortLabel: 'Mistral',
    magpieIcon: 'mistral-color',
    glyph: 'M>',
    fgRgb: [245, 124, 0],
    accentRgb: [255, 175, 75],
    badgeSpans: [{ text: 'M>', rgb: [245, 124, 0], bold: true }],
  },
  mimo: {
    id: 'mimo',
    kind: 'model',
    label: 'Xiaomi MiMo',
    shortLabel: 'MiMo',
    magpieIcon: 'mimocode',
    glyph: 'MI',
    fgRgb: [255, 105, 0],
    accentRgb: [255, 160, 90],
    badgeSpans: [{ text: 'MI', rgb: [255, 105, 0], bold: true }],
  },
  stepfun: {
    id: 'stepfun',
    kind: 'model',
    label: 'StepFun',
    shortLabel: 'Step',
    magpieIcon: 'stepfun',
    glyph: 'ST',
    fgRgb: [43, 108, 255],
    accentRgb: [110, 155, 255],
    badgeSpans: [{ text: 'ST', rgb: [43, 108, 255], bold: true }],
  },
  ollama: {
    id: 'ollama',
    kind: 'model',
    label: 'Ollama',
    shortLabel: 'Ollama',
    magpieIcon: 'ollama',
    glyph: 'OL',
    fgRgb: [230, 237, 243],
    accentRgb: [148, 163, 184],
    badgeSpans: [{ text: 'OL', rgb: [230, 237, 243], bold: true }],
  },
  unknown: {
    id: 'unknown',
    kind: 'model',
    label: 'Model',
    shortLabel: 'Model',
    magpieIcon: 'openai',
    glyph: '*',
    fgRgb: [148, 163, 184],
    accentRgb: [186, 142, 255],
    badgeSpans: [{ text: '*', rgb: [148, 163, 184], bold: true }],
  },
}

const HARNESS_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(?:kimi|kimi[-_]?code|kimi[-_]?cli)$/i, 'kimi-code'],
  [/^(?:antigravity|agy)$/i, 'antigravity'],
  [/^(?:claude|claude[-_]?code|claudecode)$/i, 'claude-code'],
  [/^(?:codex|openai[-_]?codex)$/i, 'codex'],
  [/^(?:dsh|deepseek[-_]?harness|deepseek)$/i, 'dsh'],
  [/^cursor$/i, 'cursor'],
  [/^pi$/i, 'pi'],
  [/^opencode$/i, 'opencode'],
  [/^(?:qwenpaw|qwen[-_]?code|qwen)$/i, 'qwenpaw'],
]

export function resolveHarnessBrand(host: string): BrandSpec {
  const norm = host.trim().toLowerCase()
  for (const [pattern, key] of HARNESS_RULES) {
    if (pattern.test(norm)) return HARNESS_BRANDS[key]
  }
  return HARNESS_BRANDS.rsi
}

const MODEL_NAME_RULES: ReadonlyArray<readonly [RegExp, string]> = [
  [/^claude/i, 'claude'],
  [/^codex/i, 'codex'],
  [/^(?:gpt|o1|o3|o4|openai)/i, 'openai'],
  [/^(?:gemini|gemma|google)/i, 'gemini'],
  [/^deepseek/i, 'deepseek'],
  [/^(?:hy4|hunyuan|tencent)/i, 'hunyuan'],
  [/^(?:kimi|moonshot)/i, 'kimi'],
  [/^(?:qwen|qwq)/i, 'qwen'],
  [/^(?:glm|zhipu)/i, 'zhipu'],
  [/^minimax/i, 'minimax'],
  [/^(?:spark|iflytek)/i, 'spark'],
  [/^(?:grok|xai)/i, 'xai'],
  [/^(?:mistral|codestral|devstral|magistral)/i, 'mistral'],
  [/^(?:mimo|xiaomi)/i, 'mimo'],
  [/^step/i, 'stepfun'],
  [/^ollama/i, 'ollama'],
]

export function resolveModelBrand(model: string): BrandSpec {
  const raw = model.trim().toLowerCase()
  if (!raw) return MODEL_BRANDS.unknown
  const parts = raw.split('/')
  const provider = parts.length > 1 ? parts[0] : ''
  const name = parts.length > 1 ? parts.slice(1).join('/') : raw
  const leafName = parts[parts.length - 1]

  if (provider === 'codex' || /\bcodex\b/.test(name)) return MODEL_BRANDS.codex
  if (provider === 'anthropic') return MODEL_BRANDS.claude
  if (provider === 'google') return MODEL_BRANDS.gemini
  if (provider === 'deepseek') return MODEL_BRANDS.deepseek
  if (provider === 'spark') return MODEL_BRANDS.spark

  for (const [pattern, key] of MODEL_NAME_RULES) {
    if (pattern.test(name) || (leafName !== name && pattern.test(leafName))) return MODEL_BRANDS[key]
  }

  if (provider === 'ollama') return MODEL_BRANDS.ollama
  if (provider === 'openai') return MODEL_BRANDS.openai

  for (const [pattern, key] of MODEL_NAME_RULES) {
    if (pattern.test(raw)) return MODEL_BRANDS[key]
  }

  return MODEL_BRANDS.unknown
}
