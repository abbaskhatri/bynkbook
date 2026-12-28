CREATE TABLE "check_archive" (
  "check_id" UUID PRIMARY KEY REFERENCES "check_payment" ("id") ON DELETE CASCADE ON UPDATE NO ACTION,
  "pdf" BYTEA NOT NULL,
  "saved_at" TIMESTAMPTZ(6) NOT NULL
);
