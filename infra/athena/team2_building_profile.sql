CREATE EXTERNAL TABLE IF NOT EXISTS team2_building_profile (
  building_id     string,
  slope_per_degc  double,
  base_load       double,
  cluster_id      bigint,
  primary_use     string,
  sqm             double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/team2_building_profile/'
