/**
 * The faces the layer editor typesets with, self-hosted through next/font so
 * the canvas can use them (a canvas only draws with fonts the document has
 * loaded). The scan's reader maps whatever it sees onto one of these
 * (lib/ad-doc/scan/group.ts SCRIPT_FAMILY_FOR), and the editor measures the
 * real face against the scanned ink before setting anything.
 *
 * Every face has Latin. Heebo, Assistant and Frank Ruhl Libre carry Hebrew;
 * Cairo and Noto Naskh Arabic carry Arabic. Each face falls back, letter by
 * letter, to the face of its class in the scripts it lacks (serif to Frank
 * Ruhl Libre or Noto Naskh Arabic, sans to Heebo or Cairo), ahead of the
 * system fallback next/font adds, so Hebrew or Arabic typed into a Latin layer
 * comes out in a matching face rather than Times or Arial.
 *
 * Variable fonts carry every weight in one file; DM Serif Display ships 400 only.
 */
import {
  Assistant,
  Cairo,
  DM_Serif_Display,
  Frank_Ruhl_Libre,
  Heebo,
  Inter,
  Lora,
  Montserrat,
  Noto_Naskh_Arabic,
  Oswald,
  Playfair_Display,
} from 'next/font/google';
import type { FontFamily, Script } from '@/lib/ad-doc/types';

const inter = Inter({ subsets: ['latin'], display: 'swap' });
const montserrat = Montserrat({ subsets: ['latin'], style: ['normal', 'italic'], display: 'swap' });
const oswald = Oswald({ subsets: ['latin'], display: 'swap' });
const playfair = Playfair_Display({ subsets: ['latin'], style: ['normal', 'italic'], display: 'swap' });
const lora = Lora({ subsets: ['latin'], style: ['normal', 'italic'], display: 'swap' });
const dmSerif = DM_Serif_Display({ subsets: ['latin'], weight: '400', style: ['normal', 'italic'], display: 'swap' });
const heebo = Heebo({ subsets: ['hebrew', 'latin'], display: 'swap' });
const assistant = Assistant({ subsets: ['hebrew', 'latin'], display: 'swap' });
const frankRuhl = Frank_Ruhl_Libre({ subsets: ['hebrew', 'latin'], display: 'swap' });
const cairo = Cairo({ subsets: ['arabic', 'latin'], display: 'swap' });
const notoNaskh = Noto_Naskh_Arabic({ subsets: ['arabic', 'latin'], display: 'swap' });

export interface EditorFace {
  label: string;
  /** CSS font-family list: the face, the faces of its class for the scripts it lacks, then next/font's system fallback. */
  css: string;
  className: string;
  /** Weights the face really has; the picker offers only these. */
  weights: number[];
  italic: boolean;
  /** Right-to-left scripts the face has letters for. */
  scripts: Script[];
}

/** `css` with the first family of each of `extra` slotted in after its own first family. */
export function withFallbacks(css: string, ...extra: string[]): string {
  const [own, ...fallback] = css.split(',').map((f) => f.trim());
  return [own, ...extra.map((e) => e.split(',')[0].trim()), ...fallback].join(', ');
}

const SANS = { hebrew: heebo.style.fontFamily, arabic: cairo.style.fontFamily };
const SERIF = { hebrew: frankRuhl.style.fontFamily, arabic: notoNaskh.style.fontFamily };

export const EDITOR_FACES: Record<FontFamily, EditorFace> = {
  inter: { label: 'Inter (sans)', css: withFallbacks(inter.style.fontFamily, SANS.hebrew, SANS.arabic), className: inter.className, weights: [300, 400, 500, 600, 700, 800, 900], italic: false, scripts: [] },
  montserrat: { label: 'Montserrat (geometric)', css: withFallbacks(montserrat.style.fontFamily, SANS.hebrew, SANS.arabic), className: montserrat.className, weights: [300, 400, 500, 600, 700, 800, 900], italic: true, scripts: [] },
  oswald: { label: 'Oswald (condensed)', css: withFallbacks(oswald.style.fontFamily, SANS.hebrew, SANS.arabic), className: oswald.className, weights: [300, 400, 500, 600, 700], italic: false, scripts: [] },
  playfair: { label: 'Playfair Display (display serif)', css: withFallbacks(playfair.style.fontFamily, SERIF.hebrew, SERIF.arabic), className: playfair.className, weights: [400, 500, 600, 700, 800, 900], italic: true, scripts: [] },
  lora: { label: 'Lora (text serif)', css: withFallbacks(lora.style.fontFamily, SERIF.hebrew, SERIF.arabic), className: lora.className, weights: [400, 500, 600, 700], italic: true, scripts: [] },
  'dm-serif': { label: 'DM Serif Display', css: withFallbacks(dmSerif.style.fontFamily, SERIF.hebrew, SERIF.arabic), className: dmSerif.className, weights: [400], italic: true, scripts: [] },
  heebo: { label: 'Heebo (Hebrew sans)', css: withFallbacks(heebo.style.fontFamily, SANS.arabic), className: heebo.className, weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], italic: false, scripts: ['hebrew'] },
  assistant: { label: 'Assistant (Hebrew sans)', css: withFallbacks(assistant.style.fontFamily, SANS.arabic), className: assistant.className, weights: [200, 300, 400, 500, 600, 700, 800], italic: false, scripts: ['hebrew'] },
  'frank-ruhl': { label: 'Frank Ruhl Libre (Hebrew serif)', css: withFallbacks(frankRuhl.style.fontFamily, SERIF.arabic), className: frankRuhl.className, weights: [300, 400, 500, 600, 700, 800, 900], italic: false, scripts: ['hebrew'] },
  cairo: { label: 'Cairo (Arabic sans)', css: withFallbacks(cairo.style.fontFamily, SANS.hebrew), className: cairo.className, weights: [200, 300, 400, 500, 600, 700, 800, 900], italic: false, scripts: ['arabic'] },
  'noto-naskh': { label: 'Noto Naskh Arabic (Arabic serif)', css: withFallbacks(notoNaskh.style.fontFamily, SERIF.hebrew), className: notoNaskh.className, weights: [400, 500, 600, 700], italic: false, scripts: ['arabic'] },
};
