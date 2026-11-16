CREATE TABLE IF NOT EXISTS studio_creator_connect_intents (
 creator_id text NOT NULL, livemode boolean NOT NULL,
 country text NOT NULL CHECK(country IN ('US','CA')), contact_email text NOT NULL,
 first_attempt_at timestamptz NOT NULL DEFAULT now(), account_id text,
 PRIMARY KEY(creator_id,livemode)
);
