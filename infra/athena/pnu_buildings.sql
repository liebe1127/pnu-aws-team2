CREATE EXTERNAL TABLE IF NOT EXISTS pnu_buildings (
  building_code    string,
  name             string,
  sqm              double,
  cnu_group        string,
  cnu_member       string,
  match_basis      string,
  assumed          boolean,
  k                double,
  floors           string,
  built_year       bigint
)
STORED AS PARQUET
LOCATION 's3://__DATA_BUCKET__/data/pnu_buildings/'
