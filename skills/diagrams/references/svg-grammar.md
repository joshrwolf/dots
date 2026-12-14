# SVG Authoring Grammar & Core Patterns

## Accessible SVG Contract (Per `<svg>`)

1. `<svg viewBox="0 0 W H" style="min-width: Wpx" xmlns="http://www.w3.org/2000/svg" role="img" aria-labelledby="<slug>-title <slug>-desc">`
2. `<title id="<slug>-title">` is the **first child** of `<svg>`, before `<defs>`.
3. `<desc id="<slug>-desc">` immediately follows `<title>` with one sentence describing *what the diagram shows* (never narrate boxes).
4. Prefix all IDs per SVG (`<slug>-title`, `<slug>-desc`, `<slug>-arrow`, `<slug>-arrow-accent`, `<slug>-arrow-link`). Never reuse an `id` across multiple SVGs in one page.

## 4px Grid & Z-Order

All structural node/zone/mask origins, widths, heights, and gaps are multiples of `4`.

Paint strictly in this order so lines never bleed through boxes and labels stay crisp:
1. Paper background: `<rect width="100%" height="100%" fill="#f5f5f5"/>`
2. Zones / containers (flat fills or dashed outlines)
3. Connectors (`<line>` / `<path>` with `marker-end`)
4. Arrow-label opaque `#f5f5f5` masks + label `<text>`
5. Opaque `#f5f5f5` node masks + styled node `<rect>` + `rx=2` type tag + node name + sublabel
6. Italic-serif marginalia callouts (margin text + dashed Bézier leader + `r=2` landing dot)
7. Optional bottom legend strip (below a hairline separator)

## Markers (Prefix `id` Per SVG)

```svg
<defs>
  <marker id="p-arrow" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
    <polygon points="0 0, 8 3, 0 6" fill="#4f5d75"/>
  </marker>
  <marker id="p-arrow-accent" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
    <polygon points="0 0, 8 3, 0 6" fill="#bf4520"/>
  </marker>
  <marker id="p-arrow-link" markerWidth="8" markerHeight="6" refX="7" refY="3" orient="auto">
    <polygon points="0 0, 8 3, 0 6" fill="#2e5aa8"/>
  </marker>
</defs>
```

## Six Connector Rules

1. **Orthogonal only (`r=8` elbows).** Use `<line>` only when endpoints share `x` or `y`. For bends, use quarter-arc elbows with `r=8` (e.g., going right then down from `(x1,y1)` via corner `(cx,y1)` to `(cx,y2)`: `M x1 y1 L (cx-8) y1 Q cx y1 cx (y1+8) L cx y2`). Never draw diagonal connectors.
2. **Perpendicular ports, ≥8px from corners.** A connector leaves/enters a top/bottom edge vertically and a left/right edge horizontally, never riding along the border or touching a corner.
3. **Fan shared edges.** For `N` connectors on an edge of length `L`, place port `k` (`1..N`) at `L * k / (N + 1)` with ≥12px between parallel runs.
4. **No stacked connectors.** Never overlap two connector strokes; offset parallel lines by ≥12px or restructure the layout.
5. **Don't cross unrelated boxes.** Reroute around intervening nodes. Only if unavoidable (a cross-cutting horizontal band), use `stroke-dasharray="4,3"` and place the label on the visible segment.
6. **Mask clearance (6–10px off the line, clear of nodes).** Every arrow label gets an opaque `#f5f5f5` `<rect>` behind it positioned **6–10px away** from the connector stroke (never covering the stroke) and completely clear of any node box painted after it.

## Node Box & Width Budget

| Node role | Fill | Stroke |
|---|---|---|
| `focal` (1–2 max) | `rgba(191,69,32,0.08)` | `#bf4520` (`stroke-width="1.2"`) |
| `service` / default | `#ffffff` | `#2d3142` (`stroke-width="1"`) |
| `store` | `rgba(45,49,66,0.05)` | `#4f5d75` (`stroke-width="1"`) |
| `external` | `rgba(45,49,66,0.03)` | `rgba(45,49,66,0.30)` (`stroke-width="1"`) |
| `zone` / dashed | `rgba(45,49,66,0.02)` | `rgba(45,49,66,0.28)` (`stroke-dasharray="4,3"`) |

```svg
<!-- Opaque paper mask prevents connectors bleeding through translucent fills -->
<rect x="X" y="Y" width="W" height="H" rx="6" fill="#f5f5f5"/>
<rect x="X" y="Y" width="W" height="H" rx="6" fill="#ffffff" stroke="#2d3142" stroke-width="1"/>
<!-- Optional rectangular type tag (rx=2, never a pill) -->
<rect x="X+8" y="Y+8" width="36" height="12" rx="2" fill="none" stroke="rgba(45,49,66,0.35)" stroke-width="0.8"/>
<text x="X+26" y="Y+17" fill="#5a6580" font-size="7" font-family="'Geist Mono', ui-monospace, monospace" text-anchor="middle" letter-spacing="0.08em">CLI</text>
<!-- Name + technical sublabel -->
<text x="CX" y="CY+4" fill="#2d3142" font-size="12" font-weight="600" font-family="'Geist', system-ui, sans-serif" text-anchor="middle">Order Service</text>
<text x="CX" y="CY+20" fill="#4f5d75" font-size="9" font-family="'Geist Mono', ui-monospace, monospace" text-anchor="middle">grpc :8080</text>
```

**Width budget (checked statically):**
- Latin/ASCII: `0.60em` per char for `Geist` sans, `0.62em` per char for `Geist Mono` (plus any `letter-spacing` per char). Wide/CJK characters: `1.0em`.
- Add at least `16px` total horizontal padding (`8px` per side) and round box/mask widths up to the next multiple of `4`.
- **Arrow labels:** prefer concise uppercase verbs (≤14 chars, `8px` mono). For boundary transitions where an exact CLI command carries the meaning (e.g., `mise bootstrap --only dotfiles`), lowercase mono at `8–9px` is fine—just size its `#f5f5f5` mask rect using the `0.62em` budget and keep the 6–10px stroke gap.

## Italic-Serif Editorial Callout (Max 2 Per SVG)

Place in open margins (never inside the active node/arrow area, and never landing inside an arrow-label mask):

```svg
<text x="960" y="36" fill="#2d3142" font-size="14" font-style="italic"
      font-family="'Instrument Serif', Georgia, serif" text-anchor="end">outbound only — no inbound Mac ports</text>
<path d="M 860 44 Q 780 96 680 144" fill="none" stroke="rgba(45,49,66,0.40)" stroke-width="1" stroke-dasharray="4,3"/>
<circle cx="680" cy="144" r="2" fill="#2d3142"/>
```

## Six Core Compositional Patterns

1. **Architecture / Topology:** Left-to-right or hub-and-spoke tiers, 2–3 flat zones, ≤9 nodes, 1–2 focal coral nodes, `#2e5aa8` link arrows for network calls, dashed zone for out-of-band/local-only components.
2. **Flow / Pipeline:** Single left-to-right (or top-to-bottom) spine of ≤6 stages; put branch/error paths on a clean parallel rail below with `stroke-dasharray="5,4"`.
3. **Sequence:** ≤5 actor headers at top, vertical dashed lifelines (`stroke="rgba(45,49,66,0.22)"`), solid right-pointing request arrows, dashed left-pointing return arrows, 1 focal exchange highlighted in coral.
4. **Tiered Boundaries / Stack:** 3–5 horizontal bands separated by `56–68px` boundary corridors with dashed horizontal walls (`stroke-dasharray="5,4"`), downward promotion arrows carrying exact transition commands, and optional internal two-column dividers inside wide bands.
5. **State / Lifecycle:** ≤7 states arranged in a clean progression or 2-row loop; solid transitions for normal progress, dashed for retry/cancel, coral for the focal/terminal state.
6. **Data / Comparison:** Horizontal sorted bars, summary strips (label + bar + total), or small-multiple 2×2 / 1×3 mini-diagrams sharing identical coordinates so differences jump out.
