// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { TestBed } from '@angular/core/testing';
import { CalendarEvent } from '../core/connections/connections.service';
import { EventListComponent } from './event-list.component';

describe('EventListComponent', () => {
  const when = (start: Date, end: Date, allDay: boolean): string => {
    const event: CalendarEvent = { id: '1', title: 'Fair', start, end, allDay, location: '', link: '' };
    const fixture = TestBed.createComponent(EventListComponent);
    fixture.componentRef.setInput('events', [event]);
    fixture.detectChanges();
    return (fixture.nativeElement as HTMLElement).querySelector('span')!.textContent!.replace(/\s+/g, ' ').trim();
  };

  it('shows the last day of a long all-day event', () => {
    expect(when(new Date(2026, 4, 4), new Date(2026, 4, 7), true)).toBe('Mon, May 4 – Wed, May 6 · All day');
    expect(when(new Date(2026, 4, 4), new Date(2026, 4, 5), true)).toBe('Mon, May 4 · All day');
  });

  it('shows the end date of an event that runs past midnight', () => {
    expect(when(new Date(2026, 4, 4, 21), new Date(2026, 4, 5, 1), false)).toBe('Mon, May 4, 9:00 PM – Tue, May 5, 1:00 AM');
    expect(when(new Date(2026, 4, 4, 9), new Date(2026, 4, 4, 10), false)).toBe('Mon, May 4, 9:00 AM – 10:00 AM');
  });
});
