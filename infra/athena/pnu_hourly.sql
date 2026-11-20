CREATE EXTERNAL TABLE IF NOT EXISTS pnu_hourly (
  building_code    string,
  meter            string,
  ts               timestamp,
  kwh              double,
  air_temp         double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/pnu_hourly/'
