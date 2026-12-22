SET search_path TO commerce, public;

ALTER TABLE buyin_collection_receipts
  ADD COLUMN ranking_period text NOT NULL DEFAULT '' CHECK (ranking_period IN ('', '3', '4')),
  ADD COLUMN video_ids text[] NOT NULL DEFAULT '{}';
ALTER TABLE buyin_collection_receipts DROP CONSTRAINT buyin_collection_receipts_pkey;
ALTER TABLE buyin_collection_receipts ADD PRIMARY KEY (run_id, product_source_id, ranking_period);
