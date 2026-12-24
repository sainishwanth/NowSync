package fixture

import (
	"os/exec"
	"strings"
	"testing"
)

func TestNoNetwork(t *testing.T) {
	for _, dep := range []string{"net", "net/http"} {
		if !networkDependency(dep) {
			t.Error("missed forbidden dependency", dep)
		}
	}
	out, err := exec.Command("go", "list", "-deps", "-test", ".").CombinedOutput()
	if err != nil {
		t.Fatal(err, string(out))
	}
	for dep := range strings.FieldsSeq(string(out)) {
		if networkDependency(dep) {
			t.Error("fixture depends on", dep)
		}
	}
}

func networkDependency(path string) bool { return path == "net" || path == "net/http" }
