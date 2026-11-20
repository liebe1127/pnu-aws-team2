CREATE EXTERNAL TABLE IF NOT EXISTS model_coefs (
  building_id      string,
  meter            string,
  intercept        double,
  coef_hdd         double,
  coef_cdd         double,
  coef_weekend     double,
  coef_holiday     double,
  coef_break       double,
  resid_scale      double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/model_coefs/'
