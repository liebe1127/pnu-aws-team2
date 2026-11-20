CREATE EXTERNAL TABLE IF NOT EXISTS buildings (
  building_id      string,
  name             string,
  site             string,
  region           string,
  use              string,
  sqm              double,
  yearbuilt        double,
  weekend_ratio    double,
  night_ratio      double,
  cool_sens        double,
  heat_sens        double,
  cluster_id       bigint,
  cluster          string,
  elec_kwh_2017    double,
  base_load_kw     double,
  kwh_per_sqm_2017 double,
  x_pct            double,
  y_pct            double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/buildings/'
