package domain

import (
	"os/exec"
	"strings"
	"testing"
)

func TestDomainImports(t *testing.T) {
	out, err := exec.Command("go", "list", "-f", "{{join .Imports \" \"}}", ".").CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
	for _, path := range strings.Fields(string(out)) {
		switch path {
		case "context", "crypto/sha256", "errors", "regexp", "strconv", "strings":
		default:
			t.Error("unexpected domain dependency", path)
		}
	}
}
