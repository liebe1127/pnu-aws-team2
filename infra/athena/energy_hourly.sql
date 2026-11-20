CREATE EXTERNAL TABLE IF NOT EXISTS energy_hourly (
  building_id      string,
  ts               timestamp,
  meter            string,
  `value`          double,
  is_outlier       boolean,
  air_temp         double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/energy_hourly/'
