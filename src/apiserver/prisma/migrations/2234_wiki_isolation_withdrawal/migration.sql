-- An isolation withdrawal records when it happened without an entry or repository path.
ALTER TABLE "wiki_doc_sentence"
  DROP CONSTRAINT "wiki_doc_sentence_withdrawn_reason_chk",
  DROP CONSTRAINT "wiki_doc_sentence_withdrawn_chk",
  ADD CONSTRAINT "wiki_doc_sentence_withdrawn_reason_chk" CHECK (
    "withdrawn_reason" IS NULL OR "withdrawn_reason" IN (
      'rejected', 'retired', 'superseded', 'anchor_changed', 'anchor_missing', 'out_of_scope')),
  ADD CONSTRAINT "wiki_doc_sentence_withdrawn_chk" CHECK (
    ("status" = 'withdrawn') = ("withdrawn_at" IS NOT NULL)
    AND ("withdrawn_at" IS NULL) = ("withdrawn_reason" IS NULL)
    AND ("withdrawn_entry_id" IS NULL OR "withdrawn_path" IS NULL)
    AND CASE WHEN "withdrawn_reason" = 'out_of_scope'
      THEN "withdrawn_entry_id" IS NULL AND "withdrawn_path" IS NULL
      ELSE ("withdrawn_at" IS NULL) = ("withdrawn_entry_id" IS NULL AND "withdrawn_path" IS NULL)
    END);
