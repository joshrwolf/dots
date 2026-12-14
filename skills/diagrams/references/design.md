# Shared design language

Aim for an engineering paper, not a slide deck. Fit the drawing to the information. Start with the collapsed page: let the first useful figure appear immediately. Give each fact one home. A heading can name the question, a diagram show the mechanism and a sentence explain a consequence. Drop any layer that repeats another.

## Density and type

- Center a reading column around 800px. Keep prose near 65 characters wide. Put figures directly on the page, separated by hairlines and about 16px of space. No hero band, repeated cards, shadows or ornamental illustrations.
- Use Instrument Serif for a brief document title (28–32px). Use Geist for section headings (17–19px, medium), prose (15–16px) and labels. Use Geist Mono for identifiers, values and commands. Provide serif, system sans and monospace fallbacks. Keep long paths out of headlines.
- A range with a reference tick can fit in 60–90px of height. Four actors can share a compact sequence. Let a real topology take more space. Remove framing, empty margins and duplicated legends before cutting information. Never reduce label size to fit a preset canvas.
- Default to no paragraph below a figure. Keep a consequence or exception only if the drawing doesn't already show it. Keep essential scope visible. Put methods, runnable demos, full output and supporting tables in named `<details>`. Keep source links near evidence. Don't put agent guidance or chart-selection rationale on the page.

## Color

Paper `#f5f5f5`, ink `#2d3142`, secondary text and connectors `#4f5d75`, hairlines `#bfc0c0`. White distinguishes entities from the paper. Use burnt orange `#bf4520` for the changed path, exception or decision; a pale tint can reinforce it. Keep context neutral. Reserve blue `#2e5aa8` for links or a distinct relationship. Pair color with position, shape, line style or words.

Optional font stylesheet:

```html
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Instrument+Serif:ital@0;1&amp;family=Geist:wght@400;500;600&amp;family=Geist+Mono:wght@400;500;600&amp;display=swap">
```

## Render review

Inspect the main path at desktop and split-screen widths (e.g. 1440 and 720px), then a narrow width if relevant. Look at the whole page for rhythm and at actual size for labels, wrapping and spacing. Check later sections as well as the opening. Expand key disclosures if possible. Does the eye land on the point first? Can the reader follow the picture without the caption? Trace each route through labels and boundaries: look for lines through words, missing glyphs and ambiguous crossings. Are labels legible without zoom? Does only the wide figure or table scroll, not the page?

For example, with a fresh private scratch directory and an absolute file URL:

```sh
chromium --headless --no-first-run --user-data-dir="$scratch/profile" --window-size=720,900 --screenshot="$scratch/split.png" "$url"
```

Use the installed browser path. Inspect the image, not just the exit code. Keep captures out of repositories and remove scratch files after review. If the page contains untrusted active content, don't execute it. Review the static markup instead.
