CREATE EXTERNAL TABLE IF NOT EXISTS bs_energy (
  lot              string,
  ym               string,
  kind             string,
  usage            double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/bs_energy/'
