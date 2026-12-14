# SVG composition

## Pick the relationship first

| Reader's question | Show it with |
|---|---|
| What changed? | Aligned before/after views. Keep unchanged parts in place; highlight the difference. |
| What crosses a boundary? | A cutaway. Put things on the correct side and label only what crosses. |
| Who acts, and when? | Swimlanes with one time axis. Show a wait or handoff as space between events. |
| What depends on this? | A small dependency graph. Trace the affected branch and mute unaffected peers. |
| When does the outcome differ? | Paired traces that share a starting point. Mark the first divergence. |
| How much, or how uncertain? | Aligned bars, dots or intervals with a visible baseline and units. |

These are options, not a quota. Use a topology map when connections themselves are the answer. Use actual shapes when spatial structure matters.

Read the drawing literally against the source. A shared outline implies a shared space; adjacent steps suggest an order; an arrow asserts a relationship. Separate alternatives or independent instances. Distinguish the direction of a request from the direction of what returns. If identity matters, repeat a distinguishing mark at both ends. Fix misleading geometry in the drawing rather than explaining it away in a caption.

## Draw at reading size

- Start with the fewest marks that tell the story. Aim for 3–6 main elements. Split dense views rather than cramming in every detail. A box means an entity or boundary, not merely a word that needs emphasis.
- Use 15–16px semibold Geist for names, 12–13px Geist Mono for technical details, 12px for edge labels and 18px italic Instrument Serif for marginalia. Set `font-size` directly on each SVG text element. Use short names and verbs. Drop labels implied by position; avoid type tags that repeat the name.
- Lay out on a 4px grid. Budget 0.60em per sans character, 0.62em for mono and 1em for wide glyphs, plus tracking and at least 8px padding on each side. Allow extra space for capitals. Use thin strokes and restrained corners (4–6px).
- For schematic arrows use straight perpendicular ports at least 8px from corners, with rounded right-angle turns (8px radius). Fan multiple ports evenly. Keep paths distinct; route around unrelated nodes. These rules don't apply to data curves or physical shapes.
- Paint boundaries first, then paths, then labels and nodes. Put a short verb beside a path with 6–10px clearance. Keep the entire label background clear of lines and borders. Widen the gap rather than masking a boundary. Put an optional short italic note in open space, with a dashed leader ending on the one thing it explains.

## Make each figure stand alone

Use a unique prefix for every figure's IDs, including markers. Start each SVG with a title and a description giving the conclusion without relying on color. Keep text as text. Use explicit coordinates, simple shapes and straight or rounded segments for static inspection.

```html
<figure>
  <div class="diagram-container">
    <svg viewBox="0 0 640 240" style="min-width:640px" role="img" aria-labelledby="flow-title flow-desc" xmlns="http://www.w3.org/2000/svg">
      <title id="flow-title">Where the paths diverge</title>
      <desc id="flow-desc">Both paths start together; only the second repeats the final step.</desc>
      <!-- Draw the comparison here. -->
    </svg>
  </div>
</figure>
```

Prefer a compact or vertical composition that fits a split window. Match each SVG's inline minimum width to its viewBox width. Let only its wrapper scroll on narrower screens; reset for print. Avoid stretching a small drawing across a wide page.

```css
.diagram-container { max-width: 100%; overflow-x: auto; }
.diagram-container svg { display: block; width: 100%; height: auto; }
@media print {
  .diagram-container { overflow: visible; }
  .diagram-container svg { min-width: 0 !important; }
}
```
