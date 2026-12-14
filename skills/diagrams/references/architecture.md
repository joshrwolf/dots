# Architecture

Choose what position means before placing nodes. A column can mean a processing stage, an owner or a version, but not all three at once.

## System overview and data flow

For a first read, trace one real input to its destination. Give each stage a column. Place parallel producers in the same column, converge at the component that actually combines their outputs, and label handoffs with the artifact or operation. Align a shared service across only the stages it governs. Use a phase strip only if it adds structure beyond the node names.

- If **ownership changes** matter, put owners in rows and stages in columns. A line crossing a row must name what changes hands. Distinguish a control signal from the payload it initiates.
- If **communication** matters more than stages, center the focal service and group its peers by responsibility. Label the protocol only where it explains a constraint.
- If **abstraction** is the question, stack aligned layers with the contract at each interface. Read upward as “built on,” not “runs next.” Shared services can span layers without implying calls.

Start with a handful of stages. Move exceptions and internal machinery to a second view before adding a second reading direction.

## Architecture delta

Use when a change adds, removes or reconnects parts of a system. For changed settings alone, use a table.

Draw the old and new paths on the **same grid**. Reserve matching positions for retained roles, including empty space where a step disappears. Between aligned rows, name the change in a few words. On a narrow page stack the two paths with matching columns. Highlight the changed relationship, not the entire new system.

Example: if two designs deliver to the same endpoint but one regenerates the payload, anchor the endpoint in both. Mark where a new output is produced versus where an existing one continues. Equal source revisions don't prove byte identity. Use a real identifier or a clearly defined symbolic key, not a fabricated digest.

## Deployment and isolation

Draw the relevant placement boundary first: environment, host, guest or process. Put runtimes inside their actual containers and the executed code inside its runtime. Show separate instances separately, even when they run the same binary. Use a stack or count only for interchangeable replicas.

Place shared stores, mounts and external services on the correct side. Label crossings with access mode and transport where they matter. A mounted input is not a network request. A logical service boundary is not evidence of physical isolation. When a boundary enforces policy, show the [allowed and blocked routes](execution.md#authority-and-trust).

## Dependency and invalidation

Use a tree for single ownership, a ranked graph for shared inputs or cycles. Pick one edge meaning, e.g. “depends on.” Place consumers on the first rank and prerequisites below. Draw each shared prerequisite once. Label indirect edges as transitive; don't invent intermediate nodes from an impact query.

For an edit, locate the changed input, then trace affected consumers **against** dependency arrows. Keep unaffected siblings muted and distinguish “in scope” from “actually executed.” An input change may invalidate a test while its build remains reusable. For several edits, compare rows of edits against columns of actions instead of duplicating the graph.

Show cycles explicitly rather than forcing a false order. If many edges cross, isolate one consumer's neighborhood or use a matrix. Keep aggregate counts at the group level unless individual membership is known.
