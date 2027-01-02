// Copyright (c) 2026 Ambivo, Inc. Licensed under the MIT License. See LICENSE-AMBIVO-STARTER.txt.
import { inject, Injectable } from '@angular/core';
import { Observable, of, throwError } from 'rxjs';
import { catchError, map, switchMap } from 'rxjs/operators';
import { AppError } from '../api/api-error';
import { ApiService, toParams } from '../api/api.service';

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

export interface CalendarEvent {
  id: string;
  title: string;
  start: Date;
  end: Date;
  allDay: boolean;
  location: string;
  link: string;
}

export interface FreeTime {
  start: Date;
  end: Date;
}

export interface FreeTimesRequest {
  from: Date;
  to: Date;
  /** Length of one booking. 30 when left out. */
  minutes?: number;
  /** Working hours as [from, to] on the 24 hour clock. 9 to 17 when left out. */
  hours?: [number, number];
  /** Days that take bookings: 0 is Monday, 6 is Sunday. Monday to Friday when left out. */
  days?: number[];
}

export interface EmailSummary {
  subject: string;
  from: string;
  /** Null when the message carries no date the app can read. */
  date: Date | null;
  /** Plain words. Never show it as HTML. */
  preview: string;
}

interface EmailReply {
  email_list?: { mail_headers?: Record<string, unknown>; latest_text?: unknown }[];
}

/** What `user/calendar/events` puts in `events_list`: one group for each calendar. */
interface EventGroup {
  events_list?: RawEvent[];
}

type RawTime = string | { dateTime?: string; date?: string; timeZone?: string } | undefined;

interface RawEvent {
  event_id?: string;
  id?: string;
  summary?: string;
  start?: RawTime;
  end?: RawTime;
  location?: string;
  htmlLink?: string;
}

interface Calendar {
  calendarID?: string;
  userid?: string;
  is_default?: boolean;
}

const RECONNECT_CODES = ['PLEASE_RECONNECT_YOUR_CALENDAR_ACCOUNT', 'PLEASE_REAUTHORIZE_YOUR_CALENDAR_ACCOUNT'];
const NO_CALENDAR_CODE = 'NO_CALENDAR_FOUND_PLEASE_CONNECT_YOUR_CALENDAR_ACCOUNT';
const MAILBOX_UNKNOWN = 'Your email could not be checked. Try again.';

/** Turn a calendar refusal into words for the person. Anything else passes through. */
const calendarRefusal = (notConnected: string) => (e: { code?: unknown }) => {
  // The reconnect code arrives with an address after it.
  const code = String(e?.code ?? '').split(' ')[0];
  if (code === NO_CALENDAR_CODE) return throwError(() => new AppError(notConnected));
  if (RECONNECT_CODES.includes(code)) return throwError(() => new AppError('Connect your calendar again in Ambivo.'));
  return throwError(() => e);
};

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/** A day with no time is that day where the person is. `new Date('2026-05-01')` would be midnight in London. */
const toTime = (raw: RawTime): { at: Date; allDay: boolean } | null => {
  const value = typeof raw === 'string' ? raw : (raw?.dateTime ?? raw?.date);
  if (!value) return null;
  const allDay = DATE_ONLY.test(value);
  const utc = typeof raw === 'object' && raw?.timeZone === 'UTC' && !/(Z|[+-]\d{2}:?\d{2})$/.test(value);
  const at = new Date(allDay ? `${value}T00:00:00` : utc ? `${value}Z` : value);
  return Number.isNaN(at.getTime()) ? null : { at, allDay };
};

const UTC_MIDNIGHT = /^(\d{4}-\d{2}-\d{2})T00:00:00(\.0+)?Z$/;

/** A Microsoft all-day event arrives as midnight to midnight in UTC. Read it as those days. */
const toSpan = (from: RawTime, to: RawTime) => {
  const day = (raw: RawTime) => (typeof raw === 'string' ? UTC_MIDNIGHT.exec(raw)?.[1] : undefined);
  const [first, last] = [day(from), day(to)];
  return first && last && first < last ? [toTime({ date: first }), toTime({ date: last })] : [toTime(from), toTime(to)];
};

const safeLink = (link: string | undefined): string => (link?.startsWith('https://') ? link : '');

/** Header names arrive in any letter case, and a value may be a list. */
const header = (headers: Record<string, unknown> | undefined, name: string): string => {
  const key = Object.keys(headers ?? {}).find((k) => k.toLowerCase() === name);
  const value = key ? headers![key] : '';
  return (Array.isArray(value) ? value.join(', ') : String(value ?? '')).trim();
};

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const imapDay = (d: Date): string => `${d.getDate()}-${MONTHS[d.getMonth()]}-${d.getFullYear()}`;

const two = (n: number): string => String(n).padStart(2, '0');

/**
 * The time on the person's clock, as the Ambivo web app sends it (`dd-MMM-yyyy hh:m a`).
 * Ambivo reads it in `time_zone` and ignores any offset, so never send UTC here.
 */
const localTime = (d: Date): string =>
  `${two(d.getDate())}-${MONTHS[d.getMonth()]}-${d.getFullYear()} ${two(d.getHours() % 12 || 12)}:${d.getMinutes()} ${d.getHours() < 12 ? 'AM' : 'PM'}`;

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

  /**
   * The signed-in person's events in a range, soonest first. Bookings made on their Ambivo booking page
   * are on their calendar, so they are here too.
   */
  calendarEvents(from: Date, to: Date): Observable<CalendarEvent[]> {
    return this.api
      .post<{ events_list?: EventGroup[] }>({
        endpoint: 'user/calendar/events',
        // Query values, as the Ambivo web app sends them. This route ignores a JSON body.
        params: { startDateTime: from.toUTCString(), endDateTime: to.toUTCString() },
      })
      .pipe(
        map((r) => {
          const events = new Map<string, CalendarEvent>();
          for (const raw of (r.events_list ?? []).flatMap((group) => group.events_list ?? [])) {
            const [start, end] = toSpan(raw.start, raw.end);
            const id = raw.event_id ?? raw.id;
            if (!id || !start || !end) continue;
            events.set(id, {
              id,
              title: raw.summary ?? '',
              start: start.at,
              end: end.at,
              allDay: start.allDay,
              location: raw.location ?? '',
              link: safeLink(raw.htmlLink),
            });
          }
          return [...events.values()].sort((a, b) => a.start.getTime() - b.start.getTime());
        }),
        catchError(calendarRefusal('Connect your calendar in Ambivo to see it here.')),
      );
  }

  /**
   * Times the signed-in person's default calendar is free, for showing what can be booked.
   * Working hours and days are read on the person's own clock.
   * It fails when the company time zone is UTC or not set, because Ambivo cannot check busy times then.
   */
  freeTimes(request: FreeTimesRequest): Observable<FreeTime[]> {
    const minutes = request.minutes ?? 30;
    const days = request.days ?? [0, 1, 2, 3, 4];
    const [open, close] = request.hours ?? [9, 17];
    // Ambivo counts times from the start it is given, so start at midnight to get round times.
    const midnight = new Date(request.from);
    midnight.setHours(0, 0, 0, 0);
    const fits = ({ start, end }: FreeTime): boolean => {
      const at = start.getHours() * 60 + start.getMinutes();
      return (
        start >= request.from &&
        end <= request.to &&
        days.includes((start.getDay() + 6) % 7) &&
        at >= open * 60 &&
        at + minutes <= close * 60
      );
    };
    return this.api.post<{ calendars?: Calendar[] }>({ endpoint: 'user/calendar/list', body: {} }).pipe(
      switchMap((r) => {
        const calendar = r.calendars?.find((c) => c.is_default) ?? r.calendars?.[0];
        if (!calendar) return throwError(() => new AppError('Connect your calendar in Ambivo to see free times.'));
        return this.api
          .post<{ interval_slot_list?: number[]; use_client_time_zone?: boolean }>({
            endpoint: 'user/calendar/events',
            // A form body: a calendar id is often an email address, and addresses end up in logs.
            body: toParams({
              get_free_slots: 'true',
              calendarId: calendar.calendarID,
              startDateTime: midnight.toISOString(),
              endDateTime: request.to.toISOString(),
              delta_mins: minutes,
              use_client_time_zone: 'true',
              // Ask for the whole day. Ambivo would read working hours on the company's clock.
              working_hour_start: '0',
              working_hour_end: '0',
            }),
          })
          .pipe(catchError(calendarRefusal('Connect your calendar in Ambivo to see free times.')));
      }),
      map((r) => {
        // Without this flag Ambivo offers booked times as free.
        if (r.use_client_time_zone !== true) {
          throw new AppError('Free times need your company time zone. Ask your admin to set it.');
        }
        return (r.interval_slot_list ?? [])
          .map((seconds) => ({ start: new Date(seconds * 1000), end: new Date((seconds + minutes * 60) * 1000) }))
          .filter(fits);
      }),
    );
  }

  /**
   * The newest messages in the inbox of the signed-in person's own mailbox. Reading leaves them unread.
   * It asks which messages arrived, then fetches the summaries of the newest ones only.
   */
  recentEmail(days = 7, limit = 25): Observable<EmailSummary[]> {
    const since = new Date();
    since.setDate(since.getDate() - days);
    return this.api.get<Status>({ endpoint: 'user/connections/status' }).pipe(
      switchMap((s) => {
        if (!s.mailboxes) return throwError(() => new AppError(MAILBOX_UNKNOWN));
        const from = s.mailboxes.find((m) => m.own && !m.reconnect_needed)?.email;
        if (!from) return throwError(() => new AppError('Connect your email in Ambivo to see it here.'));
        const mailbox = { authorized_mailbox: from, folder: 'INBOX' };
        return this.api
          .post<{ response?: { message_pages?: number[][] } }>({
            endpoint: 'email/message/search_messages',
            body: { ...mailbox, search_criteria: `SINCE ${imapDay(since)}`, page_size: limit },
          })
          .pipe(
            switchMap((found) => {
              // A higher number is a newer message.
              const newest = (found.response?.message_pages ?? []).flat().sort((a, b) => b - a).slice(0, limit);
              if (!newest.length) return of<EmailReply>({ email_list: [] });
              return this.api.post<EmailReply>({
                endpoint: 'email/message/uids/fetch_messages_summary',
                body: { ...mailbox, message_uid_list: newest },
              });
            }),
          );
      }),
      map((r) =>
        (r.email_list ?? [])
          .map((message): EmailSummary => {
            const date = new Date(header(message.mail_headers, 'date'));
            const text = Array.isArray(message.latest_text) ? message.latest_text.join(' ') : message.latest_text;
            return {
              subject: header(message.mail_headers, 'subject'),
              from: header(message.mail_headers, 'from'),
              date: Number.isNaN(date.getTime()) ? null : date,
              preview: String(text ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
            };
          })
          .sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0)),
      ),
    );
  }

  /** Sends from the signed-in person's own mailbox. The text is sent as plain words, not HTML. */
  sendEmail(email: NewEmail): Observable<void> {
    return this.api.get<Status>({ endpoint: 'user/connections/status' }).pipe(
      switchMap((s) => {
        if (!s.mailboxes) return throwError(() => new AppError(MAILBOX_UNKNOWN));
        const from = s.mailboxes.find((m) => m.own && !m.reconnect_needed)?.email;
        if (!from) return throwError(() => new AppError('Connect your email in Ambivo to send this.'));
        return this.api.post<{ result?: number; msg?: string }>({
          endpoint: 'email/message/send_email',
          body: {
            authorized_mailbox: from,
            data: { recipient_list: email.to, subject: email.subject, message_body: asHtml(email.text) },
          },
        });
      }),
      map((r) => {
        if (r.result !== 1) {
          console.warn('send_email did not send, result', r.result);
          throw new AppError('The email was not sent.');
        }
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
            start_date: localTime(event.start),
            end_date: localTime(event.end),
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
          r.url ? of(r.url) : throwError(() => new AppError('The link is not ready yet. Try again in a moment.')),
        ),
      );
  }

  /**
   * What Ambivo has recorded for an invoice. It reads with the signed-in person's own access.
   * A refunded card payment leaves the invoice `paid`.
   */
  invoicePayment(invoiceId: string): Observable<InvoicePayment> {
    // Without an id Ambivo answers with a list of invoices, and the first one is someone else's bill.
    if (!invoiceId) return throwError(() => new AppError('Invoice not found.'));
    return this.api
      .get<{ data?: { invoices?: InvoiceRow[] } }>({
        endpoint: 'user/invoice/manage',
        params: { action: 'get', invoice_id: invoiceId, fields: 'invoice_id,stage,balance' },
      })
      .pipe(
        catchError((e) =>
          throwError(() => (e?.code === 'HTTP_403' ? new AppError('You cannot view this invoice. Ask your admin.') : e)),
        ),
        switchMap((r) => {
          const invoice = r.data?.invoices?.[0];
          if (!invoice || (invoice.invoice_id ?? invoice.id ?? invoice._id) !== invoiceId) {
            return throwError(() => new AppError('Invoice not found.'));
          }
          const state: InvoicePayment['state'] =
            invoice.stage === 'paid' ? 'paid' : invoice.stage === 'open' ? 'open' : 'closed';
          return of({ state, balance: Number(invoice.balance ?? 0) });
        }),
      );
  }
}
