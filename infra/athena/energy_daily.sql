CREATE EXTERNAL TABLE IF NOT EXISTS energy_daily (
  building_id      string,
  meter            string,
  `date`           timestamp,
  kwh              double,
  avg_temp         double,
  hdd              double,
  cdd              double,
  is_weekend       boolean,
  is_holiday       boolean,
  is_break         boolean,
  expected_kwh     double,
  residual         double,
  residual_z       double,
  temp_part        double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/energy_daily/'
