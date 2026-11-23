// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { APP_CONFIG } from '../core/config/app-config';

/**
 * The Ambivo wordmark, or the client's logo when runtime config sets `logoUrl`. Template and
 * stylesheet are nx's (src/ambivo/shell, synced). It has no size of its own: the top bar sets it.
 */
@Component({
  selector: 'am-logo',
  templateUrl: '../../ambivo/shell/logo.component.html',
  styleUrl: '../../ambivo/shell/logo.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class LogoComponent {
  private config = inject(APP_CONFIG);
  protected alt = $localize`Ambivo`;
  protected brandLogoSrc = () => this.config.logoUrl || null;
}
