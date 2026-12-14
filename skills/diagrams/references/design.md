# Page design

Use a quiet editorial page, not a dashboard. Put figures directly on the paper. Let space and alignment group related content. Separate sections with hairlines; reserve white surfaces for structured comparisons. No gradients, shadows, decorative badges or repeated card grids.

## Visual hierarchy

- Paper `#f5f5f5`, ink `#2d3142`, secondary text and lines `#4f5d75`, decorative rules `#bfc0c0`. Use burnt orange `#bf4520` for the one change or path to notice; a faint tint can reinforce it. Keep the rest neutral. Use blue `#2e5aa8` for links or a distinct relationship only when useful. Never rely on color alone.
- Instrument Serif regular for headlines (32–40px) and section headings (26–30px); italic for a rare marginal note. Geist for prose (16px, 1.55 line height) and labels. Geist Mono for literal values, commands and short eyebrows. Use a serif, system sans and monospace fallback respectively. Inline code usually needs no background, especially in titles.
- Set a centered reading area around 1000px, prose around 65 characters wide. Let the opening picture appear without scrolling past an introduction. A short caption can name a consequence; omit the caption if the heading already does.

Optional font stylesheet:

```html
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&amp;family=Geist:wght@400;500;600&amp;family=Geist+Mono:wght@400;500;600&amp;display=swap">
```

## Information density

Design the collapsed page first. Give each fact one home. Let the headline name the outcome, the picture explain how, and at most one short paragraph explain why it matters. Omit any layer that just repeats another. Put long identifiers in labels, not headlines. Prefer short parallel phrases in tables. Label disclosures by the question they answer.

Use the evidence the user selected. For example, “Half the wait in the pilot” conveys both the win and its scope. A shared heading can establish context once for a whole comparison. Mark exceptions at the affected value. Keep qualifications that change the takeaway visible; move methods and supporting breakdowns into disclosures. Don't conflate a worked example, a measured average and a forecast. Keep source links near the evidence.

For quantitative strips use **label, bar, total**, nothing below the bar. Prefer direct labels to a legend. Use a shared scale for comparable values and identify any normalization. Separate measured and modeled quantities with explicit labels plus a different mark (e.g. solid vs outlined). Draw an interval between its endpoints, not a bar at its midpoint. Keep sample size and selection criteria with the claim they qualify, not in a page-wide legend.

## Render review

Inspect the main path at desktop and split-screen widths (e.g. 1440 and 720px), then a narrow width if relevant. Look at the whole page for rhythm and at actual size for labels, wrapping and spacing. Check later sections as well as the opening. Expand key disclosures if possible. Does the eye land on the point first? Can the reader follow the picture without the caption? Trace each route through labels and boundaries: look for lines through words, missing glyphs and ambiguous crossings. Are labels legible without zoom? Does only the wide figure or table scroll, not the page?

For example, with a fresh private scratch directory and an absolute file URL:

```sh
chromium --headless --no-first-run --user-data-dir="$scratch/profile" --window-size=720,900 --screenshot="$scratch/split.png" "$url"
```

Use the installed browser path. Inspect the image, not just the exit code. Keep captures out of repositories and remove scratch files after review. If the page contains untrusted active content, don't execute it. Review the static markup instead.
