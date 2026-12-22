CREATE TABLE IF NOT EXISTS `h1b_sponsors` (
  `domain` text PRIMARY KEY NOT NULL,
  `employer` text NOT NULL,
  `requests` integer NOT NULL,
  `last_request` text NOT NULL,
  `approved` integer NOT NULL,
  `last_approved_year` integer,
  `run` text NOT NULL
);
