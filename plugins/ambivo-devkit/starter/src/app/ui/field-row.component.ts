// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { MatIcon } from '@angular/material/icon';

/**
 * The parts of a record page (Figma: CRM file, Records page, record overview): sections with a small
 * heading, and in each a row per field, the icon and label on the left and the value on the right.
 * The value is the row's content: text, an am-status, a link, or a "Change" button.
 *
 * @example
 * <am-field-section i18n-heading heading="General">
 *   <am-field-row icon="person" i18n-label label="Owner">{{ record.owner }}</am-field-row>
 *   <am-field-row icon="flag" i18n-label label="Status"><am-status tone="primary" i18n-label label="Active" /></am-field-row>
 * </am-field-section>
 */
@Component({
  selector: 'am-field-section',
  template: `
    <h2 class="heading">{{ heading() }}</h2>
    <ng-content />
  `,
  styles: `
    :host { display: block; margin-block-end: var(--am-space-lg, 24px); }
    .heading {
      margin: 0 0 var(--am-space-3xs, 4px);
      font: var(--mat-sys-label-small);
      letter-spacing: var(--mat-sys-label-small-tracking);
      text-transform: uppercase;
      color: var(--mat-sys-on-surface-variant);
    }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FieldSectionComponent {
  readonly heading = input.required<string>();
}

@Component({
  selector: 'am-field-row',
  imports: [MatIcon],
  template: `
    <div class="name">
      @if (icon()) {
        <mat-icon aria-hidden="true">{{ icon() }}</mat-icon>
      }
      <span>{{ label() }}</span>
    </div>
    <div class="value"><ng-content /></div>
  `,
  styles: `
    :host {
      display: grid;
      grid-template-columns: minmax(120px, 2fr) 3fr;
      align-items: center;
      gap: var(--am-space-sm, 12px);
      min-block-size: 40px;
      border-block-end: 1px solid var(--mat-sys-outline-variant);
    }
    .name { display: flex; align-items: center; gap: var(--am-space-2xs, 8px); color: var(--mat-sys-on-surface-variant); font: var(--mat-sys-body-medium); }
    .name mat-icon { font-size: 18px; inline-size: 18px; block-size: 18px; }
    .value { min-inline-size: 0; font: var(--mat-sys-body-medium); overflow-wrap: anywhere; }
    @container (max-width: 480px) { :host { grid-template-columns: 1fr; gap: 2px; padding-block: 6px; } }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FieldRowComponent {
  readonly label = input.required<string>();
  /** Optional Material Symbols name. */
  readonly icon = input<string>();
}
