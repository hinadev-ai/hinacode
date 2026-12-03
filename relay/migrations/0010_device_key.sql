-- The device's X25519 public key, so the owner's machines admit it without an approval code. Null until the device registers one.
ALTER TABLE device ADD COLUMN key TEXT;
-- One device row per key within an account. A new sign-in on the same install moves the key to the new row. Another account cannot take it.
CREATE UNIQUE INDEX device_key ON device (user_id, key) WHERE key IS NOT NULL;
