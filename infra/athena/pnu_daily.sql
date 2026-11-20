CREATE EXTERNAL TABLE IF NOT EXISTS pnu_daily (
  building_code    string,
  meter            string,
  `date`           date,
  kwh              double,
  day_type         string,
  term             string,
  avg_temp         double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/pnu_daily/'
