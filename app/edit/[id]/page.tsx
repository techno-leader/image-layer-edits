import { notFound } from 'next/navigation';
import { LayerEditor } from '@/components/layers/LayerEditor';
import { readMeta } from '@/lib/store';
import { isUuid } from '@/lib/utils';

export const dynamic = 'force-dynamic';

export default async function EditPage({ params }: { params: { id: string } }) {
  if (!isUuid(params.id)) notFound();
  const meta = await readMeta(params.id);
  if (!meta) notFound();
  return (
    <LayerEditor
      docId={meta.id}
      name={meta.name}
      imageUrl={`/api/docs/${meta.id}/asset/${meta.upload}`}
      aspect={`${meta.w}:${meta.h}`}
      back={{ href: '/', label: 'All images' }}
    />
  );
}
