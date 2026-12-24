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
