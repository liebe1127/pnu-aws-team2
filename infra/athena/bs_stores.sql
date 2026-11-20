CREATE EXTERNAL TABLE IF NOT EXISTS bs_stores (
  `store`          string,
  category         string,
  subcategory      string,
  address          string,
  road_address     string,
  `floor`          string,
  building_name    string,
  lat              double,
  lng              double,
  lot              string,
  x_pct            double,
  y_pct            double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/bs_stores/'
