# Measurements

Establish the unit, population, time window and comparator. Label selected samples, measured results and projections where they differ. Keep sample size and filters beside the affected comparison. One shared label can cover a whole panel. Put methods and source detail in disclosures.

## Choose the comparison

| Question | Construct | Avoid |
|---|---|---|
| How much? | Align bars on zero. For compact strips use label, bar, total. Prefer direct labels, at most three fills and two modifiers. | Repeating the row's story below the bar. |
| What changed for each item? | One row per matched item. Draw two distinct endpoints on one scale, joined by a hairline. Keep pair order and units stable. | Connecting unrelated samples or unlike operations. |
| How many of the whole? | Unit field: wrap equal marks at a fixed column count. Name the unit and denominator. Group by outcome unless order is real. | Suggesting timestamps, individual identities or precision not present in the counts. |
| How close to a threshold? | Interval: cap the two bounds on one thin baseline. Mark the threshold with a tick and the reference with a point. Label endpoints directly. | A midpoint posing as an observation. Name model bounds, confidence intervals and observed ranges distinctly. |
| Do two values vary together? | Scatterplot: one point per paired observation. Give each axis a unit. Label the few exceptions that matter. | Fitting a trend to a curated handful or pairing independent percentiles. |
| Where are the hot spots? | Heatmap: stable row and column order, one intensity scale, explicit key. Distinguish missing cells from zero. | Treating categories as magnitudes or re-scaling each row silently. |
| Where did the total change? | Waterfall: start at a known total, float each signed contribution from the previous subtotal, end at the reconciled result. | Stacking overlapping causes or inventing contributions from two totals. |

For multiple cohorts, repeat a small plot with the same axes. For exact lookup, a compact table often wins. Keep an interval or a single comparison inline when a full panel adds nothing.

## Distribution and time

- Small sample: show individual observations on a strip. Stack ties perpendicular to the value axis. Don't smooth a sparse sample.
- Threshold questions with raw samples: sort values, step the cumulative fraction up by the count at each value divided by the sample size. Label the share at or below the threshold. For pre-binned counts, show bins instead.
- Time series: respect actual time gaps. Break the line at missing observations. For overlapping execution, use [timed lanes](execution.md#parallel-work-and-contention).
- Missing data in the brief doesn't mean it was never recorded. Medians or percentiles alone support labeled points, not a distribution. Do not add phase medians to claim end-to-end latency.

## Check the encoding

Derive positions from values, not appearance. For a linear axis map `v` to `start + (v - min) / (max - min) * length`; invert vertical coordinates. Handle a constant series explicitly. Label nonzero origins and log scales. Check the extreme values, one interior point, denominators and totals against the source. If one mark represents several units, encode the remainder or label rounding. Never silently discard it.
