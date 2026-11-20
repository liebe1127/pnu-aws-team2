CREATE EXTERNAL TABLE IF NOT EXISTS it_rooms (
  room_id          string,
  `floor`          bigint,
  name             string,
  use              string,
  x                double,
  y                double,
  w                double,
  h                double,
  area_sqm         double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/it_rooms/'
