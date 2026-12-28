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
});
