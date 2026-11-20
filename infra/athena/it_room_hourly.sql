CREATE EXTERNAL TABLE IF NOT EXISTS it_room_hourly (
  room_id          string,
  ts               timestamp,
  kwh              double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/it_room_hourly/'
