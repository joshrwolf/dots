# Execution and authority

Follow one subject through the system. Decide whether the reader needs message order, state, elapsed time or permission. Those are different claims.

## Sequence and reuse

For a request crossing services, put participants across the top with vertical lifelines. Time advances downward. Give each exchange its own row. Draw a solid call toward the receiver and a dashed reply back to the caller. Use narrow activation bars only where control is known. Keep the message beside its arrow, clear of intermediate lifelines.

For cache hits, policy decisions or short circuits, align two cases on the same participants. Mark the first differing input or check. Show which call is absent and the observable outcome. For example, an unchanged request returns a stored verdict; a test-only edit reuses the artifact but starts a new test. Keep the idle worker's lane empty in the first case.

If only outcomes are known, use a comparison matrix instead of inventing calls. Label reconstructed order as logical. Vertical spacing is not elapsed time.

## State and reconciliation

For one object's lifecycle, name states as conditions and arrows as triggers or guards. Keep normal progress on one line. Route retry or recovery back to the state actually resumed. Separate waiting, cancellation and permanent failure when their outcomes differ.

For a controller, show desired state, observed state, comparison, action and the observation that closes the loop. Make the no-op condition visible. Don't imply every observation causes a write. Split out a single exchange when actor details obscure the loop.

## Authority and trust

- **Who can do what?** Actors in rows, resources in columns. Put short verbs at intersections. Group related resources under one heading. Distinguish read from write and an explicit denial from an unobserved operation. Label whether this is policy or a trace.
- **How is a rule enforced?** Place identities on either side of the actual boundary. Draw the permitted route through the check and name the credential or condition. Stop a forbidden bypass at the boundary with a labeled stop mark. Don't draw a successful crossing and rely on red to negate it.
- **What backs a guarantee?** Align each claim with the enforcing component and its test, inspection or observation. Leave missing verification visible. A design intention is not a passing test.

## Parallel work and contention

For recorded spans, put workers in rows on one shared clock. Position both ends of each span from timestamps relative to the same origin. Distinguish queued from running. Show idle space. Label elapsed time separately from the sum of worker durations; overlapping spans count once on the clock but each consumes resources.

For a bottleneck, show arrivals, the ordered waiting set, service capacity and what happens to excess work. Name units. Don't infer saturation from a slow request alone.

For a critical path, require durations and precedence. With finish-to-start edges, earliest start is the latest predecessor finish; add duration for finish. Trace back the chain determining completion, retaining ties. State any scheduling assumptions. This is a model, not a recorded timeline. With only aggregate timings, use a [comparison](measurements.md), not a reconstructed trace.
