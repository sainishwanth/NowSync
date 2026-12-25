package store

import (
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"testing"
	"time"

	"github.com/sainishwanth/NowSync/internal/domain"
)

// stageFor stages an edit of a projected field, as the service does.
func stageFor(t *testing.T, s *Store, op, before, value string) (int64, error) {
	t.Helper()
	p, e := s.Projection("/w", fixture(t, "").Target)
	if e != nil {
		if p.ID, e = s.Reserve(projection(t, "a")); e != nil {
			t.Fatal(e)
		}
	}
	u := fixture(t, op)
	u.Before, u.Value = domain.Freeze([]byte(before)), domain.Freeze([]byte(value))
	id, _, err := s.StageEdit("a", u, p.ID, []byte("{}"))
	return id, err
}

// A saved job is finished. Nobody can discard it, so it must not fill the queue.
func TestLimitIgnoresSaved(t *testing.T) {
	s := openTest(t, pathFor(t))
	s.limit = 4
	finish(t, s, "saved", domain.ValuePresentCaptureMissing)
	if _, e := s.Stage("a", fixture(t, "next")); e != nil {
		t.Fatal("a finished job blocks new edits: ", e)
	}
}

// Conflicts and rejected texts are kept until the user decides, so they have to count.
func TestLimitCountsWhatOnlyTheUserRemoves(t *testing.T) {
	for name, last := range map[string]domain.Event{"conflict": domain.Mismatch, "rejected": domain.Refused} {
		s := openTest(t, pathFor(t))
		s.limit = 4
		id := finish(t, s, name, last)
		var full *LimitError
		if _, e := s.Stage("a", fixture(t, "next")); !errors.As(e, &full) {
			t.Fatal(name, " jobs grow without a limit: ", e)
		}
		if e := s.Discard(id); e != nil {
			t.Fatal(e)
		}
		if _, e := s.Stage("a", fixture(t, "next")); e != nil {
			t.Fatal("no way out of a full queue: ", e)
		}
	}
}

func TestLimitCountsPreviousText(t *testing.T) {
	s := openTest(t, pathFor(t))
	s.limit = 10
	if _, e := stageFor(t, s, "one", "previous", ""); e != nil {
		t.Fatal(e)
	}
	var full *LimitError
	if _, e := stageFor(t, s, "two", "previous", ""); !errors.As(e, &full) {
		t.Fatal("the text before the edit is stored but not counted: ", e)
	}
}

// A killed version check leaves a copy of the queue, script text included.
func TestCleanRemovesInspectionCopies(t *testing.T) {
	path := pathFor(t)
	s := openTest(t, path)
	copied := filepath.Join(filepath.Dir(path), ".inspect-123")
	if e := os.Mkdir(copied, 0700); e != nil {
		t.Fatal(e)
	}
	if e := os.WriteFile(filepath.Join(copied, "queue"), []byte("private"), 0600); e != nil {
		t.Fatal(e)
	}
	if e := s.Clean(time.Now()); e != nil {
		t.Fatal(e)
	}
	if _, e := os.Stat(copied); !os.IsNotExist(e) {
		t.Fatal("kept a copy of the queue: ", e)
	}
}

// Reading back an unresolved job again finds the same text again.
func TestHistoryKeepsOneCopyPerJob(t *testing.T) {
	s := openTest(t, pathFor(t))
	for _, entry := range []struct {
		job  int64
		text string
	}{{1, "theirs"}, {1, "theirs"}, {1, "newer"}, {2, "theirs"}, {0, "mine"}, {0, "mine"}} {
		if e := s.Remember(1, entry.job, "server", "8", domain.Freeze([]byte(entry.text))); e != nil {
			t.Fatal(e)
		}
	}
	// Copies outside a job keep their own dates and with them their 90 days.
	if list, e := s.History(1); e != nil || len(list) != 5 {
		t.Fatal("entries: ", len(list), e)
	}
}

func TestHistoryStaysBounded(t *testing.T) {
	s := openTest(t, pathFor(t))
	for i := range 60 {
		for field := int64(1); field <= 2; field++ {
			if e := s.Remember(field, 0, "local", strconv.Itoa(i), domain.Freeze([]byte("x"))); e != nil {
				t.Fatal(e)
			}
		}
	}
	list, e := s.History(1)
	if e != nil || len(list) != 50 || list[0].Revision != "59" || list[49].Revision != "10" {
		t.Fatal("history: ", len(list), e)
	}
}
