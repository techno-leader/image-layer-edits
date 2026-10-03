/**
 * Documents on disk, one folder each under DATA_DIR/docs/<id>/:
 *
 *   meta.json              name, status, progress, size, current version
 *   upload.<ext>           the image as uploaded
 *   versions/<id>.json     every version of the layer document, append-only
 *   <scan id>/...          the files a scan wrote (plate, patches, line rasters)
 *
 * A save names the version it started from and only lands if that is still
 * the current one, so a second tab can never quietly overwrite work. Writes to
 * one document are serialised in-process; meta is replaced atomically.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import type { Op } from './ad-doc/ops';
import type { AdDoc } from './ad-doc/types';

export const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(process.cwd(), 'data'));
const DOCS = path.join(DATA_DIR, 'docs');

export type DocStatus = 'scanning' | 'ready' | 'failed';

export interface DocMeta {
  id: string;
  /** The uploaded file's name, for the list. */
  name: string;
  status: DocStatus;
  error: string | null;
  progress: { phase: string } | null;
  /** The upload, relative to the document's folder. */
  upload: string;
  w: number;
  h: number;
  currentVersionId: string | null;
  lastSeq: number;
  createdAt: string;
  updatedAt: string;
}

export interface VersionRow {
  id: string;
  seq: number;
  author: 'scan' | 'user';
  ops: Op[];
  createdAt: string;
  doc: AdDoc;
}

/** A save that started from a version that is no longer current. */
export class StaleVersionError extends Error {
  constructor(readonly currentVersionId: string | null) {
    super('This document changed since you opened it.');
    this.name = 'StaleVersionError';
  }
}

const ID = /^[0-9a-f-]{36}$/i;

function docDir(id: string): string {
  if (!ID.test(id)) throw new Error('bad document id');
  return path.join(DOCS, id);
}

/** An asset path inside a document's folder; null when it would step outside it. */
export function assetFile(id: string, rel: string): string | null {
  const dir = docDir(id);
  const full = path.resolve(dir, rel);
  return full.startsWith(dir + path.sep) ? full : null;
}

async function writeAtomic(file: string, body: string | Buffer): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(tmp, body);
  await fs.rename(tmp, file);
}

// One write at a time per document.
const locks = new Map<string, Promise<unknown>>();
function serialised<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const prev = locks.get(id) ?? Promise.resolve();
  const next = prev.then(fn, fn);
  locks.set(
    id,
    next.catch(() => undefined),
  );
  return next;
}

export async function readMeta(id: string): Promise<DocMeta | null> {
  try {
    return JSON.parse(await fs.readFile(path.join(docDir(id), 'meta.json'), 'utf8')) as DocMeta;
  } catch {
    return null;
  }
}

async function writeMeta(meta: DocMeta): Promise<void> {
  await writeAtomic(path.join(docDir(meta.id), 'meta.json'), JSON.stringify({ ...meta, updatedAt: new Date().toISOString() }, null, 1));
}

export function updateMeta(id: string, patch: Partial<DocMeta>): Promise<DocMeta | null> {
  return serialised(id, async () => {
    const meta = await readMeta(id);
    if (!meta) return null;
    const next = { ...meta, ...patch };
    await writeMeta(next);
    return next;
  });
}

export async function listDocs(): Promise<DocMeta[]> {
  let names: string[] = [];
  try {
    names = await fs.readdir(DOCS);
  } catch {
    return [];
  }
  const metas = await Promise.all(names.filter((n) => ID.test(n)).map(readMeta));
  return metas.filter((m): m is DocMeta => m !== null).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

export async function createDoc(args: { name: string; ext: string; bytes: Buffer; w: number; h: number }): Promise<DocMeta> {
  const id = randomUUID();
  const upload = `upload.${args.ext}`;
  await writeAtomic(path.join(docDir(id), upload), args.bytes);
  const now = new Date().toISOString();
  const meta: DocMeta = {
    id,
    name: args.name.slice(0, 200),
    status: 'scanning',
    error: null,
    progress: null,
    upload,
    w: args.w,
    h: args.h,
    currentVersionId: null,
    lastSeq: 0,
    createdAt: now,
    updatedAt: now,
  };
  await writeMeta(meta);
  return meta;
}

export async function deleteDoc(id: string): Promise<void> {
  await serialised(id, () => fs.rm(docDir(id), { recursive: true, force: true }));
}

export async function writeAsset(id: string, rel: string, body: Buffer): Promise<void> {
  const file = assetFile(id, rel);
  if (!file) throw new Error(`asset path outside the document: ${rel}`);
  await writeAtomic(file, body);
}

export async function getVersion(id: string, versionId: string): Promise<VersionRow | null> {
  if (!ID.test(versionId)) return null;
  try {
    return JSON.parse(await fs.readFile(path.join(docDir(id), 'versions', `${versionId}.json`), 'utf8')) as VersionRow;
  } catch {
    return null;
  }
}

/** Newest first, without the documents. */
export async function listVersions(id: string): Promise<Array<Omit<VersionRow, 'doc'>>> {
  let names: string[] = [];
  try {
    names = await fs.readdir(path.join(docDir(id), 'versions'));
  } catch {
    return [];
  }
  const rows = await Promise.all(names.filter((n) => n.endsWith('.json')).map((n) => getVersion(id, n.slice(0, -5))));
  return rows
    .filter((r): r is VersionRow => r !== null)
    .sort((a, b) => b.seq - a.seq)
    .map(({ doc: _doc, ...rest }) => rest);
}

/**
 * Save `doc` as the next version. With a `baseVersionId` the save only lands
 * if that is still current (StaleVersionError otherwise); a scan passes null
 * and simply becomes current. The document is ready afterwards.
 */
export function commitVersion(args: {
  id: string;
  baseVersionId: string | null;
  doc: AdDoc;
  ops: Op[];
  author: VersionRow['author'];
}): Promise<VersionRow> {
  return serialised(args.id, async () => {
    const meta = await readMeta(args.id);
    if (!meta) throw new Error('document not found');
    if (args.baseVersionId !== null && args.baseVersionId !== meta.currentVersionId) throw new StaleVersionError(meta.currentVersionId);
    const row: VersionRow = {
      id: randomUUID(),
      seq: meta.lastSeq + 1,
      author: args.author,
      ops: args.ops,
      createdAt: new Date().toISOString(),
      doc: args.doc,
    };
    await writeAtomic(path.join(docDir(args.id), 'versions', `${row.id}.json`), JSON.stringify(row));
    await writeMeta({ ...meta, lastSeq: row.seq, currentVersionId: row.id, status: 'ready', error: null, progress: null });
    return row;
  });
}
