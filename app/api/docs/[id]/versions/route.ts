/**
 * POST /api/docs/[id]/versions — save an edit as the next version.
 *
 * Body: { baseVersionId, ops }              apply ops to the current version
 *    or { baseVersionId, restoreVersionId } make an earlier version current (undo, redo)
 *
 * `baseVersionId` is the version the editor was showing. If the document has
 * moved on since (another tab), the answer is 409 with the current version id
 * and nothing is saved. Ops that cannot apply answer 422 with the index of the
 * one that failed.
 *
 * GET — the history, newest first, without the documents.
 */
import { NextResponse } from 'next/server';
import { applyOps, opsSchema, OpError, type Op } from '@/lib/ad-doc/ops';
import { adDocSchema, type AdDoc } from '@/lib/ad-doc/types';
import { commitVersion, getVersion, listVersions, readMeta, StaleVersionError } from '@/lib/store';
import { isUuid } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const fail = (status: number, error: string, extra: Record<string, unknown> = {}) => NextResponse.json({ error, ...extra }, { status });

export async function POST(request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id)) return fail(404, 'Not found');
  const meta = await readMeta(params.id);
  if (!meta) return fail(404, 'Not found');
  if (meta.status !== 'ready' || !meta.currentVersionId) return fail(409, 'This document has not finished scanning');

  const body = (await request.json().catch(() => null)) as { baseVersionId?: unknown; ops?: unknown; restoreVersionId?: unknown } | null;
  if (!body || !isUuid(body.baseVersionId)) return fail(400, 'baseVersionId must be a version id');
  if (body.baseVersionId !== meta.currentVersionId) {
    return fail(409, 'This document changed since you opened it.', { currentVersionId: meta.currentVersionId });
  }

  let next: AdDoc;
  let ops: Op[] = [];
  if (body.restoreVersionId !== undefined) {
    if (!isUuid(body.restoreVersionId)) return fail(400, 'restoreVersionId must be a version id');
    const target = await getVersion(meta.id, body.restoreVersionId);
    if (!target) return fail(404, 'Version not found');
    next = adDocSchema.parse(target.doc);
  } else {
    const parsed = opsSchema.safeParse(body.ops);
    if (!parsed.success) return fail(400, `Invalid ops: ${parsed.error.issues[0].message}`);
    ops = parsed.data;
    const base = await getVersion(meta.id, meta.currentVersionId);
    if (!base) return fail(409, 'The current version could not be read');
    try {
      next = applyOps(base.doc, ops);
    } catch (err) {
      if (err instanceof OpError) return fail(422, err.message, { index: err.index });
      throw err;
    }
  }

  try {
    const version = await commitVersion({ id: meta.id, baseVersionId: body.baseVersionId, doc: next, ops, author: 'user' });
    return NextResponse.json({ version: { id: version.id, seq: version.seq, doc: version.doc } }, { status: 201 });
  } catch (err) {
    if (err instanceof StaleVersionError) return fail(409, err.message, { currentVersionId: err.currentVersionId });
    throw err;
  }
}

export async function GET(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id) || !(await readMeta(params.id))) return fail(404, 'Not found');
  const rows = await listVersions(params.id);
  return NextResponse.json({ versions: rows.map((r) => ({ id: r.id, seq: r.seq, author: r.author, ops: r.ops, createdAt: r.createdAt })) });
}
