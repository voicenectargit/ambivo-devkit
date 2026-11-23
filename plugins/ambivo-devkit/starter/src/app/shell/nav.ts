// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ABOUT_NAV_ITEM } from '../../ambivo-about/about';

/** One entry of the left menu. `exact`: active only on this path, not on the paths under it. */
export interface NavItem {
  path: string;
  label: string;
  icon: string;
  exact?: boolean;
}

/** A small heading above a group of entries, as in Ambivo's own apps (Menu, Projects, Admin). */
export interface NavHeading {
  heading: string;
}

export type NavEntry = NavItem | NavHeading;

/**
 * The left menu of a multi-screen app (AppShellComponent). One entry per top-level screen, in the
 * order people use them. Labels and headings are $localize-tagged; icons are Material Symbols names.
 * Put a heading above each group once the app has two or more groups, for example:
 *
 *   { heading: $localize`Projects` },
 *   { path: '/projects', label: $localize`Projects`, icon: 'folder_open' },
 */
export const NAV_ITEMS: NavEntry[] = [
  { path: '/', label: $localize`Home`, icon: 'home', exact: true },
  // Always last. Required in every Ambivo-made app.
  ABOUT_NAV_ITEM,
];

/**
 * The search box in the top bar. Leave it null for no search box. Set it when the app has one
 * list people look things up in: Enter opens `path` with the text as `?q=`, and that page filters.
 */
export const SHELL_SEARCH: { path: string; placeholder: string } | null = null;

export function isHeading(entry: NavEntry): entry is NavHeading {
  return 'heading' in entry;
}
