CREATE EXTERNAL TABLE IF NOT EXISTS bs_subway_hourly (
  station          string,
  is_term          boolean,
  `hour`           bigint,
  avg_riders       double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/bs_subway_hourly/'
