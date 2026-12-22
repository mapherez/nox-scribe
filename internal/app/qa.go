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

var emailPattern = qualityPattern("email")
var amountLabel = regexp.MustCompile(`(?:^|[^\pL\pN_])([A-Z])\s*$`)
var grouping = regexp.MustCompile(`^[+\-]?[0-9]{1,3}[.,][0-9]{3}$`)
var cleanNumber = strings.NewReplacer("−", "-", " ", "", " ", "", " ", "")

type comparisonToken struct {
	raw, value string
	ambiguous  bool
}

func numberTokens(text string) []comparisonToken {
	text = placeholderPattern.ReplaceAllString(identifierPattern.ReplaceAllString(emailPattern.ReplaceAllString(urlPattern.ReplaceAllString(text, " "), " "), " "), " ")
	var tokens []comparisonToken
	isWord := func(r rune) bool { return r == '_' || unicode.IsLetter(r) || unicode.IsNumber(r) }
	matches := numberPattern.FindAllStringSubmatchIndex(text, -1)
	for _, m := range matches {
		before, _ := utf8.DecodeLastRuneInString(text[:m[4]])
		after, _ := utf8.DecodeRuneInString(text[m[1]:])
		if isWord(before) || (isWord(after) && m[6] <= m[5]) {
			continue
		}
		end := m[5]
		raw := text[m[4]:end]
		amount := cleanNumber.Replace(raw)
		ambiguous := grouping.MatchString(amount)
		if strings.Contains(amount, ",") && strings.Contains(amount, ".") {
			sep := ","
			if strings.LastIndex(amount, ",") > strings.LastIndex(amount, ".") {
				sep = "."
			}
			amount = strings.ReplaceAll(amount, sep, "")
		}
		value := strings.ReplaceAll(amount, ",", ".")
		if m[2] >= 0 {
			value += text[m[2]:m[3]]
		}
		if m[6] >= 0 && !isWord(after) {
			value += text[m[6]:m[7]]
			end = m[7]
		}
		start := m[0]
		if label := amountLabel.FindStringSubmatchIndex(text[max(0, start-16):start]); label != nil && len(matches) > 1 {
			start = max(0, start-16) + label[2]
			value = text[start:start+1] + "=" + value
		}
		tokens = append(tokens, comparisonToken{text[start:end], value, ambiguous})
	}
	return tokens
}

func tokenDiff(code string, left, right []comparisonToken) []map[string]any {
	var out []map[string]any
	for i := 0; i < max(len(left), len(right)); i++ {
		var a, b comparisonToken
		if i < len(left) {
			a = left[i]
		}
		if i < len(right) {
			b = right[i]
		}
		kind := code
		if a.value == b.value {
			if !a.ambiguous || a.raw == b.raw {
				continue
			}
			kind = "ambiguous"
		}
		severity := "major"
		if kind == "placeholder" {
			severity = "critical"
		}
		label := map[string]string{"number": "Número", "ambiguous": "Separador numérico ambíguo", "url": "Ligação", "email": "Endereço", "placeholder": "Variável", "identifier": "Identificador"}[kind]
		values := a.value + "\x00" + b.value
		if kind == "ambiguous" {
			values = a.raw + "\x00" + b.raw
		}
		id := fmt.Sprintf("%s:2:%d:%s", kind, i+1, tokenHash(values))
		out = append(out, map[string]any{"type": kind, "severity": severity, "id": id, "occurrence": float64(i + 1), "original": a.raw, "translation": b.raw, "message": fmt.Sprintf("%s · original [%s], tradução [%s].", label, a.raw, b.raw)})
	}
	return out
}

func inventoryTokens(pattern *regexp.Regexp, text string) []comparisonToken {
	matches := pattern.FindAllString(text, -1)
	slices.Sort(matches)
	tokens := make([]comparisonToken, 0, len(matches))
	for _, value := range matches {
		tokens = append(tokens, comparisonToken{raw: value, value: value})
	}
	return tokens
}

type termRule struct {
	src, dst, raw, mode, id string
	version                 int
}

func (s *server) rules(projectID string) ([]termRule, error) {
	return s.loadRules("SELECT source,target,alternatives,mode,id,version FROM project_rules WHERE project_id=? AND NOT ambiguous ORDER BY id", projectID)
}

func (s *server) documentRules(id string) ([]termRule, error) {
	return s.loadRules("SELECT source,target,alternatives,mode,id,version FROM document_rules WHERE document_id=? AND NOT ambiguous ORDER BY id", id)
}

func (s *server) loadRules(query, id string) ([]termRule, error) {
	var terms []termRule
	rows, err := s.db.Query(query, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var t termRule
		if err = rows.Scan(&t.src, &t.dst, &t.raw, &t.mode, &t.id, &t.version); err != nil {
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
	out = append(out, tokenDiff("number", numberTokens(source), numberTokens(target))...)
	for _, entry := range []struct {
		name    string
		pattern *regexp.Regexp
	}{{"url", urlPattern}, {"email", emailPattern}, {"placeholder", placeholderPattern}, {"identifier", identifierPattern}} {
		out = append(out, tokenDiff(entry.name, inventoryTokens(entry.pattern, source), inventoryTokens(entry.pattern, target))...)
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
			key := "glossary:1:" + rule.mode + "|" + src + "|" + strings.Join(allowed, ",")
			if rule.id != "" {
				key = fmt.Sprintf("%s\x00%s:%d", key, rule.id, rule.version)
			}
			out = append(out, map[string]any{"type": "glossary", "severity": severity, "id": key, "message": message})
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
