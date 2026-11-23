// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { IsActiveMatchOptions, RouterLink, RouterLinkActive } from '@angular/router';
import { MatIconButton } from '@angular/material/button';
import { MatDivider } from '@angular/material/divider';
import { MatIcon } from '@angular/material/icon';
import { MatTooltip } from '@angular/material/tooltip';
import { ClusterDirective, InsetDirective, ScrollDirective, StackDirective } from '@am/crm/ui/layout';
import { LayoutService } from './layout.service';
import { isHeading, NAV_ITEMS, NavItem } from './nav';

const EXACT: IsActiveMatchOptions = { paths: 'exact', queryParams: 'ignored', fragment: 'ignored', matrixParams: 'ignored' };
const PREFIX: IsActiveMatchOptions = { paths: 'subset', queryParams: 'ignored', fragment: 'ignored', matrixParams: 'ignored' };

/**
 * The left menu (Figma: Nav, region shell.nav): headings and entries from NAV_ITEMS. Folded on a
 * wide screen it is an icon rail with tooltips. Stylesheets synced from nx.
 */
@Component({
  selector: 'am-nav',
  imports: [
    RouterLink,
    RouterLinkActive,
    MatIconButton,
    MatDivider,
    MatIcon,
    MatTooltip,
    ClusterDirective,
    InsetDirective,
    ScrollDirective,
    StackDirective,
  ],
  template: `
    <div class="nav" amStack amStackGap="none">
      @if (layout.sidenavMinified()) {
        <div
          class="nav-scroll minified"
          amScroll
          amScrollGutter="both-edges"
          amScrollLabel="Navigation"
          i18n-amScrollLabel
          amStack
          amStackGap="2xs"
          amStackAlign="center"
        >
          @for (entry of entries; track $index) {
            @if (isHeading(entry)) {
              <mat-divider class="divider" />
            } @else {
              <a
                mat-icon-button
                routerLinkActive="active"
                matTooltipPosition="right"
                [routerLinkActiveOptions]="match(entry)"
                [routerLink]="entry.path"
                [matTooltip]="entry.label"
                [attr.aria-label]="entry.label"
              >
                <mat-icon>{{ entry.icon }}</mat-icon>
              </a>
            }
          }
        </div>
      } @else {
        <div class="nav-scroll" amScroll amScrollGutter="auto" amScrollLabel="Navigation" i18n-amScrollLabel>
          <nav amStack amStackGap="none" amInset="2xs">
            @for (entry of entries; track $index) {
              @if (isHeading(entry)) {
                <div class="nav-section" amInsetBlock="xs 3xs" amInsetInline="xs none">{{ entry.heading }}</div>
              } @else {
                <a
                  class="nav-item"
                  amCluster
                  amClusterGap="xs"
                  amClusterWrap="nowrap"
                  amInsetInline="xs"
                  routerLinkActive="active"
                  [routerLinkActiveOptions]="match(entry)"
                  [routerLink]="entry.path"
                >
                  <mat-icon class="nav-icon">{{ entry.icon }}</mat-icon>
                  <span class="label">{{ entry.label }}</span>
                </a>
              }
            }
          </nav>
        </div>
      }
    </div>
  `,
  styleUrls: ['../../ambivo/shell/nav.component.scss', '../../ambivo/shell/nav-item.component.scss'],
  styles: `
    /* nx's Nav section (an inline style in nx, so not synced). */
    .nav-section {
      font: var(--mat-sys-label-small);
      letter-spacing: var(--mat-sys-label-small-tracking);
      text-transform: uppercase;
      color: var(--mat-sys-on-surface-variant);
    }
    /* nx sizes this with its amSize directive, which the starter does not have. */
    .nav-icon { font-size: 20px; inline-size: 20px; block-size: 20px; }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class NavComponent {
  protected layout = inject(LayoutService);
  protected entries = NAV_ITEMS;
  protected isHeading = isHeading;

  protected match(item: NavItem): IsActiveMatchOptions {
    return item.exact || item.path === '/' ? EXACT : PREFIX;
  }
}
