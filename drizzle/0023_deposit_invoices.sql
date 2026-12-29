-- PREPARED ONLY. Rehearse with 0020/0021/0022 on an isolated restored clone.
-- One row per accepted quote. The primary key prevents a second deposit for it.
CREATE TABLE deposit_invoices (
  quoteTokenId int PRIMARY KEY,
  estimateId int NOT NULL,
  userId int NOT NULL,
  status enum('sending','unconfirmed','failed','sent') NOT NULL,
  idempotencyKey varchar(128) NOT NULL,
  request json NOT NULL,
  xeroInvoiceId varchar(64) NULL,
  xeroInvoiceNumber varchar(255) NULL,
  attemptedAt timestamp NOT NULL,
  createdAt timestamp NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY deposit_invoices_estimate_idx (estimateId)
);
