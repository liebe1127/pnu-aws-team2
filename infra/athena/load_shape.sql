CREATE EXTERNAL TABLE IF NOT EXISTS load_shape (
  building_id      string,
  h00              double,
  h01              double,
  h02              double,
  h03              double,
  h04              double,
  h05              double,
  h06              double,
  h07              double,
  h08              double,
  h09              double,
  h10              double,
  h11              double,
  h12              double,
  h13              double,
  h14              double,
  h15              double,
  h16              double,
  h17              double,
  h18              double,
  h19              double,
  h20              double,
  h21              double,
  h22              double,
  h23              double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/load_shape/'
