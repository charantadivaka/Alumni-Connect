# Runbook: Payment Webhook Replay & Sub-Admin Provisioning Recovery

## Symptoms
- A college completed Razorpay checkout (charged), but does not appear in `/admin/colleges` or did not receive their College ID + Set Password email.
- Logs show `[PaymentService] Failed to create sub-admin` or `Failed to send welcome email`.
- `PaymentOrder` remains in `processing` or `failed` status.

## Safety Guarantees Built In
- Provisioning is **idempotent** by `razorpayOrderId` (safe to replay).
- Signature verification uses `timingSafeEqual` HMAC-SHA256 against the raw request body.
- Amount (`>= PLATFORM_FEE_PAISE`), currency (`INR`), and status (`captured`) are strictly validated.
- Creating the `College` and marking `PaymentOrder` as `paid` run inside `withTransaction()`.

## Recovery Steps
1. Locate the order and payment status in MongoDB:
   ```js
   db.paymentorders.findOne({ orderId: "order_XXXX" })
   db.colleges.findOne({ razorpayOrderId: "order_XXXX" })
   ```
2. Cross-check the payment in the **Razorpay Dashboard** to confirm status is `captured`, currency is `INR`, and amount matches `PLATFORM_FEE_PAISE`.
3. **If the college was NOT created:**
   - Replay the `payment.captured` webhook from the Razorpay Dashboard (preferred — preserves real HMAC signature).
   - Confirm `/api/payments/webhook` returns `200` and `PaymentOrder.status` becomes `"paid"`.
4. **If the college WAS created, but `subAdminProvisioned` is `false`:**
   - Open `/admin/sub-admins` as super admin and re-issue the sub-admin account for that college (triggers a fresh College ID check + 48h Set Password email).
   - Alternatively, replay the `payment.captured` webhook — the fast-path idempotency block retries missing `college_admin` creation without duplicating the college.
5. Verify the action is recorded in `AuditLog` (`/admin/activity-logs`).
