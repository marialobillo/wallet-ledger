-- Up Migration

-- Money is stored in cents. No table stores a balance: it is calculated from entries.

CREATE TABLE accounts (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  kind        text NOT NULL
    CONSTRAINT accounts_kind_valid
    CHECK (kind IN ('user_wallet', 'platform_revenue', 'processor', 'payouts')),
  owner_id    uuid,
  currency    text NOT NULL
    CONSTRAINT accounts_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  created_at  timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT accounts_owner_only_for_wallets
    CHECK ((kind = 'user_wallet') = (owner_id IS NOT NULL)),
  CONSTRAINT accounts_kind_owner_currency_unique
    UNIQUE NULLS NOT DISTINCT (kind, owner_id, currency),
  -- Target of the composite foreign keys that keep one currency.
  CONSTRAINT accounts_id_currency_unique UNIQUE (id, currency)
);

CREATE TABLE transactions (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  idempotency_key  text NOT NULL
    CONSTRAINT transactions_idempotency_key_unique UNIQUE,
  kind             text NOT NULL
    CONSTRAINT transactions_kind_valid
    CHECK (kind IN ('deposit', 'purchase', 'payout', 'refund')),
  currency         text NOT NULL
    CONSTRAINT transactions_currency_format CHECK (currency ~ '^[A-Z]{3}$'),
  created_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT transactions_id_currency_unique UNIQUE (id, currency)
);

CREATE TABLE entries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id  uuid NOT NULL,
  account_id      uuid NOT NULL,
  direction       text NOT NULL
    CONSTRAINT entries_direction_valid CHECK (direction IN ('debit', 'credit')),
  amount          bigint NOT NULL
    CONSTRAINT entries_amount_positive CHECK (amount > 0),
  currency        text NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT entries_transaction_currency_fk
    FOREIGN KEY (transaction_id, currency) REFERENCES transactions (id, currency),
  CONSTRAINT entries_account_currency_fk
    FOREIGN KEY (account_id, currency) REFERENCES accounts (id, currency)
);

CREATE INDEX entries_transaction_id_idx ON entries (transaction_id);
CREATE INDEX entries_account_id_idx ON entries (account_id);

CREATE TABLE webhook_events (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  provider      text NOT NULL,
  event_id      text NOT NULL,
  payload       jsonb NOT NULL,
  status        text NOT NULL
    CONSTRAINT webhook_events_status_valid
    CHECK (status IN ('received', 'processed', 'failed')),
  received_at   timestamptz NOT NULL DEFAULT now(),
  processed_at  timestamptz,
  CONSTRAINT webhook_events_provider_event_unique UNIQUE (provider, event_id)
);

CREATE TABLE holds (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id      uuid NOT NULL,
  currency        text NOT NULL,
  amount          bigint NOT NULL
    CONSTRAINT holds_amount_positive CHECK (amount > 0),
  status          text NOT NULL
    CONSTRAINT holds_status_valid
    CHECK (status IN ('active', 'captured', 'released')),
  transaction_id  uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT holds_account_currency_fk
    FOREIGN KEY (account_id, currency) REFERENCES accounts (id, currency),
  CONSTRAINT holds_transaction_currency_fk
    FOREIGN KEY (transaction_id, currency) REFERENCES transactions (id, currency)
);

CREATE INDEX holds_account_id_idx ON holds (account_id);

-- Debits equal credits. Deferred, so it is checked at COMMIT, when all entries are in.
CREATE FUNCTION check_transaction_balanced() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE
  changed uuid[] := '{}';
  unbalanced uuid;
BEGIN
  IF TG_OP <> 'INSERT' THEN changed := changed || OLD.transaction_id; END IF;
  IF TG_OP <> 'DELETE' THEN changed := changed || NEW.transaction_id; END IF;

  SELECT transaction_id INTO unbalanced
  FROM entries
  WHERE transaction_id = ANY (changed)
  GROUP BY transaction_id
  HAVING sum(CASE direction WHEN 'debit' THEN amount ELSE -amount END) <> 0
  LIMIT 1;

  IF FOUND THEN
    RAISE EXCEPTION 'transaction % has debits different from credits', unbalanced
      USING ERRCODE = 'check_violation', CONSTRAINT = 'entries_balanced';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER entries_balanced
  AFTER INSERT OR UPDATE OR DELETE ON entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_transaction_balanced();

-- Down Migration

DROP TABLE holds;
DROP TABLE webhook_events;
DROP TABLE entries;
DROP TABLE transactions;
DROP TABLE accounts;
DROP FUNCTION check_transaction_balanced();
