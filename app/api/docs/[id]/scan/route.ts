/** POST /api/docs/[id]/scan — scan the uploaded image again (the old versions stay in history). */
import { NextResponse } from 'next/server';
import { startScan } from '@/lib/scan-runner';
import { readMeta } from '@/lib/store';
import { isUuid } from '@/lib/utils';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(_request: Request, { params }: { params: { id: string } }) {
  if (!isUuid(params.id) || !(await readMeta(params.id))) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  await startScan(params.id);
  return NextResponse.json({ docId: params.id, status: 'scanning' }, { status: 202 });
}
