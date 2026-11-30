SET search_path TO commerce, public;

ALTER TABLE reference_review_requests
 ADD COLUMN lookup_dispatch_state text,
 ADD COLUMN lookup_payload_sha256 text,
 ADD COLUMN lookup_recovery_count integer NOT NULL DEFAULT 0;
ALTER TABLE reference_review_requests
 ADD CONSTRAINT reference_lookup_dispatch_state_check CHECK(
   lookup_dispatch_state IS NULL OR (stage='lookup' AND lookup_dispatch_state IN ('not-dispatched','dispatching'))),
 ADD CONSTRAINT reference_lookup_payload_check CHECK(
   lookup_payload_sha256 IS NULL OR (stage='lookup' AND lookup_payload_sha256 ~ '^[a-f0-9]{64}$')),
 ADD CONSTRAINT reference_lookup_recovery_count_check CHECK(
   lookup_recovery_count BETWEEN 0 AND 2 AND (stage='lookup' OR lookup_recovery_count=0));

CREATE FUNCTION protect_reference_lookup_dispatch() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.lookup_dispatch_state IS NULL AND
    (NEW.lookup_dispatch_state IS NOT NULL OR NEW.lookup_payload_sha256 IS NOT NULL OR NEW.lookup_recovery_count<>0) THEN
  RAISE EXCEPTION 'REFERENCE_LOOKUP_LEGACY_DISPATCH_IMMUTABLE';
 END IF;
 IF OLD.lookup_dispatch_state='dispatching' AND NEW.lookup_dispatch_state IS DISTINCT FROM OLD.lookup_dispatch_state THEN
  RAISE EXCEPTION 'REFERENCE_LOOKUP_DISPATCH_IRREVERSIBLE';
 END IF;
 IF OLD.lookup_payload_sha256 IS NOT NULL AND NEW.lookup_payload_sha256 IS DISTINCT FROM OLD.lookup_payload_sha256 THEN
  RAISE EXCEPTION 'REFERENCE_LOOKUP_PAYLOAD_IMMUTABLE';
 END IF;
 IF NEW.lookup_recovery_count<>OLD.lookup_recovery_count AND NOT(
    NEW.lookup_recovery_count=OLD.lookup_recovery_count+1 AND OLD.status='failed' AND NEW.status='running' AND OLD.lookup_dispatch_state='not-dispatched') THEN
  RAISE EXCEPTION 'REFERENCE_LOOKUP_RECOVERY_COUNTER_INVALID';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER reference_lookup_dispatch_guard BEFORE UPDATE ON reference_review_requests
 FOR EACH ROW EXECUTE FUNCTION protect_reference_lookup_dispatch();
