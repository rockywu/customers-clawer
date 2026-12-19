// Package portrait defines the v1 scoring rules shared by inference and archival.
package portrait

import (
	"strings"
	"unicode/utf8"
)

type Fit struct {
	Version  int    `json:"version"`
	Minimum  int    `json:"minimum"`
	Object   int    `json:"object"`
	Project  int    `json:"project"`
	Action   int    `json:"action"`
	Total    int    `json:"total"`
	Evidence string `json:"evidence"`
}

func (f Fit) Valid() bool {
	part := func(v int) bool { return v == 0 || v == 15 || v == 30 }
	return f.Version == 1 && f.Minimum >= 1 && f.Minimum <= 100 &&
		part(f.Object) && part(f.Project) && (part(f.Action) || f.Action == 40) &&
		f.Total == f.Object+f.Project+f.Action
}

func (f Fit) Qualifies(comment string) bool {
	return f.Valid() && f.Object > 0 && f.Total >= f.Minimum &&
		strings.TrimSpace(f.Evidence) != "" && utf8.RuneCountInString(f.Evidence) <= 100 &&
		!strings.Contains(f.Evidence, "[已隐去]") && strings.Contains(comment, f.Evidence)
}
