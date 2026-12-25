import { httpRouter } from 'convex/server';
import { httpAction } from './auth/model';
import { webhook } from './messaging/ingress';
import { handleEmailWebhook, handleSmsWebhook } from './messaging/model';
import { handleIcalExport, handleStripeWebhook } from './bookings/model';
import { handleCustomerFileGet, handleCustomerFileUpload } from './visits/model';

const http = httpRouter();

http.route({ path: '/stripe/webhook', method: 'POST', handler: httpAction(handleStripeWebhook) });

http.route({ path: '/ical/export', method: 'GET', handler: httpAction(handleIcalExport) });

for (const channel of ['line', 'facebook', 'instagram', 'whatsapp'] as const) {
  for (const method of ['GET', 'POST'] as const) http.route({ path: `/${channel}/webhook`, method, handler: webhook(channel) });
}
// Resend inbound email (staff-owned; see messaging/staffInbox.ts). Never answered automatically.
http.route({ path: '/email/webhook', method: 'POST', handler: httpAction((ctx, request) => handleEmailWebhook(ctx, request)) });
// Twilio inbound SMS (staff-owned pilot; see messaging/smsIngress.ts and messaging/smsPilot.ts). Never answered automatically by AI.
http.route({ path: '/sms/webhook', method: 'POST', handler: httpAction((ctx, request) => handleSmsWebhook(ctx, request)) });

// A customer's private photos and files. Called by the site's own /api/customer-file with the person's token.
http.route({ path: '/customer-file', method: 'GET', handler: httpAction((ctx, request) => handleCustomerFileGet(ctx, request)) });
http.route({ path: '/customer-file', method: 'POST', handler: httpAction((ctx, request) => handleCustomerFileUpload(ctx, request)) });

export default http;
