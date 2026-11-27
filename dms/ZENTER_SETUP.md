# Connecting the Zenter workflow to this app

Transporters never open this app. They talk to the **Zenter** workflow on WhatsApp, and the workflow reports back to this app through **one API endpoint**. HQ works only in the app.

```
HQ assigns in app ──> /api/notify ──> Zenter External Trigger ──> WhatsApp to transporter
transporter replies on WhatsApp ──> Zenter workflow ──> API Call blocks ──> /api/journey ──> app updates
HQ approves / rejects POD in app ──> /api/notify ──> WhatsApp to transporter (T7 / T8)
```

## 1. One-time setup

1. Supabase > SQL Editor: run `migration_v3.sql` (adds the `rejected` status, WhatsApp numbers, chat log).
2. Vercel > Settings > Environment Variables (then redeploy):

| Name | Value |
|---|---|
| `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` | already set for the ERP endpoint |
| `ZENTER_API_KEY` | any long random string. Put the same value in the Zenter API Call headers. (If missing, `ERP_API_KEY` is used.) |
| `ZENTER_TRIGGER_URL` | `https://api.zenter.ai/api/external-triggers/triggerFlow` |
| `ZENTER_FLOW_KEY` | `dms_transporter_journey` (shown by Zenter when the workflow is started) |
| `ZENTER_ORG_API_KEY` | Zenter **organisation API key**, sent as the `x-api-key` header (not the same as `ZENTER_API_KEY`, which protects our own endpoint) |
| `ZENTER_NOTIFY_URL` | optional second small Zenter flow that just sends one WhatsApp message (used for T7 "POD rejected" and T8 "Closed") |

3. App > Masters: enter each transporter's **WhatsApp number** (country code + number, e.g. `919876543210`).

Until `ZENTER_TRIGGER_URL` is set, assigning still works; the message shows in the invoice chat as "queued" and the toast says Zenter is not connected.

## 2. What the External Trigger receives

`/api/notify` posts this JSON to `ZENTER_TRIGGER_URL` when HQ assigns:

```json
{ "invoice_no": "JL/26-27/6617", "phone": "919876543210", "transporter": "ICON",
  "dealer": "WALKON AGENCIES", "city": "Ernakulam", "units": 102,
  "expected_date": "2026-11-27", "message": "New load assigned. ...", "kind": "assigned" }
```

Use these as the variables in T1 and in every later message (`{{invoice_no}}`, `{{dealer}}`, ...). **`invoice_no` must stay available to every API Call block**, because that is how the app finds the invoice.

## 3. The API Call blocks

Every block is the same call with a different `event`:

- **Method:** POST  **URL:** `https://<your-app>.vercel.app/api/journey`
- **Headers:** `x-api-key: <ZENTER_API_KEY>` and `Content-Type: application/json`

| Where in the workflow | Body to send | Result in the app |
|---|---|---|
| Reject branch (existing "reject" API Call) | `{"invoice_no":"{{invoice_no}}","event":"rejected","reason":"{{reply}}"}` | Status *Rejected by transporter*. HQ reassigns. |
| After LR reply (existing "save LR" API Call) | `{"invoice_no":"{{invoice_no}}","event":"lr","lr_no":"{{lr_no}}","media_url":"{{lr_media_url}}"}` | Status *Dispatched* |
| After delay reason (existing "log delay" API Call) | `{"invoice_no":"{{invoice_no}}","event":"delay","reason":"{{delay_reason}}","revised_date":"{{revised_date}}"}` | Delay shown, due date moves. `revised_date` must be `YYYY-MM-DD` (optional). |
| After POD reply (existing "POD" API Call) | `{"invoice_no":"{{invoice_no}}","event":"pod","media_url":"{{pod_media_url}}","excel_url":"{{excel_url}}"}` | Status *Delivered*, POD waits for HQ review |

The variable names in `{{ }}` are placeholders: use whatever Zenter calls the captured reply (this is what "Data variable mapping" in each message block is for). `media_url` must be a link the app can open.

### Three API Calls the workflow does not have yet (recommended)

The workflow as built does not tell the app about these steps, so the invoice would look stuck. Add an API Call block at each:

| Add after | Body | Why |
|---|---|---|
| T1 **Accept** button (before T2) | `{"invoice_no":"{{invoice_no}}","event":"accepted"}` | HQ sees *Accepted* straight away. Without it the app only learns of acceptance when the LR arrives. |
| T3 **In transit** button (before its Wait) | `{"invoice_no":"{{invoice_no}}","event":"in_transit"}` | Status *In transit*. |
| T6 **Escalation** (before End) | `{"invoice_no":"{{invoice_no}}","event":"no_reply","step":"lr"}` (use `delay` / `pod` per path) | Raises the red **No-reply alert** in the app. Zenter's own "Notify Team" does not reach this app. |

## 4. Rules the endpoint enforces

- Wrong key: `401`. Unknown invoice: `404`. Missing field (e.g. `lr` without `lr_no`): `400`.
- An event that is not valid for the current status returns `409` with the reason (for example `delay` on a closed invoice).
- Repeated or late `accepted` / `lr` / `in_transit` calls (Zenter retries) are accepted and ignored, so the flow never breaks.
- Every event writes the activity log and the invoice's WhatsApp chat.

## 5. Quick test without Zenter

```powershell
curl -X POST https://<your-app>.vercel.app/api/journey `
  -H "x-api-key: <ZENTER_API_KEY>" -H "Content-Type: application/json" `
  -d '{"invoice_no":"JL/26-27/6617","event":"accepted"}'
```

## 6. Presenting without any backend

Sign-in screen > **Demo as HQ**. Open any invoice: below the actions there is a dashed **Demo: transporter's WhatsApp** panel. Tap Accept / Reject, send an LR, fast-forward 12h, report a delay, send the POD, or simulate "no reply", and watch the status, chat, alerts and **WhatsApp journey** page change. The simulator runs the same `journey-core.js` that `/api/journey` runs.

Suggested 5-minute story: assign an invoice (T1 appears) > transporter rejects > reassign > accept > LR > 12h check > delay > no-reply alert > POD > HQ rejects POD (T7) > re-upload > HQ approves (T8, closed).
