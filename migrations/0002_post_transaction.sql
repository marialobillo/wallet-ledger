-- Up Migration

-- Hash of the request that created the transaction. It is saved next to the idempotency key,
-- so a repeated key can be checked: same hash is a replay, different hash is a conflict.
ALTER TABLE transactions ADD COLUMN payload_hash text NOT NULL;

-- A transaction needs at least one entry. entries_balanced fires once per entry row,
-- so a transaction with no entries never reaches it. This trigger covers that case.
-- Deferred, so it is checked at COMMIT, after the entries are inserted one by one.
CREATE FUNCTION check_transaction_has_entries() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM entries WHERE transaction_id = NEW.id) THEN
    RAISE EXCEPTION 'transaction % has no entries', NEW.id
      USING ERRCODE = 'check_violation', CONSTRAINT = 'transactions_have_entries';
  END IF;

  RETURN NULL;
END;
$$;

CREATE CONSTRAINT TRIGGER transactions_have_entries
  AFTER INSERT ON transactions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION check_transaction_has_entries();

-- Down Migration

DROP TRIGGER transactions_have_entries ON transactions;
DROP FUNCTION check_transaction_has_entries();
ALTER TABLE transactions DROP COLUMN payload_hash;
