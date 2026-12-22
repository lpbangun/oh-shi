-- Next-role forecasts, stored before the outcome is known. Rows are never updated.
CREATE TABLE IF NOT EXISTS next_role_forecasts (
  company_domain TEXT NOT NULL,
  frozen_week TEXT NOT NULL,
  frozen_at TEXT NOT NULL,
  model_version TEXT NOT NULL,
  roles_json TEXT NOT NULL,
  PRIMARY KEY (company_domain, frozen_week)
);
