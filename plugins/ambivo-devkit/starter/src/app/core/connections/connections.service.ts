// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { inject, Injectable } from '@angular/core';
import { Observable, of, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import { ApiService } from '../api/api.service';

/**
 * `reconnect`: connected before, and the provider now refuses it.
 * `unknown`: the check itself failed. Never show this as "not connected".
 */
export type ConnectionState = 'on' | 'off' | 'reconnect' | 'unknown';

const asHtml = (text: string): string =>
  text.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] as string).replace(/\n/g, '<br>');

/**
 * Where each service is connected in Ambivo. Show the link beside every "not connected" message.
 * PayPal.Me has no screen in the Ambivo web app yet, so it has no link.
 */
export const CONNECT_PAGES = {
  calendar: 'https://account.ambivo.com/integrations',
  drive: 'https://account.ambivo.com/integrations',
  mailbox: 'https://account.ambivo.com/integrations',
  /** Company admins only. */
  cardPayments: 'https://admin.ambivo.com/integrations',
  /** Ambivo Books. */
  bank: 'https://books.ambivo.com/bank-feeds',
} as const;

export interface NewEvent {
  title: string;
  start: Date;
  end: Date;
  description?: string;
  location?: string;
}

export interface NewEmail {
  to: string[];
  subject: string;
  text: string;
}

export interface PaymentLinkRequest {
  /** In minor units: 2500 is 25.00. */
  amount: number;
  /** Three letters, lower case. The company's currency when left out. */
  currency?: string;
  description?: string;
  accountId?: string;
  /**
   * The open Ambivo invoice this pays. The amount must equal what is left on it, in the same currency.
   * Without it the app cannot tell whether the link was paid.
   */
  invoiceId?: string;
  /** A new id for each attempt, so a retry returns the same link. */
  requestId: string;
}

export interface InvoicePayment {
  /** `closed`: draft, cancelled or another stage. Waiting for payment will not change it. */
  state: 'paid' | 'open' | 'closed';
  /** What is left to pay, in whole units: 25 is 25.00. */
  balance: number;
}

interface InvoiceRow {
  invoice_id?: string;
  id?: string;
  _id?: string;
  stage?: string;
  balance?: number;
}

interface Linked {
  email?: string;
  reconnect_needed?: boolean;
  /** false: a drive or mailbox someone else shared with this person. */
  own?: boolean;
}

/** `user/connections/status`. A section the API could not read is null. */
interface Status {
  drives?: Linked[] | null;
  mailboxes?: Linked[] | null;
  company?: { card_payments?: { ready?: boolean }; paypal_me?: object | null } | null;
  bank?: { connected?: boolean; reconnect_needed?: boolean } | null;
}

const fromList = (list: Linked[] | null | undefined): ConnectionState => {
  if (!list) return 'unknown';
  if (list.some((l) => !l.reconnect_needed)) return 'on';
  return list.length ? 'reconnect' : 'off';
};

/**
 * What the signed-in person and their company have connected in Ambivo, and the actions apps use most.
 * Ambivo holds the credentials; the app never sees them. See the ambivo-connectors skill.
 *
 * Call only the methods for the services the app declares in src/install/app-objects.json: a company
 * admin approves that list at install, and the review compares it with these calls.
 */
@Injectable({ providedIn: 'root' })
export class ConnectionsService {
  private api = inject(ApiService);

  private read<T extends ConnectionState>(pick: (status: Status) => T): Observable<ConnectionState> {
    return this.api.get<Status>({ endpoint: 'user/connections/status' }).pipe(
      map((s): ConnectionState => pick(s)),
      catchError(() => of<ConnectionState>('unknown')),
    );
  }

  /** The signed-in person's calendars. They are stored apart from the status route. */
  calendar(): Observable<ConnectionState> {
    return this.api.post<{ calendars?: unknown[] }>({ endpoint: 'user/calendar/list', body: {} }).pipe(
      map((r): ConnectionState => (r.calendars?.length ? 'on' : 'off')),
      catchError(() => of<ConnectionState>('unknown')),
    );
  }

  /** The signed-in person's Google Drive or OneDrive. */
  drive(): Observable<ConnectionState> {
    return this.read((s) => fromList(s.drives));
  }

  /** The signed-in person's own mailbox. */
  mailbox(): Observable<ConnectionState> {
    return this.read((s) => fromList(s.mailboxes?.filter((m) => m.own)));
  }

  /** The company's Stripe account can take card payments. */
  cardPayments(): Observable<ConnectionState> {
    return this.read((s) => (!s.company ? 'unknown' : s.company.card_payments?.ready ? 'on' : 'off'));
  }

  /** The company's PayPal.Me name. */
  paypalMe(): Observable<ConnectionState> {
    return this.read((s) => (!s.company ? 'unknown' : s.company.paypal_me ? 'on' : 'off'));
  }

  /** The company has a bank account linked. */
  bank(): Observable<ConnectionState> {
    return this.read((s) =>
      !s.bank ? 'unknown' : !s.bank.connected ? 'off' : s.bank.reconnect_needed ? 'reconnect' : 'on',
    );
  }

  /** Sends from the signed-in person's own mailbox. The text is sent as plain words, not HTML. */
  sendEmail(email: NewEmail): Observable<void> {
    return this.api.get<Status>({ endpoint: 'user/connections/status' }).pipe(
      switchMap((s) => {
        const from = s.mailboxes?.find((m) => m.own && !m.reconnect_needed)?.email;
        if (!from) return throwError(() => new Error('Connect your email in Ambivo to send this.'));
        return this.api.post<{ result?: number; msg?: string }>({
          endpoint: 'email/message/send_email',
          body: {
            authorized_mailbox: from,
            data: { recipient_list: email.to, subject: email.subject, message_body: asHtml(email.text) },
          },
        });
      }),
      map((r) => {
        if (r.result !== 1) throw new Error(r.msg || 'The email was not sent.');
      }),
    );
  }

  /** Adds an event to the signed-in person's default calendar. Invites nobody. */
  addEvent(event: NewEvent): Observable<void> {
    return this.api
      .post({
        endpoint: 'user/create_calendar_event',
        body: {
          event_payload: {
            event_name: event.title,
            start_date: event.start.toISOString(),
            end_date: event.end.toISOString(),
            time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
            ...(event.description ? { description: event.description } : {}),
            ...(event.location ? { location: event.location } : {}),
          },
        },
      })
      .pipe(map(() => undefined));
  }

  /** A one-payment Stripe link on the company's account. Ambivo sends no email; the app shows the link. */
  paymentLink(request: PaymentLinkRequest): Observable<string> {
    return this.api
      .post<{ url: string }>({
        endpoint: 'user/payment/link',
        body: {
          amount: request.amount,
          ...(request.currency ? { currency: request.currency } : {}),
          ...(request.description ? { description: request.description } : {}),
          ...(request.accountId ? { entity_type: 'account', entity_id: request.accountId } : {}),
          // Without an invoice, say so. Ambivo would otherwise attach the account's open invoice.
          ...(request.invoiceId ? { invoice_id: request.invoiceId } : { no_invoice: true }),
          request_id: request.requestId,
          deliver: 'none',
        },
      })
      .pipe(
        switchMap((r) =>
          r.url ? of(r.url) : throwError(() => new Error('The link is not ready yet. Try again in a moment.')),
        ),
      );
  }

  /**
   * What Ambivo has recorded for an invoice. It reads with the signed-in person's own access.
   * A refunded card payment leaves the invoice `paid`.
   */
  invoicePayment(invoiceId: string): Observable<InvoicePayment> {
    // Without an id Ambivo answers with a list of invoices, and the first one is someone else's bill.
    if (!invoiceId) return throwError(() => new Error('Invoice not found.'));
    return this.api
      .get<{ data?: { invoices?: InvoiceRow[] } }>({
        endpoint: 'user/invoice/manage',
        params: { action: 'get', invoice_id: invoiceId, fields: 'invoice_id,stage,balance' },
      })
      .pipe(
        catchError((e) =>
          throwError(() => (e?.code === 'HTTP_403' ? new Error('You cannot view this invoice. Ask your admin.') : e)),
        ),
        switchMap((r) => {
          const invoice = r.data?.invoices?.[0];
          if (!invoice || (invoice.invoice_id ?? invoice.id ?? invoice._id) !== invoiceId) {
            return throwError(() => new Error('Invoice not found.'));
          }
          const state: InvoicePayment['state'] =
            invoice.stage === 'paid' ? 'paid' : invoice.stage === 'open' ? 'open' : 'closed';
          return of({ state, balance: Number(invoice.balance ?? 0) });
        }),
      );
  }
}
