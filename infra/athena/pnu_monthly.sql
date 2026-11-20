CREATE EXTERNAL TABLE IF NOT EXISTS pnu_monthly (
  building_code    string,
  `month`          string,
  kwh              double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/pnu_monthly/'
