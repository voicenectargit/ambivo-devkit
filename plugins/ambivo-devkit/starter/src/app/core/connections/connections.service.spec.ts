// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { TestBed } from '@angular/core/testing';
import { Observable, of, throwError } from 'rxjs';
import { ApiService } from '../api/api.service';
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
});
