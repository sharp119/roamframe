-- Short-lived summaries only. Counts by style, device and traffic source stay separate.
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  visitor TEXT NOT NULL,
  day TEXT NOT NULL,
  seconds INTEGER NOT NULL,
  step INTEGER NOT NULL
) WITHOUT ROWID;
CREATE INDEX sessions_day ON sessions(day);
CREATE INDEX sessions_visitor ON sessions(visitor,day);
