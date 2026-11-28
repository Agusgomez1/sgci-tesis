-- Local preparation only; no application grants or registered worker.
CREATE TABLE sgci.external_poll_schedule (
 order_id uuid PRIMARY KEY REFERENCES sgci.external_orders(id),
 cycle_started_at timestamptz NOT NULL, deadline timestamptz NOT NULL, next_at timestamptz NOT NULL,
 attempts integer NOT NULL DEFAULT 0 CHECK(attempts BETWEEN 0 AND 6),
 total_attempts integer NOT NULL DEFAULT 0 CHECK(total_attempts BETWEEN 0 AND 18),
 state text NOT NULL DEFAULT 'READY' CHECK(state IN ('READY','SUSPENDED','FINISHED')),
 reason text CHECK(reason IN ('BUDGET','NO_ID','INVALID','RETRY_AFTER','RECONCILIATION','APPROVED')),
 CHECK(deadline>cycle_started_at AND deadline<=cycle_started_at+interval '30 seconds')
);
CREATE TABLE sgci.external_poll_accounts (
 account_id text NOT NULL, environment text NOT NULL,
 next_at timestamptz NOT NULL, blocked boolean NOT NULL DEFAULT false,
 PRIMARY KEY(account_id,environment)
);
REVOKE ALL ON sgci.external_poll_schedule,sgci.external_poll_accounts FROM PUBLIC;
