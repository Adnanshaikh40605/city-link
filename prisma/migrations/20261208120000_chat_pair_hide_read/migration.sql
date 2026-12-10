-- One conversation per user pair + per-user hide/read cursors.
ALTER TABLE "Conversation" ADD COLUMN IF NOT EXISTS "pairKey" TEXT;
ALTER TABLE "ConversationMember" ADD COLUMN IF NOT EXISTS "hiddenAt" TIMESTAMP(3);
ALTER TABLE "ConversationMember" ADD COLUMN IF NOT EXISTS "lastReadAt" TIMESTAMP(3);

CREATE UNIQUE INDEX IF NOT EXISTS "Conversation_pairKey_key" ON "Conversation"("pairKey");
