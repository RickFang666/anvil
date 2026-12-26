# Anvil UI design

Dark `#09090b` surfaces, amber `#f59e0b` as the single action colour, zinc borders, crisp
developer-tool density. The design tokens live in one place — the `@theme static` block at the top of
[`clients/web/src/styles.css`](../clients/web/src/styles.css) — so the chat workspace and the gateway
console cannot drift apart. Surfaces step `surface-0` `#09090b` → `surface-1` `#101013` →
`surface-2` `#18181b` → `surface-3` `#27272a`; text steps `fg` `#f4f4f5` → `fg-muted` `#a1a1aa` →
`fg-subtle` `#90909a`; amber is `accent` `#f59e0b`, `accent-hover` `#fbbf24`, `accent-fg` `#fcd34d`,
`accent-ink` `#09090b`.

## Brand / Logo

The Anvil mark is a **forge**: a geometric anvil struck by a four-point spark. The anvil is the
control plane — the steady surface sessions, rules, checkpoints and the gateway are shaped on; the
spark is the coding agent at work landing on the heel of the face. The pale-gold face and horn over
the deeper amber body (the lit top facet) read as hot metal and keep the mark a single solid
silhouette down to 16 px. The wordmark is custom monoline lettering ("Anvil", stroke 10, round caps)
so no logo file depends on a system font.

- **Grid:** mark drawn on a 64-unit grid, 54-unit optical bounding box; app icon tile radius is
  112/512 (21.9 %), mark is 67.6 % of the tile width, centred.
- **Colours:** Amber 200 `#fde68a` → Amber 400 `#fbbf24` (lit face, horn and spark); Amber 500
  `#f59e0b` → Amber 600 `#d97706` (body and waist); Amber 300 `#fcd34d` → Amber 600 `#d97706` (app
  icon tile); Ink `#09090b` (mark on amber tiles, wordmark on light); wordmark on dark `#f4f4f5`.
- **Clear space:** at least the height of the spark (≈ 1/4 of the mark height, 16 units on the
  64 grid) on every side of the mark; at least half the tile height around the horizontal lockup.
- **Minimum sizes:** mark 16 px on screen (24 px preferred) / 8 mm print; horizontal lockup 96 px
  wide / 28 mm. Below 24 px use the app-icon tile, not the bare amber mark.
- **File map** (all under [`docs/assets/brand/`](assets/brand/); full guide in
  [`docs/assets/brand/README.md`](assets/brand/README.md)):
  - `logo-mark.svg` — faceted amber mark, transparent (dark surfaces); `logo-mark-mono.svg` —
    single-colour `currentColor` mark.
  - `app-icon.svg` — amber rounded-square tile + ink mark (source for every icon);
    `app-icon-{512,256,128,64,32,16}.png`, `apple-touch-icon-180.png` (opaque, full-bleed for iOS),
    `favicon.ico` (16/32/48).
  - `logo-horizontal.svg` (dark backgrounds: amber mark + light wordmark),
    `logo-horizontal-light.svg` (light backgrounds: tile mark + ink wordmark),
    `logo-horizontal.png` (600 × 192 light lockup for README fallback).
  - In the product: `clients/web/public/{favicon.svg,favicon.ico,apple-touch-icon.png}` linked from
    `clients/web/index.html` (served under `/app/`); `clients/web/src/components/Logo.tsx`
    (`LogoMark`, `LogoWordmark`); `clients/desktop/shell/logo.svg` for the shell tile;
    `clients/desktop/src-tauri/icons/icon.{png,ico}`; `docs/assets/social-preview.{svg,png}`.
- **Don't:** recolour, outline, add effects, stretch, squash, rotate or shear any logo file; don't
  redraw the wordmark in a system font; don't place the bare amber mark on light or busy backgrounds
  (use the tile mark or `logo-mark-mono.svg`); don't drop or crop the spark. The mark is decorative
  beside the "Anvil" name (`aria-hidden`); when it stands alone, give it an accessible name.
