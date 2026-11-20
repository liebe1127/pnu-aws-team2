CREATE EXTERNAL TABLE IF NOT EXISTS team2_energy_daily (
  `date`        date,
  building_id   string,
  meter         string,
  total_kwh     double,
  kwh_per_sqm   double,
  avg_temp      double,
  is_holiday    boolean,
  is_weekend    boolean
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/team2_energy_daily/'
