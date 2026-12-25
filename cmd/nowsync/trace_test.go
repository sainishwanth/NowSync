package main

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"

	p "github.com/sainishwanth/NowSync/internal/protocol"
)

func TestDoctorTrace(t *testing.T) {
	l := rootFor(t)
	if err := os.MkdirAll(l.Queue, 0700); err != nil {
		t.Fatal(err)
	}
	bin := binary(t)
	path := filepath.Join(t.TempDir(), "report.json")
	out := tool(t, bin, 1, "doctor", "--trace", path)
	data, e := os.ReadFile(path)
	if e != nil || !json.Valid(data) || !strings.Contains(string(data), `"version"`) || strings.Contains(out, os.Getenv("NOWSYNC_ROOT")) {
		t.Fatal("missing or unsafe trace", e)
	}
	if e = os.WriteFile(path, []byte("existing"), 0600); e != nil {
		t.Fatal(e)
	}
	tool(t, bin, 1, "doctor", "--trace", path)
	if fileText(t, path) != "existing" {
		t.Fatal("overwrote file")
	}
}

// Fill nested fields too, including any added in future protocol versions.
func markPrivate(v reflect.Value) {
	switch v.Kind() {
	case reflect.Struct:
		for i := range v.NumField() {
			markPrivate(v.Field(i))
		}
	case reflect.Pointer:
		v.Set(reflect.New(v.Type().Elem()))
		markPrivate(v.Elem())
	case reflect.Slice:
		v.Set(reflect.MakeSlice(v.Type(), 1, 1))
		markPrivate(v.Index(0))
	case reflect.String:
		v.SetString("/home/MarkerUser/MarkerRecord.js https://acmedev.service-now.com MarkerToken MarkerScript MarkerCookie")
	}
}

func TestTraceRedaction(t *testing.T) {
	var r report
	var j p.Job
	markPrivate(reflect.ValueOf(&r).Elem())
	markPrivate(reflect.ValueOf(&j).Elem())
	good := p.Job{State: "rejected", Problems: []string{"timeout"}}
	r.Jobs = []p.Job{j, good}
	data, e := json.Marshal(r.trace())
	if e != nil || strings.Contains(string(data), "Marker") || strings.Contains(string(data), "acmedev") || strings.Contains(string(data), "/home") {
		t.Fatal("private data in trace")
	}
	for _, want := range []string{`"rejected":1`, `"timeout":1`, `"browsers":1`, `"jobs":2`, `"problems":1`} {
		if !strings.Contains(string(data), want) {
			t.Error("missing", want)
		}
	}
}
