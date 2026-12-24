CREATE TABLE official_group (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  enabled boolean NOT NULL DEFAULT false,
  name varchar(40) NOT NULL DEFAULT '官方交流群',
  number varchar(12) NOT NULL DEFAULT '',
  url varchar(512) NOT NULL DEFAULT '',
  revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
  CHECK (NOT enabled OR (number ~ '^[1-9][0-9]{4,11}$' AND url ~ '^https://(qm|qun)\.qq\.com/'))
);
INSERT INTO official_group(singleton) VALUES(true);
