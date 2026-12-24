package v1

import (
	_ "embed"
	"encoding/json/v2"
	"strings"
)

//go:embed schema.json
var Schema string

type Document struct {
	Dialect string          `json:"$schema"`
	Defs    map[string]Node `json:"$defs"`
	AnyOf   []Node          `json:"anyOf"`
}

type Exclusions struct {
	Not struct {
		Enum []string `json:"enum"`
	} `json:"not"`
}

type Node struct {
	Names      *Exclusions     `json:"propertyNames,omitempty"`
	Ref        string          `json:"$ref,omitempty"`
	Type       string          `json:"type,omitempty"`
	Pattern    string          `json:"pattern,omitempty"`
	Enum       []string        `json:"enum,omitempty"`
	Minimum    *int64          `json:"minimum,omitempty"`
	Maximum    *int64          `json:"maximum,omitempty"`
	Properties map[string]Node `json:"properties,omitempty"`
	Required   []string        `json:"required,omitempty"`
	Additional *bool           `json:"additionalProperties,omitempty"`
	Items      *Node           `json:"items,omitempty"`
	AnyOf      []Node          `json:"anyOf,omitempty"`
}

func (n Node) Name() string { return strings.TrimPrefix(n.Ref, "#/$defs/") }

func Parse(data string) (Document, error) {
	var d Document
	err := json.Unmarshal([]byte(data), &d, json.RejectUnknownMembers(true))
	return d, err
}
