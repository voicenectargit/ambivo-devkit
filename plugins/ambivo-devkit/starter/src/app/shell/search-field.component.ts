// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { afterRenderEffect, ChangeDetectionStrategy, Component, ElementRef, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router } from '@angular/router';
import { MatIconButton } from '@angular/material/button';
import { MatIcon } from '@angular/material/icon';
import { ClusterDirective, InsetDirective, SurfaceDirective } from '@am/crm/ui/layout';

/**
 * The top bar's search pill (Figma: Search field / Type=App bar). Enter opens `path?q=<text>`;
 * that page reads `q` and filters. Stylesheet synced from nx.
 */
@Component({
  selector: 'am-search-field',
  imports: [FormsModule, MatIconButton, MatIcon, ClusterDirective, InsetDirective, SurfaceDirective],
  template: `
    <div
      class="search-field"
      amSurface="container-high"
      amSurfaceRadius="full"
      amCluster
      amClusterWrap="nowrap"
      amClusterGap="3xs"
      amInsetBlock="3xs"
      amInsetInline="sm 3xs"
      (focusout)="onFocusOut($event)"
    >
      <input
        [placeholder]="placeholder()"
        [attr.aria-label]="placeholder()"
        [(ngModel)]="text"
        (keydown.enter)="submit()"
        (keydown.escape)="dismiss()"
      />
      @if (text()) {
        <button mat-icon-button type="button" i18n-aria-label aria-label="Clear" (click)="text.set('')">
          <mat-icon>cancel</mat-icon>
        </button>
      }
      <button
        mat-icon-button
        type="button"
        class="submit-btn"
        i18n-aria-label
        aria-label="Search"
        [class.highlighted]="!!text()"
        (click)="submit()"
      >
        <mat-icon>search</mat-icon>
      </button>
    </div>
  `,
  styleUrl: '../../ambivo/shell/search-field.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SearchFieldComponent {
  private router = inject(Router);
  readonly path = input.required<string>();
  readonly placeholder = input.required<string>();
  /** Narrow bar: opened from the search icon. It takes focus, and closes again when left empty. */
  readonly collapsible = input(false);
  readonly dismissed = output<void>();
  protected text = signal('');
  private host = inject<ElementRef<HTMLElement>>(ElementRef);

  constructor() {
    afterRenderEffect(() => {
      if (this.collapsible()) this.host.nativeElement.querySelector('input')?.focus();
    });
  }

  protected onFocusOut(event: FocusEvent): void {
    const field = event.currentTarget as HTMLElement;
    if (!field.contains(event.relatedTarget as Node | null)) this.dismiss();
  }

  protected dismiss(): void {
    if (this.collapsible() && !this.text().trim()) this.dismissed.emit();
  }

  protected submit(): void {
    const q = this.text().trim();
    void this.router.navigate([this.path()], { queryParams: { q: q || null } });
  }
}
