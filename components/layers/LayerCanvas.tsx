'use client';

/**
 * One layer of a document drawn into a canvas by the shared renderer
 * (lib/ad-doc/render.ts). `scale` draws a smaller bitmap for thumbnails; the
 * planes of the stage use 1, so a layer is as sharp as the source.
 */
import { useEffect, useRef } from 'react';
import { drawDoc, drawLayer, type RenderEnv } from '@/lib/ad-doc/render';
import type { AdDoc } from '@/lib/ad-doc/types';

interface LayerCanvasProps {
  doc: AdDoc;
  /** A layer id, or null for the whole ad. */
  layerId: string | null;
  env: RenderEnv;
  /** Bumps whenever an image or a font has arrived, so the canvas redraws. */
  tick: number;
  scale?: number;
  /** The text layer being typed into on the canvas: drawn without its words. */
  editing?: string | null;
  className?: string;
}

export function LayerCanvas({ doc, layerId, env, tick, scale = 1, editing = null, className }: Readonly<LayerCanvasProps>) {
  const ref = useRef<HTMLCanvasElement>(null);
  const w = Math.max(1, Math.round(doc.w * scale));
  const h = Math.max(1, Math.round(doc.h * scale));

  useEffect(() => {
    const ctx = ref.current ? ref.current.getContext('2d') : null;
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    if (layerId) drawLayer(ctx, doc, layerId, env, { editing });
    else drawDoc(ctx, doc, env, { editing });
  }, [doc, layerId, env, tick, scale, editing]);

  return <canvas ref={ref} width={w} height={h} className={className} aria-hidden="true" />;
}
