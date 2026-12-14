---
name: diagrams
description: Use when the user explicitly requests creating or revising a diagram, visual explainer, illustrated HTML deep dive or learning sheet. Answer ordinary explanations, quick explainers, overviews and deep dives in chat unless the user asks for a visual artifact.
---

# Diagrams and visual explainers

Preserve the user's audience, prior knowledge and purpose across revisions. For advocacy, illustrate the strongest supported benefit; don't turn the brief into a neutral audit.

Read [SVG composition](references/svg-grammar.md) and [page design](references/design.md) before drawing.

- **Diagram:** one insight. Stop when the picture answers the question.
- **Visual deep dive:** open with the answer and the simplest figure that demonstrates it. Zoom in on a concrete example. Keep names and visual roles stable, but change the composition when the question changes.
- **Revision:** answer follow-ups about a living sheet in chat and refine the relevant view in place. Replace repetition rather than appending a Q&A or another summary.

Check the headings and pictures alone: one short sentence-case finding per view, no stronger than the evidence shown. Keep supporting detail in named `<details>`.

## Deliver and verify

Write one HTML file with inline CSS and accessible inline SVG, light by default. Use the requested path, otherwise `~/Documents/diagrams/<slug>/index.html`. No ASCII diagrams. Omit Google Fonts for offline pages.

Run `node <skill-dir>/scripts/check.mjs <page.html>` (add `--offline` for offline pages). Fix findings and rerun. Static checks estimate geometry; they can't judge legibility or pacing.

For complex pages or major redesigns, [review the render](references/design.md#render-review) with installed headless Chrome or Chromium at desktop and split widths. Only inspect trusted output locally. Respect offline and no-browser requests. Never open a visible browser, upload the page, disable the sandbox or install tooling.

| Problem | Response |
|---|---|
| Crowding or clipping | Shorten, simplify or split the figure; don't shrink type. Recheck the page. |
| Browser missing or blocked | Finish static checks and state that visual review was unavailable. |
| Claim lacks evidence | Check the source, qualify the claim or omit it. |

Report the path, checks actually performed and material limitations. The user opens the file.
