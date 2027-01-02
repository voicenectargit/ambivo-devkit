---
name: ambivo-connectors
description: Use the services a client company already connected to Ambivo - Google or Microsoft calendar, Google Drive or OneDrive files, email, Stripe card payments, PayPal.Me, a linked bank - from an Ambivo app, with no keys or sign-in of the app's own. Use when the app should add or show calendar events, show free times and recent email, open the person's files, send email, take a payment, or check the bank is linked, and in phase 0 when the client mentions any of these.
---

# Connected services

People connect their calendar, files and payment accounts **in Ambivo**. The app uses them through the
Ambivo API as the signed-in person. It never asks for a key, never runs its own Google, Microsoft or
Stripe sign-in, and never stores a token.

## Ask first

In phase 0, ask which of these the client uses and what the app should do with them. Do not assume.
The builder's sandbox is a different company from the client's, so what is connected there says nothing
about the client.

## Whose connection it is

| Service | Belongs to | So |
|---|---|---|
| Calendar | each person | "Add to my calendar" works for the person signed in. A manager cannot write to a rep's calendar this way. |
| Google Drive, OneDrive | each person | each person sees their own files |
| Email | each person | mail goes from the signed-in person's address |
| Card payments (Stripe) | the company | a company admin sets it up once |
| Bank | the company | the app learns only whether one is linked |
| PayPal.Me | the company | a company admin sets it; customers pay the company |

For something that must reach people while nobody has the app open, use a `reminder` job (the
`ambivo-app-jobs` skill).

## The service

`src/app/core/connections/connections.service.ts` comes with the starter. In an older app, copy it from
`${CLAUDE_PLUGIN_ROOT}/starter/src/app/core/connections/`.

One method per service returns `on`, `off`, `reconnect` or `unknown`: `calendar()`, `drive()`, `mailbox()`,
`cardPayments()`, `paypalMe()`, `bank()`. Call only the ones the app uses. Every screen that uses a
service handles all four:

| State | Screen |
|---|---|
| `on` | show the button |
| `off` | one line saying what to connect, with a link to the page; no button |
| `reconnect` | one line asking them to connect again, with the same link |
| `unknown` | show the button; if the action fails, show the API's message |

## Link to the page where it is connected

The app never connects anything itself. Every `off` and `reconnect` message carries a link from
`CONNECT_PAGES`, opened in a new tab so the person keeps their work:

```html
@if (calendar() === 'off') {
  <p class="notice">
    <span i18n>Connect your calendar in Ambivo to add this.</span>
    <a [href]="pages.calendar" target="_blank" rel="noopener" i18n>Open connections</a>
  </p>
}
```

with `protected pages = CONNECT_PAGES;` in the class. Card payments are connected by a company admin,
so say "Ask your admin" for everyone else and still give the link. Books bank accounts connect at
`CONNECT_PAGES.bank`. PayPal.Me has no page to link to: say "Ask your admin to add PayPal.Me."

Words for the screen (keep them short, and mark them `i18n`):

- "Connect your calendar in Ambivo to add this."
- "Connect Google Drive or OneDrive in Ambivo to pick a file."
- "Connect your email in Ambivo to send this."
- "Connect your company's bank in Ambivo Books."
- "Your company cannot take card payments yet. Ask your admin."
- "Connect your files again in Ambivo."

```ts
private connections = inject(ConnectionsService);
protected calendar = toSignal(this.connections.calendar(), { initialValue: 'unknown' as ConnectionState });
protected busy = signal(false);

protected addToCalendar(followUp: FollowUp): void {
  const start = new Date(`${followUp.due}T09:00:00`);
  this.connections
    .addEvent({ title: followUp.note, start, end: new Date(start.getTime() + 30 * 60_000) })
    .pipe(indicate(this.busy), takeUntilDestroyed(this.destroyRef))
    .subscribe({ next: () => this.added.set(true), error: (e) => this.error.set(errorText(e)) });
}
```

## Showing calendar, free times and email

The service reads, and three components show what it read. They are in `src/app/ui/`.

| Screen needs | Call | Show with |
|---|---|---|
| Events between two dates | `calendarEvents(from, to)` | `<am-event-list [events]="events()" />` |
| Times that can be booked | `freeTimes({ from, to, minutes, hours, days })` | `<am-free-times [times]="times()" (picked)="pick($event)" />` |
| Newest inbox messages | `recentEmail(days, limit)` | `<am-email-list [messages]="messages()" />` |

```ts
private connections = inject(ConnectionsService);
protected events = signal<CalendarEvent[]>([]);
protected error = signal('');

ngOnInit(): void {
  const from = new Date();
  const to = new Date(from.getTime() + 7 * 24 * 60 * 60 * 1000);
  this.connections
    .calendarEvents(from, to)
    .pipe(indicate(this.busy), takeUntilDestroyed(this.destroyRef))
    .subscribe({ next: (e) => this.events.set(e), error: (e) => this.error.set(errorText(e)) });
}
```

- Everything shown is the signed-in person's own. A manager does not see a rep's calendar or mail this way.
- Show the error message in place of the list. An empty list means there is nothing in the range.
- **Bookings** made on the person's Ambivo booking page are put on their calendar, so `calendarEvents`
  shows them with everything else. The app cannot tell a booking from any other event. There is no tested way to
  list bookings on their own: say so in the brief, and do not use `user/appointments/manage` for it.
- `freeTimes` only shows open times. Picking one books nothing. `addEvent` puts it on the person's own
  calendar and invites nobody.
- `freeTimes` needs the company time zone set in Ambivo. It fails with its own message when the zone is UTC
  or not set, so show `errorText`. Ask when the screen opens or the dates change, never on a timer.
- `recentEmail` reads the inbox of the person's own mailbox and leaves messages unread. Show previews as
  text. Never put email content in `innerHTML`, and never save it in a custom object unless the brief says
  so and the screen tells the person.
- Declare `calendar` for events and free times, and `mailbox` for email.
- These reads have tests with made-up replies. Ask the partner to try them with a real calendar and inbox.

## Payments

- `amount` is in minor units: 2500 is 25.00.
- Make a new `requestId` for each attempt (`crypto.randomUUID()`), and reuse it when retrying that attempt.
- A link is a request for money. It is not paid until Ambivo says so: never mark a record paid because
  a link was made.
- A link with no invoice cannot be checked. The app cannot tell whether it was paid.
- To check a payment, make one Ambivo invoice for it first. It needs `stage: 'open'`, a `contact_id` or
  `account_id`, a total above 0 and the same currency as the link. A draft invoice is refused. Invoice
  amounts are whole units (25.0) and link amounts are minor units (2500). The link amount must equal the
  invoice balance. An open invoice goes into the company's books, so tell the user before adding this.
- Then `paymentLink({ ..., invoiceId })`, and `invoicePayment(invoiceId)` gives `state` (`paid`, `open` or
  `closed`) and `balance`. Check when the screen opens and from a "Check payment" button. A refund does
  not change `paid`.
- Make a new `requestId` whenever the amount, currency or invoice changes. An old one returns the old link.
- Companies that invoice through Stripe or QuickBooks: this flow is untested for them. Say so.
- Only some roles may make a link. Admins can, and so can roles that may create payments. Show the refusal
  Ambivo returns.
- **Never call `user/payment/link` or `user/payment/checkout` to test.** They act on a real Stripe
  account. Build the screen, and ask the partner to try it.

## Files

`GET gdrive/files` and `GET mdrive/files` list the person's files, and `gdrive/download` and
`mdrive/download` fetch one. The connected account's email is a required parameter. Read the
`third-party-integrations` spec before writing the call. Ambivo has no ready file picker for apps.

## Email

`sendEmail({ to, subject, text })` sends from the signed-in person's own connected mailbox. It sends
only when the person presses a button that says who gets it. **Never send one to test.** To show mail, use
`recentEmail` (above). Opening a whole message or replying has no tested pattern here: read the `crm` spec
first and say it is new ground.

## Bank

`bank()` says whether the company has a bank linked. It gives no bank names or balances. Link to
`CONNECT_PAGES.bank`. Books' accounting data is on a separate address the starter does not call.

## Declare what the app uses

Add the services to `src/install/app-objects.json`, using only these names:

```json
"services": ["calendar", "drive", "mailbox", "card_payments", "paypal_me", "bank"]
```

List only what the app uses. A company admin sees the list and approves it when installing, and Ambivo's
review fails an app that uses a service it did not list. A later version that adds one asks the admin
again. An app that uses none has no `services` line.
