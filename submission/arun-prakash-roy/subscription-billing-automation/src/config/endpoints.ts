export const ENDPOINTS = {
  SUBSCRIPTIONS: "/subscriptions",
  SUBSCRIPTION: (id: string) => `/subscriptions/${id}`,
  CANCEL_SUBSCRIPTION: (id: string) => `/subscriptions/${id}/cancel`,
  CHANGE_SUBSCRIPTION_PLAN: (id: string) => `/subscriptions/${id}/change-plan`,
  PAYMENT_WEBHOOK: "/webhooks/payment-provider",
} as const;
