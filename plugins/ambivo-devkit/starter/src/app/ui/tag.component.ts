// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { type ToneToken } from '@am/crm/ui/layout';

/**
 * A small tinted pill (Figma: the tags in Ambivo's lists). Use it for tags, a stage name, and a
 * count of what is wrong or missing ("6 missing", tone error). A record's status is am-status.
 *
 * @example <am-tag>Residential permit</am-tag>
 * @example <am-tag tone="error" i18n>{{ missing }} missing</am-tag>
 */
@Component({
  selector: 'am-tag',
  host: { '[attr.data-am-tone]': 'tone()' },
  template: `<ng-content />`,
  styles: `
    :host {
      display: inline-flex;
      align-items: center;
      max-inline-size: 100%;
      padding: 2px 8px;
      border-radius: var(--am-radius-sm, 6px);
      font: var(--mat-sys-label-medium);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      color: var(--am-tone-fg);
      background: var(--am-tone-bg);
    }
    :host([data-am-tone='neutral']) { color: var(--mat-sys-on-surface-variant); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class TagComponent {
  /** One of the theme's five tones. */
  readonly tone = input<ToneToken>('neutral');
}
