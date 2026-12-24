-- Each forecast method keeps its own row in the same week, so that methods can be compared on the same companies.
CREATE TABLE next_role_forecasts_new (
  company_domain TEXT NOT NULL,
  frozen_week TEXT NOT NULL,
  frozen_at TEXT NOT NULL,
  model_version TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  PRIMARY KEY (company_domain, frozen_week, model_version)
);
INSERT INTO next_role_forecasts_new SELECT company_domain, frozen_week, frozen_at, model_version, roles_json FROM next_role_forecasts;
DROP TABLE next_role_forecasts;
ALTER TABLE next_role_forecasts_new RENAME TO next_role_forecasts;
-- Scores after 7, 14 and 30 days.
CREATE TABLE IF NOT EXISTS next_role_scores (
  scored_on TEXT NOT NULL,
  model_version TEXT NOT NULL,
  check_days INTEGER NOT NULL,
  score_json TEXT NOT NULL,
  PRIMARY KEY (scored_on, model_version, check_days)
);
