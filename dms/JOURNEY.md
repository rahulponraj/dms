# Journey v0.1 (draft for discussion): HQ app + Transporter on WhatsApp

HQ works in the web app (as today). Transporters never log in: they reply on WhatsApp, and the system turns each reply into a status update.

## Where we are today
Statuses: `imported > assigned > accepted > dispatched > in_transit > delivered > closed`
Transporter actions today (all need the web login): Accept, add LR + dispatch, in transit, report delay, upload POD.
HQ actions today: import invoice (ERP / PDF / CSV), assign transporter, approve/reject POD.

## Proposed journey (from your sketch)

| # | Stage | Who acts | Channel | Status after |
|---|-------|----------|---------|--------------|
| 1 | Invoice created / imported | HQ (or ERP) | App | `imported` |
| 2 | Assign transporter | HQ | App | `assigned` |
| 3 | **Send invoice copy + data** to transporter | System | WhatsApp (T1) | `assigned` |
| 4 | **Accept or Reject** | Transporter | WhatsApp buttons | `accepted` / `rejected` (HQ reassigns, back to step 2) |
| 5 | **LR No update** (dispatch) | Transporter | WhatsApp text/photo (LR no + LR photo) | `dispatched` |
| 6 | **12h / 48h update** loop: In transit / Report delay + reason | System asks, transporter replies | WhatsApp (T3, T4) | `in_transit`, delay logged, revised date |
| 7 | **Delivered**: POD upload + Excel upload | Transporter | WhatsApp (photo/PDF/Excel) | `delivered`, POD `pending` |
| 8 | **Review**: Approve or Reject | HQ | App | `closed` or back to `in_transit` (re-upload) |
| 9 | **Re-upload** if rejected | Transporter | WhatsApp (T7) | `delivered` again, review repeats |

## Rules to confirm
- 12/48 hour timer: counted from dispatch (LR time), then repeats every N hours until delivered? Or 12h first reminder, 48h escalation?
- No reply after X hours: re-send, then alert HQ.
- Transporter replies must be matched to an invoice: by a short reference in the message (e.g. `#5540`), or by WhatsApp "reply to message", or one message per invoice group (LR covers several invoices).
- One LR may cover many invoices for the same dealer: the sketch shows LR per invoice. Group them?
- Excel upload: what does it contain (multi-invoice delivery list)? We parse it and mark all listed invoices delivered.

## Message templates (WhatsApp Business requires pre-approved templates for messages we start)

- **T1 Assignment** (button: Accept / Reject): "New load. Invoice {{no}}, Dealer {{dealer}}, {{city}}, {{units}} units, expected by {{date}}. Invoice copy attached."
- **T2 LR request** (after accept): "Thanks. Please reply with the LR number and a photo of the LR for invoice {{no}} once dispatched."
- **T3 Status check at 12h / 48h** (buttons: In transit / Delayed / Delivered): "Update for invoice {{no}} ({{dealer}}): what is the status?"
- **T4 Delay reason** (list: vehicle breakdown, traffic, weather, dealer closed, other + revised date): "Please select the reason and the new expected date."
- **T5 POD request** (on Delivered): "Please send the stamped POD photo/PDF (and Excel if applicable) for invoice {{no}}."
- **T6 Escalation reminder** if no reply.
- **T7 POD rejected**: "POD for {{no}} was rejected: {{note}}. Please re-upload."
- **T8 Closed** confirmation: "Invoice {{no}} is closed. Thank you."
Free-form replies (LR number, photos, files) are allowed inside the 24h window after the transporter replies, so no template is needed for those.

## What changes in the system (after we finalize)
1. DB: `status` adds `rejected`; new `transporters.whatsapp_no`; new `messages` table (direction, template, wa_message_id, invoice_id, payload, time); `invoices.next_followup_at`.
2. Backend (Vercel `api/`): `whatsapp-webhook.js` (receives replies, matches invoice, updates status, saves media to storage), `send.js` (sends templates), a scheduled job for the 12h/48h follow-ups.
3. App: transporter login becomes optional; HQ gets a message timeline on each invoice, "resend" button, and a "Transporter silent" filter.
4. WhatsApp provider: Meta WhatsApp Cloud API directly, or a provider such as Twilio / Gupshup / Interakt (decision pending).

## Open questions for you
1. Provider: Meta Cloud API direct, or an Indian BSP (cheaper setup, dashboard)?
2. Timers as described under "Rules to confirm"?
3. Is Reject by a transporter final (HQ reassigns), or do you need a reason?
4. Does a transporter handle many invoices at once? (decides how replies are matched)
5. Excel upload: sample file please.
6. Languages for templates (English only, or Tamil/Hindi/Malayalam too)?
