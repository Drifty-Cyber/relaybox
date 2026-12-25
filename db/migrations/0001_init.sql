-- Relaybox schema. "__SCHEMA__" is replaced with the validated schema name by scripts/migrate.mjs.
-- Forward-only: nothing here drops or rewrites existing data.

CREATE SCHEMA IF NOT EXISTS "__SCHEMA__";

CREATE TABLE "__SCHEMA__".users (
    id            bigserial PRIMARY KEY,
    name          text        NOT NULL CHECK (char_length(name) BETWEEN 1 AND 100),
    email         text        NOT NULL UNIQUE CHECK (char_length(email) BETWEEN 3 AND 254),
    password_hash text        NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now()
);

-- Only the SHA-256 of a session token is stored.
CREATE TABLE "__SCHEMA__".sessions (
    id           bigserial PRIMARY KEY,
    user_id      bigint      NOT NULL REFERENCES "__SCHEMA__".users (id) ON DELETE CASCADE,
    token_hash   char(64)    NOT NULL UNIQUE,
    expires_at   timestamptz NOT NULL,
    created_at   timestamptz NOT NULL DEFAULT now(),
    last_used_at timestamptz
);
CREATE INDEX sessions_user_idx ON "__SCHEMA__".sessions (user_id);
CREATE INDEX sessions_expiry_idx ON "__SCHEMA__".sessions (expires_at);

CREATE TABLE "__SCHEMA__".sources (
    id                  uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id             bigint      NOT NULL REFERENCES "__SCHEMA__".users (id) ON DELETE CASCADE,
    name                text        NOT NULL,
    provider            text        NOT NULL CHECK (provider IN ('stripe', 'paystack', 'github')),
    ingest_token        char(40)    NOT NULL UNIQUE,
    signing_secret      text        NOT NULL, -- encrypted (AES-256-GCM)
    events_received     bigint      NOT NULL DEFAULT 0,
    signatures_rejected bigint      NOT NULL DEFAULT 0,
    last_event_at       timestamptz,
    created_at          timestamptz NOT NULL DEFAULT now(),
    updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sources_user_idx ON "__SCHEMA__".sources (user_id, created_at);

CREATE TABLE "__SCHEMA__".destinations (
    id                    uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id             uuid        NOT NULL REFERENCES "__SCHEMA__".sources (id) ON DELETE CASCADE,
    name                  text        NOT NULL,
    url                   text        NOT NULL,
    event_types           jsonb,
    signing_secret        text        NOT NULL, -- encrypted (AES-256-GCM)
    enabled               boolean     NOT NULL DEFAULT true,
    max_attempts          smallint    NOT NULL,
    rate_limit_per_minute integer     NOT NULL,
    timeout_seconds       smallint    NOT NULL,
    circuit_state         text        NOT NULL DEFAULT 'closed' CHECK (circuit_state IN ('closed', 'open', 'half_open')),
    consecutive_failures  integer     NOT NULL DEFAULT 0,
    circuit_open_count    integer     NOT NULL DEFAULT 0,
    circuit_opened_until  timestamptz,
    created_at            timestamptz NOT NULL DEFAULT now(),
    updated_at            timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX destinations_source_idx ON "__SCHEMA__".destinations (source_id);

CREATE TABLE "__SCHEMA__".webhook_events (
    id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    source_id         uuid        NOT NULL REFERENCES "__SCHEMA__".sources (id) ON DELETE CASCADE,
    provider          text        NOT NULL,
    provider_event_id text        NOT NULL,
    event_type        text        NOT NULL,
    headers           jsonb       NOT NULL,
    payload           text        NOT NULL,
    payload_sha256    char(64)    NOT NULL,
    received_at       timestamptz NOT NULL,
    created_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (source_id, provider_event_id)
);
CREATE INDEX webhook_events_source_received_idx ON "__SCHEMA__".webhook_events (source_id, received_at DESC, id DESC);

CREATE TABLE "__SCHEMA__".deliveries (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    event_id         uuid        NOT NULL REFERENCES "__SCHEMA__".webhook_events (id) ON DELETE CASCADE,
    destination_id   uuid        NOT NULL REFERENCES "__SCHEMA__".destinations (id) ON DELETE CASCADE,
    kind             text        NOT NULL CHECK (kind IN ('initial', 'replay')),
    status           text        NOT NULL CHECK (status IN ('pending', 'in_flight', 'delivered', 'dead')),
    attempts         smallint    NOT NULL DEFAULT 0,
    max_attempts     smallint    NOT NULL,
    next_attempt_at  timestamptz,
    lease_token      char(32),
    lease_expires_at timestamptz,
    last_status_code smallint,
    last_error       text,
    delivered_at     timestamptz,
    dead_at          timestamptz,
    created_at       timestamptz NOT NULL DEFAULT now(),
    updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX deliveries_event_idx ON "__SCHEMA__".deliveries (event_id, status);
CREATE INDEX deliveries_destination_idx ON "__SCHEMA__".deliveries (destination_id, status);
CREATE INDEX deliveries_status_created_idx ON "__SCHEMA__".deliveries (status, created_at DESC, id DESC);
-- The pump only scans the two "needs work" states.
CREATE INDEX deliveries_due_idx ON "__SCHEMA__".deliveries (next_attempt_at) WHERE status = 'pending';
CREATE INDEX deliveries_lease_idx ON "__SCHEMA__".deliveries (lease_expires_at) WHERE status = 'in_flight';

CREATE TABLE "__SCHEMA__".delivery_attempts (
    id               uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
    delivery_id      uuid        NOT NULL REFERENCES "__SCHEMA__".deliveries (id) ON DELETE CASCADE,
    attempt_number   smallint    NOT NULL,
    started_at       timestamptz NOT NULL,
    duration_ms      integer     NOT NULL,
    status_code      smallint,
    outcome          text        NOT NULL CHECK (outcome IN ('success', 'http_error', 'network_error', 'timeout', 'blocked')),
    error            text,
    response_excerpt text,
    created_at       timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX delivery_attempts_delivery_idx ON "__SCHEMA__".delivery_attempts (delivery_id, attempt_number);

CREATE TABLE "__SCHEMA__".replay_requests (
    id              bigserial   PRIMARY KEY,
    user_id         bigint      NOT NULL REFERENCES "__SCHEMA__".users (id) ON DELETE CASCADE,
    idempotency_key text        NOT NULL,
    event_id        uuid        NOT NULL REFERENCES "__SCHEMA__".webhook_events (id) ON DELETE CASCADE,
    request_hash    char(64)    NOT NULL,
    response        jsonb       NOT NULL,
    created_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, idempotency_key)
);

-- Fixed-window counters shared by every serverless instance.
CREATE TABLE "__SCHEMA__".rate_limits (
    key          text        NOT NULL,
    window_start timestamptz NOT NULL,
    hits         integer     NOT NULL,
    expires_at   timestamptz NOT NULL,
    PRIMARY KEY (key, window_start)
);
CREATE INDEX rate_limits_expiry_idx ON "__SCHEMA__".rate_limits (expires_at);

-- Supabase lockdown: the browser-facing roles get nothing, and RLS (with no
-- policies) denies every role that does not own the tables.
DO $$
DECLARE
    role_name text;
    t record;
BEGIN
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
            EXECUTE format('REVOKE ALL ON SCHEMA %I FROM %I', '__SCHEMA__', role_name);
            EXECUTE format('REVOKE ALL ON ALL TABLES IN SCHEMA %I FROM %I', '__SCHEMA__', role_name);
            EXECUTE format('REVOKE ALL ON ALL SEQUENCES IN SCHEMA %I FROM %I', '__SCHEMA__', role_name);
            EXECUTE format('REVOKE ALL ON ALL FUNCTIONS IN SCHEMA %I FROM %I', '__SCHEMA__', role_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON TABLES FROM %I', '__SCHEMA__', role_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON SEQUENCES FROM %I', '__SCHEMA__', role_name);
            EXECUTE format('ALTER DEFAULT PRIVILEGES IN SCHEMA %I REVOKE ALL ON FUNCTIONS FROM %I', '__SCHEMA__', role_name);
        END IF;
    END LOOP;

    FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = '__SCHEMA__' LOOP
        EXECUTE format('ALTER TABLE %I.%I ENABLE ROW LEVEL SECURITY', '__SCHEMA__', t.tablename);
    END LOOP;
END
$$;
