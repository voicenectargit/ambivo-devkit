// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { ApiService } from './core/api/api.service';

@Component({
  selector: 'app-root',
  imports: [RouterOutlet],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <router-outlet />
    @if (api.ended(); as message) {
      <p class="ended" role="alert">{{ message }}</p>
    }
  `,
  styles: `
    :host { display: block; height: 100%; }
    .ended {
      position: fixed; inset-inline: 0; inset-block-end: 0; z-index: 1000; margin: 0; padding: 16px;
      text-align: center; background: var(--mat-sys-error-container); color: var(--mat-sys-on-error-container);
    }
  `,
})
export class App {
  protected api = inject(ApiService);
}
