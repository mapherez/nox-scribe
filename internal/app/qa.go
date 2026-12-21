package app

import (
	_ "embed"
	"encoding/json"
	"fmt"
	"regexp"
	"slices"
	"strings"
	"unicode"
	"unicode/utf8"
)

//go:embed quality.json
var patterns []byte

func qualityPattern(name string) *regexp.Regexp {
	var rules map[string]string
	if err := json.Unmarshal(patterns, &rules); err != nil || rules[name] == "" {
		panic("invalid QA pattern: " + name)
	}
	return regexp.MustCompile(rules[name])
}

var numberPattern = qualityPattern("number")
var identifierPattern = qualityPattern("identifier")
var urlPattern = qualityPattern("url")
var placeholderPattern = qualityPattern("placeholder")
var paragraphBreakPattern = regexp.MustCompile(`\n\s*\n`)

func numberTokens(text string) []string {
	text = placeholderPattern.ReplaceAllString(urlPattern.ReplaceAllString(text, " "), " ")
	var tokens []string
	isWord := func(r rune) bool { return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) }
	for _, m := range numberPattern.FindAllStringSubmatchIndex(text, -1) {
		before, _ := utf8.DecodeLastRuneInString(text[:m[4]])
		after, _ := utf8.DecodeRuneInString(text[m[1]:])
		if isWord(before) || (isWord(after) && m[6] <= m[5]) {
			continue
		}
		value := strings.NewReplacer("−", "-", ",", ".").Replace(text[m[4]:m[5]])
		unit := ""
		if m[2] >= 0 {
			unit = text[m[2]:m[3]]
		}
		if m[6] >= 0 && !isWord(after) {
			unit += text[m[6]:m[7]]
		}
		tokens = append(tokens, value+unit)
	}
	return tokens
}

func difference(code string, left, right []string) map[string]any {
	sep := " "
	if code == "number" {
		sep = ";"
	}
	severity := "major"
	if code == "placeholder" {
		severity = "critical"
	}
	label := map[string]string{"number": "number", "url": "Ligação", "placeholder": "Variável", "identifier": "Identificador"}[code]
	return map[string]any{"type": code, "severity": severity, "id": code + ":1:" + strings.Join(left, sep) + "|" + strings.Join(right, sep), "message": fmt.Sprintf("%s: original %v; tradução %v.", label, left, right)}
}

type termRule struct{ src, dst, raw, mode string }

func (s *server) rules(projectID string) ([]termRule, error) {
	var terms []termRule
	rows, err := s.db.Query("SELECT source,target,alternatives,mode FROM live_glossary_terms WHERE glossary_id IN (SELECT glossary_id FROM project_glossaries WHERE project_id=?) ORDER BY id", projectID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t termRule
		if err = rows.Scan(&t.src, &t.dst, &t.raw, &t.mode); err != nil {
			return nil, err
		}
		terms = append(terms, t)
	}
	return terms, rows.Err()
}
func makeQA(source, target, format, projectID string, s *server) []map[string]any {
	terms, _ := s.rules(projectID)
	return checkText(source, target, format, terms)
}

var inlineTag = regexp.MustCompile(`</?[bi]>`)

func validMarkup(text string) bool {
	var stack []byte
	for _, tag := range inlineTag.FindAllString(text, -1) {
		if tag[1] != '/' {
			stack = append(stack, tag[1])
			continue
		}
		if len(stack) == 0 || stack[len(stack)-1] != tag[2] {
			return false
		}
		stack = stack[:len(stack)-1]
	}
	return len(stack) == 0
}

func checkText(source, target, format string, terms []termRule) []map[string]any {
	out := []map[string]any{}
	if format == "docx" && !validMarkup(target) {
		out = append(out, map[string]any{"type": "structure", "message": "Corrige as marcas de negrito e itálico."})
	}
	target = plainTarget(target, format)
	if strings.TrimSpace(source) != "" && strings.TrimSpace(target) == "" {
		out = append(out, map[string]any{"type": "empty", "message": "A tradução está vazia."})
	}
	if !paragraphBreakPattern.MatchString(source) && paragraphBreakPattern.MatchString(target) {
		out = append(out, map[string]any{"type": "structure", "message": "A tradução introduziu uma divisão de parágrafo."})
	}
	left, right := numberTokens(source), numberTokens(target)
	if !slices.Equal(left, right) {
		out = append(out, difference("number", left, right))
	}
	for _, entry := range []struct {
		name    string
		pattern *regexp.Regexp
	}{{"url", urlPattern}, {"placeholder", placeholderPattern}, {"identifier", identifierPattern}} {
		left, right := entry.pattern.FindAllString(source, -1), entry.pattern.FindAllString(target, -1)
		slices.Sort(left)
		slices.Sort(right)
		if !slices.Equal(left, right) {
			out = append(out, difference(entry.name, left, right))
		}
	}
	for _, rule := range terms {
		src, dst, raw := rule.src, rule.dst, rule.raw
		if !containsExcerpt(strings.ToLower(source), strings.ToLower(src)) {
			continue
		}
		allowed := []string{dst}
		var alternatives []string
		json.Unmarshal([]byte(raw), &alternatives)
		allowed = append(allowed, alternatives...)
		found := false
		for _, term := range allowed {
			if term != "" && containsExcerpt(strings.ToLower(target), strings.ToLower(term)) {
				found = true
				break
			}
		}
		if found == (rule.mode == "forbidden") {
			severity := "minor"
			if inSet(rule.mode, "mandatory", "preserve", "forbidden") {
				severity = "major"
			}
			message := "Verifica o termo «" + src + "». Esperado " + strings.Join(allowed, ", ") + "."
			if rule.mode == "forbidden" {
				message = "Evita o termo proibido «" + dst + "»."
			}
			out = append(out, map[string]any{"type": "glossary", "severity": severity, "id": "glossary:1:" + rule.mode + "|" + src + "|" + strings.Join(allowed, ","), "message": message})
		}
	}
	return out
}

// Keep groups in reading order, independent of section and page boundaries.
func divergentTranslations(blocks []block, format string) [][]string {
	type group struct {
		ids       []string
		first     string
		different bool
	}
	groups := map[string]*group{}
	var order []*group
	for _, b := range blocks {
		if !editableBlock(b) {
			continue
		}
		target := strings.Join(strings.Fields(plainTarget(b.Target, format)), " ")
		if target == "" {
			continue
		}
		key := strings.Join(strings.Fields(b.Source), " ")
		g := groups[key]
		if g == nil {
			g = &group{first: target}
			groups[key] = g
			order = append(order, g)
		}
		g.ids = append(g.ids, b.ID)
		g.different = g.different || target != g.first
	}
	var result [][]string
	for _, g := range order {
		if g.different {
			result = append(result, g.ids)
		}
	}
	return result
}
