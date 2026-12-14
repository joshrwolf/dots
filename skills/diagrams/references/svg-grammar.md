# SVG primitives

Use the same mark for the same role across views. Pick primitives for their meaning, not for novelty.

| Mark | Meaning and construction |
|---|---|
| Node | One named entity. Start with a 32px row or 48px for name plus one detail. Align peers. Don't box every label. |
| Boundary | A real scope. Use a quiet outline with a named inset header. Leave room for ports. Nest only when membership is true. |
| Connector | One stated relationship. Put the arrowhead at the receiver or prerequisite. Use a distinct return or indirect style and explain it where ambiguous. |
| Lane | A shared actor, stage or clock. Align headers and events to the same tracks. Use hairlines rather than a box per cell. |
| Point or tick | A value, event or reference. Start with a 4–6px radius; use smaller equal marks for dense counts. Distinguish filled and open marks in words. |
| Span | An interval between endpoints. Use thin strokes with end caps for ranges, width on a shared time axis for duration. |
| Annotation | Short direct label near its target. Use a fine leader only when proximity is ambiguous. |

Read the drawing literally against the source. A shared outline implies a shared space; adjacent steps suggest an order; an arrow asserts a relationship. Separate alternatives or independent instances. Distinguish the direction of a request from the direction of what returns. If identity matters, repeat a distinguishing mark at both ends. Fix misleading geometry in the drawing rather than explaining it away in a caption.

## Draw at reading size

- Set the viewBox from the content. Around 640px wide fits a typical 720px split after margins and scrollbar. Use wider space only if the relationship needs it. Split a dense graph at a handoff, repeating that anchor in both views.
- Use 15–16px semibold Geist for names, 12–13px Geist Mono for technical details, 12–14px for edge and axis labels. Set `font-size` directly on each SVG text element. Use short names and verbs. Drop labels implied by position; avoid type tags that repeat the name.
- Lay out on a 4px grid. Budget 0.60em per sans character, 0.62em for mono and 1em for wide glyphs, plus tracking and at least 8px padding on each side. Allow extra space for capitals. Use thin strokes and restrained corners (4–6px).
- For schematic arrows use straight perpendicular ports at least 8px from corners, with rounded right-angle turns (8px radius). Fan multiple ports evenly. Keep paths distinct; route around unrelated nodes. These rules don't apply to data curves or physical shapes.
- Paint boundaries first, then paths, then labels and nodes. Put a short verb beside a path with 6–10px clearance. Keep the entire label background clear of lines and borders. Widen the gap rather than masking a boundary. Put an optional short italic note in open space, with a dashed leader ending on the one thing it explains.

## Make each figure stand alone

Use a unique prefix for every figure's IDs, including markers. Start each SVG with a title and a description giving the conclusion without relying on color. Keep text as text. Use explicit coordinates, simple shapes and straight or rounded segments for static inspection.

```html
<figure>
  <div class="diagram-container">
    <svg viewBox="0 0 640 240" style="min-width:640px;max-width:640px" role="img" aria-labelledby="flow-title flow-desc" xmlns="http://www.w3.org/2000/svg">
      <title id="flow-title">Where the paths diverge</title>
      <desc id="flow-desc">Both paths start together; only the second repeats the final step.</desc>
      <!-- Draw the comparison here. -->
    </svg>
  </div>
</figure>
```

Prefer a compact or vertical composition that fits a split window. Match each SVG's inline minimum width to its viewBox width. Let only its wrapper scroll on narrower screens; reset for print. Avoid stretching a small drawing across a wide page.

```css
figure { margin: 0; }
.diagram-container { max-width: 100%; overflow-x: auto; }
.diagram-container svg { display: block; width: 100%; height: auto; margin-inline: auto; }
@media print {
  .diagram-container { overflow: visible; }
  .diagram-container svg { min-width: 0 !important; }
}
```
