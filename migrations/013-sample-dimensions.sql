-- Existing and uninstrumented requests have unknown values, never a default region or runtime.
ALTER TABLE events ADD COLUMN region TEXT;
ALTER TABLE events ADD COLUMN runtime TEXT;
ALTER TABLE signals ADD COLUMN region TEXT;
ALTER TABLE signals ADD COLUMN runtime TEXT;
