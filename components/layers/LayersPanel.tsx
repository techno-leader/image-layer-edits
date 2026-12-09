'use client';

/**
 * The layers list, read like Photoshop's: front layer on top, each row with
 * its visibility, a thumbnail, a kind mark (T for text) and its name. Text
 * layers are named by their words until someone renames them (double-click
 * the name).
 */
import { useState } from 'react';
import { Icon } from '@/components/ui/icon';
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
    <nav aria-label="Layers" className="panel p-2">
      <p className="label flex items-center justify-between px-2 pb-2 pt-1">
        Layers <span className="val">{doc.layers.length}/7</span>
      </p>
      <ul className="grid grid-cols-1 gap-0.5">
        {[...doc.layers].reverse().map((layer) => (
          <li key={layer.id}>
            <div className="row" aria-current={selected === layer.id}>
              <button
                type="button"
                className="icon-btn"
                aria-label={layer.hidden ? `Show ${layer.name}` : `Hide ${layer.name}`}
                onClick={() => edit([{ op: layer.hidden ? 'layer.show' : 'layer.hide', layer: layer.id }])}
              >
                <Icon name={layer.hidden ? 'eye-slash' : 'eye'} />
              </button>
              <span
                className={cn('relative shrink-0 overflow-hidden rounded-xs border border-line-2', lightInk(layer) ? 'bg-ink' : 'bg-surface-2')}
                style={{ width: thumbW, height: thumbH }}
              >
                <LayerCanvas doc={doc} layerId={layer.id} env={env} tick={tick} scale={thumbW / doc.w} className="absolute inset-0 h-full w-full" />
              </span>
              {layer.kind === 'text' ? (
                <Icon name="text-t" className="text-ink-3" />
              ) : layer.kind === 'image' ? (
                <Icon name="image" className="text-ink-3" />
              ) : null}
              {renaming === layer.id ? (
                <input
                  aria-label="Layer name"
                  autoFocus
                  className="input min-w-0 flex-1"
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
                  className="min-h-[44px] min-w-0 flex-1 truncate text-start"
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
              {layer.kind === 'text' && layer.live && <span className="h-1.5 w-1.5 shrink-0 rounded-pill bg-ink" title="Retypeset" />}
            </div>
          </li>
        ))}
      </ul>
    </nav>
  );
}
