import { z } from 'zod';








export const webhookEventSchema = z.enum(['CollectionPosted', 'CollectionCancelled']);
export type WebhookEventInput = z.infer<typeof webhookEventSchema>;




export const webhookUrlSchema = z
  .string()
  .trim()
  .max(2048)
  .url()
  .superRefine((value, ctx) => {
    
    if (!/^https?:\/\
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Webhook URL must use https' });
    }
    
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
