// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { BreakpointObserver } from '@angular/cdk/layout';
import { computed, inject, Injectable, linkedSignal, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { NavigationStart, Router } from '@angular/router';
import { filter, map } from 'rxjs';

/**
 * The shell's open and closed state, as in nx (libs/crm2/ui/src/lib/shell/layout.service.ts):
 * under 1000px the menu is a drawer over the page that closes on every navigation; wider, it stays
 * beside the page and the menu button folds it to an icon rail.
 */
@Injectable({ providedIn: 'root' })
export class LayoutService {
  readonly isSm = toSignal(
    inject(BreakpointObserver)
      .observe('screen and (max-width: 999px)')
      .pipe(map((s) => s.matches)),
    { initialValue: false },
  );

  private mobileOpen = linkedSignal({ source: this.isSm, computation: () => false });
  private desktopMinified = signal(false);

  /** Always open on a wide screen; opened by the menu button on a phone. */
  readonly sidenavOpened = computed(() => (this.isSm() ? this.mobileOpen() : true));
  /** Icon rail: wide screens only, by the menu button. */
  readonly sidenavMinified = computed(() => !this.isSm() && this.desktopMinified());

  constructor() {
    inject(Router)
      .events.pipe(
        filter((e) => e instanceof NavigationStart),
        takeUntilDestroyed(),
      )
      .subscribe(() => this.mobileOpen.set(false));
  }

  setOpened(opened: boolean): void {
    if (this.isSm()) this.mobileOpen.set(opened);
  }

  toggleSidenav(): void {
    if (this.isSm()) this.mobileOpen.update((o) => !o);
    else this.desktopMinified.update((m) => !m);
  }
}
