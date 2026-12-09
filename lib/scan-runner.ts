/**
 * Runs a layer scan (lib/ad-doc/scan) in this server process: reads the
 * upload, scans it, writes the files under a fresh folder for this scan (so a
 * rescan never reuses a cached path) and makes the result the document's
 * current version. Progress lands on the document's meta, where the editor
 * polls it. A scan that dies with the server reads as interrupted.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { runScan } from './ad-doc/scan';
import { claudeReader, type Reader } from './ad-doc/scan/read';
import { ollamaReader } from './ad-doc/scan/read-ollama';
import { assetFile, commitVersion, readMeta, updateMeta, writeAsset, type DocMeta } from './store';

const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

const running = new Set<string>();

/** `READER=claude` uses the hosted reader (needs ANTHROPIC_API_KEY); anything else reads locally through Ollama. */
const useClaude = process.env.READER === 'claude';
const reader: Reader = useClaude ? claudeReader : ollamaReader;

export function isScanning(id: string): boolean {
  return running.has(id);
}

/** Start scanning a document in the background. Resolves once it is marked as scanning. */
export async function startScan(id: string): Promise<void> {
  if (running.has(id)) return;
  const meta = await readMeta(id);
  if (!meta) throw new Error('document not found');
  running.add(id);
  await updateMeta(id, { status: 'scanning', error: null, progress: { phase: 'preparing' } });
  void scan(meta).finally(() => running.delete(id));
}

async function scan(meta: DocMeta): Promise<void> {
  try {
    if (useClaude && !process.env.ANTHROPIC_API_KEY) throw new Error('ANTHROPIC_API_KEY is not set, so the copy cannot be read. Add it to .env.local.');
    const bytes = await fs.readFile(assetFile(meta.id, meta.upload) as string);
    const ext = meta.upload.split('.').pop() as string;
    const out = await runScan(bytes, {
      sourceImageId: meta.id,
      source: { ext, contentType: TYPES[ext] ?? 'application/octet-stream' },
      assetPrefix: randomUUID(),
      reader: async (img) => {
        try {
          return await reader(img);
        } catch (err) {
          throw new Error(`Reading the copy failed: ${(err as Error).message}`);
        }
      },
      onPhase: async (phase) => {
        await updateMeta(meta.id, { progress: { phase } });
      },
    });
    await updateMeta(meta.id, { progress: { phase: 'storing' } });
    for (const file of out.files) await writeAsset(meta.id, file.path, file.body);
    await commitVersion({ id: meta.id, baseVersionId: null, doc: out.doc, ops: [], author: 'scan' });
  } catch (err) {
    await updateMeta(meta.id, { status: 'failed', error: (err as Error).message, progress: null });
  }
}
