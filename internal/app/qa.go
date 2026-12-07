package app

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
)

var numberPattern = regexp.MustCompile(`\b\d+(?:[.,]\d+)*\b`)
var urlPattern = regexp.MustCompile(`https?://[^\s<>)]+`)
var placeholderPattern = regexp.MustCompile(`\{[A-Za-z_][A-Za-z_0-9]*\}|%[sd]|\$\{[A-Za-z_][A-Za-z_0-9]*\}`)
var paragraphBreakPattern = regexp.MustCompile(`\n\s*\n`)

func makeQA(source, target, projectID string, s *server) []map[string]any {
	out := []map[string]any{}
	if strings.TrimSpace(source) != "" && strings.TrimSpace(target) == "" {
		out = append(out, map[string]any{"type": "empty", "message": "A tradução está vazia."})
	}
	if !paragraphBreakPattern.MatchString(source) && paragraphBreakPattern.MatchString(target) {
		out = append(out, map[string]any{"type": "structure", "message": "A tradução introduziu uma divisão de parágrafo."})
	}
	for _, entry := range []struct {
		name    string
		pattern *regexp.Regexp
	}{{"number", numberPattern}, {"url", urlPattern}, {"placeholder", placeholderPattern}} {
		left, right := entry.pattern.FindAllString(source, -1), entry.pattern.FindAllString(target, -1)
		slices.Sort(left)
		slices.Sort(right)
		if !slices.Equal(left, right) {
			out = append(out, map[string]any{"type": entry.name, "message": fmt.Sprintf("%s: original %v; tradução %v.", entry.name, left, right)})
		}
	}
	rows, err := s.db.Query("SELECT source,target,alternatives FROM glossary_terms WHERE glossary_id IN (SELECT a.glossary_id FROM project_glossaries a JOIN live_glossaries g ON g.id=a.glossary_id WHERE a.project_id=?)", projectID)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var src, dst, raw string
		if rows.Scan(&src, &dst, &raw) != nil {
			continue
		}
		if !strings.Contains(strings.ToLower(source), strings.ToLower(src)) {
			continue
		}
		allowed := []string{dst}
		var alternatives []string
		json.Unmarshal([]byte(raw), &alternatives)
		allowed = append(allowed, alternatives...)
		found := false
		for _, term := range allowed {
			if term != "" && strings.Contains(strings.ToLower(target), strings.ToLower(term)) {
				found = true
				break
			}
		}
		if !found {
			out = append(out, map[string]any{"type": "glossary", "message": "Verifica o termo «" + src + "»; esperado: " + strings.Join(allowed, ", ") + "."})
		}
	}
	return out
}
