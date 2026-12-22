-- Only the current reversible change matters when retiring an actor's Undo.
CREATE INDEX receipts_undo ON receipts(actor) WHERE undo IS NOT NULL;
