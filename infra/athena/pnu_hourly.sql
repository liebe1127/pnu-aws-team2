CREATE EXTERNAL TABLE IF NOT EXISTS pnu_hourly (
  building_code    string,
  ts               timestamp,
  kwh              double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/pnu_hourly/'
