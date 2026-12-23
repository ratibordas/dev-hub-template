DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='sample' AND column_name='note') THEN
    RAISE EXCEPTION 'Missing column';
  END IF;
END $$;
