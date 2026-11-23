// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, input, output } from '@angular/core';
import { MatCard, MatCardContent, MatCardHeader } from '@angular/material/card';
import { MatIcon } from '@angular/material/icon';
import { ClusterDirective, ToneDirective, type ToneToken } from '@am/crm/ui/layout';

/**
 * A count in a card, as above Ambivo's lists and on a dashboard (nx crm2/ui highlight-card; Figma:
 * CRM file, Records page). Picking the card usually opens the list filtered to those records.
 * Put several in a row: `<div amCluster amClusterGap="sm">`. Each grows to share the row.
 *
 * @example <am-highlight-card i18n-label label="Overdue" icon="event_busy" tone="error" [count]="3" (picked)="showOverdue()" />
 */
@Component({
  selector: 'am-highlight-card',
  imports: [MatCard, MatCardContent, MatCardHeader, MatIcon, ClusterDirective, ToneDirective],
  template: `
    <mat-card
      role="button"
      tabindex="0"
      appearance="outlined"
      class="card"
      (keydown.enter)="picked.emit()"
      (click)="picked.emit()"
    >
      <mat-card-header amCluster amClusterGap="2xs" amClusterWrap="nowrap">
        @if (icon()) {
          <mat-icon class="icon" [amTone]="tone()">{{ icon() }}</mat-icon>
        }
        <span class="label">{{ label() }}</span>
      </mat-card-header>
      <mat-card-content>
        <span class="headline-large">{{ count() ?? '' }}</span>
      </mat-card-content>
    </mat-card>
  `,
  styles: `
    :host { display: block; flex: 1; min-inline-size: 140px; max-inline-size: 340px; }
    .card { cursor: pointer; block-size: 100%; min-block-size: 100px; }
    .card:hover { background: var(--color-bg-hover); }
    .label { flex: 1; min-inline-size: 0; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .icon { color: var(--am-tone-fg); font-size: 20px; inline-size: 20px; block-size: 20px; }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class HighlightCardComponent {
  readonly label = input.required<string>();
  /** Empty while it loads. */
  readonly count = input<number | string | null>();
  /** Optional Material Symbols name, coloured by `tone`. */
  readonly icon = input<string>();
  readonly tone = input<ToneToken>('primary');
  readonly picked = output<void>();
}
