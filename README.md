# Image Layer Edits

Scan a flat ad image into editable layers, then edit its copy like Photoshop, without generating the picture again.

Drop in a PNG, JPEG or WebP. The copy is read off the pixels, each line is lifted off as its own raster, and the background is rebuilt behind it. You get a background plate plus up to six text layers that you can retype, restyle, move, resize, hide and export.

Ported as a standalone app from the "Strata" layer editor built for TAE Ad Studio. There is no database, no auth and no job queue: documents live as JSON and image files on disk.

## Run it

Needs Node 20 or later.

```bash
npm ci
cp .env.example .env.local   # then set ANTHROPIC_API_KEY
npm run dev                  # http://localhost:5030
```

`ANTHROPIC_API_KEY` is used for one call per scan: Claude reads which copy sits where, at about $0.02 per image. Everything else runs on your own machine. No fal or other image API is called anywhere.

## How a scan works (`lib/ad-doc/scan`)

1. **Read** (`read.ts`): Claude vision returns every line of copy with its box, colour, face class, weight, alignment and role, including product labels and logos, so those stay protected in the background.
2. **Separate** (`separate.ts`): each line's glyphs are found by closeness to the line's own ink colour, never by distance from a background model. Thin rules crossing the text are opened away. A line can reach past a reader box that falls short, which is common with right-to-left lines, and marks above or below the letters are kept (Arabic hamza and harakat, accents). Pieces from outside the box must sit on the line's own background. Each piece goes to the line whose box holds most of it.
3. **Rebuild** (`plate.ts`, `inpaint.ts`): the hole under each line is filled smoothly (background model plus a harmonic correction) on flat backgrounds, or with a PatchMatch content-aware fill on texture and photographs. The plate is the untouched source plus RGBA patches, so every pixel outside the copy stays byte-exact.
4. **Un-mix**: each line is stored as an RGBA raster against the rebuilt plate, so the stack recomposites to the original (checked in `verify`).
5. **Group** (`group.ts`): lines become text layers, one per block of copy, with paragraph breaks kept as blank lines. When there are more than six blocks, the blocks that look most alike are merged first.

## The editor (`components/layers`)

- **Stack view** (the default after a scan): the layers pulled apart in an isometric stack. Hovering raises a layer, and clicking opens it on its own with a rail of thumbnails.
- **Flat view**: click to select, drag to move, drag a corner to scale the type, double-click to type on the canvas, arrow keys to nudge (Shift moves 10px), Delete to hide, Ctrl/Cmd+Z and Ctrl/Cmd+Shift+Z to undo and redo.
- **Properties panel**:
  - Text.
  - Character: typeface, weight, size, leading, tracking, colour, italic.
  - Paragraph alignment (the block stays in place).
  - Button colour, position, and "Back to original".
- **Faces**: Inter, Montserrat, Oswald, Playfair Display, Lora and DM Serif Display. For Hebrew: Heebo, Assistant and Frank Ruhl Libre. For Arabic: Cairo and Noto Naskh Arabic. Right-to-left lines are drawn right to left. Hebrew or Arabic typed into a Latin layer falls back to the matching face of its class.
- On first open, each text layer is matched to the face that best covers its scanned glyphs (render and compare). The match is agreed across layers the reader described alike, then calibrated to the ink: size, tracking, leading and baseline.
- **Export PNG** renders through the same renderer as the screen and downloads the file.

All edits are ops (`lib/ad-doc/ops.ts`): `text.set`, `style.set`, `layer.move`, `layer.scale`, `layer.rename`, `layer.reset`, `layer.hide/show`, `pill.set` and `layer.calibrate`. People and agents use the same language. Versions are append-only, and a save from a stale version is refused (409) rather than overwriting.

## Storage

`DATA_DIR` (default `./data`, git-ignored):

```
docs/<id>/meta.json            status, scan progress, size, current version
docs/<id>/upload.<ext>         the image as uploaded
docs/<id>/versions/<v>.json    every version of the layer document
docs/<id>/<scan id>/...        plate, background patches, line rasters
```

## API

| Method and path | What it does |
| --- | --- |
| `GET /api/docs` | list documents |
| `POST /api/docs` | upload (multipart field `file`), starts the scan, returns `{ docId }` |
| `GET /api/docs/:id` | status, progress, current version, asset base |
| `DELETE /api/docs/:id` | delete a document and its files |
| `POST /api/docs/:id/scan` | scan again |
| `POST /api/docs/:id/versions` | `{ baseVersionId, ops }` or `{ baseVersionId, restoreVersionId }` |
| `GET /api/docs/:id/versions` | history |
| `GET /api/docs/:id/asset/*` | a document's files |

## Known limits

- Scans run inside the server process. Run it with `next dev` or `next start` on a normal Node server, not on serverless functions.
- Isolate and Erase (Figma-style lasso tools) are not included. Classic GrabCut and PatchMatch were not good enough on busy ads. Doing this well needs a segmentation model and an inpainting model hosted on our own server.
- `next@14.2.5` matches TAE Ad Studio, but npm flags it for the December 2025 Next.js security advisory. Upgrade to a patched 14.2.x release before exposing this beyond localhost.
