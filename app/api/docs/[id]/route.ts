/**
 * GET    /api/docs/[id] — the document as the editor needs it: status and scan
 *                         progress, the current version, and where its files are.
 * DELETE /api/docs/[id] — remove it and everything it wrote.
 */
import { NextResponse } from 'next/server';
import { DOC_VERSION } from '@/lib/ad-doc/types';
import { isScanning } from '@/lib/scan-runner';
import { deleteDoc, getVersion, readMeta, updateMeta } from '@/lib/store';
import { isUuid } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  let meta = await readMeta(params.id);
  if (!meta) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  // A scan this process is not running died with an earlier server.
  if (meta.status === 'scanning' && !isScanning(meta.id)) {
    meta = (await updateMeta(meta.id, { status: 'failed', error: 'The scan was interrupted. Scan again.', progress: null })) ?? meta;
  }
  let status = meta.status;
  let error = meta.error;
  let version = status === 'ready' && meta.currentVersionId ? await getVersion(meta.id, meta.currentVersionId) : null;
  if (version && version.doc.v !== DOC_VERSION) {
    status = 'failed';
    error = 'This image was scanned by an earlier version of the editor. Scan it again to edit it.';
    version = null;
  }
  return NextResponse.json({
    id: meta.id,
    name: meta.name,
    status,
    error,
    progress: meta.progress,
    version: version ? { id: version.id, seq: version.seq, doc: version.doc } : null,
    assetBase: `/api/docs/${meta.id}/asset/`,
    imageUrl: `/api/docs/${meta.id}/asset/${meta.upload}`,
    aspect: `${meta.w}:${meta.h}`,
  });
}

export async function DELETE(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id) || !(await readMeta(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await deleteDoc(params.id);
  return new NextResponse(null, { status: 204 });
}
