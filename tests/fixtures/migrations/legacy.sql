DO $$ BEGIN
  IF (SELECT count(*) FROM sample WHERE id=42) <> 1 THEN
    RAISE EXCEPTION 'Existing row lost';
  END IF;
END $$;
INSERT INTO sample(id) VALUES (43);
SELECT id FROM sample WHERE id=43;
