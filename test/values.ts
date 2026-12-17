// The allowed values. The tests read them only from here.
export const ACCOUNT_KIND = {
  userWallet: 'user_wallet',
  platformRevenue: 'platform_revenue',
  processor: 'processor',
  payouts: 'payouts',
} as const;

export const WEBHOOK_STATUS = ['received', 'processed', 'failed'] as const;
export const HOLD_STATUS = ['active', 'captured', 'released'] as const;
export const TRANSACTION_KIND = ['deposit', 'purchase', 'payout', 'refund'] as const;
