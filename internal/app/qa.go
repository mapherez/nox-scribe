package app

import (
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

var numberPattern = regexp.MustCompile(`\p{Nd}+(?:[.,]\p{Nd}+)*`)
var urlPattern = regexp.MustCompile(`https?://[^\s<>)]+`)
var placeholderPattern = regexp.MustCompile(`\{[A-Za-z_][A-Za-z_0-9]*\}|%[sd]|\$\{[A-Za-z_][A-Za-z_0-9]*\}`)
var paragraphBreakPattern = regexp.MustCompile(`\n\s*\n`)

func numberTokens(text string) []string {
	var tokens []string
	isWord := func(r rune) bool { return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) }
	for _, span := range numberPattern.FindAllStringIndex(text, -1) {
		start, end := span[0], span[1]
		before, _ := utf8.DecodeLastRuneInString(text[:start])
		after, _ := utf8.DecodeRuneInString(text[end:])
		if !isWord(before) && !isWord(after) {
			tokens = append(tokens, text[start:end])
		}
	}
	slices.Sort(tokens)
	return tokens
}

// Old documents can contain warnings produced from markup or a previous text.
// Apply the same visible list when a warning is read or dismissed.
func visibleQA(b block, format string) any {
	items, _ := b.QA.([]any)
	hasNumberWarning := slices.ContainsFunc(items, func(item any) bool {
		q, _ := item.(map[string]any)
		return q["type"] == "number"
	})
	if !hasNumberWarning || !slices.Equal(numberTokens(b.Source), numberTokens(plainTarget(b.Target, format))) {
		return b.QA
	}
	return slices.DeleteFunc(slices.Clone(items), func(item any) bool {
		q, _ := item.(map[string]any)
		return q["type"] == "number"
	})
}

func makeQA(source, target, format, projectID string, s *server) []map[string]any {
	target = plainTarget(target, format)
	out := []map[string]any{}
	if strings.TrimSpace(source) != "" && strings.TrimSpace(target) == "" {
		out = append(out, map[string]any{"type": "empty", "message": "A tradução está vazia."})
	}
	if !paragraphBreakPattern.MatchString(source) && paragraphBreakPattern.MatchString(target) {
		out = append(out, map[string]any{"type": "structure", "message": "A tradução introduziu uma divisão de parágrafo."})
	}
	left, right := numberTokens(source), numberTokens(target)
	if !slices.Equal(left, right) {
		out = append(out, map[string]any{"type": "number", "message": fmt.Sprintf("number: original %v; tradução %v.", left, right)})
	}
	for _, entry := range []struct {
		name    string
		pattern *regexp.Regexp
	}{{"url", urlPattern}, {"placeholder", placeholderPattern}} {
		left, right := entry.pattern.FindAllString(source, -1), entry.pattern.FindAllString(target, -1)
		slices.Sort(left)
		slices.Sort(right)
		if !slices.Equal(left, right) {
			out = append(out, map[string]any{"type": entry.name, "message": fmt.Sprintf("%s: original %v; tradução %v.", entry.name, left, right)})
		}
	}
	rows, err := s.db.Query("SELECT source,target,alternatives FROM live_glossary_terms WHERE glossary_id IN (SELECT a.glossary_id FROM project_glossaries a JOIN live_glossaries g ON g.id=a.glossary_id WHERE a.project_id=?)", projectID)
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
