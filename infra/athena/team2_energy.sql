CREATE EXTERNAL TABLE IF NOT EXISTS team2_energy (
  `timestamp`   timestamp,
  building_id   string,
  meter         string,
  value         double,
  kwh_per_sqm   double,
  air_temp      double,
  primary_use   string,
  sqm           double,
  site_id       string,
  is_outlier    boolean
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/team2_energy/'
