// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { MatProgressBar } from '@angular/material/progress-bar';
import { MatSidenav, MatSidenavContainer, MatSidenavContent } from '@angular/material/sidenav';
import {
  NavigationCancel,
  NavigationEnd,
  NavigationError,
  NavigationStart,
  Router,
  RouterOutlet,
} from '@angular/router';
import { filter, map } from 'rxjs';
import { ContainerDirective, InsetDirective, ScrollDirective, SurfaceDirective } from '@am/crm/ui/layout';
import { LayoutService } from './layout.service';
import { NavComponent } from './nav.component';
import { TopAppBarComponent } from './top-app-bar.component';

/**
 * The frame of a multi-screen app, the same as Ambivo's own apps (Figma: CRM file, page Shell;
 * nx libs/crm2/ui/src/lib/shell): a top bar with the Ambivo logo, the app's name, an optional
 * search box and the account button; the left menu from NAV_ITEMS (./nav.ts); and each page on a
 * rounded panel. Under 1000px the menu opens over the page from the menu button.
 *
 * Stylesheets come from nx (src/ambivo/shell, synced; never edit them). Not used by default: a
 * one-screen app does not need it. To use it, make it the parent of the signed-in routes in
 * app.routes.ts (see the ambivo-angular-app skill, "App shell and left menu").
 */
@Component({
  selector: 'app-shell',
  imports: [
    RouterOutlet,
    MatProgressBar,
    MatSidenavContainer,
    MatSidenav,
    MatSidenavContent,
    ContainerDirective,
    InsetDirective,
    ScrollDirective,
    SurfaceDirective,
    TopAppBarComponent,
    NavComponent,
  ],
  template: `
    <div
      class="root-container"
      amSurfaceRadius="none"
      [amSurface]="layout.isSm() ? 'surface' : 'container'"
      [amInsetBlock]="layout.isSm() ? '' : 'none xs'"
      [class.mobile]="layout.isSm()"
      [class.nav-side]="!layout.isSm() && layout.sidenavOpened()"
      [class.nav-mini]="layout.sidenavMinified()"
    >
      @if (navigating()) {
        <mat-progress-bar mode="indeterminate" class="progress" />
      }

      <am-top-app-bar />

      <mat-sidenav-container autosize class="container">
        <mat-sidenav
          class="sidenav-drawer"
          [disableClose]="!layout.isSm()"
          [mode]="layout.isSm() ? 'over' : 'side'"
          [class.minified]="layout.sidenavMinified()"
          [opened]="layout.sidenavOpened()"
          [fixedInViewport]="layout.isSm()"
          (openedChange)="layout.setOpened($event)"
        >
          <am-nav />
        </mat-sidenav>

        <mat-sidenav-content class="content">
          <div
            class="page"
            amContainer
            amScroll="both"
            amScrollLabel="Page"
            i18n-amScrollLabel
            amSurface="surface"
            [class.page-panel]="!layout.isSm()"
          >
            <router-outlet />
          </div>
        </mat-sidenav-content>
      </mat-sidenav-container>
    </div>
  `,
  styleUrl: '../../ambivo/shell/app-layout.component.scss',
  styles: `
    :host { display: block; block-size: 100%; }
    /* Each page sits on a rounded panel (Figma: shell.page, radius md). In nx every page draws its
       own; here the shell does it once, so a page only lays out its content. */
    .page { block-size: 100%; }
    .page-panel { border-radius: var(--layout-container-shape); margin-inline-end: var(--am-space-xs); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class AppShellComponent {
  protected layout = inject(LayoutService);
  /** The thin bar at the top while a lazy page loads. */
  protected navigating = toSignal(
    inject(Router).events.pipe(
      filter(
        (e) =>
          e instanceof NavigationStart ||
          e instanceof NavigationEnd ||
          e instanceof NavigationCancel ||
          e instanceof NavigationError,
      ),
      map((e) => e instanceof NavigationStart),
    ),
    { initialValue: false },
  );
}
