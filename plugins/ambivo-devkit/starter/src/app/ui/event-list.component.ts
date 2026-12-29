// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { type CalendarEvent } from '../core/connections/connections.service';

/**
 * Calendar events, soonest first. It only shows what it is given, so it uses no connected service itself.
 *
 * @example <am-event-list [events]="events()" />
 */
@Component({
  selector: 'am-event-list',
  imports: [DatePipe],
  template: `
    <ul>
      @for (event of events(); track event.id) {
        <li>
          <strong>{{ event.title || untitled }}</strong>
          <span>
            @if (event.allDay) {
              {{ event.start | date: 'EEE, MMM d' }} · <ng-container i18n>All day</ng-container>
            } @else {
              {{ event.start | date: 'EEE, MMM d, h:mm a' }} – {{ event.end | date: 'shortTime' }}
            }
          </span>
          @if (event.location) {
            <span>{{ event.location }}</span>
          }
          @if (event.link) {
            <a [href]="event.link" target="_blank" rel="noopener" i18n>Open in calendar</a>
          }
        </li>
      } @empty {
        <li i18n>Nothing on the calendar for these dates.</li>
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
export class EventListComponent {
  readonly events = input.required<CalendarEvent[]>();
  protected untitled = $localize`No title`;
}
