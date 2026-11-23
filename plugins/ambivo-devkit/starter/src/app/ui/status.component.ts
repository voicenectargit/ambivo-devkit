// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { type ToneToken } from '@am/crm/ui/layout';

/**
 * A record's status, as Ambivo's own lists and record pages show it (Figma: CRM file, Records page):
 * a coloured dot and the label. The colour is one of the theme's five tones, so it follows the light
 * and dark themes:
 *
 *   neutral   draft, archived, not started
 *   primary   active, in progress, waiting
 *   success   done, approved, paid
 *   warning   due soon, needs a look
 *   error     overdue, refused, failed
 *
 * @example <am-status tone="success" i18n-label label="Approved" />
 */
@Component({
  selector: 'am-status',
  host: { '[attr.data-am-tone]': 'tone()' },
  template: `<span class="dot" aria-hidden="true"></span><span class="label">{{ label() }}</span>`,
  styles: `
    :host { display: inline-flex; align-items: center; gap: var(--am-space-3xs, 6px); min-inline-size: 0; }
    .dot { inline-size: 10px; block-size: 10px; border-radius: 50%; flex-shrink: 0; background: var(--am-tone-fg); }
    .label { font: var(--mat-sys-body-medium); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class StatusComponent {
  readonly label = input.required<string>();
  /** One of the theme's five tones. */
  readonly tone = input<ToneToken>('neutral');
}
