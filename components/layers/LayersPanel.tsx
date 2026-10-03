'use client';

/**
 * The layers list, read like Photoshop's: front layer on top, each row with
 * its visibility, a thumbnail, a kind mark (T for text) and its name. Text
 * layers are named by their words until someone renames them (double-click
 * the name).
 */
import { useState } from 'react';
import { Eye, EyeOff, Image as ImageIcon, Type } from 'lucide-react';
import type { Op } from '@/lib/ad-doc/ops';
import type { RenderEnv } from '@/lib/ad-doc/render';
import type { AdDoc } from '@/lib/ad-doc/types';
import { cn } from '@/lib/utils';
import { LayerCanvas } from './LayerCanvas';
import { lightInk } from './Stage';

interface LayersPanelProps {
  doc: AdDoc;
  env: RenderEnv;
  tick: number;
  selected: string | null;
  onSelect: (layerId: string) => void;
  edit: (ops: Op[]) => void;
}

export function LayersPanel({ doc, env, tick, selected, onSelect, edit }: Readonly<LayersPanelProps>) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState('');
  const thumbW = 34;
  const thumbH = Math.round((thumbW * doc.h) / doc.w);

  const finish = (id: string) => {
    const name = draft.trim();
    const layer = doc.layers.find((l) => l.id === id);
    if (name && layer && name !== layer.name) edit([{ op: 'layer.rename', layer: id, name }]);
    setRenaming(null);
  };

  return (
    <nav aria-label="Layers" className="rounded-xl bg-white p-2 shadow-border">
      <p className="px-2 pb-1 pt-1 text-xxs font-semibold uppercase tracking-wide text-brand-slate/70">Layers</p>
      <ul className="space-y-0.5">
        {[...doc.layers].reverse().map((layer) => (
          <li key={layer.id}>
            <div
              className={cn(
                'flex items-center gap-2 rounded-md px-1.5 py-1 text-sm',
                selected === layer.id ? 'bg-brand-cream text-brand-forest' : 'text-brand-navy hover:bg-brand-cream/60',
              )}
            >
              <button
                type="button"
                className="hit-24 shrink-0 rounded p-0.5 text-brand-slate hover:text-brand-forest"
                aria-label={layer.hidden ? `Show ${layer.name}` : `Hide ${layer.name}`}
                onClick={() => edit([{ op: layer.hidden ? 'layer.show' : 'layer.hide', layer: layer.id }])}
              >
                {layer.hidden ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              </button>
              <span
                className="relative shrink-0 overflow-hidden rounded-sm outline outline-1 -outline-offset-1 outline-black/10"
                style={{ width: thumbW, height: thumbH, backgroundColor: lightInk(layer) ? '#27302b' : '#ece6dc' }}
              >
                <LayerCanvas doc={doc} layerId={layer.id} env={env} tick={tick} scale={thumbW / doc.w} className="absolute inset-0 h-full w-full" />
              </span>
              {layer.kind === 'text' ? (
                <Type className="h-3.5 w-3.5 shrink-0 text-brand-slate" aria-hidden />
              ) : layer.kind === 'image' ? (
                <ImageIcon className="h-3.5 w-3.5 shrink-0 text-brand-slate" aria-hidden />
              ) : null}
              {renaming === layer.id ? (
                <input
                  aria-label="Layer name"
                  autoFocus
                  className="min-w-0 flex-1 rounded border border-brand-sage/40 px-1 py-0.5 text-sm"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onBlur={() => finish(layer.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') finish(layer.id);
                    if (e.key === 'Escape') setRenaming(null);
                  }}
                />
              ) : (
                <button
                  type="button"
                  dir="auto"
                  className="min-w-0 flex-1 truncate text-start font-medium"
                  onClick={() => onSelect(layer.id)}
                  onDoubleClick={() => {
                    if (layer.kind === 'plate') return;
                    setDraft(layer.name);
                    setRenaming(layer.id);
                  }}
                  title={layer.kind === 'plate' ? layer.name : 'Double-click to rename'}
                >
                  {layer.name}
                </button>
              )}
              {layer.kind === 'text' && layer.live && (
                <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-brand-lime" title="Retypeset" />
              )}
            </div>
          </li>
        ))}
      </ul>
      <p className="px-2 pt-2 text-xxs text-brand-slate/70">{doc.layers.length} of 7 layers.</p>
    </nav>
  );
}
