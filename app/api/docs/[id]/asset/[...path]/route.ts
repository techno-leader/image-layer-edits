/**
 * GET /api/docs/[id]/asset/<path> — one of a document's files (the upload, the
 * plate, its patches, the line rasters). Same origin, so the editor's canvas
 * stays exportable. Scan paths are unique per scan, so they cache for good.
 */
import { promises as fs } from 'node:fs';
import { NextResponse } from 'next/server';
import { assetFile } from '@/lib/store';
import { isUuid } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const SAFE_PATH = /^[a-z0-9-]+(?:\/[a-z0-9_-]+)*\.(png|jpe?g|webp)$/i;
const TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp' };

export async function GET(_request: Request, { params }: { params: { id: string; path: string[] } }) {
  const rel = params.path.join('/');
  if (!isUuid(params.id) || !SAFE_PATH.test(rel)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const file = assetFile(params.id, rel);
  if (!file) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  let body: Buffer;
  try {
    body = await fs.readFile(file);
  } catch {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  const ext = (rel.split('.').pop() as string).toLowerCase();
  return new NextResponse(new Uint8Array(body), {
    headers: {
      'Content-Type': TYPES[ext],
      'Cache-Control': rel.startsWith('upload.') ? 'private, max-age=60' : 'private, max-age=31536000, immutable',
    },
  });
}
