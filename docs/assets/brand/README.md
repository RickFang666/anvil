# Anvil brand

The Anvil mark is a **forge**: a geometric anvil struck by a four-point spark.

- **The anvil** is the control plane — the steady surface everything is shaped on: sessions, rules, checkpoints, the gateway.
- **The spark** is the coding agent at work — Claude Code, Codex, Gemini CLI, OpenCode or Anvil's own agent — landing on the heel of the face.
- **The lit top facet** (pale gold face and horn over the deeper amber body) is hot metal: the craft of the thing, and the reason the mark still reads as one solid silhouette at 16 px.

The mark is drawn on a 64-unit grid with a 54-unit optical bounding box; the wordmark is custom
monoline lettering ("Anvil", stroke 10, round caps) so the logo never depends on a system font.

## Colours

| Token | Hex | Used for |
| --- | --- | --- |
| Amber 200 | `#fde68a` | Top-facet and spark gradient start (`logo-mark.svg`) |
| Amber 300 | `#fcd34d` | App-icon tile gradient start |
| Amber 400 | `#fbbf24` | Top-facet and spark gradient end; accent text on dark |
| Amber 500 | `#f59e0b` | **Primary brand accent**; body gradient start |
| Amber 600 | `#d97706` | Body gradient end; app-icon tile gradient end |
| Ink | `#09090b` | Mark on amber tiles; wordmark on light backgrounds |
| Wordmark (dark) | `#f4f4f5` | Wordmark on dark backgrounds |
| Surface | `#101013` / `#18181b` | Optional dark tiles, when the amber mark is used on a tile |
| Border | `#27272a` | Hairline around dark tiles / cards |

The amber mark (`logo-mark.svg`) is built for `#09090b`-family surfaces. On light backgrounds use
the tile mark (`app-icon.svg` / `logo-horizontal-light.svg`) or the single-colour mark
(`logo-mark-mono.svg`).

## Clear space and minimum size

- **Clear space:** keep at least the height of the spark (≈ 1/4 of the mark's height, 16 units on
  the 64 grid) clear on every side of the mark; around the horizontal lockup keep at least half the
  tile height clear.
- **Minimum sizes:** mark 16 px on screen (24 px preferred) / 8 mm in print; horizontal lockup
  96 px wide on screen / 28 mm in print. Below 24 px use the app icon (tile) rather than the bare
  amber mark — the tile gives the silhouette a stable edge on any background.
- **App icon grid:** the mark is 67.6 % of the tile width, centred; tile corner radius is 112/512
  (21.9 %). Keep that ratio when exporting new sizes.

## Files

| File | What it is | Where it is used |
| --- | --- | --- |
| `logo-mark.svg` | Faceted amber mark, transparent background, 64 × 64 viewBox | Dark surfaces, docs, decks, social |
| `logo-mark-mono.svg` | Single-colour mark (`currentColor`, black as `<img>`) | One-colour print, embeds, inline SVG, favicons in monochrome contexts |
| `app-icon.svg` | Amber rounded-square tile + ink mark, 512 × 512 | Source of truth for every icon |
| `logo-horizontal.svg` | Amber mark + light wordmark, transparent, 250 × 80 | Dark backgrounds (README dark mode, site header on dark) |
| `logo-horizontal-light.svg` | Tile mark + ink wordmark, transparent, 250 × 80 | Light backgrounds (README light mode, docs, print) |
| `logo-horizontal.png` | Light lockup at 600 × 192 (2× for a 300 px display width) | README light-mode fallback, places that cannot render SVG |
| `app-icon-512.png` … `app-icon-16.png` | App icon with transparent corners at 512/256/128/64/32/16 | Stores, docs, PWA/shortcuts, desktop icon source |
| `apple-touch-icon-180.png` | Opaque full-bleed 180 × 180 square (no baked corners — iOS masks it) | iOS home screen |
| `favicon.ico` | Multi-size ICO (16/32/48, PNG payloads) | Browser tabs, legacy fallback |

Copies kept in the product (do not edit independently — copy from here):

- `clients/web/public/favicon.svg`, `favicon.ico`, `apple-touch-icon.png` — web client, served under `/app/`
- `clients/desktop/shell/logo.svg` — desktop shell splash tile
- `clients/desktop/src-tauri/icons/icon.png` (512) and `icon.ico` (16/32/48/64/128/256) — desktop app icon
- `clients/web/src/components/Logo.tsx` — inline `LogoMark` and `LogoWordmark` for the web UI

## Usage rules

- **Don't** recolour, outline, add gradients or shadows to the mark; the amber gradient and lit
  facet are the mark. Use `logo-mark-mono.svg` when one colour is required.
- **Don't** stretch, squash, rotate or shear any logo file — scale proportionally.
- **Don't** place the amber mark on light, busy or low-contrast backgrounds; use the tile mark or
  the mono mark there.
- **Don't** redraw the wordmark in a system font, change its tracking, or set it in all caps.
- **Don't** remove or crop the spark, or rebuild the tile with a different corner radius.
- The mark is decorative next to the "Anvil" name (`aria-hidden`); when it stands alone, give it
  an accessible name ("Anvil").

## Colophon

Everything is vector, hand-clean (no embedded rasters). Icons and PNGs are rasterised from the SVGs
with a headless Chromium/Edge; `favicon.ico` and the desktop `icon.ico` carry PNG payloads at every
declared size. Licence: MIT, same as the project.
