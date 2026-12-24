package main

import (
	"bytes"
	"os"
	"testing"
)

func TestGenerated(t *testing.T) {
	data, err := os.ReadFile("../../contracts/v1/schema.json")
	if err != nil {
		t.Fatal(err)
	}
	outputs, err := generate(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(outputs) != 2 {
		t.Fatal("expected Go and TypeScript outputs")
	}
	for path, want := range outputs {
		got, err := os.ReadFile(path)
		if err != nil || !bytes.Equal(got, want) {
			t.Errorf("%s stale; run go generate ./internal/contractgen", path)
		}
	}
}

func TestUnsupported(t *testing.T) {
	data, err := os.ReadFile("../../contracts/v1/schema.json")
	if err != nil {
		t.Fatal(err)
	}
	for _, change := range []string{`"type": "string","format":"date"`, `"type":"number"`, `"type":"boolean","pattern":"x"`, `"$ref":"#/$defs/Missing"`} {
		if _, err := generate(bytes.Replace(data, []byte(`"type": "string"`), []byte(change), 1)); err == nil {
			t.Error("accepted", change)
		}
	}
}

func TestUnsupportedUnion(t *testing.T) {
	data, err := os.ReadFile("../../contracts/v1/schema.json")
	if err != nil {
		t.Fatal(err)
	}
	data = bytes.Replace(data, []byte(`"$ref": "#/$defs/Key"`), []byte(`"$ref": "#/$defs/ID"`), 1)
	if _, err := generate(data); err == nil {
		t.Error("accepted recursive ID union")
	}
}
