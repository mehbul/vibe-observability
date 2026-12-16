CREATE INDEX log_recency ON signals(occurred DESC,id DESC) WHERE type='log';
