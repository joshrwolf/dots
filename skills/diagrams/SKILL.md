---
name: diagrams
description: Create self-contained light-mode editorial HTML + inline SVG diagrams, architectural overviews, deep dives, and learning sheets. Use ONLY when the user explicitly asks for a diagram, visual, HTML explainer, visual deep dive, or learning sheet. Do NOT trigger for ordinary text explanations, quick overviews, or general questions unless a visual or diagram is explicitly requested.
---

# Diagrams & Visual Explainers

Produce self-contained, light-mode editorial HTML pages with hand-authored inline SVG diagrams—either a **single focused diagram** or a **multi-section architectural overview / deep dive** balancing concise prose, diagrams, summary strips, and tables.

Never draw a diagram as ASCII or box-drawing text art.

## Delivery

- Write one self-contained `.html` file to the path the user names, or default to `~/Documents/diagrams/<slug>/index.html`.
- Light theme only, unless the user explicitly asks for dark mode.
- Run the static checker before reporting completion:
  ```bash
  node <skill-dir>/scripts/check.mjs <file.html>
  ```
  Pass `--offline` if the user requested zero external requests (no Google Fonts `<link>`). Fix every finding until the checker exits `0`.
- **Never** open the file in a browser, launch headless Chrome/Playwright, or take screenshots to self-check. Report the output path and what the static checker verified; the user opens it.

## Choose the Format

- **Single diagram** (user asks for a diagram of X): eyebrow, `Instrument Serif` H1, optional one-sentence subtitle, one inline `<svg>` sitting directly on `#f5f5f5` paper, and a brief caption or asymmetric summary strip if helpful.
- **Architectural overview / deep dive / learning sheet** (user asks for a visual overview, deep dive, or explainer):
  1. **First viewport = the answer:** headline, 1–2 sentence thesis, overview SVG, and an optional asymmetric summary strip (`1.15fr 1fr 0.9fr`).
  2. **Focused sections (`01 · TOPIC`):** heading states the takeaway (*"Checks Never Activate Live State"*), not the label (*"Build System"*). Lead with the figure; follow with at most one tight 1–3 sentence paragraph (`max-width: 68ch`).
  3. **Living documents:** when the user asks follow-up questions about an existing sheet, answer in chat and amend the sheet by clarifying or zooming in on the relevant section/diagram—never append a Q&A log.

## Economy of Words

The diagram carries the structure; words exist only for what the picture cannot say (*why*, invariants, trade-offs, caveats).

- **Cut before explaining:** if a sentence describes boxes or arrows the reader can already see, delete it or turn it into a 2-word label or italic callout inside the SVG.
- **Tight SVG text:** 1–3 word node names, concise mono sublabels (path, port, or ≤4 words), 1–2 word arrow verbs (verbatim CLI commands allowed on boundary transitions), italic callouts ≤8 words. Never put sentences inside boxes.
- **Declarative prose, zero filler:** active voice, present tense, mostly <20 words per sentence. Ban throat-clearing (*"In this section we examine..."*, *"It is worth noting that..."*) and hedging. Every number carries its comparison in the same sentence (denominator, baseline, or target). Use a compact table instead of prose when comparing 3+ items.

## Authoring Rules

Read [design](references/design.md) for the exact palette, 3-font typography, and HTML/CSS primitives, and [svg-grammar](references/svg-grammar.md) for the mechanical SVG rules and pattern recipes.

- **Ground every claim:** never invent numbers, components, or quotes; read the code/docs first and mark unknowns explicitly.
- **Delete before adding:** target ≤9 nodes and ≤12 arrows per SVG. Past that, split into overview + detail figures.
- **One focal accent (`#bf4520`):** at most 1–2 focal elements per SVG. Use `#2e5aa8` for external/network arrows and keep everything else in ink/muted/soft neutrals. No shadows, gradients, neon, or rainbow fills.
- **Compute geometry upfront on the 4px grid:**
  - Every structural rect origin, width, height, and gap is divisible by 4.
  - Z-order: `paper bg → zones → arrows → arrow-label masks & labels → opaque paper node masks → node boxes & text → italic-serif callouts`.
  - Orthogonal connectors only (`r=8` elbows, perpendicular ports ≥8px from corners, `L * k / (N + 1)` port fanning).
  - Arrow labels sit on opaque `#f5f5f5` masks with a **6–10px gap** off the connector stroke.
  - Size every box and label mask using the per-character width budget (`0.60em` sans, `0.62em` mono, `1.0em` wide/CJK) plus ≥8px horizontal padding.
  - Every `<svg>` needs `role="img"`, `aria-labelledby`, `<title>` as first child, `<desc>`, and unique prefixed IDs across the whole HTML document (`<slug>-title`, `<slug>-desc`, `<slug>-arrow`).
