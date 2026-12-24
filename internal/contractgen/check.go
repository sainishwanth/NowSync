package main

import (
	"fmt"
	"reflect"
	"regexp"

	v1 "github.com/sainishwanth/NowSync/contracts/v1"
)

func check(d v1.Document) error {
	if d.Dialect != "https://json-schema.org/draft/2020-12/schema" || len(d.AnyOf) == 0 {
		return fmt.Errorf("unsupported schema")
	}
	ref := func(r v1.Node) bool {
		_, ok := d.Defs[r.Name()]
		return ok && r.Ref == "#/$defs/"+r.Name() && reflect.DeepEqual(r, v1.Node{Ref: r.Ref})
	}
	for _, r := range d.AnyOf {
		if !ref(r) {
			return fmt.Errorf("invalid root reference")
		}
	}
	for name, n := range d.Defs {
		bad := fmt.Errorf("unsupported schema for %s", name)
		allowed := v1.Node{Type: n.Type}
		switch n.Type {
		case "object":
			if n.Additional == nil || len(n.Properties) == 0 || n.Required == nil {
				return bad
			}
			for _, k := range n.Required {
				if _, ok := n.Properties[k]; !ok {
					return bad
				}
			}
			for k, p := range n.Properties {
				if k == "" || !(ref(p) || p.Items != nil && ref(*p.Items) && reflect.DeepEqual(p, v1.Node{Type: "array", Items: p.Items})) {
					return bad
				}
			}
			if n.Names != nil && len(n.Names.Not.Enum) == 0 {
				return bad
			}
			allowed.Names = n.Names
			allowed.Properties = n.Properties
			allowed.Required = n.Required
			allowed.Additional = n.Additional
		case "string":
			if n.Enum != nil && len(n.Enum) == 0 {
				return bad
			}
			if _, err := regexp.Compile(n.Pattern); err != nil {
				return bad
			}
			allowed.Pattern = n.Pattern
			allowed.Enum = n.Enum
		case "integer":
			if n.Minimum == nil || n.Maximum == nil || !(*n.Minimum == 0 && *n.Maximum == 4294967295 || *n.Minimum == -2147483648 && *n.Maximum == 2147483647) {
				return bad
			}
			allowed.Minimum = n.Minimum
			allowed.Maximum = n.Maximum
		case "boolean", "null":
		case "":
			if len(n.AnyOf) != 2 || !ref(n.AnyOf[0]) || !ref(n.AnyOf[1]) {
				return bad
			}
			if name == "FailureID" && n.AnyOf[0].Name() == "ID" && n.AnyOf[1].Name() == "Null" && d.Defs["Null"].Type == "null" {
				allowed.AnyOf = n.AnyOf
				break
			}
			if name != "ID" || d.Defs[n.AnyOf[0].Name()].Type != "string" || d.Defs[n.AnyOf[1].Name()].Type != "integer" {
				return bad
			}
			allowed.AnyOf = n.AnyOf
		default:
			return bad
		}
		if !reflect.DeepEqual(n, allowed) {
			return bad
		}
	}
	return nil
}
