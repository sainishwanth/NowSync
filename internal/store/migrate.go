package store

import (
	"database/sql"
	"fmt"
)

var migrations = []string{
	`CREATE TABLE jobs(
    id INTEGER PRIMARY KEY,
    client TEXT NOT NULL, operation TEXT NOT NULL,
    origin TEXT NOT NULL, table_name TEXT NOT NULL, sys_id TEXT NOT NULL, field TEXT NOT NULL,
    principal TEXT NOT NULL, domain TEXT NOT NULL, generation TEXT NOT NULL,
    scope TEXT NOT NULL, update_set TEXT NOT NULL,
    base TEXT NOT NULL, snapshot BLOB NOT NULL,
    state INTEGER NOT NULL, version INTEGER NOT NULL,
    UNIQUE(client,operation)
 ) STRICT;
 CREATE TABLE outbox(
    sequence INTEGER PRIMARY KEY AUTOINCREMENT,
    job_id INTEGER NOT NULL REFERENCES jobs(id),
    state INTEGER NOT NULL, version INTEGER NOT NULL
 ) STRICT;
 CREATE TRIGGER staged AFTER INSERT ON jobs BEGIN
    INSERT INTO outbox(job_id,state,version) VALUES(new.id,new.state,new.version);
 END;
 CREATE TRIGGER advanced AFTER UPDATE OF state ON jobs BEGIN
    INSERT INTO outbox(job_id,state,version) VALUES(new.id,new.state,new.version);
 END;
 CREATE TRIGGER prune AFTER INSERT ON outbox BEGIN
    DELETE FROM outbox WHERE sequence<=new.sequence-1024;
 END;`,
	`CREATE INDEX by_record ON jobs(origin,table_name,sys_id,state)`,
	// Jobs from before this version count their 30 days from the upgrade.
	`ALTER TABLE jobs ADD COLUMN updated_at INTEGER NOT NULL DEFAULT 0;
 UPDATE jobs SET updated_at=unixepoch();
 CREATE TABLE projections(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    origin TEXT NOT NULL, table_name TEXT NOT NULL, sys_id TEXT NOT NULL, field TEXT NOT NULL,
    root TEXT NOT NULL, path TEXT NOT NULL, folded TEXT NOT NULL,
    name TEXT NOT NULL, principal TEXT NOT NULL,
    base BLOB, revision TEXT NOT NULL DEFAULT '',
    next BLOB NOT NULL, next_revision TEXT NOT NULL,
    UNIQUE(root,origin,table_name,sys_id,field), UNIQUE(root,folded)
 ) STRICT;
 CREATE TABLE opens(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    editor TEXT NOT NULL,
    projection_id INTEGER NOT NULL REFERENCES projections(id),
    production INTEGER NOT NULL, expires_at INTEGER NOT NULL,
    UNIQUE(editor,projection_id)
 ) STRICT;`,
	`CREATE TABLE history(id INTEGER PRIMARY KEY AUTOINCREMENT,projection INTEGER NOT NULL,
 source TEXT NOT NULL,revision TEXT NOT NULL,body BLOB NOT NULL,saved INTEGER NOT NULL,job INTEGER NOT NULL) STRICT;
 CREATE INDEX history_field ON history(projection,id);
 CREATE TABLE edits(
 job INTEGER PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 projection INTEGER NOT NULL, previous BLOB NOT NULL, metadata BLOB NOT NULL,
 entries TEXT NOT NULL DEFAULT '', created INTEGER NOT NULL DEFAULT (unixepoch())
 ) STRICT;`,
	// Keep the v5 schema step, but never populate its redundant copy of the script.
	`ALTER TABLE projections ADD COLUMN sent BLOB`,
	// Existing v5 queues can still have sent text after the job is gone. For earlier
	// queues compare in place. Rejected (11) and discarded (12) jobs lack evidence.
	`ALTER TABLE projections ADD COLUMN replaced INTEGER NOT NULL DEFAULT 0 CHECK(replaced IN (0,1));
 UPDATE projections SET replaced=coalesce(sent<>base, (SELECT snapshot<>projections.base FROM jobs JOIN edits ON job=id
 WHERE projection=projections.id AND jobs.base=projections.revision AND previous=projections.base
 AND entries<>'' AND state NOT IN (11,12) ORDER BY id DESC LIMIT 1), 0);
 ALTER TABLE projections DROP COLUMN sent`,
	// Replaced did not tell a push that arrived (1) from one that can still arrive (2). Only
	// a verified (7) or saved (13) job proves the first. See Delivery. guard is the job that
	// was sent last. The newest dispatch event (5) names it, because old events are removed
	// first. Without one only a single sent job is certain, and 0 keeps the doubt.
	`ALTER TABLE projections ADD COLUMN delivery INTEGER NOT NULL DEFAULT 0 CHECK(delivery IN (0,1,2));
 ALTER TABLE projections ADD COLUMN writing INTEGER NOT NULL DEFAULT 0 CHECK(writing IN (0,1));
 ALTER TABLE projections ADD COLUMN guard INTEGER NOT NULL DEFAULT 0;
 UPDATE projections SET guard=coalesce(
 (SELECT job_id FROM outbox JOIN edits ON job=job_id WHERE projection=projections.id AND state=5 ORDER BY sequence DESC LIMIT 1),
 (SELECT CASE count(*) WHEN 1 THEN max(job) END FROM edits WHERE projection=projections.id AND entries<>''), 0) WHERE replaced=1;
 UPDATE projections SET delivery=CASE WHEN (SELECT state FROM jobs WHERE id=guard) IN (7,13) THEN 1 ELSE 2 END WHERE replaced=1;
 ALTER TABLE projections DROP COLUMN replaced`,
}

func migrate(db *sql.DB, version int, steps []string) error {
	for i := version; i < len(steps); i++ {
		err := write(db, func(tx *sql.Tx) error {
			_, err := tx.Exec(steps[i] + fmt.Sprintf("; PRAGMA user_version=%d", i+1))
			return err
		})
		if err != nil {
			return err
		}
	}
	return nil
}

func write(db *sql.DB, fn func(*sql.Tx) error) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err = fn(tx); err != nil {
		return err
	}
	return tx.Commit()
}
