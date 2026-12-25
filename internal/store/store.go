package store

import (
	"database/sql"
	"errors"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"

	_ "modernc.org/sqlite"
)

type Store struct {
	stageBoundary func(committed bool) // crash injection in tests
	db            *sql.DB
	limit         int64
	path          string
}

func (s *Store) Close() error { return s.db.Close() }

func Open(path string) (*Store, error) {
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	if err = preparePath(path); err != nil {
		return nil, err
	}
	// Opening and closing a writable connection can checkpoint a newer WAL.
	if err = checkVersion(path); err != nil {
		return nil, err
	}
	db, err := sql.Open("sqlite", fileURI(path)+"?_pragma=busy_timeout(5000)&_pragma=foreign_keys(ON)&_pragma=synchronous(FULL)")
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(1)
	if err = initialize(db, path); err != nil {
		db.Close()
		return nil, err
	}
	return &Store{db: db, limit: 64 << 20, path: path}, nil
}

func preparePath(path string) error {
	if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
		return err
	}
	dir, err := os.Lstat(filepath.Dir(path))
	if err != nil {
		return err
	}
	if !dir.IsDir() || runtime.GOOS != "windows" && dir.Mode().Perm() != 0700 {
		return errors.New("private queue directory required")
	}
	for _, suffix := range []string{"", "-wal", "-shm", "-journal"} {
		info, e := os.Lstat(path + suffix)
		if os.IsNotExist(e) {
			continue
		}
		if e != nil {
			return e
		}
		if !info.Mode().IsRegular() || runtime.GOOS != "windows" && info.Mode().Perm() != 0600 {
			return errors.New("private queue file required")
		}
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR, 0600)
	if err != nil {
		return err
	}
	return f.Close()
}

func initialize(db *sql.DB, path string) error {
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version < 0 || version > len(migrations) {
		return errors.New("unsupported queue schema")
	}
	info, err := os.Stat(path)
	if err != nil {
		return err
	}
	if version < len(migrations) && info.Size() > 0 {
		if err = backup(db, path); err != nil {
			return err
		}
	}
	var mode string
	if err = db.QueryRow("PRAGMA journal_mode=WAL").Scan(&mode); err != nil {
		return err
	}
	if mode != "wal" {
		return errors.New("queue requires WAL")
	}
	return migrate(db, version, migrations)
}

// VACUUM INTO includes committed pages still in the WAL.
func backup(db *sql.DB, path string) error {
	f, err := os.CreateTemp(filepath.Dir(path), filepath.Base(path)+".backup-*")
	if err != nil {
		return err
	}
	if err = f.Close(); err == nil {
		_, err = db.Exec("VACUUM INTO ?", f.Name())
	}
	if err != nil {
		os.Remove(f.Name())
	}
	return err
}

func fileURI(path string) string {
	u := url.URL{Scheme: "file", Path: filepath.ToSlash(path)}
	if runtime.GOOS == "windows" {
		u.Path = "/" + u.Path
	}
	return u.String()
}

const inspection = ".inspect-"

func checkVersion(path string) error {
	info, err := os.Stat(path)
	if err != nil || info.Size() == 0 {
		return err
	}
	// Read clean databases without creating sidecars. Recover a crash on a
	// private copy first so a refusal leaves even the original journal intact.
	uri := fileURI(path) + "?immutable=1"
	for _, suffix := range []string{"-wal", "-journal"} {
		if f, e := os.Stat(path + suffix); e == nil && f.Size() > 0 {
			dir, e := os.MkdirTemp(filepath.Dir(path), inspection+"*")
			if e != nil {
				return e
			}
			defer os.RemoveAll(dir)
			dst := filepath.Join(dir, "queue")
			for _, part := range []string{"", "-wal", "-journal"} {
				if err = copyPart(path+part, dst+part); err != nil {
					return err
				}
			}
			uri = fileURI(dst)
			break
		}
	}
	db, err := sql.Open("sqlite", uri)
	if err != nil {
		return err
	}
	defer db.Close()
	var version int
	if err := db.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version > len(migrations) || version < 0 {
		return errors.New("unsupported queue schema")
	}
	return nil
}

func copyPart(src, dst string) error {
	in, err := os.Open(src)
	if os.IsNotExist(err) {
		return nil
	}
	if err != nil {
		return err
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600)
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	closeErr := out.Close()
	if err != nil {
		return err
	}
	return closeErr
}
