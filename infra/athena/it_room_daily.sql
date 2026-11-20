CREATE EXTERNAL TABLE IF NOT EXISTS it_room_daily (
  room_id          string,
  `date`           date,
  kwh              double,
  class_hours      double,
  day_type         string,
  term             string,
  avg_temp         double
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/it_room_daily/'
