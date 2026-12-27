// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { MatButtonModule } from '@angular/material/button';
import { MatDividerModule } from '@angular/material/divider';
import { MatIcon } from '@angular/material/icon';
import { MatMenuModule } from '@angular/material/menu';
import { ClusterDirective, InsetDirective } from '@am/crm/ui/layout';
import { AuthService } from '../core/auth/auth.service';
import { APP_CONFIG } from '../core/config/app-config';
import { LayoutService } from './layout.service';
import { LogoComponent } from './logo.component';
import { SHELL_SEARCH } from './nav';
import { APP_DATA_KEY } from '../core/export/app-data';
import { SearchFieldComponent } from './search-field.component';

/**
 * The top bar (Figma: Top app bar, region shell.topbar): menu button, the Ambivo logo and the
 * app's name, the search box when SHELL_SEARCH is set, and the account button. Stylesheet synced
 * from nx. Ambivo's notifications, theme and apps panels are not part of the starter.
 */
@Component({
  selector: 'am-top-app-bar',
  imports: [
    RouterLink,
    MatButtonModule,
    MatDividerModule,
    MatIcon,
    MatMenuModule,
    ClusterDirective,
    InsetDirective,
    LogoComponent,
    SearchFieldComponent,
  ],
  template: `
    <header
      class="toolbar"
      amCluster
      amClusterWrap="nowrap"
      amInsetInline="2xs xs"
      [amClusterGap]="layout.isSm() ? '3xs' : 'sm'"
      [class.mobile]="layout.isSm()"
      [class.searching]="searchOpen()"
    >
      <div class="toggle-container" amCluster amClusterJustify="center">
        <button mat-icon-button type="button" i18n-aria-label aria-label="Menu" (click)="layout.toggleSidenav()">
          <mat-icon>menu</mat-icon>
        </button>
      </div>

      <a class="logo-group" routerLink="/" amCluster amClusterWrap="nowrap" amClusterAlign="end" amClusterGap="2xs">
        @if (!layout.isSm()) {
          <am-logo />
          <span class="divider" aria-hidden="true"></span>
        }
        <div class="app-name">{{ config.appName }}</div>
      </a>

      @if (search) {
        <am-search-field
          [path]="search.path"
          [placeholder]="search.placeholder"
          [collapsible]="searchOpen()"
          (dismissed)="searchOpen.set(false)"
        />
      }

      <div class="toolbar-end" amCluster amClusterWrap="nowrap" amClusterJustify="end" [amClusterGap]="layout.isSm() ? '3xs' : 'sm'">
        <!-- Under 460px of bar the pill is hidden (nx stylesheet) and this icon opens it. -->
        @if (search && !searchOpen()) {
          <button mat-icon-button type="button" class="search-open" i18n-aria-label aria-label="Search" (click)="searchOpen.set(true)">
            <mat-icon>search</mat-icon>
          </button>
        }
        <button
          mat-icon-button
          type="button"
          class="account"
          [matMenuTriggerFor]="account"
          i18n-aria-label
          aria-label="Your account"
        >
          <span class="initials">{{ initials() }}</span>
        </button>
        <mat-menu #account="matMenu" xPosition="before">
          @if (auth.user(); as user) {
            <div class="who" amInsetInline="sm" amInsetBlock="2xs">
              <div class="name">{{ user.name }}</div>
              <div class="email">{{ user.email }}</div>
            </div>
            <mat-divider />
          }
          @if (hasData && auth.user()?.isAdmin) {
            <a mat-menu-item routerLink="/data">
              <mat-icon>download</mat-icon>
              <span i18n>Download data</span>
            </a>
          }
          <button mat-menu-item type="button" (click)="auth.signOut()">
            <mat-icon>logout</mat-icon>
            <span i18n>Sign out</span>
          </button>
        </mat-menu>
      </div>
    </header>
  `,
  styleUrl: '../../ambivo/shell/top-app-bar.component.scss',
  styles: `
    .initials {
      display: grid;
      place-items: center;
      inline-size: 32px;
      block-size: 32px;
      border-radius: 50%;
      font: var(--mat-sys-label-medium);
      background: var(--mat-sys-secondary-container);
      color: var(--mat-sys-on-secondary-container);
    }
    .account { display: grid; place-items: center; padding: 4px; }
    .who .name { font: var(--mat-sys-title-small); }
    .who .email { font: var(--mat-sys-body-small); color: var(--mat-sys-on-surface-variant); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TopAppBarComponent {
  protected layout = inject(LayoutService);
  protected config = inject(APP_CONFIG);
  protected auth = inject(AuthService);
  protected search = SHELL_SEARCH;
  protected hasData = !!inject(APP_DATA_KEY);
  /** Narrow bar: the search pill is open in place of the other items. */
  protected searchOpen = signal(false);

  protected initials = computed(() => {
    const user = this.auth.user();
    if (!user) return '';
    const parts = [user.firstName, user.lastName].filter((p): p is string => !!p?.trim());
    const letters = parts.length ? parts.map((p) => p.trim()[0]) : [user.name || user.email].map((p) => p.trim()[0]);
    return letters.join('').toUpperCase();
  });
}
