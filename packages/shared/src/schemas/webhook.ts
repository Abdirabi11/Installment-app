import { z } from 'zod';

// §19 — outbound webhooks. Only events the system actually dispatches may be
// subscribed to: accepting a subscription to an event that is never sent
// would look configured and silently deliver nothing.
//
// CollectionCancelled is here alongside CollectionPosted on purpose: a
// subscriber that books every posted collection but never hears about the
// reversal would overstate cash received.
export const webhookEventSchema = z.enum(['CollectionPosted', 'CollectionCancelled']);
export type WebhookEventInput = z.infer<typeof webhookEventSchema>;

// Shape only. Whether the target is allowed (https in production, not a
// private/loopback address) is decided server-side against configuration —
// see packages/api/src/webhooks/target.ts.
export const webhookUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .url()
  .superRefine((value, ctx) => {
    // (No URL global in this package's lib; .url() has already parsed it.)
    if (!/^https?:\/\//i.test(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Webhook URL must use https' });
    }
    // Credentials in a URL end up in logs and in the admin list screen.
    if (/^[a-z]+:\/\/[^/?#]*@/i.test(value)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Webhook URL must not contain credentials' });
    }
    if (value.includes('#')) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Webhook URL must not contain a fragment' });
    }
  });

export const createWebhookSubscriptionSchema = z.object({
  url: webhookUrlSchema,
  events: z
    .array(webhookEventSchema)
    .min(1)
    .refine((events) => new Set(events).size === events.length, { message: 'events must not repeat' }),
});
export type CreateWebhookSubscriptionInput = z.infer<typeof createWebhookSubscriptionSchema>;

export const webhookIdParamSchema = z.object({ webhookId: z.string().uuid() });
export type WebhookIdParamInput = z.infer<typeof webhookIdParamSchema>;
