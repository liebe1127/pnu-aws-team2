CREATE EXTERNAL TABLE IF NOT EXISTS team2_idu_status (
  `timestamp`    timestamp,
  idu_id         string,
  power_state    string,
  setpoint_c     double,
  indoor_temp_c  double,
  power_kwh      double,
  occupied       boolean
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/team2_idu_status/'
