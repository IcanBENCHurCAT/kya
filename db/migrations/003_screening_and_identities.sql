-- ============================================================
-- KYA Screening Audit Logs & Wallet Identities — Supabase Migration
-- ============================================================
-- Persists sanctions screening audit logs and beneficial-owner
-- wallet identity mappings so state survives container restarts.
--
-- Tables:
-- 1. screening_audit_logs
-- 2. wallet_identities
-- ============================================================

-- ---------------------------------------------------------------------------
-- 1. Screening Audit Logs Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS screening_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  timestamp BIGINT NOT NULL,
  event_type TEXT NOT NULL,
  wallet_address TEXT,
  beneficial_owner TEXT,
  result TEXT NOT NULL,
  confidence DOUBLE PRECISION NOT NULL DEFAULT 0,
  matched_entries JSONB NOT NULL DEFAULT '[]'::jsonb,
  matched_list_names JSONB NOT NULL DEFAULT '[]'::jsonb,
  screenable_target TEXT NOT NULL,
  details TEXT,
  metadata JSONB
);

CREATE INDEX IF NOT EXISTS idx_screening_audit_logs_timestamp
  ON screening_audit_logs (timestamp DESC);
CREATE INDEX IF NOT EXISTS idx_screening_audit_logs_event_type
  ON screening_audit_logs (event_type);
CREATE INDEX IF NOT EXISTS idx_screening_audit_logs_result
  ON screening_audit_logs (result);
CREATE INDEX IF NOT EXISTS idx_screening_audit_logs_target
  ON screening_audit_logs (screenable_target);

-- ---------------------------------------------------------------------------
-- 2. Wallet Identities Table
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS wallet_identities (
  wallet_address TEXT PRIMARY KEY,
  owner_name TEXT NOT NULL,
  nationality TEXT,
  date_of_birth TEXT,
  verification_method TEXT NOT NULL DEFAULT 'email',
  verification_id UUID NOT NULL DEFAULT gen_random_uuid(),
  alt_addresses JSONB NOT NULL DEFAULT '[]'::jsonb,
  verified_at BIGINT NOT NULL,
  updated_at BIGINT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_wallet_identities_owner_name
  ON wallet_identities (owner_name);
CREATE INDEX IF NOT EXISTS idx_wallet_identities_updated_at
  ON wallet_identities (updated_at DESC);

-- ---------------------------------------------------------------------------
-- 3. Row-Level Security (RLS) Policies
-- ---------------------------------------------------------------------------
ALTER TABLE screening_audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE wallet_identities ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow read access to authenticated users on screening_audit_logs"
  ON screening_audit_logs FOR SELECT TO authenticated USING (true);

CREATE POLICY "Allow read access to authenticated users on wallet_identities"
  ON wallet_identities FOR SELECT TO authenticated USING (true);

CREATE POLICY "Allow write access for service role on screening_audit_logs"
  ON screening_audit_logs FOR ALL TO service_role USING (true) WITH CHECK (true);

CREATE POLICY "Allow write access for service role on wallet_identities"
  ON wallet_identities FOR ALL TO service_role USING (true) WITH CHECK (true);
