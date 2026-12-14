# Editorial Design System & Page Primitives

## Palette (Light Mode Default)

Every text token clears WCAG 4.5:1 against `#f5f5f5` paper.

| Role | Value | Usage |
|---|---|---|
| `paper` | `#f5f5f5` | Page background, SVG ground, opaque node/label masks |
| `surface` | `#ffffff` | Subtle lift for summary cards & tables (no `box-shadow`) |
| `ink` | `#2d3142` | Primary text, primary node stroke |
| `muted` | `#4f5d75` | Secondary text, default arrow stroke, store node stroke |
| `soft` | `#5a6580` | Sublabels, boundary labels, arrow labels |
| `rule` | `rgba(45,49,66,0.12)` | Hairline borders, section dividers, table rules |
| `rule-solid` | `#bfc0c0` | Stronger baselines, dashed zone borders |
| `accent` | `#bf4520` | Focal highlight — **1–2 elements max per SVG** |
| `accent-tint` | `rgba(191,69,32,0.08)` | Fill for focal boxes |
| `link` | `#2e5aa8` | External / HTTP / network arrows |

## Typography (3 Families, Load-Bearing Contrast)

Include in `<head>` (omit when `--offline` / zero-network is requested; the generic fallbacks hold layout with the 8px label padding):

```html
<link href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&family=Geist:wght@400;500;600&family=Geist+Mono:wght@400;500;600&display=swap" rel="stylesheet">
```

| Role | Family | Size / Weight | Usage |
|---|---|---|---|
| `title` / `h2` | `'Instrument Serif', Georgia, serif` | H1 `clamp(1.75rem, 2.8vw, 2.4rem)`, H2 `1.5rem`, weight `400` | Page & section titles |
| `body` / `node-name` | `'Geist', system-ui, sans-serif` | Body `15px` (`line-height: 1.65`), SVG node `12px` (`600`) | Prose & human-readable labels |
| `sublabel` | `'Geist Mono', ui-monospace, monospace` | SVG `9px` (`400`), HTML code `0.85em` | Paths, ports, CLI commands, types |
| `eyebrow` | `'Geist Mono', ui-monospace, monospace` | SVG `7–8px`, HTML `0.68rem`, `500`, tracked `0.16em–0.18em`, uppercase | Section numbers, type tags, legend |
| `arrow-label` | `'Geist Mono', ui-monospace, monospace` | SVG `8px`, `400`, tracked `0.06em` | Connector annotations |
| `callout` | `'Instrument Serif', Georgia, serif` | SVG `14px`, `italic`, `400` | Editorial marginalia only |

## Base Page CSS

SVGs sit directly on `#f5f5f5` paper—never wrap them in a card border or shadow. Preserve readability on narrow screens with `.diagram-container { overflow-x: auto; }` and `svg { min-width: <viewBox-width>px; }`, resetting `min-width: 0` in `@media print`.

```css
*, *::before, *::after { box-sizing: border-box; margin: 0; padding: 0; }
:root {
  --paper: #f5f5f5; --surface: #ffffff; --ink: #2d3142;
  --muted: #4f5d75; --soft: #5a6580;
  --rule: rgba(45,49,66,0.12); --rule-solid: #bfc0c0;
  --accent: #bf4520; --accent-tint: rgba(191,69,32,0.08); --link: #2e5aa8;
  --font-serif: 'Instrument Serif', Georgia, serif;
  --font-sans: 'Geist', system-ui, sans-serif;
  --font-mono: 'Geist Mono', ui-monospace, monospace;
}
body {
  font-family: var(--font-sans); font-size: 15px; line-height: 1.65;
  background: var(--paper); color: var(--ink);
  padding: 3rem 2rem 4rem;
}
.page { max-width: 1040px; margin: 0 auto; }
.eyebrow {
  font-family: var(--font-mono); font-size: 0.68rem; font-weight: 500;
  letter-spacing: 0.18em; text-transform: uppercase; color: var(--muted);
  margin-bottom: 0.5rem;
}
h1, h2 { font-family: var(--font-serif); font-weight: 400; letter-spacing: -0.02em; line-height: 1.15; }
h1 { font-size: clamp(1.75rem, 2.8vw, 2.4rem); margin-bottom: 0.75rem; }
h2 { font-size: 1.5rem; margin-bottom: 0.75rem; }
.lead, .prose p { max-width: 68ch; color: var(--muted); margin-bottom: 0.9rem; }
.prose p strong { color: var(--ink); font-weight: 600; }
code { font-family: var(--font-mono); font-size: 0.85em; color: var(--ink); background: rgba(45,49,66,0.06); padding: 0.1em 0.35em; border-radius: 3px; }
section { margin-top: 3rem; padding-top: 2rem; border-top: 1px solid var(--rule); }
figure { margin: 1.5rem 0; }
figcaption { font-size: 0.85rem; color: var(--soft); margin-top: 0.5rem; max-width: 72ch; }
.diagram-container { width: 100%; overflow-x: auto; }
.diagram-container svg { width: 100%; display: block; }
@media print {
  body { padding: 1rem; }
  .diagram-container { overflow-x: visible; }
  .diagram-container svg { min-width: 0 !important; }
}
```

## Multi-Section Primitives

### Asymmetric Summary / Contrast Strips
Never use 3 identical generic cards. Vary column widths (`grid-template-columns: 1.15fr 1fr 0.9fr` or `1.1fr 0.9fr` for 2-column contrasts, collapsing to `1fr` below `760px`), use `#ffffff` background, `1px solid var(--rule)`, `border-radius: 6px`, `padding: 1.15rem 1.25rem`, no `box-shadow`, and a `7px` status dot (`--accent`, `--ink`, `--link`, or `--muted`) beside the card heading.

### Editorial Tables
Wrap in `.table-wrap { overflow-x: auto; background: var(--surface); border: 1px solid var(--rule); border-radius: 6px; margin: 1.25rem 0; }`. Header cells use `Geist Mono`, `0.68rem`, uppercase, `letter-spacing: 0.12em`, `color: var(--soft)`, hairline bottom border. Body cells align top, `0.75rem 1rem` padding, `1px solid var(--rule)` row dividers.

### Summary Strips & Simple Bars (Quantities)
When showing quantities in an explainer:
- Keep summary strip rows to **label + bar + total** with nothing under the bar.
- At most 3 fills + 2 modifiers and a one-line legend; put detail in the sections below.

### Colophon Footer
Hairline top border (`margin-top: 3.5rem; padding-top: 1.25rem; border-top: 1px solid var(--rule)`), `Geist Mono`, `0.72rem`, `color: var(--soft)`.

## Word Budgets

| Slot | Budget |
|---|---|
| Page thesis / lead | 1–2 sentences |
| Section prose | ≤1 short paragraph (1–3 declarative sentences, <20 words each) |
| SVG node name | 1–3 words (no sentences) |
| SVG sublabel | 1 path/port/type or ≤4 words |
| SVG arrow label | 1–2 word verb (or exact CLI command on a boundary transition) |
| Italic callout | ≤8 words (1–2 short lines max) |
| Summary card item | 1 tight line; bold lead + concrete fact |
