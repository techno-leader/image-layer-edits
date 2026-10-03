/**
 * The scan's reader: which copy is on the ad, one entry per visual line, each
 * with a role, a rough box and a description of its type.
 *
 * Ads made here do not carry their copy anywhere we can look it up — the
 * prompt describes the layout and the image model writes the words — so the
 * scan has to read them off the pixels. This is the vision tier of the reader
 * chain the plan settled on (known copy first, on-server OCR, a model last):
 * the first two slot in behind the same `Reader` signature.
 *
 * The reader only has to be roughly right about WHERE a line is. separate.ts
 * finds the exact ink inside a search window around each box, so a box that is
 * a few percent off costs nothing; a line the reader misses simply stays in
 * the background.
 */
import Anthropic from '@anthropic-ai/sdk';
import sharp from 'sharp';

export const READER_MODEL = 'claude-sonnet-5-5';

/** Long edge sent to the model; it downsamples anything larger itself. */
const READ_EDGE = 1568;

export const LINE_ROLES = [
  'headline', 'subhead', 'body', 'offer', 'cta', 'legal', 'badge', 'logo', 'product_label', 'ui', 'other',
] as const;
export type LineRole = (typeof LINE_ROLES)[number];

export const FONT_CLASSES = [
  'sans', 'geometric_sans', 'condensed_sans', 'serif_display', 'serif_text', 'script',
] as const;
export type FontClass = (typeof FONT_CLASSES)[number];

/** Roles that are never lifted: they belong to the brand or the product, not the copy. */
export const KEPT_IN_PLATE: ReadonlySet<LineRole> = new Set(['logo', 'product_label', 'badge', 'ui']);

export interface NormBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface ReadLine {
  text: string;
  role: LineRole;
  /** Normalised 0..1, origin top-left: the glyphs of this one visual line. */
  box: NormBox;
  /** Glyph fill, `#rrggbb`. */
  color: string;
  font: FontClass;
  weight: number;
  italic: boolean;
  align: 'left' | 'center' | 'right';
  /** Lines that read as one block of copy share a number. */
  block: number;
  /** The filled shape behind the line when it is a button label. */
  button: (NormBox & { color: string }) | null;
  /** Arced, rotated or perspective text: left in the background. */
  curved: boolean;
}

export interface ReadResult {
  lines: ReadLine[];
  model: string;
  usage: { input: number; output: number };
}

export type Reader = (image: Buffer) => Promise<ReadResult>;

const BOX = {
  type: 'object',
  additionalProperties: false,
  required: ['x', 'y', 'w', 'h'],
  properties: {
    x: { type: 'number' },
    y: { type: 'number' },
    w: { type: 'number' },
    h: { type: 'number' },
  },
} as const;

export const READ_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['text', 'role', 'box', 'color', 'font', 'weight', 'italic', 'align', 'block', 'button', 'curved'],
        properties: {
          text: { type: 'string' },
          role: { type: 'string', enum: [...LINE_ROLES] },
          box: BOX,
          color: { type: 'string' },
          font: { type: 'string', enum: [...FONT_CLASSES] },
          weight: { type: 'integer' },
          italic: { type: 'boolean' },
          align: { type: 'string', enum: ['left', 'center', 'right'] },
          block: { type: 'integer' },
          button: {
            anyOf: [
              { type: 'null' },
              {
                type: 'object',
                additionalProperties: false,
                required: ['x', 'y', 'w', 'h', 'color'],
                properties: { ...BOX.properties, color: { type: 'string' } },
              },
            ],
          },
          curved: { type: 'boolean' },
        },
      },
    },
  },
} as const;

export const READ_PROMPT = `You are preparing this advertisement for a layer editor. Every line of advertising copy will be lifted off the image so a person can retype it, so I need to know exactly where each line is.

List every line of rendered text, in reading order, ONE ENTRY PER VISUAL LINE: a headline set on three lines is three entries. For each line:
  "text": the characters exactly as they appear, including punctuation, quotation marks and capitalisation.
  "role": headline (the biggest attention-grabbing copy) | subhead | body | offer (price, discount, shipping, guarantee) | cta (a call to action, usually on a button) | legal (small print, disclaimers) | badge (text inside a seal, stamp, sticker or other emblem graphic) | logo (a brand wordmark or logo lockup) | product_label (printed on the product or its packaging) | ui (part of a phone screen, chat or app interface) | other.
  "box": the tight bounds of this line's glyphs as fractions of the full image: x and y of the top-left corner, then width and height, each between 0 and 1. Include ascenders and descenders; do not pad.
  "color": the glyph fill as #rrggbb.
  "font": sans | geometric_sans | condensed_sans | serif_display (high-contrast display serif) | serif_text | script.
  "weight": 100 to 900. "italic": true or false.
  "align": how the line sits in its block: left, center or right.
  "block": lines that belong to one block of copy share a number; start at 1.
  "button": when the line is the label of a filled button or pill, that shape's bounds (same 0..1 convention) and fill as #rrggbb; otherwise null.
  "curved": true when the line runs along an arc, is rotated, or is in perspective.

Report text on the product or its packaging, logos and phone or app interfaces too, with their roles, so they can be left alone.`;

function hex(v: unknown, fallback: string): string {
  return typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toLowerCase() : fallback;
}
const clamp01 = (n: unknown) => Math.min(1, Math.max(0, typeof n === 'number' && Number.isFinite(n) ? n : 0));

function normBox(b: unknown): NormBox | null {
  if (!b || typeof b !== 'object') return null;
  const o = b as Record<string, unknown>;
  const box = { x: clamp01(o.x), y: clamp01(o.y), w: clamp01(o.w), h: clamp01(o.h) };
  box.w = Math.min(box.w, 1 - box.x);
  box.h = Math.min(box.h, 1 - box.y);
  return box.w > 0 && box.h > 0 ? box : null;
}

/** Keep what is usable from the model's answer; a malformed entry is dropped, not repaired. */
export function normalizeLines(raw: unknown): ReadLine[] {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { lines?: unknown }).lines)
    ? ((raw as { lines: unknown[] }).lines)
    : [];
  const out: ReadLine[] = [];
  for (const item of list) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    const text = typeof o.text === 'string' ? o.text.trim() : '';
    const box = normBox(o.box);
    if (!text || !box) continue;
    const button = o.button && typeof o.button === 'object' ? normBox(o.button) : null;
    out.push({
      text,
      role: (LINE_ROLES as readonly string[]).includes(o.role as string) ? (o.role as LineRole) : 'other',
      box,
      color: hex(o.color, '#000000'),
      font: (FONT_CLASSES as readonly string[]).includes(o.font as string) ? (o.font as FontClass) : 'sans',
      weight: Math.round(Math.min(900, Math.max(100, Number(o.weight) || 400)) / 100) * 100,
      italic: o.italic === true,
      align: o.align === 'center' || o.align === 'right' ? o.align : 'left',
      block: Number.isInteger(o.block) ? (o.block as number) : 0,
      button: button ? { ...button, color: hex((o.button as Record<string, unknown>).color, '#000000') } : null,
      curved: o.curved === true,
    });
  }
  return out;
}

let client: Anthropic | null = null;
function anthropic(): Anthropic {
  client ??= new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
  return client;
}

/** The vision reader. Structured output, so there is no prose path back and nothing to hand-parse. */
export const claudeReader: Reader = async (image) => {
  const jpeg = await sharp(image)
    .resize({ width: READ_EDGE, height: READ_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer();
  const res = await anthropic().messages.create({
    model: READER_MODEL,
    max_tokens: 8000,
    output_config: { format: { type: 'json_schema', schema: READ_SCHEMA as unknown as Record<string, unknown> } },
    messages: [{
      role: 'user',
      content: [
        { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: jpeg.toString('base64') } },
        { type: 'text', text: READ_PROMPT },
      ],
    }],
  });
  if (res.stop_reason === 'max_tokens') {
    throw new Error(`the reading was cut off at ${res.usage.output_tokens} tokens`);
  }
  const block = res.content.find((b): b is Anthropic.TextBlock => b.type === 'text');
  if (!block) throw new Error('the reader returned no text block');
  let parsed: unknown;
  try {
    parsed = JSON.parse(block.text);
  } catch {
    throw new Error('the reader returned output that is not JSON');
  }
  return {
    lines: normalizeLines(parsed),
    model: res.model,
    usage: { input: res.usage.input_tokens, output: res.usage.output_tokens },
  };
};
