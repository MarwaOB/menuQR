-- Add tenant ownership links without guessing ownership for existing rows.
-- Rows left with a NULL restaurant_id are intentionally inaccessible through
-- authenticated restaurant endpoints until an operator assigns their owner.
ALTER TABLE Menu
  ADD COLUMN IF NOT EXISTS restaurant_id INTEGER REFERENCES Restaurant(id) ON DELETE CASCADE;

ALTER TABLE Section
  ADD COLUMN IF NOT EXISTS restaurant_id INTEGER REFERENCES Restaurant(id) ON DELETE CASCADE;

ALTER TABLE InternalClient
  ADD COLUMN IF NOT EXISTS restaurant_id INTEGER REFERENCES Restaurant(id) ON DELETE CASCADE;

ALTER TABLE ExternalClient
  ADD COLUMN IF NOT EXISTS restaurant_id INTEGER REFERENCES Restaurant(id) ON DELETE CASCADE;

ALTER TABLE OrderTable
  ADD COLUMN IF NOT EXISTS restaurant_id INTEGER REFERENCES Restaurant(id) ON DELETE CASCADE;

ALTER TABLE Section DROP CONSTRAINT IF EXISTS section_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS idx_section_restaurant_name
  ON Section(restaurant_id, name);

CREATE INDEX IF NOT EXISTS idx_menu_restaurant ON Menu(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_section_restaurant ON Section(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_internal_client_restaurant ON InternalClient(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_external_client_restaurant ON ExternalClient(restaurant_id);
CREATE INDEX IF NOT EXISTS idx_order_restaurant ON OrderTable(restaurant_id);
