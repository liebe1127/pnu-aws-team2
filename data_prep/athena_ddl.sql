-- team2 DB에 Athena 테이블 등록. <ACCOUNT_ID>를 바꿔서 workgroup team2-wg 에서 실행한다.
-- 파일 위치: data_prep/output/<테이블> → s3://team2-data-<ACCOUNT_ID>/data/<테이블>/
-- team2_energy는 partition projection을 써서 MSCK REPAIR 없이 meter 파티션을 인식한다.

CREATE EXTERNAL TABLE IF NOT EXISTS team2.team2_energy (
  `timestamp`  timestamp,
  building_id  string,
  site_id      string,
  value        double,
  kwh_per_sqm  double,
  air_temp     double,
  primary_use  string,
  sub_use      string,
  sqm          double,
  is_outlier   boolean
)
PARTITIONED BY (meter string)
STORED AS PARQUET
LOCATION 's3://team2-data-<ACCOUNT_ID>/data/team2_energy/'
TBLPROPERTIES (
  'projection.enabled' = 'true',
  'projection.meter.type' = 'enum',
  'projection.meter.values' = 'electricity,chilledwater,steam,hotwater,gas',
  'storage.location.template' = 's3://team2-data-<ACCOUNT_ID>/data/team2_energy/meter=${meter}/'
);

CREATE EXTERNAL TABLE IF NOT EXISTS team2.team2_energy_daily (
  `date`       date,
  building_id  string,
  site_id      string,
  meter        string,
  total_kwh    double,
  kwh_per_sqm  double,
  avg_temp     double,
  hours        bigint,
  is_holiday   boolean,
  is_weekend   boolean
)
STORED AS PARQUET
LOCATION 's3://team2-data-<ACCOUNT_ID>/data/team2_energy_daily/';

CREATE EXTERNAL TABLE IF NOT EXISTS team2.team2_building (
  building_id  string,
  site_id      string,
  primary_use  string,
  sub_use      string,
  sqm          double,
  lat          double,
  lng          double,
  timezone     string,
  year_built   int,
  meters       string
)
STORED AS PARQUET
LOCATION 's3://team2-data-<ACCOUNT_ID>/data/team2_building/';

CREATE EXTERNAL TABLE IF NOT EXISTS team2.team2_daily_model (
  building_id   string,
  site_id       string,
  meter         string,
  `date`        date,
  actual_kwh    double,
  expected_kwh  double,
  residual      double,
  residual_z    double,
  avg_temp      double,
  is_holiday    boolean,
  is_weekend    boolean
)
STORED AS PARQUET
LOCATION 's3://team2-data-<ACCOUNT_ID>/data/team2_daily_model/';

CREATE EXTERNAL TABLE IF NOT EXISTS team2.team2_building_profile (
  building_id     string,
  site_id         string,
  primary_use     string,
  sub_use         string,
  sqm             double,
  cluster_id      int,
  avg_daily_kwh   double,
  kwh_per_sqm     double,
  usage_pctl      double,
  base_load       double,
  peak_load       double,
  weekend_ratio   double,
  slope_per_degc  double,
  heating_slope   double
)
STORED AS PARQUET
LOCATION 's3://team2-data-<ACCOUNT_ID>/data/team2_building_profile/';

-- 가상 데이터 (build_virtual.py). IT관 = Moose_education_Marina, 2017-11-15 ~ 2017-12-15
CREATE EXTERNAL TABLE IF NOT EXISTS team2.team2_idu_status (
  `timestamp`    timestamp,
  building_id    string,
  room_id        string,
  idu_id         string,
  power_state    string,
  setpoint_c     double,
  indoor_temp_c  double,
  power_kwh      double,
  occupied       boolean
)
STORED AS PARQUET
LOCATION 's3://team2-data-<ACCOUNT_ID>/data/team2_idu_status/';
