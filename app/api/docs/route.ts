/**
 * GET  /api/docs  — every document, newest first.
 * POST /api/docs  — upload an image (multipart field `file`: PNG, JPEG or
 *                   WebP, up to 25MB). Creates its document and starts the
 *                   scan; answers 201 { docId } at once, the editor polls.
 */
import { NextResponse } from 'next/server';
import sharp from 'sharp';
import { startScan } from '@/lib/scan-runner';
import { createDoc, listDocs } from '@/lib/store';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const MAX_BYTES = 25 * 1024 * 1024;
const FORMATS: Record<string, string> = { png: 'png', jpeg: 'jpg', webp: 'webp' };

export async function GET() {
  const docs = await listDocs();
  return NextResponse.json({
    docs: docs.map((d) => ({
      id: d.id,
      name: d.name,
      status: d.status,
      w: d.w,
      h: d.h,
      createdAt: d.createdAt,
      thumbUrl: `/api/docs/${d.id}/asset/${d.upload}`,
    })),
  });
}

export async function POST(request: Request) {
  const form = await request.formData().catch(() => null);
  const file = form ? form.get('file') : null;
  if (!file || typeof file === 'string') return NextResponse.json({ error: 'Send the image as the form field "file".' }, { status: 400 });
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'The image is larger than 25MB.' }, { status: 413 });
  const bytes = Buffer.from(await file.arrayBuffer());
  const meta = await sharp(bytes).metadata().catch(() => null);
  const ext = meta && meta.format ? FORMATS[meta.format] : undefined;
  if (!meta || !ext || !meta.width || !meta.height) {
    return NextResponse.json({ error: 'Upload a PNG, JPEG or WebP image.' }, { status: 400 });
  }
  const doc = await createDoc({ name: file.name || `image.${ext}`, ext, bytes, w: meta.width, h: meta.height });
  await startScan(doc.id);
  return NextResponse.json({ docId: doc.id }, { status: 201 });
}
