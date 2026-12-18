-- The broker a statement came from: Fortuneo, or DeGiro from now on. Each broker is read apart.
ALTER TABLE fortuneo_file ADD COLUMN broker TEXT NOT NULL DEFAULT 'fortuneo' CHECK (broker IN ('fortuneo', 'degiro'));
