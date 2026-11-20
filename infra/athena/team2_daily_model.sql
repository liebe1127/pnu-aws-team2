CREATE EXTERNAL TABLE IF NOT EXISTS team2_daily_model (
  building_id   string,
  `date`        date,
  actual_kwh    double,
  expected_kwh  double,
  residual      double,
  residual_z    double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/team2_daily_model/'
