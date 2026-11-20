CREATE EXTERNAL TABLE IF NOT EXISTS it_room_monthly (
  room_id          string,
  `month`          string,
  kwh              double,
  class_hours      double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/it_room_monthly/'
