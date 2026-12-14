---
name: diagrams
description: Use when the user explicitly requests creating or revising a diagram, graph, chart, visual explainer, illustrated HTML deep dive or learning sheet. Answer ordinary explanations, quick explainers, overviews and deep dives in chat unless the user asks for a visual artifact.
---

# Engineering diagrams

What should the reader be able to trace, compare or predict? Check the source for the relationships or measurements that answer that question. Preserve the user's audience, purpose and chosen evidence. When making a case, show the strongest supported result in context.

Use the [shared design language](references/design.md) and [SVG primitives](references/svg-grammar.md). Read the relevant construction guide, not the whole catalog:

| Reader's question | Guide |
|---|---|
| What connects, moves, changes or depends on what? Where does it run? | [Architecture](references/architecture.md) |
| Who acts, waits or retries? What can cross a boundary? Why did work rerun? | [Execution and authority](references/execution.md) |
| How much, how often, compared with what, and how certain? | [Measurements](references/measurements.md) |

Choose the smallest view that answers the question. One diagram can be enough. For a deep dive, open with the mechanism, then follow a concrete case into details the overview cannot show. Reuse names and visual roles across figures. No quota or forced variety. Check headings and pictures alone for misleading implications.

On a living sheet, answer follow-ups in chat and revise the relevant view in place. Replace repetition rather than appending a Q&A. Keep the original brief unless the user changes it.

## Deliver and verify

Write one HTML file with inline CSS and accessible inline SVG. Use the requested path or `~/Documents/diagrams/<slug>/index.html`. No ASCII diagrams. Omit remote assets for offline pages.

Run `node <skill-dir>/scripts/check.mjs <page.html>` (add `--offline` for offline pages). Fix findings and rerun. The checker estimates geometry; it doesn't establish correctness or readability.

For complex pages or major redesigns, [inspect the render](references/design.md#render-review) locally at desktop and split widths using installed headless Chrome or Chromium. Only render trusted output. Respect offline and no-browser requests. Never open a visible browser, upload the page, disable the sandbox or install tooling.

| Problem | Response |
|---|---|
| Crowding or clipping | Shorten, reroute or split; don't shrink type. Recheck. |
| Browser missing or blocked | Finish static checks and report that visual review was unavailable. |
| Evidence missing | Show only what is known. Ask if the missing fact determines the answer. |

Report the path, checks performed and material limitations. The user opens the file.
