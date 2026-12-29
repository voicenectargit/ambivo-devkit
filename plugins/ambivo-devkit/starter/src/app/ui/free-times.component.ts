// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { DatePipe } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { type FreeTime } from '../core/connections/connections.service';

/**
 * Open times, grouped by day. `picked` fires when the person presses one.
 *
 * @example <am-free-times [times]="times()" (picked)="book($event)" />
 */
@Component({
  selector: 'am-free-times',
  imports: [DatePipe, MatButtonModule],
  template: `
    @for (day of days(); track day.key) {
      <h3 class="mat-title-small">{{ day.date | date: 'EEEE, MMM d' }}</h3>
      <div class="times">
        @for (time of day.times; track time.start.getTime()) {
          <button mat-stroked-button type="button" (click)="picked.emit(time)">{{ time.start | date: 'shortTime' }}</button>
        }
      </div>
    } @empty {
      <p i18n>No free times for these dates.</p>
    }
  `,
  styles: `.times { display: flex; flex-wrap: wrap; gap: var(--am-space-2xs, 8px); }`,
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class FreeTimesComponent {
  readonly times = input.required<FreeTime[]>();
  readonly picked = output<FreeTime>();

  protected days = computed(() => {
    const days = new Map<string, { key: string; date: Date; times: FreeTime[] }>();
    for (const time of this.times()) {
      const key = time.start.toDateString();
      if (!days.has(key)) days.set(key, { key, date: time.start, times: [] });
      days.get(key)!.times.push(time);
    }
    return [...days.values()];
  });
}
