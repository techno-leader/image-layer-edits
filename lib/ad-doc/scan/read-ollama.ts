/**
 * The local reader: the same job as `claudeReader`, done by a vision model
 * served by Ollama on this machine, so a scan needs no API key and no network.
 *
 * Small local models are much weaker than the hosted reader at producing 0..1
 * fractions, so this asks for boxes in the convention Qwen-VL models are
 * trained on (`[x0, y0, x1, y1]` on a 0..1000 grid) and converts them back
 * before handing the answer to `normalizeLines`. Everything after the reader is
 * unchanged: separate.ts only needs a box that is roughly right.
 *
 * The answer is streamed. A non-streamed call sends no headers until the whole
 * answer is written, which on a CPU can outlast Node's 300s headers timeout.
 */
import { freemem } from 'node:os';
import sharp from 'sharp';
import { FONT_CLASSES, LINE_ROLES, normalizeLines, type Reader } from './read';

const HOST = (process.env.OLLAMA_HOST || 'http://127.0.0.1:11434').replace(/\/+$/, '');
export const OLLAMA_MODEL = process.env.OLLAMA_MODEL || 'qwen3-vl:2b';
/** Long edge sent to the model. Every 32px square is one image token, and on a CPU each one costs time. */
const READ_EDGE = Number(process.env.OLLAMA_READ_EDGE) || 1024;
/** A whole scan on a CPU can take minutes; give up well after that rather than hang. */
const TIMEOUT_MS = (Number(process.env.OLLAMA_TIMEOUT_S) || 900) * 1000;
/**
 * Context window. Every token of it is reserved up front (the KV cache), so it
 * is sized to the job: ~1000 image tokens at 1024px, ~700 of prompt and ~100
 * per line of copy. 8192 cost 896 MiB on qwen3-vl:2b; 4096 costs half that.
 */
const NUM_CTX = Number(process.env.OLLAMA_NUM_CTX) || 4096;
/**
 * Loading qwen3-vl:2b at 4096 takes about 2.8 GiB. Starting it with less free
 * than that does not fail cleanly: the machine swaps until it freezes. So a
 * scan refuses to load the model without that plus ~700 MB of headroom.
 */
const MIN_FREE_MB = Number(process.env.OLLAMA_MIN_FREE_MB) || 3500;
/**
 * CPU threads for the model. Not all of them: on this laptop a dead battery
 * leaves the charger alone to meet the power spike of every core boosting at
 * once, and twice the machine hard-rebooted ~40s into a read. Half the cores is
 * slower but draws far less, and leaves the desktop responsive.
 */
const NUM_THREAD = Number(process.env.OLLAMA_NUM_THREAD) || 3;
/** How long Ollama keeps the model loaded after a scan. "0" frees it at once. */
const KEEP_ALIVE = process.env.OLLAMA_KEEP_ALIVE ?? '0';

const BBOX = { type: 'array', items: { type: 'integer' }, minItems: 4, maxItems: 4 } as const;

const LOCAL_SCHEMA = {
  type: 'object',
  required: ['lines'],
  properties: {
    lines: {
      type: 'array',
      items: {
        type: 'object',
        required: ['text', 'bbox_2d', 'role', 'color', 'font', 'weight', 'italic', 'align', 'block', 'button', 'curved'],
        properties: {
          text: { type: 'string' },
          bbox_2d: BBOX,
          role: { type: 'string', enum: [...LINE_ROLES] },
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
                required: ['bbox_2d', 'color'],
                properties: { bbox_2d: BBOX, color: { type: 'string' } },
              },
            ],
          },
          curved: { type: 'boolean' },
        },
      },
    },
  },
} as const;

const LOCAL_PROMPT = `You are preparing this advertisement for a layer editor. Every line of advertising copy will be lifted off the image so a person can retype it, so I need to know exactly where each line is.

List every line of rendered text, in reading order, ONE ENTRY PER VISUAL LINE: a headline set on three lines is three entries. For each line:
  "text": the characters exactly as they appear, including punctuation and capitalisation.
  "bbox_2d": the tight box around this line's glyphs as [x1, y1, x2, y2] on a 0 to 1000 grid over the whole image (top-left corner, then bottom-right corner). Include ascenders and descenders; do not pad.
  "role": headline (the biggest attention-grabbing copy) | subhead | body | offer (price, discount, shipping, guarantee) | cta (a call to action, usually on a button) | legal (small print) | badge (text inside a seal, stamp or sticker) | logo (a brand wordmark) | product_label (printed on the product or its packaging) | ui (part of a phone screen or app) | other.
  "color": the glyph fill as #rrggbb.
  "font": sans | geometric_sans | condensed_sans | serif_display | serif_text | script.
  "weight": 100 to 900. "italic": true or false.
  "align": left, center or right.
  "block": lines that belong to one block of copy share a number; start at 1.
  "button": when the line is the label of a filled button or pill, {"bbox_2d": that shape's box on the same grid, "color": its fill as #rrggbb}; otherwise null.
  "curved": true when the line runs along an arc, is rotated, or is in perspective.

Report logos, text on the product and phone or app screens too, with their roles, so they can be left alone.`;

type Quad = [number, number, number, number];

/**
 * Asked for a 0..1000 grid, but a small model sometimes answers in fractions or
 * in pixels of the image it was shown. Pick the scale from the largest value.
 */
function scaleOf(boxes: Quad[], sent: { w: number; h: number }): { sx: number; sy: number } {
  const max = Math.max(0, ...boxes.flat());
  if (max <= 1) return { sx: 1, sy: 1 };
  if (max <= 1000) return { sx: 1000, sy: 1000 };
  return { sx: sent.w, sy: sent.h };
}

function quad(v: unknown): Quad | null {
  return Array.isArray(v) && v.length === 4 && v.every((n) => typeof n === 'number' && Number.isFinite(n))
    ? (v as Quad)
    : null;
}

function toBox(q: Quad, s: { sx: number; sy: number }) {
  const x0 = Math.min(q[0], q[2]) / s.sx;
  const y0 = Math.min(q[1], q[3]) / s.sy;
  const x1 = Math.max(q[0], q[2]) / s.sx;
  const y1 = Math.max(q[1], q[3]) / s.sy;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

/** Rewrite the local answer into the shape `normalizeLines` already validates. */
function toReadShape(raw: unknown, sent: { w: number; h: number }): { lines: unknown[] } {
  const list = raw && typeof raw === 'object' && Array.isArray((raw as { lines?: unknown }).lines)
    ? ((raw as { lines: Record<string, unknown>[] }).lines)
    : [];
  const quads: Quad[] = [];
  for (const o of list) {
    const q = quad(o?.bbox_2d);
    if (q) quads.push(q);
    const b = quad((o?.button as Record<string, unknown> | null)?.bbox_2d);
    if (b) quads.push(b);
  }
  const s = scaleOf(quads, sent);
  return {
    lines: list.map((o) => {
      if (!o || typeof o !== 'object') return o;
      const q = quad(o.bbox_2d);
      const btn = o.button as Record<string, unknown> | null;
      const bq = btn && typeof btn === 'object' ? quad(btn.bbox_2d) : null;
      return {
        ...o,
        box: q ? toBox(q, s) : null,
        button: bq ? { ...toBox(bq, s), color: btn?.color } : null,
      };
    }),
  };
}

/** Already loaded models cost nothing more to use, so only a cold load is checked. */
async function isLoaded(): Promise<boolean> {
  try {
    const res = await fetch(`${HOST}/api/ps`, { signal: AbortSignal.timeout(5000) });
    const { models } = (await res.json()) as { models?: { name?: string; model?: string }[] };
    return (models ?? []).some((m) => m.name === OLLAMA_MODEL || m.model === OLLAMA_MODEL);
  } catch {
    return false;
  }
}

export const ollamaReader: Reader = async (image) => {
  const freeMb = Math.round(freemem() / 2 ** 20);
  if (freeMb < MIN_FREE_MB && !(await isLoaded())) {
    throw new Error(
      `only ${freeMb} MB of memory is free and the local model needs about ${MIN_FREE_MB} MB to load. ` +
        'Close some apps and scan again.',
    );
  }

  const { data: jpeg, info } = await sharp(image)
    .resize({ width: READ_EDGE, height: READ_EDGE, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' })
    .jpeg({ quality: 90 })
    .toBuffer({ resolveWithObject: true });

  let res: Response;
  try {
    res = await fetch(`${HOST}/api/chat`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      body: JSON.stringify({
        model: OLLAMA_MODEL,
        stream: true,
        think: false,
        keep_alive: KEEP_ALIVE,
        format: LOCAL_SCHEMA,
        options: { temperature: 0, num_ctx: NUM_CTX, num_predict: NUM_CTX, num_thread: NUM_THREAD },
        messages: [{ role: 'user', content: LOCAL_PROMPT, images: [jpeg.toString('base64')] }],
      }),
    });
  } catch (err) {
    throw new Error(`Ollama is not reachable at ${HOST} (${(err as Error).message}). Is \`ollama serve\` running?`);
  }
  if (!res.ok || !res.body) {
    const body = await res.text().catch(() => '');
    throw new Error(`Ollama answered ${res.status}: ${body.slice(0, 300)}`);
  }

  // NDJSON: one object per line, the last one has `done: true` and the token counts.
  let text = '';
  let tail = '';
  let last: Record<string, unknown> = {};
  const decoder = new TextDecoder();
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    tail += decoder.decode(chunk, { stream: true });
    let nl: number;
    while ((nl = tail.indexOf('\n')) >= 0) {
      const line = tail.slice(0, nl).trim();
      tail = tail.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line) as Record<string, unknown>;
      if (typeof msg.error === 'string') throw new Error(`Ollama: ${msg.error}`);
      text += ((msg.message as { content?: string } | undefined)?.content) ?? '';
      if (msg.done) last = msg;
    }
  }
  if (last.done_reason === 'length') {
    throw new Error(`the reading was cut off at ${String(last.eval_count)} tokens`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error('the local reader returned output that is not JSON');
  }
  return {
    lines: normalizeLines(toReadShape(parsed, { w: info.width, h: info.height })),
    model: `ollama:${OLLAMA_MODEL}`,
    usage: { input: Number(last.prompt_eval_count) || 0, output: Number(last.eval_count) || 0 },
  };
};
