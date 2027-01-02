// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { HttpParams } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { ApiError } from '../api/api-error';
import { ApiService } from '../api/api.service';
import { errorText } from '../../sign-in/sign-in-step';
import { ConnectionsService, ConnectionState } from './connections.service';

describe('ConnectionsService', () => {
  let sent: unknown;
  function service(status: unknown): ConnectionsService {
    const api = {
      get: () => (status ? of(status) : throwError(() => new Error('refused'))),
      post: (r: { endpoint: string; body: unknown }) => {
        if (r.endpoint === 'user/calendar/list') return status ? of({ calendars: [{}] }) : throwError(() => new Error('refused'));
        sent = r.body;
        return of({ result: 1 });
      },
    };
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: api }] });
    return TestBed.inject(ConnectionsService);
  }
  const value = <T>(o: Observable<T>): T => {
    let out!: T;
    o.subscribe((v) => (out = v));
    return out;
  };
  const all = (s: ConnectionsService): ConnectionState[] =>
    [s.calendar(), s.drive(), s.mailbox(), s.cardPayments(), s.paypalMe(), s.bank()].map(value);

  it('reports what is connected', () => {
    const s = service({
      drives: [{ reconnect_needed: true }],
      mailboxes: [],
      company: { card_payments: { ready: true }, paypal_me: null },
      bank: { connected: true, reconnect_needed: true },
    });
    expect(all(s)).toEqual(['on', 'reconnect', 'off', 'on', 'off', 'reconnect']);
  });

  it('says unknown, never off, when a section or the call fails', () => {
    const s = service({ drives: null, mailboxes: null, company: null, bank: null });
    expect(all(s)).toEqual(['on', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown']);
  });

  it('says unknown when the status call fails', () => {
    expect(all(service(null))).toEqual(['unknown', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown']);
  });

  it('sends from the connected mailbox, as words and not HTML', () => {
    const s = service({ mailboxes: [{ email: 'team', own: false }, { email: 'rep', own: true }] });
    s.sendEmail({ to: ['buyer'], subject: 'Quote', text: '<b>Hi</b>\nBye' }).subscribe();
    expect(sent).toEqual({
      authorized_mailbox: 'rep',
      data: { recipient_list: ['buyer'], subject: 'Quote', message_body: '&lt;b&gt;Hi&lt;/b&gt;<br>Bye' },
    });
  });

  it('does not send without a mailbox', () => {
    sent = undefined;
    let error = '';
    service({ mailboxes: [{ email: 'team', own: false }] }).sendEmail({ to: ['buyer'], subject: 's', text: 't' })
      .subscribe({ error: (e: Error) => (error = e.message) });
    expect(error).toBe('Connect your email in Ambivo to send this.');
    expect(sent).toBeUndefined();
  });

  /** The service with fixed replies. `get` answers in Core's shape: `{ result, data: { invoices } }`. */
  function replying(api: { get?: (r: unknown) => unknown; post?: (r: { body: unknown }) => unknown }): ConnectionsService {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: api }] });
    return TestBed.inject(ConnectionsService);
  }
  const link = (request: object, url: string): { body: unknown; url: string; error: string } => {
    const out = { body: undefined as unknown, url: '', error: '' };
    const s = replying({ post: (r) => ((out.body = r.body), of({ result: 1, url })) });
    s.paymentLink({ amount: 2500, requestId: 'request-1', ...request }).subscribe({
      next: (u) => (out.url = u),
      error: (e: Error) => (out.error = e.message),
    });
    return out;
  };
  const invoice = (id: string, rows: object[] | Error): { sent: unknown; got: unknown; error: string } => {
    const out = { sent: undefined as unknown, got: undefined as unknown, error: '' };
    const s = replying({
      get: (r) => ((out.sent = r), rows instanceof Error ? throwError(() => rows) : of({ result: 1, data: { invoices: rows } })),
    });
    s.invoicePayment(id).subscribe({ next: (v) => (out.got = v), error: (e: Error) => (out.error = e.message) });
    return out;
  };

  it('names the invoice on a payment link', () => {
    expect(link({ invoiceId: 'inv1' }, 'https://pay').body).toEqual(
      { amount: 2500, invoice_id: 'inv1', request_id: 'request-1', deliver: 'none' });
  });

  it('says so when a link has no invoice', () => {
    expect(link({}, 'https://pay').body).toEqual(
      { amount: 2500, no_invoice: true, request_id: 'request-1', deliver: 'none' });
  });

  it('errors instead of returning an empty link', () => {
    expect(link({}, '').error).toBe('The link is not ready yet. Try again in a moment.');
  });

  it('reads the state and balance of one invoice', () => {
    const paid = invoice('inv1', [{ invoice_id: 'inv1', stage: 'paid', balance: 0 }]);
    expect(paid.sent).toEqual({
      endpoint: 'user/invoice/manage',
      params: { action: 'get', invoice_id: 'inv1', fields: 'invoice_id,stage,balance' },
    });
    expect(paid.got).toEqual({ state: 'paid', balance: 0 });
    expect(invoice('inv1', [{ _id: 'inv1', stage: 'open', balance: 10 }]).got).toEqual({ state: 'open', balance: 10 });
    expect(invoice('inv1', [{ invoice_id: 'inv1', stage: 'void', balance: 10 }]).got).toEqual({ state: 'closed', balance: 10 });
  });

  it('never reads another invoice as this one', () => {
    const empty = invoice('', [{ invoice_id: 'inv9', stage: 'paid' }]);
    expect(empty.sent).toBeUndefined();
    expect(empty.error).toBe('Invoice not found.');
    expect(invoice('inv1', [{ invoice_id: 'inv9', stage: 'paid' }]).error).toBe('Invoice not found.');
    expect(invoice('inv1', []).error).toBe('Invoice not found.');
  });

  it('explains a refused invoice read', () => {
    const refused = Object.assign(new Error('This address cannot reach Ambivo yet.'), { code: 'HTTP_403' });
    expect(invoice('inv1', refused).error).toBe('You cannot view this invoice. Ask your admin.');
  });

  describe('reading', () => {
    let calls: { endpoint: string; params?: Record<string, unknown>; body?: unknown }[];
    function reader(replies: Record<string, unknown>): ConnectionsService {
      calls = [];
      const answer = (r: { endpoint: string }) => {
        calls.push(r);
        const reply = replies[r.endpoint];
        return reply instanceof ApiError ? throwError(() => reply) : of(reply);
      };
      TestBed.configureTestingModule({ providers: [{ provide: ApiService, useValue: { get: answer, post: answer } }] });
      return TestBed.inject(ConnectionsService);
    }
    const failure = <T>(o: Observable<T>): string => {
      let message = '';
      o.subscribe({ error: (e: Error) => (message = e.message) });
      return message;
    };
    /** The words a screen shows for a failure. */
    const shown = <T>(o: Observable<T>): string => {
      let message = '';
      o.subscribe({ error: (e) => (message = errorText(e)) });
      return message;
    };

    it('lists events from every calendar, soonest first, once each', () => {
      const s = reader({
        'user/calendar/events': {
          events_list: [
            { events_list: [{ event_id: 'b', summary: 'Later', start: { dateTime: '2026-05-02T10:00:00Z' }, end: { dateTime: '2026-05-02T11:00:00Z' } }] },
            {
              events_list: [
                { event_id: 'a', summary: 'All day', start: { date: '2026-05-01' }, end: { date: '2026-05-02' }, htmlLink: 'javascript:alert(1)' },
                { event_id: 'b', summary: 'Later', start: '2026-05-02T10:00:00Z', end: '2026-05-02T11:00:00Z' },
                { event_id: 'no-time' },
              ],
            },
          ],
        },
      });
      const events = value(s.calendarEvents(new Date('2026-05-01'), new Date('2026-05-08')));
      expect(events.map((e) => [e.id, e.allDay, e.link])).toEqual([['a', true, ''], ['b', false, '']]);
      expect(events[0].start.getDate()).toBe(1);
      expect(calls[0].params).toEqual({ startDateTime: 'Fri, 01 May 2026 00:00:00 GMT', endDateTime: 'Fri, 08 May 2026 00:00:00 GMT' });
    });

    it('reads a Microsoft all-day event as that day', () => {
      const s = reader({
        'user/calendar/events': {
          events_list: [{ events_list: [{ event_id: 'm', start: '2026-05-01T00:00:00Z', end: '2026-05-02T00:00:00Z' }] }],
        },
      });
      const [event] = value(s.calendarEvents(new Date('2026-05-01'), new Date('2026-05-08')));
      expect([event.allDay, event.start.getDate(), event.start.getHours()]).toEqual([true, 1, 0]);
    });

    it('says to connect again when the calendar sign-in has died', () => {
      const dead = new ApiError('x', 'PLEASE_RECONNECT_YOUR_CALENDAR_ACCOUNT somewhere', 'user/calendar/events');
      expect(failure(reader({ 'user/calendar/events': dead }).calendarEvents(new Date(), new Date()))).toBe(
        'Connect your calendar again in Ambivo.',
      );
    });

    const calendars = { calendars: [{ calendarID: 'other', userid: 'u1' }, { calendarID: 'main', userid: 'u1', is_default: true }] };
    const seconds = (day: number, hour: number, minute = 0): number => new Date(2026, 4, day, hour, minute).getTime() / 1000;

    it('asks the signed-in route for free times and keeps working hours where the person is', () => {
      const s = reader({
        'user/calendar/list': calendars,
        'user/calendar/events': {
          use_client_time_zone: true,
          // Monday 4 May at 8:15, 9:00, 16:15 and 16:45, then Saturday 9 May at 10:00.
          interval_slot_list: [seconds(4, 8, 15), seconds(4, 9), seconds(4, 16, 15), seconds(4, 16, 45), seconds(9, 10)],
        },
      });
      const times = value(s.freeTimes({ from: new Date(2026, 4, 4, 7, 37), to: new Date(2026, 4, 11), minutes: 45 }));
      expect(times.map((t) => t.start.getTime() / 1000)).toEqual([seconds(4, 9), seconds(4, 16, 15)]);
      expect(times[0].end.getTime() - times[0].start.getTime()).toBe(45 * 60_000);
      const form = calls[1].body as HttpParams;
      expect(calls[1].endpoint).toBe('user/calendar/events');
      expect(calls[1].params).toBeUndefined();
      expect(form.get('get_free_slots')).toBe('true');
      expect(form.get('calendarId')).toBe('main');
      expect(form.get('startDateTime')).toBe(new Date(2026, 4, 4).toISOString());
    });

    it('offers no times when busy times cannot be checked', () => {
      const s = reader({
        'user/calendar/list': calendars,
        'user/calendar/events': { use_client_time_zone: false, interval_slot_list: [seconds(4, 9)] },
      });
      const request = { from: new Date(2026, 4, 4), to: new Date(2026, 4, 5) };
      expect(shown(s.freeTimes(request))).toBe('Free times need your company time zone. Ask your admin to set it.');
    });

    it('shows its own words when no calendar is connected', () => {
      const s = reader({ 'user/calendar/list': { calendars: [] } });
      expect(shown(s.freeTimes({ from: new Date(), to: new Date() }))).toBe('Connect your calendar in Ambivo to see free times.');
      const none = new ApiError('x', 'NO_CALENDAR_FOUND_PLEASE_CONNECT_YOUR_CALENDAR_ACCOUNT', 'user/calendar/events');
      TestBed.resetTestingModule();
      expect(shown(reader({ 'user/calendar/events': none }).calendarEvents(new Date(), new Date()))).toBe(
        'Connect your calendar in Ambivo to see it here.',
      );
    });

    it('sends a new event as the local time on the clock', () => {
      const s = reader({ 'user/create_calendar_event': { result: 1 } });
      s.addEvent({ title: 'Call', start: new Date(2027, 4, 5, 9, 0), end: new Date(2027, 11, 15, 12, 5) }).subscribe();
      expect((calls[0].body as { event_payload: unknown }).event_payload).toEqual({
        event_name: 'Call',
        start_date: '05-May-2027 09:0 AM',
        end_date: '15-Dec-2027 12:5 PM',
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
    });

    it('does not call a mailbox missing when it could not be checked', () => {
      const s = reader({ 'user/connections/status': { mailboxes: null } });
      expect(shown(s.recentEmail())).toBe('Your email could not be checked. Try again.');
      expect(shown(s.sendEmail({ to: ['buyer'], subject: 's', text: 't' }))).toBe('Your email could not be checked. Try again.');
    });

    it('reads the newest email first, from the own mailbox only', () => {
      const s = reader({
        'user/connections/status': { mailboxes: [{ email: 'team', own: false }, { email: 'rep', own: true }] },
        'email/message/search_messages': { response: { message_pages: [[3, 9], [12]] } },
        'email/message/uids/fetch_messages_summary': {
          email_list: [
            { mail_headers: { Subject: 'Old', Date: 'Fri, 01 May 2026 09:00:00 +0000' }, latest_text: 'one\n two' },
            { mail_headers: { subject: ['New'], date: 'Sat, 02 May 2026 09:00:00 +0000', from: 'buyer' } },
          ],
        },
      });
      const mail = value(s.recentEmail(7, 2));
      expect(mail.map((m) => [m.subject, m.from, m.preview])).toEqual([['New', 'buyer', ''], ['Old', '', 'one two']]);
      expect(calls[2].body).toEqual({ authorized_mailbox: 'rep', folder: 'INBOX', message_uid_list: [12, 9] });
    });

    it('reads no email when only a shared mailbox is connected', () => {
      const s = reader({ 'user/connections/status': { mailboxes: [{ email: 'team', own: false }] } });
      expect(failure(s.recentEmail())).toBe('Connect your email in Ambivo to see it here.');
      expect(calls.length).toBe(1);
    });
  });
});
