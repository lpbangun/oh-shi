-- The pictures of site_shots, 720 pixels wide, for the small places on the home page.
-- The job site-shots.yml fills it by itself. An empty table changes nothing: the large picture shows.
CREATE TABLE IF NOT EXISTS site_shots_small (
  domain TEXT PRIMARY KEY,
  image TEXT NOT NULL
);
