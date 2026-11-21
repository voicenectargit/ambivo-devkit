// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
/**
 * Container breakpoints — min-widths of the NEAREST query container, not the
 * viewport. A dialog or a pane is narrow on a wide screen, and a card has to
 * follow the room it actually has.
 *
 * Mobile first, each key "from here up": `xs` is the base (0), `md` holds from
 * 900px until a wider key that is set. `md` matches Figma's Supplier row Wide;
 * Compact is under 600. `crm2/ui`'s `_container.scss` holds the same numbers in
 * `$am-container-bps`, because `@container` cannot read `var()`;
 * `responsive.spec.ts` keeps the two in sync.
 *
 * In core, not in `crm2/ui`, because a placement's `when.container` names them.
 * The responsive atoms, `amShowFrom` and the slots read the one scale.
 *
 * Deliberately not `UiBreakpoints`: those are viewport ranges for the shell.
 */
export const CONTAINER_BREAKPOINTS = {
  xs: 0,
  sm: 600,
  md: 900,
  lg: 1280,
  xl: 1920,
} as const;

export type ContainerBp = keyof typeof CONTAINER_BREAKPOINTS;

/** A key above the base: the edges a query is written for. */
export type ContainerEdge = Exclude<ContainerBp, 'xs'>;

export const CONTAINER_BPS = Object.keys(CONTAINER_BREAKPOINTS) as ContainerBp[];
