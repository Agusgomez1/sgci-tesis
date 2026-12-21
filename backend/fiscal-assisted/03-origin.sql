-- A restored or imported document must belong to this installation's provenance.
ALTER TABLE sgci.assisted_installation ADD UNIQUE (training);
ALTER TABLE sgci.assisted_documents ADD CONSTRAINT assisted_document_origin
 FOREIGN KEY (training) REFERENCES sgci.assisted_installation(training);
