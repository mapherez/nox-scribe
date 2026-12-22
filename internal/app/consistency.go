package app

import (
	"encoding/json"
	"regexp"
	"strings"
)

type consistencyGroup struct {
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Blocks   []string `json:"blocks"`
	Accepted bool     `json:"accepted,omitempty"`
}

var properName = regexp.MustCompile(`\p{Lu}\p{Ll}{2,}`)

// Treat differences in repeated names, terms and register as hints. The
// bilingual text and its sequence form the scope of any human exception.
func consistencyGroups(blocks []block, format, lang string, terms []termRule, repetitions [][]string) []consistencyGroup {
	type candidate struct {
		consistencyGroup
		first     string
		different bool
		evidence  [][3]string
	}
	var output []consistencyGroup
	var ordered []*candidate
	groups := map[string]*candidate{}
	seen := map[string]block{}
	add := func(key, label, value string, b block) {
		g := groups[key]
		if g == nil {
			g = &candidate{consistencyGroup: consistencyGroup{Label: label}, first: value}
			groups[key] = g
			ordered = append(ordered, g)
		}
		if len(g.Blocks) > 0 && g.Blocks[len(g.Blocks)-1] == b.ID {
			return
		}
		g.Blocks = append(g.Blocks, b.ID)
		g.evidence = append(g.evidence, [3]string{b.ID, b.Source, b.Target})
		g.different = g.different || g.first != value
	}
	for _, b := range blocks {
		if !editableBlock(b) || strings.TrimSpace(b.Target) == "" {
			continue
		}
		seen[b.ID] = b
		source := strings.ToLower(b.Source)
		target := strings.ToLower(plainTarget(b.Target, format))
		for _, name := range properName.FindAllString(b.Source, -1) {
			v := "absent"
			if containsExcerpt(target, strings.ToLower(name)) {
				v = "present"
			}
			add("name:"+name, "Nome · "+name, v, b)
		}
		if strings.HasPrefix(strings.ToLower(lang), "pt") {
			for _, pronoun := range []string{"tu", "você", "vocês", "vós"} {
				if containsExcerpt(target, pronoun) {
					add("register", "Tratamento", pronoun, b)
					break
				}
			}
		}
		for _, t := range terms {
			if !containsExcerpt(source, strings.ToLower(t.src)) {
				continue
			}
			var alternatives []string
			json.Unmarshal([]byte(t.raw), &alternatives)
			found := ""
			for _, v := range append([]string{t.dst}, alternatives...) {
				if containsExcerpt(target, strings.ToLower(v)) {
					found = v
					break
				}
			}
			add("term:"+t.src, "Termo · "+t.src, found, b)
		}
	}
	for _, ids := range repetitions {
		for _, id := range ids {
			b := seen[id]
			add("repeat:"+ids[0], "Original repetido", b.Target, b)
		}
	}
	for _, g := range ordered {
		if !g.different {
			continue
		}
		raw, _ := json.Marshal(g.evidence)
		g.ID = tokenHash(g.Label + "|" + string(raw))
		g.Accepted = seen[g.Blocks[0]].Variations[g.ID] != ""
		output = append(output, g.consistencyGroup)
	}
	return output
}
