CREATE EXTERNAL TABLE IF NOT EXISTS bs_lots (
  lot              string,
  address          string,
  building_name    string,
  stores           bigint,
  main_category    string,
  food_share       double,
  lat              double,
  lng              double,
  x_pct            double,
  y_pct            double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/bs_lots/'
