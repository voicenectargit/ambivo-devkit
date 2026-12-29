// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { type EmailSummary } from '../core/connections/connections.service';

/**
 * Inbox messages, newest first. Everything is shown as text.
 *
 * @example <am-email-list [messages]="messages()" />
 */
@Component({
  selector: 'am-email-list',
  imports: [DatePipe],
  template: `
    <ul>
      @for (message of messages(); track $index) {
        <li>
          <strong>{{ message.subject || noSubject }}</strong>
          <span>{{ message.from }} · {{ message.date | date: 'MMM d, h:mm a' }}</span>
          <span>{{ message.preview }}</span>
        </li>
      } @empty {
        <li i18n>No email to show.</li>
      }
    </ul>
  `,
  styles: `
    ul { list-style: none; margin: 0; padding: 0; }
    li { padding-block: var(--am-space-2xs, 8px); border-block-end: 1px solid var(--mat-sys-outline-variant); overflow-wrap: anywhere; }
    strong { display: block; font: var(--mat-sys-body-large); }
    span { display: block; font: var(--mat-sys-body-medium); color: var(--mat-sys-on-surface-variant); }
  `,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class EmailListComponent {
  readonly messages = input.required<EmailSummary[]>();
  protected noSubject = $localize`No subject`;
}
