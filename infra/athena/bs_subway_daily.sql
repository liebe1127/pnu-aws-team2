CREATE EXTERNAL TABLE IF NOT EXISTS bs_subway_daily (
  station          string,
  `date`           timestamp,
  riders           bigint,
  `month`          bigint,
  is_weekend       boolean,
  is_term          boolean
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/bs_subway_daily/'
